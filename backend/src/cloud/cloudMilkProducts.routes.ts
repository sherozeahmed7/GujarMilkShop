import { Router, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { queryWithRetry } from '../config/neonDb';
import { ApiResponse } from '../utils/apiResponse';
import { authenticateCloudJWT, CloudAuthRequest, requireCloudScreen } from './cloudAuth.middleware';

const router = Router();
router.use(authenticateCloudJWT);
router.use(requireCloudScreen('Inventory'));

function money(n: number): number {
  return Math.round(n * 100) / 100;
}

function emptyStock(date: string) {
  return {
    id: null,
    date,
    milkTotal: 0,
    lassiProduced: 0,
    lassiSold: 0,
    lassiRemaining: 0,
    milkRatePerKg: 0,
    milkCostPerKg: 0,
    lassiRatePerKg: 0,
    butterRatePerKg: 0,
    gheeRatePerKg: 0,
    milkAddedCost: 0,
    lassiBreakEvenKg: 0,
    butterBreakEvenKg: 0,
    butterBreakEvenCost: 0,
    butterInventoryValue: 0,
    butterMilkCostShortfall: 0,
    milkRemainingKg: 0,
    milkRecoveredFromLassi: 0,
    milkLossCost: 0,
    milkRecoveredFromButter: 0,
    milkRecoveryKgFromButter: 0,
    butterTotalValue: 0,
    butterRecoveryResult: 0,
    butterOpening: 0,
    butterProduced: 0,
    butterSold: 0,
    butterConverted: 0,
    butterClosing: 0,
    gheeOpening: 0,
    gheeProduced: 0,
    gheeSold: 0,
    gheeClosing: 0,
    createdAt: null,
    updatedAt: null,
  };
}

function mapStockRow(row: any, date: string) {
  return {
    id: row.local_id ?? row.id,
    date,
    milkTotal: Number(row.milk_total || 0),
    lassiProduced: Number(row.lassi_produced || 0),
    lassiSold: Number(row.lassi_sold || 0),
    lassiRemaining: Number(row.lassi_remaining || 0),
    butterOpening: Number(row.butter_opening || 0),
    butterProduced: Number(row.butter_produced || 0),
    butterSold: Number(row.butter_sold || 0),
    butterConverted: Number(row.butter_converted || 0),
    butterClosing: Number(row.butter_closing || 0),
    gheeOpening: Number(row.ghee_opening || 0),
    gheeProduced: Number(row.ghee_produced || 0),
    gheeSold: Number(row.ghee_sold || 0),
    gheeClosing: Number(row.ghee_closing || 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function getOrCreateDailyStock(dateStr: string) {
  const existing = await queryWithRetry(
    `SELECT * FROM milk_product_daily_stocks WHERE date::date = $1::date ORDER BY updated_at DESC LIMIT 1`,
    [dateStr]
  );
  if (existing.rows.length > 0) {
    return existing.rows[0];
  }

  const prevRes = await queryWithRetry(
    `SELECT * FROM milk_product_daily_stocks WHERE date::date < $1::date ORDER BY date DESC LIMIT 1`,
    [dateStr]
  );
  const prev = prevRes.rows[0];
  const butterOpening = prev ? Math.max(Number(prev.butter_closing || 0), 0) : 0;
  const gheeOpening = prev ? Math.max(Number(prev.ghee_closing || 0), 0) : 0;

  const maxRes = await queryWithRetry('SELECT COALESCE(MAX(local_id), 0) + 1 AS next_id FROM milk_product_daily_stocks');
  const nextId = maxRes.rows[0]?.next_id || 1;
  const inserted = await queryWithRetry(`
    INSERT INTO milk_product_daily_stocks (
      id, local_id, device_id, date,
      milk_total, lassi_produced, lassi_sold, lassi_remaining,
      butter_opening, butter_produced, butter_sold, butter_converted, butter_closing,
      ghee_opening, ghee_produced, ghee_sold, ghee_closing,
      created_at, updated_at
    ) VALUES (
      $1, $2, 'web-portal', $3::timestamp,
      0, 0, 0, 0,
      $4, 0, 0, 0, $4,
      $5, 0, 0, $5,
      NOW(), NOW()
    )
    RETURNING *
  `, [crypto.randomUUID(), nextId, `${dateStr}T00:00:00.000Z`, butterOpening, gheeOpening]);
  return inserted.rows[0];
}

// GET /api/milk-products/stock?date=YYYY-MM-DD
router.get('/stock', async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const dateStr = (req.query.date as string) || '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
      return ApiResponse.error(res, 'date query param is required and must be YYYY-MM-DD.', 400);
    }

    const [stockRes, rateRes, dayColRes, allColRes] = await Promise.all([
      queryWithRetry(
        `SELECT * FROM milk_product_daily_stocks WHERE date::date = $1::date ORDER BY updated_at DESC LIMIT 1`,
        [dateStr]
      ),
      queryWithRetry(
        `SELECT milk_rate, lassi_rate, butter_rate, ghee_rate FROM daily_rates ORDER BY date DESC, created_at DESC LIMIT 1`
      ),
      queryWithRetry(
        `SELECT quantity, rate FROM supplier_collections WHERE date = $1 AND quantity > 0 AND rate > 0`,
        [dateStr]
      ),
      queryWithRetry(
        `SELECT quantity, rate FROM supplier_collections WHERE quantity > 0 AND rate > 0 ORDER BY date DESC LIMIT 500`
      ),
    ]);

    const calcWeightedRate = (rows: any[]): number => {
      let qtySum = 0;
      let weighted = 0;
      for (const r of rows) {
        const q = Number(r.quantity || 0);
        const rt = Number(r.rate || 0);
        if (q > 0 && rt > 0) {
          qtySum += q;
          weighted += q * rt;
        }
      }
      return qtySum > 0 ? weighted / qtySum : 0;
    };

    const stock = stockRes.rows[0] ? mapStockRow(stockRes.rows[0], dateStr) : emptyStock(dateStr);
    const latestRate = rateRes.rows[0];
    const milkSellRatePerKg = Number(latestRate?.milk_rate ?? 0);
    const milkCostPerKg = money(
      calcWeightedRate(dayColRes.rows) ||
      calcWeightedRate(allColRes.rows) ||
      milkSellRatePerKg * 0.65
    );
    const lassiRatePerKg = Number(latestRate?.lassi_rate ?? 0);
    const butterRatePerKg = Number(latestRate?.butter_rate ?? 0);
    const gheeRatePerKg = Number(latestRate?.ghee_rate ?? 0);

    const milkTotal = stock.milkTotal;
    const milkAddedCost = money(milkTotal * milkCostPerKg);
    const butterProduced = stock.butterProduced;
    const lassiProduced = stock.lassiProduced;
    const butterSold = stock.butterSold;
    const lassiSold = stock.lassiSold;
    const butterConverted = stock.butterConverted;
    const gheeProduced = stock.gheeProduced;
    const butterClosing = Math.max(stock.butterClosing, 0);
    const gheeClosing = Math.max(stock.gheeClosing, 0);

    const effectiveButterKg = butterProduced > 0 ? butterProduced : butterClosing;
    const butterPriceValue = money(effectiveButterKg * butterRatePerKg);
    const lassiPriceValue = money(lassiProduced * lassiRatePerKg);
    const totalButterLassiPrice = money(butterPriceValue + lassiPriceValue);
    const butterLassiProfitLoss = milkAddedCost > 0 || totalButterLassiPrice > 0
      ? money(totalButterLassiPrice - milkAddedCost)
      : 0;

    let butterCostPerKg = 0;
    let lassiCostPerKg = 0;
    if (totalButterLassiPrice > 0 && milkAddedCost > 0) {
      const butterShare = butterPriceValue / totalButterLassiPrice;
      const lassiShare = lassiPriceValue / totalButterLassiPrice;
      butterCostPerKg = effectiveButterKg > 0 ? money((milkAddedCost * butterShare) / effectiveButterKg) : 0;
      lassiCostPerKg = lassiProduced > 0 ? money((milkAddedCost * lassiShare) / lassiProduced) : 0;
    } else if (milkAddedCost > 0 && effectiveButterKg > 0) {
      butterCostPerKg = money(milkAddedCost / effectiveButterKg);
    }

    const remainingButterCost = money(butterClosing * butterCostPerKg);
    const hasGheeConversion = butterConverted > 0 && gheeProduced > 0;
    const gheeTotalCost = hasGheeConversion ? money(butterConverted * butterCostPerKg) : 0;
    const gheeCostPerKg = hasGheeConversion ? money(gheeTotalCost / gheeProduced) : 0;
    const gheeTotalSellValue = gheeProduced > 0 ? money(gheeProduced * gheeRatePerKg) : 0;
    const gheeClosingSellValue = money(gheeClosing * gheeRatePerKg);
    const gheeClosingCostValue = hasGheeConversion ? money(gheeClosing * gheeCostPerKg) : 0;

    const lassiBreakEvenKg = lassiRatePerKg > 0 ? Math.round((milkAddedCost / lassiRatePerKg) * 1000) / 1000 : 0;
    const milkRecoveredFromLassi = money(lassiSold * lassiRatePerKg);
    const butterSoldValue = money(butterSold * butterRatePerKg);
    const milkRecoveredFromButter = money(Math.min(butterSoldValue, milkAddedCost));
    const milkRecoveryKgFromButter = milkCostPerKg > 0 ? Math.round((milkRecoveredFromButter / milkCostPerKg) * 1000) / 1000 : 0;
    const milkRemainingKg = Math.max(milkTotal - lassiSold - milkRecoveryKgFromButter, 0);
    const milkLossCost = money(Math.max(milkAddedCost - milkRecoveredFromLassi - milkRecoveredFromButter, 0));
    const butterBreakEvenKg = butterRatePerKg > 0 ? Math.round((milkAddedCost / butterRatePerKg) * 1000) / 1000 : 0;
    const butterBreakEvenCost = milkAddedCost;
    const butterInventoryValue = money(butterClosing * butterRatePerKg);
    const butterTotalValue = money(butterInventoryValue + milkRecoveredFromLassi);
    const butterRecoveryResult = money(butterTotalValue - milkAddedCost);
    const butterMilkCostShortfall = money(Math.max(milkAddedCost - butterInventoryValue, 0));

    return ApiResponse.success(res, 'Daily stock fetched.', {
      ...stock,
      milkRatePerKg: milkCostPerKg,
      milkCostPerKg,
      lassiRatePerKg,
      butterRatePerKg,
      gheeRatePerKg,
      milkAddedCost,
      lassiBreakEvenKg,
      butterBreakEvenKg,
      butterBreakEvenCost,
      butterInventoryValue,
      butterTotalValue,
      butterRecoveryResult,
      butterMilkCostShortfall,
      milkRemainingKg,
      milkRecoveredFromLassi,
      milkRecoveredFromButter,
      milkRecoveryKgFromButter,
      milkLossCost,
      butterPriceValue,
      lassiPriceValue,
      totalButterLassiPrice,
      butterLassiProfitLoss,
      butterCostPerKg,
      lassiCostPerKg,
      remainingButterCost,
      gheeCostPerKg,
      gheeTotalCost,
      gheeTotalSellValue,
      gheeClosingSellValue,
      gheeClosingCostValue,
    }, 200);
  } catch (err) {
    next(err);
  }
});

// GET /api/milk-products/transactions
router.get('/transactions', async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const date = req.query.date as string | undefined;
    const limit = Math.min(parseInt(req.query.limit as string) || 100, 500);
    let result;
    if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
      result = await queryWithRetry(
        `SELECT * FROM milk_product_transactions WHERE date::date = $1::date ORDER BY created_at DESC LIMIT $2`,
        [date, limit]
      );
    } else {
      result = await queryWithRetry(
        `SELECT * FROM milk_product_transactions ORDER BY date DESC, created_at DESC LIMIT $1`,
        [limit]
      );
    }
    const rows = result.rows.map((r: any) => ({
      id: r.local_id ?? r.id,
      date: r.date,
      product: r.product,
      transactionType: r.transaction_type,
      quantity: Number(r.quantity || 0),
      pricePerUnit: r.price_per_unit !== null ? Number(r.price_per_unit) : null,
      totalAmount: r.total_amount !== null ? Number(r.total_amount) : null,
      notes: r.notes || null,
      createdAt: r.created_at,
    }));
    return ApiResponse.success(res, 'Transactions fetched.', rows, 200);
  } catch (err) {
    next(err);
  }
});

// GET /api/milk-products/conversions
router.get('/conversions', async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const date = req.query.date as string | undefined;
    const limit = Math.min(parseInt(req.query.limit as string) || 100, 500);
    let result;
    if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
      result = await queryWithRetry(
        `SELECT * FROM butter_ghee_conversions WHERE date::date = $1::date ORDER BY created_at DESC LIMIT $2`,
        [date, limit]
      );
    } else {
      result = await queryWithRetry(
        `SELECT * FROM butter_ghee_conversions ORDER BY date DESC, created_at DESC LIMIT $1`,
        [limit]
      );
    }
    const rows = result.rows.map((r: any) => ({
      id: r.local_id ?? r.id,
      date: r.date,
      butterUsed: Number(r.butter_used || 0),
      gheeProduced: Number(r.ghee_produced || 0),
      notes: r.notes || null,
      createdAt: r.created_at,
    }));
    return ApiResponse.success(res, 'Conversions fetched.', rows, 200);
  } catch (err) {
    next(err);
  }
});

// POST /api/milk-products/stock/milk
router.post('/stock/milk', async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const dateStr = (req.body?.date as string) || new Date().toISOString().slice(0, 10);
    const qty = Number(req.body?.quantity ?? req.body?.milkTotal ?? 0);
    if (!Number.isFinite(qty) || qty <= 0) {
      return ApiResponse.error(res, 'Valid positive quantity is required.', 400);
    }
    const stock = await getOrCreateDailyStock(dateStr);
    const updated = await queryWithRetry(
      `UPDATE milk_product_daily_stocks SET milk_total = milk_total + $1, updated_at = NOW() WHERE id = $2 RETURNING *`,
      [qty, stock.id]
    );
    return ApiResponse.success(res, 'Milk added to daily stock.', mapStockRow(updated.rows[0], dateStr), 200);
  } catch (err) {
    next(err);
  }
});

// POST /api/milk-products/stock/lassi-production
router.post('/stock/lassi-production', async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const dateStr = (req.body?.date as string) || new Date().toISOString().slice(0, 10);
    const qty = Number(req.body?.quantity ?? 0);
    if (!Number.isFinite(qty) || qty <= 0) {
      return ApiResponse.error(res, 'Valid positive quantity is required.', 400);
    }
    const stock = await getOrCreateDailyStock(dateStr);
    const updated = await queryWithRetry(
      `UPDATE milk_product_daily_stocks
       SET lassi_produced = lassi_produced + $1, lassi_remaining = lassi_remaining + $1, updated_at = NOW()
       WHERE id = $2 RETURNING *`,
      [qty, stock.id]
    );
    return ApiResponse.success(res, 'Lassi production recorded.', mapStockRow(updated.rows[0], dateStr), 200);
  } catch (err) {
    next(err);
  }
});

// POST /api/milk-products/stock/butter-production
router.post('/stock/butter-production', async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const dateStr = (req.body?.date as string) || new Date().toISOString().slice(0, 10);
    const qty = Number(req.body?.quantity ?? 0);
    if (!Number.isFinite(qty) || qty <= 0) {
      return ApiResponse.error(res, 'Valid positive quantity is required.', 400);
    }
    const stock = await getOrCreateDailyStock(dateStr);
    const updated = await queryWithRetry(
      `UPDATE milk_product_daily_stocks
       SET butter_produced = butter_produced + $1, butter_closing = butter_closing + $1, updated_at = NOW()
       WHERE id = $2 RETURNING *`,
      [qty, stock.id]
    );
    return ApiResponse.success(res, 'Butter production recorded.', mapStockRow(updated.rows[0], dateStr), 200);
  } catch (err) {
    next(err);
  }
});

// POST /api/milk-products/stock/ghee-production
router.post('/stock/ghee-production', async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const dateStr = (req.body?.date as string) || new Date().toISOString().slice(0, 10);
    const qty = Number(req.body?.quantity ?? 0);
    if (!Number.isFinite(qty) || qty <= 0) {
      return ApiResponse.error(res, 'Valid positive quantity is required.', 400);
    }
    const stock = await getOrCreateDailyStock(dateStr);
    const updated = await queryWithRetry(
      `UPDATE milk_product_daily_stocks
       SET ghee_produced = ghee_produced + $1, ghee_closing = ghee_closing + $1, updated_at = NOW()
       WHERE id = $2 RETURNING *`,
      [qty, stock.id]
    );
    return ApiResponse.success(res, 'Ghee production recorded.', mapStockRow(updated.rows[0], dateStr), 200);
  } catch (err) {
    next(err);
  }
});

// POST /api/milk-products/stock/conversion
router.post('/stock/conversion', async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const dateStr = (req.body?.date as string) || new Date().toISOString().slice(0, 10);
    const butterUsed = Number(req.body?.butterUsed ?? 0);
    const gheeProduced = Number(req.body?.gheeProduced ?? 0);
    const notes = req.body?.notes || null;
    if (!Number.isFinite(butterUsed) || butterUsed <= 0 || !Number.isFinite(gheeProduced) || gheeProduced <= 0) {
      return ApiResponse.error(res, 'Valid positive butterUsed and gheeProduced are required.', 400);
    }
    const stock = await getOrCreateDailyStock(dateStr);
    const updated = await queryWithRetry(
      `UPDATE milk_product_daily_stocks
       SET butter_converted = butter_converted + $1,
           butter_closing = GREATEST(butter_closing - $1, 0),
           ghee_produced = ghee_produced + $2,
           ghee_closing = ghee_closing + $2,
           updated_at = NOW()
       WHERE id = $3 RETURNING *`,
      [butterUsed, gheeProduced, stock.id]
    );
    const maxConv = await queryWithRetry('SELECT COALESCE(MAX(local_id), 0) + 1 AS next_id FROM butter_ghee_conversions');
    const convRes = await queryWithRetry(`
      INSERT INTO butter_ghee_conversions (id, local_id, device_id, date, butter_used, ghee_produced, notes, created_at, updated_at)
      VALUES ($1, $2, 'web-portal', $3::timestamp, $4, $5, $6, NOW(), NOW())
      RETURNING *
    `, [crypto.randomUUID(), maxConv.rows[0]?.next_id || 1, `${dateStr}T00:00:00.000Z`, butterUsed, gheeProduced, notes]);

    return ApiResponse.success(res, 'Butter to ghee conversion recorded.', {
      stock: mapStockRow(updated.rows[0], dateStr),
      conversion: {
        id: convRes.rows[0].local_id ?? convRes.rows[0].id,
        date: convRes.rows[0].date,
        butterUsed: Number(convRes.rows[0].butter_used),
        gheeProduced: Number(convRes.rows[0].ghee_produced),
        notes: convRes.rows[0].notes,
      },
    }, 201);
  } catch (err) {
    next(err);
  }
});

// POST /api/milk-products/stock/day-end-lassi
router.post('/stock/day-end-lassi', async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const dateStr = (req.body?.date as string) || new Date().toISOString().slice(0, 10);
    const remaining = Number(req.body?.remaining ?? req.body?.lassiRemaining ?? 0);
    if (!Number.isFinite(remaining) || remaining < 0) {
      return ApiResponse.error(res, 'Valid non-negative remaining quantity is required.', 400);
    }
    const stock = await getOrCreateDailyStock(dateStr);
    const produced = Number(stock.lassi_produced || 0);
    const sold = Math.max(produced - remaining, 0);
    const updated = await queryWithRetry(
      `UPDATE milk_product_daily_stocks
       SET lassi_remaining = $1, lassi_sold = $2, updated_at = NOW()
       WHERE id = $3 RETURNING *`,
      [remaining, sold, stock.id]
    );
    return ApiResponse.success(res, 'Day-end lassi remaining updated.', mapStockRow(updated.rows[0], dateStr), 200);
  } catch (err) {
    next(err);
  }
});

// POST /api/milk-products/transactions
router.post('/transactions', async (req: CloudAuthRequest, res: Response, next: NextFunction) => {
  try {
    const dateStr = (req.body?.date as string) || new Date().toISOString().slice(0, 10);
    const { product, transactionType, quantity, pricePerUnit, totalAmount, notes } = req.body || {};
    const qty = Number(quantity);
    if (!product || !transactionType || !Number.isFinite(qty) || qty <= 0) {
      return ApiResponse.error(res, 'product, transactionType, and positive quantity are required.', 400);
    }
    const maxRes = await queryWithRetry('SELECT COALESCE(MAX(local_id), 0) + 1 AS next_id FROM milk_product_transactions');
    const unitPrice = pricePerUnit !== undefined && pricePerUnit !== null ? Number(pricePerUnit) : null;
    const total = totalAmount !== undefined && totalAmount !== null
      ? Number(totalAmount)
      : (unitPrice !== null ? money(qty * unitPrice) : null);

    const inserted = await queryWithRetry(`
      INSERT INTO milk_product_transactions (
        id, local_id, device_id, date, product, transaction_type, quantity, price_per_unit, total_amount, notes, created_at, updated_at
      ) VALUES ($1, $2, 'web-portal', $3::timestamp, $4, $5, $6, $7, $8, $9, NOW(), NOW())
      RETURNING *
    `, [crypto.randomUUID(), maxRes.rows[0]?.next_id || 1, `${dateStr}T00:00:00.000Z`, product, transactionType, qty, unitPrice, total, notes || null]);

    const r = inserted.rows[0];
    return ApiResponse.success(res, 'Transaction recorded.', {
      id: r.local_id ?? r.id,
      date: r.date,
      product: r.product,
      transactionType: r.transaction_type,
      quantity: Number(r.quantity),
      pricePerUnit: r.price_per_unit !== null ? Number(r.price_per_unit) : null,
      totalAmount: r.total_amount !== null ? Number(r.total_amount) : null,
      notes: r.notes,
      createdAt: r.created_at,
    }, 201);
  } catch (err) {
    next(err);
  }
});

export default router;
