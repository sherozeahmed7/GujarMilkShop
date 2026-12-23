import { Router, Response, NextFunction } from 'express';
import { queryWithRetry } from '../config/neonDb';
import { ApiResponse } from '../utils/apiResponse';
import { authenticateCloudJWT, CloudAuthRequest, requireCloudScreen, requireAnyCloudScreen } from './cloudAuth.middleware';
import crypto from 'crypto';

const router = Router();
router.use(authenticateCloudJWT);

const ALLOWED_SALES_SCREENS = [
  'Sales Report', 'Point of Sale', 'Customers', 'Khata / Ledger',
  'Returns', 'Receipt Audit', 'Dashboard', 'F2 Sales Report'
];

// GET /api/sales - List sales with pagination and filters OR return analytics report
router.get('/', requireAnyCloudScreen(ALLOWED_SALES_SCREENS), async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const includeAnalytics = req.query.includeAnalytics === 'true' || String(req.query.includeAnalytics) === 'true';

    // Harmonize date query params: support both fromDate/toDate and startDate/endDate
    const startDate = (req.query.fromDate || req.query.startDate) as string;
    const endDate = (req.query.toDate || req.query.endDate) as string;
    const saleType = req.query.saleType as string;
    const customerId = req.query.customerId as string;

    const conditions: string[] = [];
    const params: any[] = [];
    let pIdx = 1;

    if (startDate) {
      conditions.push(`s.created_at >= $${pIdx++}::timestamp`);
      params.push(startDate.includes('T') ? startDate : `${startDate} 00:00:00`);
    }
    if (endDate) {
      conditions.push(`s.created_at <= $${pIdx++}::timestamp`);
      params.push(endDate.includes('T') ? endDate : `${endDate} 23:59:59`);
    }
    if (saleType) {
      conditions.push(`s.sale_type = $${pIdx++}`);
      params.push(saleType);
    }
    if (customerId) {
      conditions.push(`(s.customer_uuid::text = $${pIdx} OR s.customer_uuid IN (SELECT id FROM customers WHERE local_id::text = $${pIdx}))`);
      pIdx++;
      params.push(String(customerId));
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    if (includeAnalytics) {
      // Fetch matching sales for report
      const reportRes = await queryWithRetry(`
        SELECT 
          s.id, s.local_id, s.device_id, s.sale_type, s.customer_name, s.customer_phone,
          s.total_amount::float, s.paid_amount::float, s.discount_amount::float,
          s.remaining_balance::float, s.status, s.token_number, s.created_at, s.updated_at,
          c.id AS cust_id, c.name AS cust_name, c.phone AS cust_phone
        FROM sales s
        LEFT JOIN customers c ON s.customer_uuid = c.id
        ${whereClause}
        ORDER BY s.created_at DESC
        LIMIT 500
      `, params);

      let netSales = 0;
      let cashSales = 0;
      let onlineSales = 0;
      let splitSales = 0;
      let totalDiscount = 0;
      const sales: any[] = [];

      for (const row of reportRes.rows) {
        const total = Number(row.total_amount || 0);
        const paid = Number(row.paid_amount || 0);
        const disc = Number(row.discount_amount || 0);

        netSales += total;
        totalDiscount += disc;

        if (row.sale_type === 'walk_in') {
          cashSales += paid;
        } else if (row.sale_type === 'online') {
          onlineSales += paid;
        } else if (row.sale_type === 'split') {
          splitSales += paid;
        } else {
          cashSales += paid;
        }

        sales.push({
          id: row.local_id || row.id,
          saleType: row.sale_type,
          customerId: row.cust_id ? (row.local_id || 1) : null,
          customerName: row.cust_name || row.customer_name || null,
          customerPhone: row.cust_phone || row.customer_phone || null,
          customer: row.cust_name ? { id: row.local_id || 1, name: row.cust_name, phone: row.cust_phone } : null,
          totalAmount: total,
          paidAmount: paid,
          discountAmount: disc,
          remainingBalance: Number(row.remaining_balance || 0),
          status: row.status,
          tokenNumber: row.token_number || undefined,
          createdById: null,
          createdByName: null,
          createdAt: row.created_at ? new Date(row.created_at).toISOString() : '',
          updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : '',
          items: [],
          payments: [],
        });
      }

      const totalBills = sales.length;

      return ApiResponse.success(res, 'Sales report with analytics fetched', {
        sales,
        analytics: {
          summary: {
            netSales,
            cashSales,
            onlineSales,
            splitSales,
            totalBills,
            totalDiscount,
          },
          trend: [],
          paymentMethods: [
            { name: 'Cash', amount: cashSales, value: cashSales },
            { name: 'Online', amount: onlineSales, value: onlineSales },
          ],
          categoryBreakdown: [],
          discountSales: [],
        },
      }, 200);
    }

    const page = Math.max(1, parseInt(req.query.page as string || '1', 10));
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string || '20', 10)));
    const offset = (page - 1) * limit;

    const countRes = await queryWithRetry(`SELECT COUNT(*)::int AS total FROM sales s ${whereClause}`, params);
    const total = countRes.rows[0]?.total || 0;

    params.push(limit);
    const limitIdx = pIdx++;
    params.push(offset);
    const offsetIdx = pIdx++;

    const listRes = await queryWithRetry(`
      SELECT 
        s.id, s.local_id, s.device_id, s.sale_type, s.customer_name, s.customer_phone,
        s.total_amount::float, s.paid_amount::float, s.discount_amount::float,
        s.remaining_balance::float, s.status, s.token_number, s.created_at, s.updated_at
      FROM sales s
      ${whereClause}
      ORDER BY s.created_at DESC
      LIMIT $${limitIdx} OFFSET $${offsetIdx}
    `, params);

    const formattedSales = listRes.rows.map((s: any) => ({
      id: s.local_id || s.id,
      saleType: s.sale_type,
      customerId: null,
      customerName: s.customer_name || null,
      customerPhone: s.customer_phone || null,
      totalAmount: Number(s.total_amount || 0),
      paidAmount: Number(s.paid_amount || 0),
      discountAmount: Number(s.discount_amount || 0),
      remainingBalance: Number(s.remaining_balance || 0),
      status: s.status,
      tokenNumber: s.token_number || undefined,
      createdAt: s.created_at ? new Date(s.created_at).toISOString() : '',
      updatedAt: s.updated_at ? new Date(s.updated_at).toISOString() : '',
      items: [],
      payments: [],
    }));

    // If client asks for limit=0 or listSales without pagination wrapper expectation, support both direct array in data or wrapped
    return res.status(200).json({
      status: 'success',
      message: 'Sales fetched',
      data: formattedSales,
      sales: formattedSales,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/sales/ledger-history/:customerId
router.get('/ledger-history/:customerId', requireAnyCloudScreen(ALLOWED_SALES_SCREENS), async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const customerId = req.params.customerId;
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(customerId);
    const custRes = await queryWithRetry(
      `SELECT id, local_id FROM customers WHERE ${isUuid ? 'id' : 'local_id::text'} = $1 LIMIT 1`,
      [customerId]
    );
    const lookupIds = [customerId];
    if (custRes.rows[0]) {
      if (custRes.rows[0].local_id !== undefined && custRes.rows[0].local_id !== null) {
        lookupIds.push(String(custRes.rows[0].local_id));
      }
      lookupIds.push(String(custRes.rows[0].id));
    }

    const result = await queryWithRetry(`
      SELECT * FROM activity_logs
      WHERE module = 'MILK_LEDGER' AND entity_id = ANY($1::text[])
      ORDER BY timestamp DESC
      LIMIT 100
    `, [Array.from(new Set(lookupIds))]);

    const history = result.rows.map((log: any) => {
      let parsed: any = {};
      try {
        parsed = JSON.parse(log.description);
      } catch {
        parsed = {};
      }
      return {
        id: String(log.local_id || log.id),
        action: log.action,
        date: parsed.date || new Date(log.timestamp).toISOString().slice(0, 10),
        product: parsed.product || 'Milk',
        oldQty: Number(parsed.oldQty ?? 0),
        oldRate: Number(parsed.oldRate ?? 0),
        oldAmount: Number(parsed.oldAmount ?? 0),
        newQty: parsed.newQty !== undefined ? Number(parsed.newQty) : undefined,
        newRate: parsed.newRate !== undefined ? Number(parsed.newRate) : undefined,
        newAmount: parsed.newAmount !== undefined ? Number(parsed.newAmount) : undefined,
        changedBy: log.user,
        changedByRole: log.user_role,
        timestamp: new Date(log.timestamp).toISOString(),
      };
    });

    return ApiResponse.success(res, 'Ledger history fetched', history, 200);
  } catch (err) {
    next(err);
  }
});

// GET /api/sales/:id - Sale details with items and payments
router.get('/:id', requireAnyCloudScreen(ALLOWED_SALES_SCREENS), async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const saleId = req.params.id;
    // Support lookup by UUID or local_id
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(saleId);
    const whereField = isUuid ? 'id' : 'local_id::text';

    const saleRes = await queryWithRetry(`SELECT * FROM sales WHERE ${whereField} = $1`, [saleId]);
    if (saleRes.rows.length === 0) {
      return ApiResponse.error(res, 'Sale not found', 404);
    }

    const sale = saleRes.rows[0];
    const [itemsRes, paymentsRes] = await Promise.all([
      queryWithRetry('SELECT * FROM sale_items WHERE sale_uuid = $1 ORDER BY id ASC', [sale.id]),
      queryWithRetry('SELECT * FROM payments WHERE sale_uuid = $1 ORDER BY id ASC', [sale.id]),
    ]);

    sale.items = itemsRes.rows;
    sale.payments = paymentsRes.rows;

    return ApiResponse.success(res, 'Sale details fetched', sale, 200);
  } catch (err) {
    next(err);
  }
});

// POST /api/sales/:id/settle - Settle split sale remaining dues in Neon
router.post('/:id/settle', requireAnyCloudScreen(ALLOWED_SALES_SCREENS), async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const saleId = req.params.id;
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(saleId);
    const whereField = isUuid ? 'id' : 'local_id::text';

    const saleRes = await queryWithRetry(`SELECT * FROM sales WHERE ${whereField} = $1`, [saleId]);
    if (saleRes.rows.length === 0) return ApiResponse.error(res, 'Sale not found', 404);

    const sale = saleRes.rows[0];
    const currentDue = Number(sale.remaining_balance || 0);
    const payAmt = req.body?.amount !== undefined ? Math.min(currentDue, Number(req.body.amount)) : currentDue;
    const paymentMethod = req.body?.paymentMethod || 'cash';

    if (payAmt <= 0) return ApiResponse.error(res, 'Invalid settlement amount', 400);

    const newPaid = Number(sale.paid_amount || 0) + payAmt;
    const newRemaining = Math.max(0, currentDue - payAmt);
    const newStatus = newRemaining === 0 ? 'completed' : 'partial';

    await queryWithRetry(`
      UPDATE sales
      SET paid_amount = $1, remaining_balance = $2, status = $3, updated_at = NOW()
      WHERE id = $4
    `, [newPaid, newRemaining, newStatus, sale.id]);

    const pId = crypto.randomUUID();
    const pMaxIdRes = await queryWithRetry('SELECT COALESCE(MAX(local_id), 0) + 1 AS next_id FROM payments');
    const nextLocalId = pMaxIdRes.rows[0]?.next_id || 1;

    await queryWithRetry(`
      INSERT INTO payments (id, local_id, device_id, sale_uuid, method, amount, status, created_at, updated_at)
      VALUES ($1, $2, 'web-portal', $3, $4, $5, 'completed', NOW(), NOW())
    `, [pId, nextLocalId, sale.id, paymentMethod, payAmt]);

    return ApiResponse.success(res, 'Sale dues settled successfully', {
      id: sale.local_id || sale.id,
      paidAmount: newPaid,
      remainingBalance: newRemaining,
      status: newStatus,
    }, 200);
  } catch (err) {
    next(err);
  }
});

// PUT /api/sales/:id - Update ledger sale entry quantity/rate
router.put('/:id', requireAnyCloudScreen(ALLOWED_SALES_SCREENS), async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const saleId = req.params.id;
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(saleId);
    const whereField = isUuid ? 'id' : 'local_id::text';

    const quantity = Number(req.body?.quantity);
    const rate = Number(req.body?.rate);
    if (!Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(rate) || rate < 0) {
      return ApiResponse.error(res, 'Valid quantity (> 0) and rate (>= 0) are required', 400);
    }

    const saleRes = await queryWithRetry(`SELECT * FROM sales WHERE ${whereField} = $1 LIMIT 1`, [saleId]);
    if (saleRes.rows.length === 0) {
      return ApiResponse.error(res, 'Sale entry not found', 404);
    }
    const existing = saleRes.rows[0];
    const itemsRes = await queryWithRetry('SELECT * FROM sale_items WHERE sale_uuid = $1 ORDER BY id ASC', [existing.id]);
    const oldItem = itemsRes.rows[0];

    const newTotal = Math.round(quantity * rate * 100) / 100;
    const paid = Number(existing.paid_amount || 0);
    const newRemaining = Math.max(0, Math.round((newTotal - paid) * 100) / 100);
    const newStatus = newRemaining <= 0 ? 'paid' : paid > 0 ? 'partial' : 'pending';

    if (oldItem) {
      await queryWithRetry(
        'UPDATE sale_items SET quantity = $1, unit_price = $2, total_price = $3, updated_at = NOW() WHERE id = $4',
        [quantity, rate, newTotal, oldItem.id]
      );
    }
    const updatedRes = await queryWithRetry(
      'UPDATE sales SET total_amount = $1, remaining_balance = $2, status = $3, updated_at = NOW() WHERE id = $4 RETURNING *',
      [newTotal, newRemaining, newStatus, existing.id]
    );
    const updated = updatedRes.rows[0];
    updated.items = (await queryWithRetry('SELECT * FROM sale_items WHERE sale_uuid = $1 ORDER BY id ASC', [existing.id])).rows;

    if (existing.customer_uuid) {
      const custRes = await queryWithRetry('SELECT local_id FROM customers WHERE id = $1 LIMIT 1', [existing.customer_uuid]);
      const entityId = String(custRes.rows[0]?.local_id ?? existing.customer_uuid);
      const maxIdRes = await queryWithRetry('SELECT COALESCE(MAX(local_id), 0) + 1 AS next_id FROM activity_logs');
      await queryWithRetry(`
        INSERT INTO activity_logs (id, local_id, device_id, timestamp, "user", user_role, action, module, description, entity_id, status, created_at, updated_at)
        VALUES ($1, $2, 'web-portal', NOW(), $3, $4, 'EDITED', 'MILK_LEDGER', $5, $6, 'SUCCESS', NOW(), NOW())
      `, [
        crypto.randomUUID(),
        maxIdRes.rows[0]?.next_id || 1,
        req.user?.name || req.user?.email || 'Admin',
        req.user?.role || 'USER',
        JSON.stringify({
          saleId: existing.local_id ?? existing.id,
          date: new Date(existing.created_at).toISOString().slice(0, 10),
          product: oldItem?.item_name || 'Milk',
          oldQty: oldItem ? Number(oldItem.quantity) : 0,
          oldRate: oldItem ? Number(oldItem.unit_price) : 0,
          oldAmount: Number(existing.total_amount || 0),
          newQty: quantity,
          newRate: rate,
          newAmount: newTotal,
        }),
        entityId,
      ]).catch(() => {});
    }

    return ApiResponse.success(res, 'Sale entry updated', updated, 200);
  } catch (err) {
    next(err);
  }
});

// DELETE /api/sales/:id - Delete sale entry and its items/payments
router.delete('/:id', requireAnyCloudScreen(ALLOWED_SALES_SCREENS), async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const saleId = req.params.id;
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(saleId);
    const whereField = isUuid ? 'id' : 'local_id::text';

    const saleRes = await queryWithRetry(`SELECT * FROM sales WHERE ${whereField} = $1 LIMIT 1`, [saleId]);
    if (saleRes.rows.length === 0) {
      return ApiResponse.error(res, 'Sale entry not found', 404);
    }
    const existing = saleRes.rows[0];
    const itemsRes = await queryWithRetry('SELECT * FROM sale_items WHERE sale_uuid = $1 ORDER BY id ASC', [existing.id]);
    const oldItem = itemsRes.rows[0];

    await queryWithRetry('DELETE FROM sale_items WHERE sale_uuid = $1', [existing.id]);
    await queryWithRetry('DELETE FROM payments WHERE sale_uuid = $1', [existing.id]);
    await queryWithRetry('DELETE FROM sales WHERE id = $1', [existing.id]);

    if (existing.customer_uuid) {
      const custRes = await queryWithRetry('SELECT local_id FROM customers WHERE id = $1 LIMIT 1', [existing.customer_uuid]);
      const entityId = String(custRes.rows[0]?.local_id ?? existing.customer_uuid);
      const maxIdRes = await queryWithRetry('SELECT COALESCE(MAX(local_id), 0) + 1 AS next_id FROM activity_logs');
      await queryWithRetry(`
        INSERT INTO activity_logs (id, local_id, device_id, timestamp, "user", user_role, action, module, description, entity_id, status, created_at, updated_at)
        VALUES ($1, $2, 'web-portal', NOW(), $3, $4, 'DELETED', 'MILK_LEDGER', $5, $6, 'SUCCESS', NOW(), NOW())
      `, [
        crypto.randomUUID(),
        maxIdRes.rows[0]?.next_id || 1,
        req.user?.name || req.user?.email || 'Admin',
        req.user?.role || 'USER',
        JSON.stringify({
          saleId: existing.local_id ?? existing.id,
          date: new Date(existing.created_at).toISOString().slice(0, 10),
          product: oldItem?.item_name || 'Milk',
          oldQty: oldItem ? Number(oldItem.quantity) : 0,
          oldRate: oldItem ? Number(oldItem.unit_price) : 0,
          oldAmount: Number(existing.total_amount || 0),
        }),
        entityId,
      ]).catch(() => {});
    }

    return ApiResponse.success(res, 'Sale entry deleted', { id: existing.local_id ?? existing.id }, 200);
  } catch (err) {
    next(err);
  }
});

// Read-only block on mutations for web/cloud portal safety
router.post('/', (req, res) => {
  return ApiResponse.error(res, 'Remote sales creation is disabled in web viewing mode.', 403);
});

export default router;
