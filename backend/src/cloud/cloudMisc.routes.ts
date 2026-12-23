import { Router, Response, NextFunction } from 'express';
import { queryWithRetry } from '../config/neonDb';
import { ApiResponse } from '../utils/apiResponse';
import { authenticateCloudJWT, CloudAuthRequest, requireCloudScreen, requireCloudSuperAdmin, requireCloudAdminOrSuperAdmin } from './cloudAuth.middleware';
import { hashPassword, comparePassword } from '../utils/auth';
import crypto from 'crypto';

const router = Router();
router.use(authenticateCloudJWT);

// GET /api/expense-customers
router.get('/expense-customers', requireCloudScreen('Expenses'), async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const result = await queryWithRetry(
      `SELECT id, local_id, name, phone, category, description, status, created_at AS "createdAt", updated_at AS "updatedAt"
       FROM expense_customers
       ORDER BY name ASC`
    );
    const rows = result.rows.map((r: any) => ({
      id: r.local_id ?? r.id,
      name: r.name,
      phone: r.phone || null,
      category: r.category || 'Personal',
      description: r.description || null,
      status: r.status || 'active',
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    }));
    return ApiResponse.success(res, 'Expense customers fetched', rows, 200);
  } catch (err) {
    next(err);
  }
});

// POST /api/expense-customers
router.post('/expense-customers', requireCloudScreen('Expenses'), async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const { name, phone, category, description } = req.body || {};
    if (!name || !String(name).trim()) {
      return ApiResponse.error(res, 'Name is required.', 400);
    }
    const maxRes = await queryWithRetry('SELECT COALESCE(MAX(local_id), 0) + 1 AS next_id FROM expense_customers');
    const inserted = await queryWithRetry(`
      INSERT INTO expense_customers (id, local_id, device_id, name, phone, category, description, status, created_at, updated_at)
      VALUES ($1, $2, 'web-portal', $3, $4, $5, $6, 'active', NOW(), NOW())
      RETURNING *
    `, [crypto.randomUUID(), maxRes.rows[0]?.next_id || 1, String(name).trim(), phone || null, category || 'Personal', description || null]);
    const r = inserted.rows[0];
    return ApiResponse.success(res, 'Expense customer created', {
      id: r.local_id ?? r.id,
      name: r.name,
      phone: r.phone,
      category: r.category,
      description: r.description,
      status: r.status,
      createdAt: r.created_at,
    }, 201);
  } catch (err) {
    next(err);
  }
});

// PUT /api/expense-customers/:id
router.put('/expense-customers/:id', requireCloudScreen('Expenses'), async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const id = req.params.id;
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
    const whereCol = isUuid ? 'id' : 'local_id::text';
    const existingRes = await queryWithRetry(`SELECT * FROM expense_customers WHERE ${whereCol} = $1 LIMIT 1`, [id]);
    if (existingRes.rows.length === 0) {
      return ApiResponse.error(res, 'Expense customer not found', 404);
    }
    const existing = existingRes.rows[0];
    const { name, phone, category, description, status } = req.body || {};
    const updatedRes = await queryWithRetry(`
      UPDATE expense_customers
      SET name = $1, phone = $2, category = $3, description = $4, status = $5, updated_at = NOW()
      WHERE id = $6
      RETURNING *
    `, [
      name !== undefined ? String(name).trim() : existing.name,
      phone !== undefined ? (phone || null) : existing.phone,
      category !== undefined ? category : existing.category,
      description !== undefined ? (description || null) : existing.description,
      status !== undefined ? status : existing.status,
      existing.id,
    ]);
    const r = updatedRes.rows[0];
    return ApiResponse.success(res, 'Expense customer updated', {
      id: r.local_id ?? r.id,
      name: r.name,
      phone: r.phone,
      category: r.category,
      description: r.description,
      status: r.status,
      updatedAt: r.updated_at,
    }, 200);
  } catch (err) {
    next(err);
  }
});

// DELETE /api/expense-customers/:id
router.delete('/expense-customers/:id', requireCloudScreen('Expenses'), async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const id = req.params.id;
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
    const whereCol = isUuid ? 'id' : 'local_id::text';
    await queryWithRetry(`DELETE FROM expense_customers WHERE ${whereCol} = $1`, [id]);
    return ApiResponse.success(res, 'Expense customer deleted', { id }, 200);
  } catch (err) {
    next(err);
  }
});

// GET /api/shifts/:id/ledger
router.get('/shifts/:id/ledger', requireCloudScreen('Shifts'), async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const id = req.params.id;
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
    const whereField = isUuid ? 'id' : 'local_id::text';

    const shiftRes = await queryWithRetry(`SELECT * FROM shifts WHERE ${whereField} = $1 LIMIT 1`, [id]);
    if (shiftRes.rows.length === 0) {
      return ApiResponse.error(res, 'Shift not found', 404);
    }
    const s = shiftRes.rows[0];
    const startTime = s.opened_at;
    const endTime = s.closed_at || new Date().toISOString();

    const [supPayRes, expPayRes, salesPayRes, advRes] = await Promise.all([
      queryWithRetry(
        `SELECT sp.id, sp.local_id, sp.amount, sp.method, sp.notes, sp.created_at, sup.name AS party_name
         FROM supplier_payments sp
         LEFT JOIN suppliers sup ON sp.supplier_uuid = sup.id
         WHERE sp.shift_uuid = $1 OR (sp.shift_uuid IS NULL AND sp.created_at >= $2 AND sp.created_at <= $3)`,
        [s.id, startTime, endTime]
      ).catch(() => ({ rows: [] })),
      queryWithRetry(
        `SELECT ep.id, ep.local_id, ep.amount, ep.date, ep.created_at, e.description AS party_name, e.category
         FROM expense_payments ep
         LEFT JOIN expenses e ON ep.expense_uuid = e.id
         WHERE ep.shift_uuid = $1 OR (ep.shift_uuid IS NULL AND ep.created_at >= $2 AND ep.created_at <= $3)`,
        [s.id, startTime, endTime]
      ).catch(() => ({ rows: [] })),
      queryWithRetry(
        `SELECT p.id, p.local_id, p.amount, p.method, p.created_at, s.customer_name
         FROM payments p
         LEFT JOIN sales s ON p.sale_uuid = s.id
         WHERE LOWER(p.method) = 'cash' AND p.created_at >= $1 AND p.created_at <= $2`,
        [startTime, endTime]
      ).catch(() => ({ rows: [] })),
      queryWithRetry(
        `SELECT id, local_id, party_type, transaction_type, amount, method, notes, created_at
         FROM advance_transactions
         WHERE shift_uuid = $1 OR (shift_uuid IS NULL AND created_at >= $2 AND created_at <= $3)`,
        [s.id, startTime, endTime]
      ).catch(() => ({ rows: [] })),
    ]);

    const items: any[] = [];
    let cashIn = 0;
    let cashOut = 0;

    for (const p of salesPayRes.rows) {
      const amt = Number(p.amount || 0);
      cashIn += amt;
      items.push({
        id: `sale-${p.local_id ?? p.id}`,
        type: 'CASH_IN',
        category: 'Sale Payment',
        description: p.customer_name || 'Walk-in Customer',
        amount: amt,
        method: p.method || 'cash',
        createdAt: p.created_at,
      });
    }
    for (const sp of supPayRes.rows) {
      const amt = Number(sp.amount || 0);
      if (String(sp.method || 'cash').toLowerCase() === 'cash') {
        cashOut += amt;
      }
      items.push({
        id: `sup-${sp.local_id ?? sp.id}`,
        type: 'CASH_OUT',
        category: 'Supplier Payment',
        description: sp.party_name || sp.notes || 'Supplier Payment',
        amount: amt,
        method: sp.method || 'cash',
        createdAt: sp.created_at,
      });
    }
    for (const ep of expPayRes.rows) {
      const amt = Number(ep.amount || 0);
      cashOut += amt;
      items.push({
        id: `exp-${ep.local_id ?? ep.id}`,
        type: 'CASH_OUT',
        category: ep.category || 'Expense',
        description: ep.party_name || 'Expense Payment',
        amount: amt,
        method: 'cash',
        createdAt: ep.created_at,
      });
    }
    for (const a of advRes.rows) {
      const amt = Number(a.amount || 0);
      const isIn = a.transaction_type === 'ADVANCE_IN';
      if (String(a.method || 'cash').toLowerCase() === 'cash') {
        if (isIn) cashIn += amt;
        else if (a.transaction_type === 'ADVANCE_OUT') cashOut += amt;
      }
      items.push({
        id: `adv-${a.local_id ?? a.id}`,
        type: isIn ? 'CASH_IN' : 'CASH_OUT',
        category: isIn ? 'Customer Advance' : 'Supplier Advance',
        description: a.notes || a.transaction_type,
        amount: amt,
        method: a.method || 'cash',
        createdAt: a.created_at,
      });
    }

    items.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    return ApiResponse.success(res, 'Shift ledger fetched', {
      shift: {
        id: String(s.local_id || s.id),
        date: s.shift_date,
        openedAt: s.opened_at,
        closedAt: s.closed_at,
        openingCash: Number(s.opening_cash || 0),
        status: s.status,
      },
      items,
      totals: {
        cashIn,
        cashOut,
        netCash: Number(s.opening_cash || 0) + cashIn - cashOut,
      },
    }, 200);
  } catch (err) {
    next(err);
  }
});

// POST /api/shifts - Open a new shift
router.post('/shifts', requireCloudScreen('Shifts'), async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const openingCash = Number(req.body?.openingCash ?? 0);
    const openingNotes = req.body?.openingNotes || req.body?.notes || '';
    const shiftDate = req.body?.shiftDate || new Date().toISOString().slice(0, 10);

    const openRes = await queryWithRetry(`SELECT * FROM shifts WHERE LOWER(status) = 'open' ORDER BY opened_at DESC LIMIT 1`);
    if (openRes.rows.length > 0) {
      return ApiResponse.error(res, 'A shift is already open. Please close it before opening a new one.', 409);
    }

    const maxRes = await queryWithRetry('SELECT COALESCE(MAX(local_id), 0) + 1 AS next_id FROM shifts');
    const inserted = await queryWithRetry(`
      INSERT INTO shifts (id, local_id, device_id, shift_date, opened_by_uuid, opened_at, opening_cash, opening_notes, status, created_at, updated_at)
      VALUES ($1, $2, 'web-portal', $3, $4, NOW(), $5, $6, 'Open', NOW(), NOW())
      RETURNING *
    `, [crypto.randomUUID(), maxRes.rows[0]?.next_id || 1, shiftDate, req.user?.userId || null, openingCash, openingNotes]);
    const s = inserted.rows[0];
    return ApiResponse.success(res, 'Shift opened successfully', {
      id: String(s.local_id || s.id),
      shiftDate: s.shift_date,
      openedAt: s.opened_at,
      openingCash: Number(s.opening_cash || 0),
      openingNotes: s.opening_notes,
      status: s.status,
    }, 201);
  } catch (err) {
    next(err);
  }
});

// POST /api/shifts/close - Close active shift
router.post('/shifts/close', requireCloudScreen('Shifts'), async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const countedCash = Number(req.body?.countedCash ?? 0);
    const expectedCash = req.body?.expectedCash !== undefined ? Number(req.body.expectedCash) : undefined;
    const closingNotes = req.body?.closingNotes || req.body?.notes || '';

    const openRes = await queryWithRetry(`SELECT * FROM shifts WHERE LOWER(status) = 'open' ORDER BY opened_at DESC LIMIT 1`);
    if (openRes.rows.length === 0) {
      return ApiResponse.error(res, 'No open shift found.', 404);
    }
    const s = openRes.rows[0];
    const exp = expectedCash !== undefined ? expectedCash : Number(s.opening_cash || 0);
    const diff = Math.round((countedCash - exp) * 100) / 100;
    const diffStatus = diff === 0 ? 'Balanced' : diff > 0 ? 'Over' : 'Short';

    const updatedRes = await queryWithRetry(`
      UPDATE shifts
      SET closed_by_uuid = $1, closed_at = NOW(), expected_cash = $2, counted_cash = $3,
          difference = $4, difference_status = $5, closing_notes = $6, status = 'Closed', updated_at = NOW()
      WHERE id = $7
      RETURNING *
    `, [req.user?.userId || null, exp, countedCash, diff, diffStatus, closingNotes, s.id]);
    const u = updatedRes.rows[0];
    return ApiResponse.success(res, 'Shift closed successfully', {
      id: String(u.local_id || u.id),
      shiftDate: u.shift_date,
      openedAt: u.opened_at,
      closedAt: u.closed_at,
      openingCash: Number(u.opening_cash || 0),
      expectedCash: Number(u.expected_cash || 0),
      countedCash: Number(u.counted_cash || 0),
      difference: Number(u.difference || 0),
      differenceStatus: u.difference_status,
      closingNotes: u.closing_notes,
      status: u.status,
    }, 200);
  } catch (err) {
    next(err);
  }
});

// GET /api/shifts
router.get('/shifts', requireCloudScreen('Shifts'), async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const result = await queryWithRetry(`
      SELECT 
        s.*,
        u_open.name AS opened_by_name,
        u_close.name AS closed_by_name
      FROM shifts s
      LEFT JOIN users u_open ON s.opened_by_uuid = u_open.id
      LEFT JOIN users u_close ON s.closed_by_uuid = u_close.id
      ORDER BY s.opened_at DESC
      LIMIT 50
    `);

    const rows = result.rows.map((s: any) => ({
      id: String(s.local_id || s.id),
      date: s.shift_date,
      openedBy: s.opened_by_name || 'System',
      openedAt: s.opened_at ? new Date(s.opened_at).toISOString() : '',
      openingCash: Number(s.opening_cash || 0),
      openingNotes: s.opening_notes || '',
      closedBy: s.closed_by_name || null,
      closedAt: s.closed_at ? new Date(s.closed_at).toISOString() : null,
      expectedCash: Number(s.expected_cash || 0),
      countedCash: s.counted_cash !== null ? Number(s.counted_cash) : undefined,
      difference: s.difference !== null ? Number(s.difference) : undefined,
      differenceStatus: s.difference_status || undefined,
      closingNotes: s.closing_notes || '',
      status: s.status || 'Open',
      billsCount: 0,
      grossSales: 0,
      cashSales: 0,
      onlineSales: 0,
      khataSales: 0,
    }));

    return ApiResponse.success(res, 'Shifts fetched', rows, 200);
  } catch (err) {
    next(err);
  }
});

// GET /api/rates/standard-prices
router.get('/rates/standard-prices', requireCloudScreen('Daily Rates'), async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const rateRes = await queryWithRetry('SELECT * FROM daily_rates ORDER BY date DESC LIMIT 1');
    const r = rateRes.rows[0] || {};
    const milkRate = Number(r.milk_rate || 0);
    const yogurtRate = Number(r.yogurt_rate || 0);
    const lassiRate = Number(r.lassi_rate || 0);
    const butterRate = Number(r.butter_rate || 0);
    const gheeRate = Number(r.ghee_rate || 0);

    const milkWeights = [0.5, 0.75, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5, 6];
    const milk = milkWeights.map((weight) => ({
      weight,
      label: `${weight} kg`,
      price: Math.round(weight * milkRate),
    }));

    const milkAmounts = [50, 100, 150, 200, 300, 400];
    const milkByAmount = milkAmounts.map((amount) => ({
      amount,
      label: `Rs. ${amount}`,
      weight: milkRate > 0 ? parseFloat((amount / milkRate).toFixed(2)) : 0,
    }));

    const yogurtWeights = [0.25, 0.5, 0.75, 1.0, 1.25, 1.5, 1.75, 2.0, 2.5, 3.0, 3.5, 4.0];
    const yogurtByWeight = yogurtWeights.map((weight) => ({
      weight,
      label: `${weight} kg`,
      price: Math.round(weight * yogurtRate),
    }));

    const yogurtAmounts = [50, 100, 150, 200, 300, 400];
    const yogurtByAmount = yogurtAmounts.map((amount) => ({
      amount,
      label: `Rs. ${amount}`,
      weight: yogurtRate > 0 ? parseFloat((amount / yogurtRate).toFixed(2)) : 0,
    }));

    return ApiResponse.success(res, 'Standard prices fetched', {
      milkRatePerKg: milkRate,
      yogurtRatePerKg: yogurtRate,
      lassiRatePerKg: lassiRate,
      butterRatePerKg: butterRate,
      gheeRatePerKg: gheeRate,
      lastUpdated: r.date ? new Date(r.date).toISOString() : null,
      milk,
      milkByAmount,
      yogurtByWeight,
      yogurtByAmount,
    }, 200);
  } catch (err) {
    next(err);
  }
});

// GET /api/rates
router.get('/rates', requireCloudScreen('Daily Rates'), async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const result = await queryWithRetry('SELECT * FROM daily_rates ORDER BY date DESC LIMIT 50');
    const history = result.rows.map((row: any) => ({
      id: row.local_id || row.id,
      milkRate: Number(row.milk_rate || 0),
      yogurtRate: Number(row.yogurt_rate || 0),
      lassiRate: Number(row.lassi_rate || 0),
      butterRate: Number(row.butter_rate || 0),
      gheeRate: Number(row.ghee_rate || 0),
      updatedByRole: row.updated_by_role || 'Admin',
      date: row.date ? new Date(row.date).toISOString().split('T')[0] : '',
      createdAt: row.created_at ? new Date(row.created_at).toISOString() : '',
    }));

    const latest = history[0] || {};
    return ApiResponse.success(res, 'Daily rates fetched', {
      history,
      currentMilkRate: latest.milkRate || 0,
      currentYogurtRate: latest.yogurtRate || 0,
      currentLassiRate: latest.lassiRate || 0,
      currentButterRate: latest.butterRate || 0,
      currentGheeRate: latest.gheeRate || 0,
      lastUpdated: latest.createdAt || null,
    }, 200);
  } catch (err) {
    next(err);
  }
});

// POST /api/rates - Record daily rates in Neon
router.post('/rates', requireCloudScreen('Daily Rates'), async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const { milkRate, yogurtRate, lassiRate, butterRate, gheeRate, date } = req.body;
    if (milkRate === undefined || yogurtRate === undefined) {
      return ApiResponse.error(res, 'milkRate and yogurtRate are required', 400);
    }

    const cloudUuid = crypto.randomUUID();
    const maxIdRes = await queryWithRetry('SELECT COALESCE(MAX(local_id), 0) + 1 AS next_id FROM daily_rates');
    const nextLocalId = maxIdRes.rows[0]?.next_id || 1;

    const rateDate = date ? new Date(date) : new Date();
    const updatedByRole = req.user?.role || 'Admin';

    const insertRes = await queryWithRetry(`
      INSERT INTO daily_rates (
        id, local_id, device_id, milk_rate, yogurt_rate, lassi_rate,
        butter_rate, ghee_rate, updated_by_role, date, created_at, updated_at
      ) VALUES ($1, $2, 'web-portal', $3, $4, $5, $6, $7, $8, $9, NOW(), NOW())
      RETURNING *
    `, [
      cloudUuid, nextLocalId,
      Number(milkRate), Number(yogurtRate), Number(lassiRate || 0),
      Number(butterRate || 0), Number(gheeRate || 0),
      updatedByRole, rateDate
    ]);

    const row = insertRes.rows[0];
    return ApiResponse.success(res, 'Daily rates saved successfully', {
      id: row.local_id || row.id,
      milkRate: Number(row.milk_rate),
      yogurtRate: Number(row.yogurt_rate),
      lassiRate: Number(row.lassi_rate),
      butterRate: Number(row.butter_rate),
      gheeRate: Number(row.ghee_rate),
      updatedByRole: row.updated_by_role,
      date: row.date ? new Date(row.date).toISOString().split('T')[0] : '',
      createdAt: row.created_at ? new Date(row.created_at).toISOString() : '',
    }, 201);
  } catch (err) {
    next(err);
  }
});

// POST /api/activity-logs
router.post('/activity-logs', async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const { action, module: mod, description, entityId, status, ip } = req.body || {};
    if (!action || !mod) {
      return ApiResponse.error(res, 'action and module are required.', 400);
    }
    const maxRes = await queryWithRetry('SELECT COALESCE(MAX(local_id), 0) + 1 AS next_id FROM activity_logs');
    const inserted = await queryWithRetry(`
      INSERT INTO activity_logs (
        id, local_id, device_id, timestamp, "user", user_role, action, module, description, entity_id, ip, status, created_at, updated_at
      ) VALUES ($1, $2, 'web-portal', NOW(), $3, $4, $5, $6, $7, $8, $9, $10, NOW(), NOW())
      RETURNING *
    `, [
      crypto.randomUUID(),
      maxRes.rows[0]?.next_id || 1,
      req.user?.name || req.user?.email || 'Admin',
      req.user?.role || 'USER',
      String(action),
      String(mod),
      typeof description === 'string' ? description : JSON.stringify(description || {}),
      entityId ? String(entityId) : null,
      ip || req.ip || null,
      status || 'SUCCESS',
    ]);
    return ApiResponse.success(res, 'Activity log created', inserted.rows[0], 201);
  } catch (err) {
    next(err);
  }
});

// GET /api/activity-logs
router.get('/activity-logs', requireCloudScreen('Activity Logs'), async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const result = await queryWithRetry('SELECT * FROM activity_logs ORDER BY timestamp DESC LIMIT 100');
    return ApiResponse.success(res, 'Activity logs fetched', result.rows, 200);
  } catch (err) {
    next(err);
  }
});

// GET /api/returns/bill/:billNumber
router.get('/returns/bill/:billNumber', requireCloudScreen('Returns'), async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const billNumber = req.params.billNumber;
    const saleRes = await queryWithRetry('SELECT * FROM sales WHERE token_number = $1 OR local_id::text = $1 LIMIT 1', [billNumber]);
    if (saleRes.rows.length === 0) {
      return ApiResponse.error(res, 'Bill not found', 404);
    }
    const sale = saleRes.rows[0];
    const itemsRes = await queryWithRetry('SELECT * FROM sale_items WHERE sale_uuid = $1', [sale.id]);

    return ApiResponse.success(res, 'Bill fetched for return', {
      billNumber: sale.token_number || String(sale.local_id),
      date: sale.created_at,
      customer: sale.customer_name || 'Walk-in',
      totalAmount: Number(sale.total_amount),
      paidAmount: Number(sale.paid_amount),
      items: itemsRes.rows.map((i: any) => ({
        id: String(i.local_id || i.id),
        name: i.item_name,
        quantity: Number(i.quantity),
        unitPrice: Number(i.unit_price),
        totalPrice: Number(i.total_price),
      })),
    }, 200);
  } catch (err) {
    next(err);
  }
});

// GET /api/returns
router.get('/returns', requireCloudScreen('Returns'), async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const result = await queryWithRetry('SELECT * FROM returns ORDER BY created_at DESC LIMIT 50');
    const rows = result.rows.map((r: any) => ({
      returnId: `RET-${String(r.local_id || r.id).padStart(4, '0')}`,
      billNumber: r.bill_number || '',
      date: r.date,
      customer: r.customer || 'Walk-in',
      returnType: r.return_type || 'Refund',
      refundAmount: Number(r.refund_amount || 0),
      paymentMethod: r.payment_method || 'Cash',
      reason: r.reason || '',
      status: r.status || 'completed',
      items: [],
      processedBy: r.processed_by || 'Admin',
    }));
    return ApiResponse.success(res, 'Returns fetched', rows, 200);
  } catch (err) {
    next(err);
  }
});

// POST /api/returns
router.post('/returns', requireCloudScreen('Returns'), async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const { billNumber, date, customer, returnType, refundAmount, paymentMethod, reason, items } = req.body || {};
    const refund = Number(refundAmount ?? 0);
    const maxRes = await queryWithRetry('SELECT COALESCE(MAX(local_id), 0) + 1 AS next_id FROM returns');
    const retId = crypto.randomUUID();
    const localId = maxRes.rows[0]?.next_id || 1;
    const retDate = date || new Date().toISOString().slice(0, 10);

    let saleUuid: string | null = null;
    if (billNumber) {
      const sRes = await queryWithRetry(
        'SELECT id FROM sales WHERE token_number = $1 OR local_id::text = $1 LIMIT 1',
        [String(billNumber)]
      );
      saleUuid = sRes.rows[0]?.id || null;
    }

    await queryWithRetry(`
      INSERT INTO returns (
        id, local_id, device_id, sale_uuid, bill_number, date, customer, return_type,
        refund_amount, payment_method, reason, status, processed_by, created_at, updated_at
      ) VALUES ($1, $2, 'web-portal', $3, $4, $5, $6, $7, $8, $9, $10, 'completed', $11, NOW(), NOW())
    `, [
      retId, localId, saleUuid, billNumber || null, retDate, customer || 'Walk-in',
      returnType || 'Refund', refund, paymentMethod || 'Cash', reason || '',
      req.user?.name || req.user?.email || 'Admin',
    ]);

    if (Array.isArray(items) && items.length > 0) {
      const itemMaxRes = await queryWithRetry('SELECT COALESCE(MAX(local_id), 0) AS max_id FROM return_items');
      let nextItemId = Number(itemMaxRes.rows[0]?.max_id || 0) + 1;
      for (const item of items) {
        await queryWithRetry(`
          INSERT INTO return_items (
            id, local_id, device_id, return_uuid, item_id, name, return_qty, unit_price, refund_amount, created_at, updated_at
          ) VALUES ($1, $2, 'web-portal', $3, $4, $5, $6, $7, $8, NOW(), NOW())
        `, [
          crypto.randomUUID(), nextItemId++, retId, String(item.itemId || item.id || ''),
          String(item.name || 'Item'), Number(item.returnQty ?? item.quantity ?? 0),
          Number(item.unitPrice ?? 0), Number(item.refundAmount ?? 0),
        ]);
      }
    }

    return ApiResponse.success(res, 'Return recorded successfully', {
      returnId: `RET-${String(localId).padStart(4, '0')}`,
      id: localId,
      billNumber: billNumber || '',
      date: retDate,
      customer: customer || 'Walk-in',
      returnType: returnType || 'Refund',
      refundAmount: refund,
      paymentMethod: paymentMethod || 'Cash',
      reason: reason || '',
      status: 'completed',
      processedBy: req.user?.name || req.user?.email || 'Admin',
    }, 201);
  } catch (err) {
    next(err);
  }
});

// GET /api/audits/bills
router.get('/audits/bills', requireCloudScreen('Receipt Audit'), async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const date = req.query.date as string || new Date().toISOString().split('T')[0];
    const result = await queryWithRetry(`
      SELECT local_id, token_number, created_at
      FROM sales
      WHERE created_at::date = $1::date
      ORDER BY created_at ASC
    `, [date]);

    const bills = result.rows.map((row: any) => ({
      billNumber: row.token_number ? String(row.token_number) : String(row.local_id),
      date,
    }));

    return ApiResponse.success(res, 'Bills fetched for audit', bills, 200);
  } catch (err) {
    next(err);
  }
});

// GET /api/audits
router.get('/audits', requireCloudScreen('Receipt Audit'), async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const result = await queryWithRetry('SELECT * FROM audit_records ORDER BY audit_date DESC LIMIT 50');
    const rows = result.rows.map((r: any) => ({
      id: String(r.local_id || r.id),
      auditDate: r.audit_date,
      executedAt: r.executed_at ? new Date(r.executed_at).toISOString() : '',
      totalPosBills: Number(r.total_pos_bills || 0),
      collectedReceipts: Number(r.collected_receipts || 0),
      matched: r.matched || [],
      missing: r.missing || [],
      extra: r.extra || [],
      duplicates: r.duplicates || [],
      status: r.status || 'Matched',
      notes: r.notes || '',
      auditedBy: r.audited_by || 'Admin',
    }));
    return ApiResponse.success(res, 'Audit records fetched', rows, 200);
  } catch (err) {
    next(err);
  }
});

// POST /api/audits
router.post('/audits', requireCloudScreen('Receipt Audit'), async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const {
      auditDate, totalPosBills, collectedReceipts, matched, missing, extra, duplicates, status, notes,
    } = req.body || {};
    const dateStr = auditDate || new Date().toISOString().slice(0, 10);
    const maxRes = await queryWithRetry('SELECT COALESCE(MAX(local_id), 0) + 1 AS next_id FROM audit_records');
    const inserted = await queryWithRetry(`
      INSERT INTO audit_records (
        id, local_id, device_id, audit_date, executed_at, total_pos_bills, collected_receipts,
        matched, missing, extra, duplicates, status, notes, audited_by, created_at, updated_at
      ) VALUES ($1, $2, 'web-portal', $3, NOW(), $4, $5, $6::jsonb, $7::jsonb, $8::jsonb, $9::jsonb, $10, $11, $12, NOW(), NOW())
      RETURNING *
    `, [
      crypto.randomUUID(),
      maxRes.rows[0]?.next_id || 1,
      dateStr,
      Number(totalPosBills ?? 0),
      Number(collectedReceipts ?? 0),
      JSON.stringify(matched || []),
      JSON.stringify(missing || []),
      JSON.stringify(extra || []),
      JSON.stringify(duplicates || []),
      status || 'Matched',
      notes || '',
      req.user?.name || req.user?.email || 'Admin',
    ]);
    const r = inserted.rows[0];
    return ApiResponse.success(res, 'Audit record saved', {
      id: String(r.local_id || r.id),
      auditDate: r.audit_date,
      executedAt: r.executed_at ? new Date(r.executed_at).toISOString() : '',
      totalPosBills: Number(r.total_pos_bills || 0),
      collectedReceipts: Number(r.collected_receipts || 0),
      matched: r.matched || [],
      missing: r.missing || [],
      extra: r.extra || [],
      duplicates: r.duplicates || [],
      status: r.status,
      notes: r.notes || '',
      auditedBy: r.audited_by,
    }, 201);
  } catch (err) {
    next(err);
  }
});

// GET /api/connection-test (health & connection verification)
router.get('/connection-test', async (req: CloudAuthRequest, res: Response) => {
  return ApiResponse.success(res, 'Cloud connection verified', {
    status: 'connected',
    mode: 'cloud',
    database: 'Neon PostgreSQL',
  }, 200);
});

// POST /api/connection-test/zero-cash
router.post('/connection-test/zero-cash', async (req: CloudAuthRequest, res: Response) => {
  return ApiResponse.success(res, 'Cash drawer check acknowledged (cloud mode)', { ok: true, mode: 'cloud' }, 200);
});

// GET /api/status
router.get('/status', async (req: CloudAuthRequest, res: Response) => {
  return ApiResponse.success(res, 'API routes are active!', { mode: 'cloud' }, 200);
});

// GET /api/neon/ping
router.get('/neon/ping', async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    await queryWithRetry('SELECT 1');
    return ApiResponse.success(res, 'Neon PostgreSQL is reachable', { connected: true }, 200);
  } catch (err) {
    next(err);
  }
});

// GET /api/notifications
router.get('/notifications', async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const limit = parseInt(req.query.limit as string) || 50;
    // Query notifications table in Neon if it exists, otherwise return clean empty list
    try {
      const result = await queryWithRetry(`
        SELECT id, category, title, message, is_read AS "isRead", created_at AS "createdAt"
        FROM notifications
        ORDER BY created_at DESC
        LIMIT $1
      `, [limit]);

      const unreadCountRes = await queryWithRetry('SELECT COUNT(*)::int AS count FROM notifications WHERE is_read = false');

      return ApiResponse.success(res, 'Notifications fetched', {
        notifications: result.rows,
        unreadCount: unreadCountRes.rows[0]?.count || 0,
        total: result.rowCount,
      }, 200);
    } catch {
      // If notifications table does not exist in Neon yet
      return ApiResponse.success(res, 'Notifications fetched', {
        notifications: [],
        unreadCount: 0,
        total: 0,
      }, 200);
    }
  } catch (err) {
    next(err);
  }
});

// PATCH /api/notifications/:id/read
router.patch('/notifications/:id/read', async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const id = req.params.id;
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
    const whereCol = isUuid ? 'id' : 'local_id::text';
    await queryWithRetry(`UPDATE notifications SET is_read = true WHERE ${whereCol} = $1`, [id]).catch(() => {});
    return ApiResponse.success(res, 'Notification marked as read', { id }, 200);
  } catch (err) {
    next(err);
  }
});

// PATCH /api/notifications/read-all
router.patch('/notifications/read-all', async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    await queryWithRetry(`UPDATE notifications SET is_read = true WHERE is_read = false`).catch(() => {});
    return ApiResponse.success(res, 'All notifications marked as read', {}, 200);
  } catch (err) {
    next(err);
  }
});

// DELETE /api/notifications/:id
router.delete('/notifications/:id', async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const id = req.params.id;
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
    const whereCol = isUuid ? 'id' : 'local_id::text';
    await queryWithRetry(`DELETE FROM notifications WHERE ${whereCol} = $1`, [id]).catch(() => {});
    return ApiResponse.success(res, 'Notification deleted', { id }, 200);
  } catch (err) {
    next(err);
  }
});

// GET /api/held-carts
router.get('/held-carts', async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const result = await queryWithRetry(`SELECT * FROM held_carts ORDER BY created_at DESC LIMIT 50`);
    const rows = result.rows.map((r: any) => ({
      id: r.local_id ?? r.id,
      cartData: r.cart_data,
      customerName: r.customer_name || null,
      totalAmount: Number(r.total_amount || 0),
      notes: r.notes || null,
      createdBy: r.created_by || null,
      createdAt: r.created_at,
    }));
    return ApiResponse.success(res, 'Held carts fetched', rows, 200);
  } catch (err) {
    next(err);
  }
});

// POST /api/held-carts
router.post('/held-carts', async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const { cartData, items, customerName, totalAmount, notes } = req.body || {};
    const payload = cartData ?? items ?? [];
    const maxRes = await queryWithRetry('SELECT COALESCE(MAX(local_id), 0) + 1 AS next_id FROM held_carts');
    const inserted = await queryWithRetry(`
      INSERT INTO held_carts (id, local_id, device_id, cart_data, customer_name, total_amount, notes, created_by, created_at, updated_at)
      VALUES ($1, $2, 'web-portal', $3::jsonb, $4, $5, $6, $7, NOW(), NOW())
      RETURNING *
    `, [
      crypto.randomUUID(),
      maxRes.rows[0]?.next_id || 1,
      JSON.stringify(payload),
      customerName || null,
      Number(totalAmount ?? 0),
      notes || null,
      req.user?.name || req.user?.email || 'Admin',
    ]);
    const r = inserted.rows[0];
    return ApiResponse.success(res, 'Cart held successfully', {
      id: r.local_id ?? r.id,
      cartData: r.cart_data,
      customerName: r.customer_name,
      totalAmount: Number(r.total_amount || 0),
      notes: r.notes,
      createdAt: r.created_at,
    }, 201);
  } catch (err) {
    next(err);
  }
});

// POST /api/held-carts/:id/resume
router.post('/held-carts/:id/resume', async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const id = req.params.id;
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
    const whereCol = isUuid ? 'id' : 'local_id::text';
    const found = await queryWithRetry(`SELECT * FROM held_carts WHERE ${whereCol} = $1 LIMIT 1`, [id]);
    if (found.rows.length === 0) {
      return ApiResponse.error(res, 'Held cart not found', 404);
    }
    const r = found.rows[0];
    await queryWithRetry(`DELETE FROM held_carts WHERE id = $1`, [r.id]);
    return ApiResponse.success(res, 'Held cart resumed', {
      id: r.local_id ?? r.id,
      cartData: r.cart_data,
      customerName: r.customer_name,
      totalAmount: Number(r.total_amount || 0),
      notes: r.notes,
    }, 200);
  } catch (err) {
    next(err);
  }
});

// DELETE /api/held-carts/:id
router.delete('/held-carts/:id', async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const id = req.params.id;
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
    const whereCol = isUuid ? 'id' : 'local_id::text';
    await queryWithRetry(`DELETE FROM held_carts WHERE ${whereCol} = $1`, [id]);
    return ApiResponse.success(res, 'Held cart deleted', { id }, 200);
  } catch (err) {
    next(err);
  }
});

// GET /api/users
router.get('/users', requireCloudScreen('Users & Roles'), async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const result = await queryWithRetry(`
      SELECT id, local_id, email, name, role, status, assigned_screens AS "assignedScreens", created_at AS "createdAt", updated_at AS "updatedAt"
      FROM users
      ORDER BY name ASC
    `);
    const users = result.rows.map((u: any) => ({
      id: String(u.local_id || u.id),
      name: u.name || 'User',
      email: u.email || '',
      role: u.role || 'cashier',
      assignedRole: u.role || 'cashier',
      assignedScreens: Array.isArray(u.assignedScreens) ? u.assignedScreens : (typeof u.assignedScreens === 'string' ? JSON.parse(u.assignedScreens || '[]') : []),
      status: u.status === 'active' || u.status === 'Active' ? 'Active' : 'Inactive',
      createdAt: u.createdAt ? new Date(u.createdAt).toISOString() : '',
    }));
    return ApiResponse.success(res, 'Users fetched from Neon', users, 200);
  } catch (err) {
    next(err);
  }
});

// GET /api/users/roles
router.get('/users/roles', requireCloudScreen('Users & Roles'), async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const rolesRes = await queryWithRetry('SELECT DISTINCT role FROM users WHERE role IS NOT NULL');
    const existingRoles = rolesRes.rows.map((r: any) => r.role);
    const defaults = ['super_admin', 'cashier', 'store cash', 'finance manager'];
    const merged = Array.from(new Set([...defaults, ...existingRoles]));
    return ApiResponse.success(res, 'User roles fetched', merged, 200);
  } catch (err) {
    next(err);
  }
});

// POST /api/users - create new user in Neon
router.post('/users', requireCloudAdminOrSuperAdmin, async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const { name, email, password, assignedRole, role, assignedScreens } = req.body;
    if (!name || !name.trim()) {
      return ApiResponse.error(res, 'Name is required and cannot be empty.', 400);
    }
    const userEmail = (email || '').trim().toLowerCase();
    if (!userEmail || !password) {
      return ApiResponse.error(res, 'Email and password are required fields.', 400);
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(userEmail)) {
      return ApiResponse.error(res, 'Please provide a valid email address.', 400);
    }

    const finalRole = (assignedRole || role || 'cashier').trim();
    const existing = await queryWithRetry('SELECT id FROM users WHERE LOWER(email) = LOWER($1)', [userEmail]);
    if (existing.rows.length > 0) {
      return ApiResponse.error(res, 'A user with this email address already exists.', 400);
    }

    const hashedPassword = await hashPassword(password);
    const screensArray = Array.isArray(assignedScreens) ? assignedScreens : [];
    const screensJson = JSON.stringify(screensArray);
    const cloudUuid = crypto.randomUUID();

    const insertRes = await queryWithRetry(
      `INSERT INTO users (id, name, email, password, role, status, assigned_screens, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, 'active', $6, NOW(), NOW())
       RETURNING id, name, email, role, status, assigned_screens, created_at, updated_at`,
      [cloudUuid, name.trim(), userEmail, hashedPassword, finalRole, screensJson]
    );

    const newUser = insertRes.rows[0];
    return ApiResponse.success(res, 'User created successfully', {
      id: newUser.id,
      name: newUser.name,
      email: newUser.email,
      role: newUser.role,
      assignedRole: newUser.role,
      assignedScreens: screensArray,
      status: 'Active',
      createdAt: newUser.created_at,
    }, 201);
  } catch (err) {
    next(err);
  }
});

// PUT /api/users/:id - update user in Neon
router.put('/users/:id', requireCloudAdminOrSuperAdmin, async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const targetId = req.params.id;
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(targetId);
    const whereCol = isUuid ? 'id' : 'local_id::text';

    const existingRes = await queryWithRetry(`SELECT * FROM users WHERE ${whereCol} = $1`, [targetId]);
    if (existingRes.rows.length === 0) {
      return ApiResponse.error(res, 'User not found.', 404);
    }
    const existingUser = existingRes.rows[0];

    const { name, email, role, assignedScreens, password } = req.body;
    const updateName = name !== undefined ? name.trim() : existingUser.name;
    const updateEmail = email !== undefined ? email.trim().toLowerCase() : existingUser.email;
    const updateRole = role !== undefined ? role.trim() : existingUser.role;

    let updatePassword = existingUser.password;
    if (password && typeof password === 'string' && password.trim()) {
      updatePassword = await hashPassword(password.trim());
    }

    const screensJson = assignedScreens !== undefined
      ? JSON.stringify(Array.isArray(assignedScreens) ? assignedScreens : [])
      : (typeof existingUser.assigned_screens === 'string' ? existingUser.assigned_screens : JSON.stringify(existingUser.assigned_screens || []));

    const updateRes = await queryWithRetry(
      `UPDATE users
       SET name = $1, email = $2, role = $3, password = $4, assigned_screens = $5, updated_at = NOW()
       WHERE id = $6
       RETURNING id, name, email, role, status, assigned_screens, created_at, updated_at`,
      [updateName, updateEmail, updateRole, updatePassword, screensJson, existingUser.id]
    );

    const updated = updateRes.rows[0];
    return ApiResponse.success(res, 'User updated successfully', {
      id: updated.id,
      name: updated.name,
      email: updated.email,
      role: updated.role,
      assignedRole: updated.role,
      assignedScreens: Array.isArray(assignedScreens) ? assignedScreens : [],
      status: updated.status === 'active' ? 'Active' : 'Inactive',
      createdAt: updated.created_at,
    }, 200);
  } catch (err) {
    next(err);
  }
});

// PATCH /api/users/change-password
router.patch('/users/change-password', async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const { currentPassword, newPassword } = req.body || {};
    if (!currentPassword || !newPassword || String(newPassword).length < 4) {
      return ApiResponse.error(res, 'Current password and a new password (min 4 chars) are required.', 400);
    }
    const userRes = await queryWithRetry('SELECT id, password FROM users WHERE id = $1 LIMIT 1', [req.user?.userId]);
    if (userRes.rows.length === 0) {
      return ApiResponse.error(res, 'User not found', 404);
    }
    const valid = await comparePassword(String(currentPassword), userRes.rows[0].password);
    if (!valid) {
      return ApiResponse.error(res, 'Current password is incorrect.', 401);
    }
    const hashed = await hashPassword(String(newPassword));
    await queryWithRetry('UPDATE users SET password = $1, updated_at = NOW() WHERE id = $2', [hashed, req.user?.userId]);
    return ApiResponse.success(res, 'Password changed successfully', null, 200);
  } catch (err) {
    next(err);
  }
});

// PATCH /api/users/admin-reset-password
router.patch('/users/admin-reset-password', requireCloudAdminOrSuperAdmin, async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const { userId, newPassword } = req.body || {};
    if (!userId || !newPassword || String(newPassword).length < 4) {
      return ApiResponse.error(res, 'userId and newPassword (min 4 chars) are required.', 400);
    }
    const targetId = String(userId);
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(targetId);
    const whereCol = isUuid ? 'id' : 'local_id::text';
    const existing = await queryWithRetry(`SELECT id FROM users WHERE ${whereCol} = $1 LIMIT 1`, [targetId]);
    if (existing.rows.length === 0) {
      return ApiResponse.error(res, 'User not found', 404);
    }
    const hashed = await hashPassword(String(newPassword));
    await queryWithRetry('UPDATE users SET password = $1, updated_at = NOW() WHERE id = $2', [hashed, existing.rows[0].id]);
    return ApiResponse.success(res, 'Password reset successfully', null, 200);
  } catch (err) {
    next(err);
  }
});

// PATCH /api/users/:id/status - toggle active/inactive in Neon
router.patch('/users/:id/status', requireCloudAdminOrSuperAdmin, async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const targetId = req.params.id;
    const status = (req.body?.status || 'active').toLowerCase();
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(targetId);
    const whereCol = isUuid ? 'id' : 'local_id::text';

    await queryWithRetry(`UPDATE users SET status = $1, updated_at = NOW() WHERE ${whereCol} = $2`, [status, targetId]);
    return ApiResponse.success(res, `User status updated to ${status}`, { status }, 200);
  } catch (err) {
    next(err);
  }
});

// DELETE /api/users/:id - delete user in Neon
router.delete('/users/:id', requireCloudAdminOrSuperAdmin, async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const targetId = req.params.id;
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(targetId);
    const whereCol = isUuid ? 'id' : 'local_id::text';

    await queryWithRetry(`DELETE FROM users WHERE ${whereCol} = $1`, [targetId]);
    return ApiResponse.success(res, 'User deleted successfully', null, 200);
  } catch (err) {
    next(err);
  }
});

let cloudPOSConfig = {
  shopName: 'Gujar Milk Shop',
  taxRate: 0,
  currencySymbol: 'Rs.',
  lowStockAlertThreshold: 10,
  printReceiptAutomatically: false,
  showLogoOnReceipt: false,
  receiptFooterText: 'Thank you for your business!',
  receiptWidth: '80mm',
  printerEnabled: false,
  printerName: '',
  autoCutter: true,
  cashDrawer: false,
  printMode: 'raster',
  requireCustomerName: false,
  allowDiscount: true,
  maxDiscountPercent: 10,
  defaultPaymentMethod: 'cash',
  showDailyRateOnPOS: true,
  showCartSubtotal: true,
  confirmBeforeSale: false,
  autoClearCartAfterSale: true,
};

let cloudShopInfo = {
  businessName: 'Gujar Milk Shop',
  tagline: 'Fresh & Pure Daily',
  ownerName: 'Ali Raza',
  businessType: 'Retail',
  primaryPhone: '0300-1234567',
  secondaryPhone: '',
  emailAddress: 'info@gujarmilk.com',
  website: '',
  addressLine1: 'Main Market, Block C',
  addressLine2: 'Near Central Park',
  city: 'Lahore',
  zipCode: '54000',
};

// GET /api/pos-config
router.get('/pos-config', async (req: CloudAuthRequest, res: Response) => {
  try {
    const result = await queryWithRetry(`SELECT value FROM cloud_settings WHERE key = 'pos_config' LIMIT 1`);
    if (result.rows[0]?.value) {
      cloudPOSConfig = { ...cloudPOSConfig, ...result.rows[0].value };
    }
  } catch {
    // Fallback to defaults if cloud_settings not yet created
  }
  return ApiResponse.success(res, 'POS Config fetched', cloudPOSConfig, 200);
});

// PUT /api/pos-config
router.put('/pos-config', requireCloudScreen('POS Config'), async (req: CloudAuthRequest, res: Response) => {
  cloudPOSConfig = { ...cloudPOSConfig, ...req.body };
  try {
    await queryWithRetry(`
      INSERT INTO cloud_settings (key, value, updated_at)
      VALUES ('pos_config', $1::jsonb, NOW())
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
    `, [JSON.stringify(cloudPOSConfig)]);
  } catch {
    // Ignore if table missing
  }
  return ApiResponse.success(res, 'POS Config updated', cloudPOSConfig, 200);
});

// GET /api/settings/shop-info
router.get('/settings/shop-info', async (req: CloudAuthRequest, res: Response) => {
  try {
    const result = await queryWithRetry(`SELECT value FROM cloud_settings WHERE key = 'shop_info' LIMIT 1`);
    if (result.rows[0]?.value) {
      cloudShopInfo = { ...cloudShopInfo, ...result.rows[0].value };
    }
  } catch {
    // Fallback to defaults if cloud_settings not yet created
  }
  return ApiResponse.success(res, 'Shop info fetched', cloudShopInfo, 200);
});

// PUT /api/settings/shop-info
router.put('/settings/shop-info', requireCloudScreen('Shop Info'), async (req: CloudAuthRequest, res: Response) => {
  cloudShopInfo = { ...cloudShopInfo, ...req.body };
  try {
    await queryWithRetry(`
      INSERT INTO cloud_settings (key, value, updated_at)
      VALUES ('shop_info', $1::jsonb, NOW())
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
    `, [JSON.stringify(cloudShopInfo)]);
  } catch {
    // Ignore if table missing
  }
  return ApiResponse.success(res, 'Shop info updated', cloudShopInfo, 200);
});

// In-memory sync state for web cloud portal
let cloudSyncSettings = {
  syncEnabled: true,
  downstreamEnabled: true,
  lastSuccessfulSync: new Date().toISOString(),
  lastChecked: new Date().toISOString(),
};

// GET /api/sync/status
router.get('/sync/status', async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const [salesCount, custCount, supCount] = await Promise.all([
      queryWithRetry('SELECT count(*)::int as count FROM sales'),
      queryWithRetry('SELECT count(*)::int as count FROM customers'),
      queryWithRetry('SELECT count(*)::int as count FROM suppliers'),
    ]);

    cloudSyncSettings.lastChecked = new Date().toISOString();

    const payload = {
      cloudConnected: true,
      syncEnabled: cloudSyncSettings.syncEnabled,
      downstreamEnabled: cloudSyncSettings.downstreamEnabled,
      localSyncEnabled: cloudSyncSettings.syncEnabled,
      localDownstreamEnabled: cloudSyncSettings.downstreamEnabled,
      syncing: 0,
      pending: 0,
      failed: 0,
      deviceId: 'web-portal',
      lastChecked: cloudSyncSettings.lastChecked,
      lastSuccessfulSync: cloudSyncSettings.lastSuccessfulSync,
      connected: true,
      mode: 'cloud',
      syncedSales: salesCount.rows[0].count,
      syncedCustomers: custCount.rows[0].count,
      syncedSuppliers: supCount.rows[0].count,
      pendingQueue: 0,
      serverTime: new Date().toISOString(),
    };

    // Return payload both at root level (for desktop compatibility) and wrapped in data
    return res.status(200).json({
      status: 'success',
      message: 'Neon Sync mirror status',
      ...payload,
      data: payload,
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/sync/queue
router.get('/sync/queue', async (req: CloudAuthRequest, res: Response) => {
  return res.status(200).json({
    status: 'success',
    message: 'Sync queue is clear in cloud mode',
    items: [],
    total: 0,
    data: { items: [], total: 0 },
  });
});

// POST /api/sync/toggle (handles reconnect and disconnect buttons)
router.post('/sync/toggle', async (req: CloudAuthRequest, res: Response) => {
  const { syncEnabled, downstreamEnabled } = req.body || {};
  if (typeof syncEnabled === 'boolean') {
    cloudSyncSettings.syncEnabled = syncEnabled;
  } else {
    cloudSyncSettings.syncEnabled = true;
  }
  if (typeof downstreamEnabled === 'boolean') {
    cloudSyncSettings.downstreamEnabled = downstreamEnabled;
  }
  cloudSyncSettings.lastChecked = new Date().toISOString();

  const payload = {
    success: true,
    syncEnabled: cloudSyncSettings.syncEnabled,
    downstreamEnabled: cloudSyncSettings.downstreamEnabled,
    cloudConnected: true,
  };

  return res.status(200).json({
    status: 'success',
    message: 'Cloud sync status updated',
    ...payload,
    data: payload,
  });
});

// POST /api/sync/trigger (handles sync now button)
router.post('/sync/trigger', async (req: CloudAuthRequest, res: Response) => {
  cloudSyncSettings.lastSuccessfulSync = new Date().toISOString();
  cloudSyncSettings.lastChecked = new Date().toISOString();
  return res.status(200).json({
    status: 'success',
    success: true,
    message: 'Neon cloud mirror is current and live',
    data: {
      success: true,
      message: 'Neon cloud mirror is current and live',
    },
  });
});

// POST /api/sync/check-connection (handles check connection button)
router.post('/sync/check-connection', async (req: CloudAuthRequest, res: Response) => {
  try {
    await queryWithRetry('SELECT 1');
    cloudSyncSettings.lastChecked = new Date().toISOString();
    return res.status(200).json({
      status: 'success',
      connected: true,
      cloudConnected: true,
      message: 'Neon connection healthy',
      data: { connected: true, cloudConnected: true },
    });
  } catch {
    return res.status(503).json({
      status: 'error',
      connected: false,
      cloudConnected: false,
      message: 'Failed to connect to Neon',
    });
  }
});

// POST /api/sync/retry-failed
router.post('/sync/retry-failed', async (req: CloudAuthRequest, res: Response) => {
  return res.status(200).json({
    status: 'success',
    message: 'No failed items in cloud mode',
    retried: 0,
    data: { retried: 0 },
  });
});

// POST /api/sync/auto-repair
router.post('/sync/auto-repair', async (req: CloudAuthRequest, res: Response) => {
  cloudSyncSettings.syncEnabled = true;
  cloudSyncSettings.lastChecked = new Date().toISOString();
  return res.status(200).json({
    status: 'success',
    success: true,
    message: 'Cloud sync is in healthy online state',
    data: {
      success: true,
      message: 'Cloud sync is in healthy online state',
    },
  });
});

// POST /api/sync/restore
router.post('/sync/restore', async (req: CloudAuthRequest, res: Response) => {
  try {
    // Count records from each core Neon table with graceful fallback for missing tables
    const safeCount = async (table: string): Promise<number> => {
      try {
        const r = await queryWithRetry(`SELECT count(*)::int as count FROM ${table}`);
        return r.rows[0].count || 0;
      } catch {
        return 0;
      }
    };

    const [salesCount, custCount, supCount, ratesCount, expCount, invCount] = await Promise.all([
      safeCount('sales'),
      safeCount('customers'),
      safeCount('suppliers'),
      safeCount('daily_rates'),
      safeCount('expenses'),
      safeCount('inventory'),
    ]);

    const restoredCounts: Record<string, number> = {
      Sales: salesCount,
      Customers: custCount,
      Suppliers: supCount,
      DailyRates: ratesCount,
      Expenses: expCount,
      Inventory: invCount,
    };

    const totalRestored = Object.values(restoredCounts).reduce((a, b) => a + b, 0);

    const payload = {
      success: true,
      message: `Direct cloud web mode is live and synchronized with Neon PostgreSQL (${totalRestored} total records verified).`,
      backupPath: 'Neon Cloud Database (ep-holy-waterfall)',
      totalRestored,
      restoredCounts,
    };

    return res.status(200).json({
      status: 'success',
      ...payload,
      data: payload,
    });
  } catch (err: any) {
    return res.status(500).json({
      status: 'error',
      success: false,
      message: err.message || 'Failed to verify cloud restore data',
    });
  }
});

// GET /api/sync/status
router.get('/sync-status', async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const [salesCount, custCount, supCount] = await Promise.all([
      queryWithRetry('SELECT count(*)::int as count FROM sales'),
      queryWithRetry('SELECT count(*)::int as count FROM customers'),
      queryWithRetry('SELECT count(*)::int as count FROM suppliers'),
    ]);
    return ApiResponse.success(res, 'Neon Sync mirror status', {
      connected: true,
      syncedSales: salesCount.rows[0].count,
      syncedCustomers: custCount.rows[0].count,
      syncedSuppliers: supCount.rows[0].count,
      serverTime: new Date().toISOString(),
    }, 200);
  } catch (err) {
    next(err);
  }
});

export default router;
