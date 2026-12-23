import { Router, Response, NextFunction } from 'express';
import { queryWithRetry } from '../config/neonDb';
import { ApiResponse } from '../utils/apiResponse';
import { authenticateCloudJWT, CloudAuthRequest, requireCloudScreen } from './cloudAuth.middleware';
import crypto from 'crypto';

const router = Router();
router.use(authenticateCloudJWT);

// GET /api/customers
router.get('/', requireCloudScreen('Customers'), async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const search = req.query.search as string;
    const status = req.query.status as string;
    const customerType = req.query.customerType as string;
    const dues = req.query.dues === 'true' || String(req.query.dues) === 'true';

    // Join customers with sales to calculate real dues, currentDue, previousDue, and lastSaleDate
    let query = `
      SELECT 
        c.id, c.local_id, c.device_id, c.name, c.phone, c.address, c.customer_type, c.status,
        c.custom_milk_rate, c.custom_yogurt_rate, c.payment_reminder,
        c.created_at, c.updated_at,
        COALESCE(SUM(s.total_amount), 0)::float AS total_amount,
        COALESCE(SUM(s.paid_amount), 0)::float AS paid_amount,
        COALESCE(SUM(s.remaining_balance), 0)::float AS remaining_balance,
        MAX(s.created_at) AS last_sale_date
      FROM customers c
      LEFT JOIN sales s ON c.id = s.customer_uuid
      WHERE c.customer_type IN ('daily_ledger', 'monthly_ledger')
    `;
    const params: any[] = [];
    let pIdx = 1;

    if (status && status !== 'all') {
      query += ` AND LOWER(c.status) = LOWER($${pIdx++})`;
      params.push(status);
    }

    if (customerType) {
      query += ` AND c.customer_type = $${pIdx++}`;
      params.push(customerType);
    }

    if (search) {
      query += ` AND (LOWER(c.name) LIKE $${pIdx} OR c.phone LIKE $${pIdx})`;
      pIdx++;
      params.push(`%${search.toLowerCase()}%`);
    }

    query += ' GROUP BY c.id, c.local_id, c.device_id, c.name, c.phone, c.address, c.customer_type, c.status, c.custom_milk_rate, c.custom_yogurt_rate, c.payment_reminder, c.created_at, c.updated_at';

    if (dues) {
      query += ' HAVING COALESCE(SUM(s.remaining_balance), 0) > 0';
    }

    query += ' ORDER BY c.name ASC';

    const [result, advResult] = await Promise.all([
      queryWithRetry(query, params),
      queryWithRetry(`
        SELECT customer_uuid, transaction_type, COALESCE(SUM(amount), 0)::float AS total
        FROM advance_transactions
        WHERE party_type = 'customer' AND customer_uuid IS NOT NULL
        GROUP BY customer_uuid, transaction_type
      `).catch(() => ({ rows: [] as any[] })),
    ]);

    const advInMap = new Map<string, number>();
    const advUsedMap = new Map<string, number>();
    for (const a of advResult.rows) {
      if (a.transaction_type === 'ADVANCE_IN') advInMap.set(a.customer_uuid, Number(a.total || 0));
      if (a.transaction_type === 'ADVANCE_USED') advUsedMap.set(a.customer_uuid, Number(a.total || 0));
    }

    const rows = result.rows.map((r: any) => {
      const advIn = advInMap.get(r.id) || 0;
      const advUsed = advUsedMap.get(r.id) || 0;
      return {
        id: r.local_id || r.id,
        name: r.name,
        phone: r.phone || null,
        address: r.address || null,
        customerType: r.customer_type,
        status: r.status || 'active',
        createdAt: r.created_at ? new Date(r.created_at).toISOString() : '',
        updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : '',
        currentDue: Number(r.remaining_balance || 0),
        previousDue: 0,
        totalAmount: Number(r.total_amount || 0),
        paidAmount: Number(r.paid_amount || 0),
        remainingBalance: Number(r.remaining_balance || 0),
        totalDue: Number(r.remaining_balance || 0),
        lastSaleDate: r.last_sale_date ? new Date(r.last_sale_date).toISOString() : null,
        customMilkRate: r.custom_milk_rate != null ? Number(r.custom_milk_rate) : null,
        customYogurtRate: r.custom_yogurt_rate != null ? Number(r.custom_yogurt_rate) : null,
        paymentReminder: Boolean(r.payment_reminder),
        advanceReceived: advIn,
        advanceUsed: advUsed,
        advanceBalance: Math.max(0, Math.round((advIn - advUsed) * 100) / 100),
      };
    });

    return res.status(200).json({
      status: 'success',
      message: 'Customers fetched from Neon',
      data: rows,
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/customers/summary
router.get('/summary', requireCloudScreen('Customers'), async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const scope = req.query.scope as string;

    const [activeCustomersRes, activeSalesDuesRes, totalSalesCountRes] = await Promise.all([
      queryWithRetry("SELECT COUNT(*)::int AS count FROM customers WHERE LOWER(status) = 'active' AND customer_type IN ('daily_ledger', 'monthly_ledger')"),
      queryWithRetry(`
        SELECT 
          COALESCE(SUM(remaining_balance), 0)::float AS total_outstanding,
          COUNT(DISTINCT customer_uuid)::int AS customers_with_dues
        FROM sales
        WHERE remaining_balance > 0 AND customer_uuid IS NOT NULL
      `),
      queryWithRetry("SELECT COUNT(*)::int AS count FROM customers WHERE customer_type IN ('daily_ledger', 'monthly_ledger')"),
    ]);

    const activeCustomers = activeCustomersRes.rows[0]?.count || 0;
    const totalRows = totalSalesCountRes.rows[0]?.count || 0;
    const dues = activeSalesDuesRes.rows[0] || {};
    const totalOutstanding = dues.total_outstanding || 0;
    const withDues = dues.customers_with_dues || 0;

    const payload = {
      totalRows,
      totalCustomers: activeCustomers,
      totalOutstanding,
      withDues,
      withoutDues: Math.max(0, activeCustomers - withDues),
      khataAccounts: activeCustomers,
      collectedToday: 0,
      pendingCount: withDues,
      paidCount: Math.max(0, activeCustomers - withDues),
    };

    return res.status(200).json({
      status: 'success',
      message: scope === 'ledger' ? 'Ledger summary fetched' : 'Customer summary fetched',
      data: payload,
      ...payload,
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/customers/collected-breakdown (must be mounted before /:id)
router.get('/collected-breakdown', requireCloudScreen('Customers'), async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const fromDate = req.query.fromDate as string;
    const toDate = req.query.toDate as string;

    let query = `
      SELECT 
        c.id, c.local_id, c.name, c.phone, c.address, c.customer_type,
        COALESCE(SUM(p.amount), 0)::float AS total_paid,
        MAX(p.created_at) AS last_payment_date,
        COUNT(p.id)::int AS payment_count
      FROM customers c
      JOIN sales s ON c.id = s.customer_uuid
      JOIN payments p ON s.id = p.sale_uuid
      WHERE p.amount > 0
    `;
    const params: any[] = [];
    let pIdx = 1;
    if (fromDate) {
      query += ` AND p.created_at >= $${pIdx++}::timestamp`;
      params.push(fromDate.includes('T') ? fromDate : `${fromDate} 00:00:00`);
    }
    if (toDate) {
      query += ` AND p.created_at <= $${pIdx++}::timestamp`;
      params.push(toDate.includes('T') ? toDate : `${toDate} 23:59:59`);
    }

    query += `
      GROUP BY c.id, c.local_id, c.name, c.phone, c.address, c.customer_type
      ORDER BY total_paid DESC
    `;

    const result = await queryWithRetry(query, params);
    const rows = result.rows.map((r: any) => ({
      customerId: r.local_id || r.id,
      customerName: r.name,
      phone: r.phone || null,
      address: r.address || null,
      customerType: r.customer_type,
      totalPaid: Number(r.total_paid || 0),
      lastPaymentDate: r.last_payment_date ? new Date(r.last_payment_date).toISOString() : null,
      paymentCount: Number(r.payment_count || 0),
    }));

    return ApiResponse.success(res, 'Collected breakdown fetched', rows, 200);
  } catch (err) {
    next(err);
  }
});

// POST /api/customers - Create new customer in Neon
router.post('/', requireCloudScreen('Customers'), async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const { name, phone, address, customerType, customMilkRate, customYogurtRate } = req.body;
    if (!name || !name.trim()) {
      return ApiResponse.error(res, 'Customer name is required', 400);
    }
    const type = customerType === 'monthly_ledger' ? 'monthly_ledger' : 'daily_ledger';
    const cloudUuid = crypto.randomUUID();
    const milkRateVal = customMilkRate != null && Number(customMilkRate) > 0 ? Number(customMilkRate) : null;
    const yogurtRateVal = customYogurtRate != null && Number(customYogurtRate) > 0 ? Number(customYogurtRate) : null;

    const maxIdRes = await queryWithRetry('SELECT COALESCE(MAX(local_id), 0) + 1 AS next_id FROM customers');
    const nextLocalId = maxIdRes.rows[0]?.next_id || 1;

    const insertRes = await queryWithRetry(`
      INSERT INTO customers (id, local_id, device_id, name, phone, address, customer_type, status, custom_milk_rate, custom_yogurt_rate, created_at, updated_at)
      VALUES ($1, $2, 'web-portal', $3, $4, $5, $6, 'active', $7, $8, NOW(), NOW())
      RETURNING *
    `, [cloudUuid, nextLocalId, name.trim(), phone || null, address || null, type, milkRateVal, yogurtRateVal]);

    const c = insertRes.rows[0];
    const created = {
      id: c.local_id || c.id,
      name: c.name,
      phone: c.phone || null,
      address: c.address || null,
      customerType: c.customer_type,
      status: c.status || 'active',
      createdAt: c.created_at ? new Date(c.created_at).toISOString() : '',
      updatedAt: c.updated_at ? new Date(c.updated_at).toISOString() : '',
      currentDue: 0,
      previousDue: 0,
      totalAmount: 0,
      paidAmount: 0,
      remainingBalance: 0,
      totalDue: 0,
      lastSaleDate: null,
      customMilkRate: c.custom_milk_rate != null ? Number(c.custom_milk_rate) : null,
      customYogurtRate: c.custom_yogurt_rate != null ? Number(c.custom_yogurt_rate) : null,
      paymentReminder: Boolean(c.payment_reminder),
      advanceBalance: 0,
    };
    return ApiResponse.success(res, 'Customer created successfully', created, 201);
  } catch (err) {
    next(err);
  }
});

// PUT /api/customers/:id - Update customer in Neon
router.put('/:id', requireCloudScreen('Customers'), async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const id = req.params.id;
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
    const whereField = isUuid ? 'id' : 'local_id::text';

    const { name, phone, address, customerType, customMilkRate, customYogurtRate } = req.body;
    const existing = await queryWithRetry(`SELECT * FROM customers WHERE ${whereField} = $1`, [id]);
    if (existing.rows.length === 0) {
      return ApiResponse.error(res, 'Customer not found', 404);
    }

    const c = existing.rows[0];
    const milkRateVal = customMilkRate !== undefined
      ? (customMilkRate != null && Number(customMilkRate) > 0 ? Number(customMilkRate) : null)
      : c.custom_milk_rate;
    const yogurtRateVal = customYogurtRate !== undefined
      ? (customYogurtRate != null && Number(customYogurtRate) > 0 ? Number(customYogurtRate) : null)
      : c.custom_yogurt_rate;

    const updateRes = await queryWithRetry(`
      UPDATE customers
      SET name = $1, phone = $2, address = $3, customer_type = $4, custom_milk_rate = $5, custom_yogurt_rate = $6, updated_at = NOW()
      WHERE id = $7
      RETURNING *
    `, [
      name !== undefined ? name.trim() : c.name,
      phone !== undefined ? (phone || null) : c.phone,
      address !== undefined ? (address || null) : c.address,
      customerType !== undefined ? customerType : c.customer_type,
      milkRateVal,
      yogurtRateVal,
      c.id
    ]);

    const updated = updateRes.rows[0];
    return ApiResponse.success(res, 'Customer updated successfully', {
      id: updated.local_id || updated.id,
      name: updated.name,
      phone: updated.phone || null,
      address: updated.address || null,
      customerType: updated.customer_type,
      status: updated.status || 'active',
      customMilkRate: updated.custom_milk_rate != null ? Number(updated.custom_milk_rate) : null,
      customYogurtRate: updated.custom_yogurt_rate != null ? Number(updated.custom_yogurt_rate) : null,
      paymentReminder: Boolean(updated.payment_reminder),
      createdAt: updated.created_at ? new Date(updated.created_at).toISOString() : '',
      updatedAt: updated.updated_at ? new Date(updated.updated_at).toISOString() : '',
    }, 200);
  } catch (err) {
    next(err);
  }
});

// DELETE /api/customers/:id - Deactivate customer in Neon
router.delete('/:id', requireCloudScreen('Customers'), async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const id = req.params.id;
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
    const whereField = isUuid ? 'id' : 'local_id::text';

    await queryWithRetry(`UPDATE customers SET status = 'inactive', updated_at = NOW() WHERE ${whereField} = $1`, [id]);
    return ApiResponse.success(res, 'Customer deactivated', null, 200);
  } catch (err) {
    next(err);
  }
});

// PATCH /api/customers/:id/status - Toggle status in Neon
router.patch('/:id/status', requireCloudScreen('Customers'), async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const id = req.params.id;
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
    const whereField = isUuid ? 'id' : 'local_id::text';
    const status = (req.body?.status || 'active').toLowerCase();

    await queryWithRetry(`UPDATE customers SET status = $1, updated_at = NOW() WHERE ${whereField} = $2`, [status, id]);
    return ApiResponse.success(res, 'Customer status updated', { status }, 200);
  } catch (err) {
    next(err);
  }
});

// PATCH /api/customers/:id/payment-reminder - Toggle yellow warning in Neon
router.patch('/:id/payment-reminder', requireCloudScreen('Customers'), async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const id = req.params.id;
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
    const whereField = isUuid ? 'id' : 'local_id::text';
    const paymentReminder = Boolean(req.body?.paymentReminder);

    await queryWithRetry(`UPDATE customers SET payment_reminder = $1, updated_at = NOW() WHERE ${whereField} = $2`, [paymentReminder, id]);
    return ApiResponse.success(res, paymentReminder ? 'Payment reminder warning enabled.' : 'Payment reminder warning cleared.', { paymentReminder }, 200);
  } catch (err) {
    next(err);
  }
});

// POST /api/customers/:id/advance - Receive advance payment in Neon
router.post('/:id/advance', requireCloudScreen('Customers'), async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const id = req.params.id;
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
    const whereField = isUuid ? 'id' : 'local_id::text';

    const custRes = await queryWithRetry(`SELECT * FROM customers WHERE ${whereField} = $1`, [id]);
    if (custRes.rows.length === 0) return ApiResponse.error(res, 'Customer not found.', 404);
    const customer = custRes.rows[0];

    const amt = Math.round(Number(req.body?.amount || 0) * 100) / 100;
    const method = (req.body?.paymentMethod || 'cash').toLowerCase() === 'online' ? 'online' : 'cash';
    const notes = (req.body?.notes || '').trim() || 'Customer Advance Payment';
    if (!amt || amt <= 0) return ApiResponse.error(res, 'Advance amount must be greater than 0.', 400);

    const duesRes = await queryWithRetry(
      `SELECT COALESCE(SUM(remaining_balance), 0)::float AS total_due FROM sales WHERE customer_uuid = $1 AND remaining_balance > 0`,
      [customer.id]
    );
    const totalDue = Number(duesRes.rows[0]?.total_due || 0);
    if (totalDue > 0) {
      return ApiResponse.error(res, `Please clear previous dues of Rs. ${totalDue.toLocaleString()} first before adding an advance payment.`, 400);
    }

    const advId = crypto.randomUUID();
    const maxIdRes = await queryWithRetry('SELECT COALESCE(MAX(local_id), 0) + 1 AS next_id FROM advance_transactions');
    const nextLocalId = maxIdRes.rows[0]?.next_id || 1;
    const todayYMD = new Date().toISOString().slice(0, 10);

    const ins = await queryWithRetry(`
      INSERT INTO advance_transactions (id, local_id, device_id, party_type, customer_uuid, transaction_type, amount, method, date, notes, created_at)
      VALUES ($1, $2, 'web-portal', 'customer', $3, 'ADVANCE_IN', $4, $5, $6, $7, NOW())
      RETURNING *
    `, [advId, nextLocalId, customer.id, amt, method, todayYMD, notes]);

    return ApiResponse.success(res, `Advance of Rs. ${amt.toLocaleString()} recorded for ${customer.name}.`, ins.rows[0], 201);
  } catch (err) {
    next(err);
  }
});

// POST /api/customers/:id/settle-all - Settle customer ledger dues in Neon
router.post('/:id/settle-all', requireCloudScreen('Customers'), async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const id = req.params.id;
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
    const whereField = isUuid ? 'id' : 'local_id::text';

    const custRes = await queryWithRetry(`SELECT * FROM customers WHERE ${whereField} = $1`, [id]);
    if (custRes.rows.length === 0) {
      return ApiResponse.error(res, 'Customer not found', 404);
    }
    const customer = custRes.rows[0];
    const paymentMethod = req.body?.paymentMethod || 'cash';
    let amountToSettle = req.body?.amount !== undefined ? Number(req.body.amount) : null;
    const discount = Number(req.body?.discount || 0);

    // Fetch all pending/partial sales for this customer
    const salesRes = await queryWithRetry(`
      SELECT * FROM sales
      WHERE customer_uuid = $1 AND remaining_balance > 0
      ORDER BY created_at ASC
    `, [customer.id]);

    if (salesRes.rows.length === 0) {
      return ApiResponse.success(res, 'No pending dues found for this customer.', { settledCount: 0, totalSettled: 0 }, 200);
    }

    const totalOutstanding = salesRes.rows.reduce((sum: number, s: any) => sum + Number(s.remaining_balance || 0), 0);
    let remainingToCollect = amountToSettle !== null ? amountToSettle : totalOutstanding;
    let settledCount = 0;
    let totalSettled = 0;

    for (const sale of salesRes.rows) {
      if (remainingToCollect <= 0) break;
      const saleDue = Number(sale.remaining_balance || 0);
      const toPay = Math.min(saleDue, remainingToCollect);
      const newPaid = Number(sale.paid_amount || 0) + toPay;
      const newRemaining = Math.max(0, saleDue - toPay);
      const newStatus = newRemaining === 0 ? 'completed' : 'partial';

      // Update sale
      await queryWithRetry(`
        UPDATE sales
        SET paid_amount = $1, remaining_balance = $2, status = $3, updated_at = NOW()
        WHERE id = $4
      `, [newPaid, newRemaining, newStatus, sale.id]);

      // Record payment
      const pId = crypto.randomUUID();
      const pMaxIdRes = await queryWithRetry('SELECT COALESCE(MAX(local_id), 0) + 1 AS next_id FROM payments');
      const pLocalId = pMaxIdRes.rows[0]?.next_id || 1;

      await queryWithRetry(`
        INSERT INTO payments (id, local_id, device_id, sale_uuid, method, amount, status, created_at, updated_at)
        VALUES ($1, $2, 'web-portal', $3, $4, $5, 'completed', NOW(), NOW())
      `, [pId, pLocalId, sale.id, paymentMethod, toPay]);

      remainingToCollect -= toPay;
      totalSettled += toPay;
      settledCount++;
    }

    return ApiResponse.success(res, 'Dues settled successfully', {
      settledCount,
      totalSettled,
      totalDiscount: discount,
      remainingOutstanding: Math.max(0, totalOutstanding - totalSettled - discount),
    }, 200);
  } catch (err) {
    next(err);
  }
});

// GET /api/customers/:id/dues
router.get('/:id/dues', requireCloudScreen('Customers'), async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const id = req.params.id;
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
    const whereField = isUuid ? 'id' : 'local_id::text';

    const custRes = await queryWithRetry(`SELECT * FROM customers WHERE ${whereField} = $1`, [id]);
    if (custRes.rows.length === 0) {
      return ApiResponse.error(res, 'Customer not found', 404);
    }
    const customer = custRes.rows[0];

    const [duesRes, advRes] = await Promise.all([
      queryWithRetry(`
        SELECT id, local_id, sale_type, total_amount, paid_amount, discount_amount, remaining_balance, status, created_at
        FROM sales
        WHERE customer_uuid = $1 AND remaining_balance > 0 AND status IN ('pending', 'partial', 'unpaid')
        ORDER BY created_at ASC
      `, [customer.id]),
      queryWithRetry(`
        SELECT COALESCE(SUM(
          CASE WHEN transaction_type = 'ADVANCE_IN' THEN amount
               WHEN transaction_type IN ('ADVANCE_OUT', 'ADVANCE_USED') THEN -amount
               ELSE 0 END
        ), 0) AS advance_balance
        FROM advance_transactions
        WHERE party_type = 'customer' AND customer_uuid = $1
      `, [customer.id]).catch(() => ({ rows: [{ advance_balance: 0 }] })),
    ]);

    const pendingSales = duesRes.rows.map((s: any) => ({
      id: s.local_id ?? s.id,
      saleType: s.sale_type,
      totalAmount: Number(s.total_amount || 0),
      paidAmount: Number(s.paid_amount || 0),
      discountAmount: Number(s.discount_amount || 0),
      remainingBalance: Number(s.remaining_balance || 0),
      status: s.status,
      createdAt: s.created_at,
    }));

    const totalDue = pendingSales.reduce((sum: number, s: any) => sum + s.remainingBalance, 0);
    const advanceBalance = Math.max(0, Number(advRes.rows[0]?.advance_balance || 0));

    return ApiResponse.success(res, 'Customer dues fetched successfully', {
      customerId: customer.local_id ?? customer.id,
      name: customer.name,
      totalDue,
      advanceBalance,
      pendingSalesCount: pendingSales.length,
      pendingSales,
    }, 200);
  } catch (err) {
    next(err);
  }
});

// GET /api/customers/:id
router.get('/:id', requireCloudScreen('Customers'), async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const id = req.params.id;
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
    const whereField = isUuid ? 'id' : 'local_id::text';

    const custRes = await queryWithRetry(`SELECT * FROM customers WHERE ${whereField} = $1`, [id]);
    if (custRes.rows.length === 0) {
      return ApiResponse.error(res, 'Customer not found', 404);
    }
    const customer = custRes.rows[0];

    // Fetch ledger sales and payments for customer
    const [salesRes, paymentsRes, balRes, advRes] = await Promise.all([
      queryWithRetry('SELECT * FROM sales WHERE customer_uuid = $1 ORDER BY created_at DESC LIMIT 50', [customer.id]),
      queryWithRetry(`
        SELECT p.* FROM payments p
        JOIN sales s ON p.sale_uuid = s.id
        WHERE s.customer_uuid = $1
        ORDER BY p.created_at DESC LIMIT 50
      `, [customer.id]),
      queryWithRetry(`SELECT COALESCE(SUM(remaining_balance), 0)::float AS bal FROM sales WHERE customer_uuid = $1 AND remaining_balance > 0`, [customer.id]),
      queryWithRetry(`SELECT * FROM advance_transactions WHERE party_type = 'customer' AND customer_uuid = $1 ORDER BY created_at DESC`, [customer.id]).catch(() => ({ rows: [] as any[] })),
    ]);

    const advTx = advRes.rows.map((t: any) => ({
      id: t.local_id || t.id,
      transactionType: t.transaction_type,
      amount: Number(t.amount || 0),
      method: t.method,
      date: t.date,
      notes: t.notes,
      saleId: t.sale_uuid,
    }));
    const advIn = advTx.filter((t: any) => t.transactionType === 'ADVANCE_IN').reduce((s: number, t: any) => s + t.amount, 0);
    const advUsed = advTx.filter((t: any) => t.transactionType === 'ADVANCE_USED').reduce((s: number, t: any) => s + t.amount, 0);

    customer.id = customer.local_id || customer.id;
    customer.customerType = customer.customer_type;
    customer.customMilkRate = customer.custom_milk_rate != null ? Number(customer.custom_milk_rate) : null;
    customer.customYogurtRate = customer.custom_yogurt_rate != null ? Number(customer.custom_yogurt_rate) : null;
    customer.paymentReminder = Boolean(customer.payment_reminder);
    customer.balance = Number(balRes.rows[0]?.bal || 0);
    customer.advanceReceived = advIn;
    customer.advanceUsed = advUsed;
    customer.advanceBalance = Math.max(0, Math.round((advIn - advUsed) * 100) / 100);
    customer.advanceTransactions = advTx;
    customer.recentSales = salesRes.rows;
    customer.recentPayments = paymentsRes.rows;

    return ApiResponse.success(res, 'Customer fetched', customer, 200);
  } catch (err) {
    next(err);
  }
});

export default router;
