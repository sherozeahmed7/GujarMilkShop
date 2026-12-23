import { Response, NextFunction } from 'express';
import { prisma } from '../config/database';
import { ApiResponse } from '../utils/apiResponse';
import { AuthenticatedRequest } from '../middleware/auth.middleware';
import { averageInventoryCost } from '../utils/inventoryCost';
import { currentDrawerCash } from '../services/reportCash.service';
import { calculateF2Costs } from '../utils/f2Costing';

const money = (n: number) => Math.round(n * 100) / 100;

function toYMD(d: Date) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}
function dayLabel(dateStr: string) {
  return new Date(dateStr + 'T12:00:00').toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
}
function groupBy<T>(arr: T[], key: (item: T) => string): Record<string, T[]> {
  return arr.reduce((acc, item) => {
    const k = key(item); (acc[k] = acc[k] || []).push(item); return acc;
  }, {} as Record<string, T[]>);
}
function rangeBounds(from: string, to: string) {
  const [fy, fm, fd] = from.split('-').map(Number);
  const [ty, tm, td] = to.split('-').map(Number);
  return { start: new Date(fy, fm - 1, fd, 0, 0, 0, 0), end: new Date(ty, tm - 1, td, 23, 59, 59, 999) };
}
function parseRange(req: AuthenticatedRequest) {
  const today = toYMD(new Date());
  const from = (req.query.from as string) || today;
  const to = (req.query.to as string) || today;
  const toISOEnd = `${to}T23:59:59.999Z`;
  return { from, to, toISOEnd, ...rangeBounds(from, to) };
}
function fillDailyTrend(from: string, to: string, byDate: Record<string, number>) {
  const points: { label: string; value: number }[] = [];
  const cursor = new Date(from + 'T12:00:00');
  const endD = new Date(to + 'T12:00:00');
  while (cursor <= endD) {
    const key = toYMD(cursor);
    points.push({ label: dayLabel(key), value: byDate[key] || 0 });
    cursor.setDate(cursor.getDate() + 1);
  }
  return points;
}

// ── EXPENSES REPORT ───────────────────────────────────────────────────────────
async function fetchBackdatedKhataSummary(start: Date, end: Date) {
  const manualMovements = await prisma.inventoryMovement.findMany({
    where: {
      source: 'Manual Ledger Entry',
      reference: { startsWith: 'sale-' },
      OR: [
        { date: { gte: start, lte: end } },
        { createdAt: { gte: start, lte: end } },
      ],
    },
    select: { reference: true, createdAt: true },
    orderBy: { createdAt: 'desc' },
  });

  const addedAtBySaleId = new Map<number, Date>();
  for (const m of manualMovements) {
    const match = /^sale-(\d+)-/.exec(m.reference || '');
    if (!match) continue;
    const sId = Number(match[1]);
    if (sId > 0 && !addedAtBySaleId.has(sId)) {
      addedAtBySaleId.set(sId, m.createdAt);
    }
  }

  const backdatedSaleIds = Array.from(addedAtBySaleId.keys());
  const backdatedSales: Array<any> = [];
  for (let i = 0; i < backdatedSaleIds.length; i += 500) {
    const chunk = backdatedSaleIds.slice(i, i + 500);
    const rows = await prisma.sale.findMany({
      where: { id: { in: chunk } },
      include: {
        items: true,
        customer: { select: { name: true, phone: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
    backdatedSales.push(...rows.filter((s) => s.status !== 'voided'));
  }

  let totalAmount = 0;
  let totalQty = 0;
  const list = backdatedSales.map((s) => {
    const qty = (s.items || []).reduce((sum: number, item: any) => sum + (Number(item.quantity) || 0), 0);
    totalAmount = money(totalAmount + (Number(s.totalAmount) || 0));
    totalQty = Math.round((totalQty + qty) * 1000) / 1000;
    const addedAt = addedAtBySaleId.get(s.id) || s.createdAt;
    const itemNames = (s.items || []).map((it: any) => it.itemName).join(', ');
    return {
      id: s.id,
      customerId: s.customerId,
      entryDate: toYMD(s.createdAt),
      addedAt: toYMD(addedAt),
      customerName: s.customer?.name || s.customerName || 'Khata Customer',
      customerPhone: s.customer?.phone || s.customerPhone || '',
      itemNames,
      itemsSummary: (s.items || []).map((it: any) => `${it.itemName} (${Number(it.quantity).toFixed(2)} kg)`).join(', '),
      quantity: Math.round(qty * 1000) / 1000,
      totalAmount: money(Number(s.totalAmount) || 0),
    };
  });

  return {
    totalAmount,
    totalQty,
    count: list.length,
    list,
  };
}

async function fetchCustomerAdvanceReport(
  from: string,
  to: string,
  customers: Array<{ id: number; name: string; phone: string | null }>
) {
  const allAdvRows = await prisma.advanceTransaction.findMany({
    where: { partyType: 'customer' },
    orderBy: [{ date: 'desc' }, { id: 'desc' }],
  });

  const customerMap = new Map(customers.map((c) => [c.id, c]));
  const usedSaleIds = Array.from(
    new Set(allAdvRows.filter((r) => r.transactionType === 'ADVANCE_USED' && r.saleId).map((r) => r.saleId!))
  );
  const saleMap = new Map<number, { itemsSummary: string; qty: number }>();
  for (let i = 0; i < usedSaleIds.length; i += 500) {
    const chunk = usedSaleIds.slice(i, i + 500);
    const sales = await prisma.sale.findMany({
      where: { id: { in: chunk } },
      include: { items: true },
    });
    for (const s of sales) {
      const qty = (s.items || []).reduce((sum, it) => sum + (Number(it.quantity) || 0), 0);
      const grouped = new Map<string, { label: string; qty: number; count: number }>();
      for (const it of s.items || []) {
        const raw = (it.itemName || 'Item').trim();
        const key = raw.toLowerCase();
        const label = raw.charAt(0).toUpperCase() + raw.slice(1);
        const prev = grouped.get(key) || { label, qty: 0, count: 0 };
        prev.qty = Math.round((prev.qty + (Number(it.quantity) || 0)) * 1000) / 1000;
        prev.count += 1;
        grouped.set(key, prev);
      }
      const itemsSummary = Array.from(grouped.values())
        .map((g) => `${g.label}: ${g.qty.toFixed(2)} kg${g.count > 1 ? ` (${g.count}×)` : ''}`)
        .join(', ');
      saleMap.set(s.id, { itemsSummary, qty: Math.round(qty * 1000) / 1000 });
    }
  }

  const byCustomer = new Map<
    number,
    {
      customerId: number;
      customerName: string;
      customerPhone: string;
      periodAdvanceReceived: number;
      totalAdvanceReceived: number;
      totalAdvanceUsed: number;
      remainingAdvance: number;
      milkSentQty: number;
      deliveries: Array<{ date: string; saleId: number | null; itemsSummary: string; quantity: number; amount: number }>;
    }
  >();

  let periodTotalReceived = 0;
  let periodTotalUsed = 0;

  for (const row of allAdvRows) {
    if (!row.customerId) continue;
    const cust = customerMap.get(row.customerId);
    let entry = byCustomer.get(row.customerId);
    if (!entry) {
      entry = {
        customerId: row.customerId,
        customerName: cust?.name || `Customer #${row.customerId}`,
        customerPhone: cust?.phone || '',
        periodAdvanceReceived: 0,
        totalAdvanceReceived: 0,
        totalAdvanceUsed: 0,
        remainingAdvance: 0,
        milkSentQty: 0,
        deliveries: [],
      };
      byCustomer.set(row.customerId, entry);
    }

    const inPeriod = row.date >= from && row.date <= to;
    if (row.transactionType === 'ADVANCE_IN') {
      entry.totalAdvanceReceived = money(entry.totalAdvanceReceived + row.amount);
      if (inPeriod) {
        entry.periodAdvanceReceived = money(entry.periodAdvanceReceived + row.amount);
        periodTotalReceived = money(periodTotalReceived + row.amount);
      }
    } else if (row.transactionType === 'ADVANCE_USED') {
      entry.totalAdvanceUsed = money(entry.totalAdvanceUsed + row.amount);
      if (inPeriod) {
        periodTotalUsed = money(periodTotalUsed + row.amount);
      }
      const saleInfo = row.saleId ? saleMap.get(row.saleId) : undefined;
      const qty = saleInfo?.qty || 0;
      entry.milkSentQty = Math.round((entry.milkSentQty + qty) * 1000) / 1000;
      entry.deliveries.push({
        date: row.date,
        saleId: row.saleId,
        itemsSummary: saleInfo?.itemsSummary || row.notes || 'Milk / Sale',
        quantity: qty,
        amount: money(row.amount),
      });
    }
  }

  const list = Array.from(byCustomer.values()).map((c) => ({
    ...c,
    remainingAdvance: money(Math.max(0, c.totalAdvanceReceived - c.totalAdvanceUsed)),
  }));
  list.sort((a, b) => b.totalAdvanceReceived - a.totalAdvanceReceived);

  return {
    totalAdvanceReceived: periodTotalReceived,
    totalAdvanceUsed: periodTotalUsed,
    totalRemainingAdvance: money(list.reduce((s, c) => s + c.remainingAdvance, 0)),
    allTimeAdvanceReceived: money(list.reduce((s, c) => s + c.totalAdvanceReceived, 0)),
    customers: list,
  };
}

export class ReportsController {
  static async expenses(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      const { from, to, start, end } = parseRange(req);
      const today = toYMD(new Date());
      const weekStart = toYMD(new Date(new Date().setDate(new Date().getDate() - 6)));
      const monthStart = toYMD(new Date(new Date().getFullYear(), new Date().getMonth(), 1));

      const typeParam = req.query.type ? String(req.query.type).toUpperCase() : undefined;
      // type can be 'SHOP', 'PERSONAL', or 'COMBINED' / undefined (all)

      const [allExp, periodExp] = await Promise.all([
        prisma.expense.findMany({
          orderBy: [{ date: 'desc' }, { id: 'desc' }],
          include: { payments: true },
        }),
        prisma.expense.findMany({
          where: {
            date: { gte: from, lte: to },
            ...(typeParam && typeParam !== 'COMBINED' ? { expenseType: typeParam } : {}),
          },
          orderBy: [{ date: 'desc' }, { id: 'desc' }],
          include: { payments: true },
        }),
      ]);

      // Metrics for the active filtered rows
      const totalAmount = money(periodExp.reduce((s, e) => s + (e.amount || e.netExpense || 0), 0));
      const totalPaid = money(periodExp.reduce((s, e) => s + (e.paidAmount || 0), 0));
      const totalRemaining = money(periodExp.reduce((s, e) => s + (e.remaining || 0), 0));

      const catTotals: Record<string, number> = {};
      const byDate: Record<string, number> = {};
      for (const e of periodExp) {
        const amt = money(e.amount || e.netExpense || 0);
        catTotals[e.category] = money((catTotals[e.category] || 0) + amt);
        byDate[e.date] = money((byDate[e.date] || 0) + amt);
      }
      const byCategory = Object.entries(catTotals).map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value);
      const topCategory = byCategory[0]?.label || '—';

      const fmtAmt = (list: typeof allExp) => list.reduce((s, e) => s + (e.amount || e.netExpense || 0), 0);

      // Separate Shop and Personal stats for the selected period
      const periodShop = periodExp.filter(e => (e.expenseType || 'SHOP') === 'SHOP');
      const periodPersonal = periodExp.filter(e => e.expenseType === 'PERSONAL');

      const shopTotal = money(periodShop.reduce((s, e) => s + (e.amount || e.netExpense || 0), 0));
      const shopPaid = money(periodShop.reduce((s, e) => s + (e.paidAmount || 0), 0));
      const shopRemaining = money(periodShop.reduce((s, e) => s + (e.remaining || 0), 0));

      const personalTotal = money(periodPersonal.reduce((s, e) => s + (e.amount || 0), 0));
      const personalReceived = money(periodPersonal.reduce((s, e) => s + (e.paidAmount || 0), 0));
      const personalRemaining = money(periodPersonal.reduce((s, e) => s + (e.remaining || 0), 0));

      return ApiResponse.success(res, 'Expenses report.', {
        summary: {
          totalExpenses: periodExp.length,
          totalAmount,
          totalPaid,
          totalRemaining,
          avgExpense: periodExp.length ? money(totalAmount / periodExp.length) : 0,
          todayAmount: money(fmtAmt(allExp.filter(e => e.date === today && (!typeParam || typeParam === 'COMBINED' || e.expenseType === typeParam)))),
          thisWeekAmount: money(fmtAmt(allExp.filter(e => e.date >= weekStart && (!typeParam || typeParam === 'COMBINED' || e.expenseType === typeParam)))),
          thisMonthAmount: money(fmtAmt(allExp.filter(e => e.date >= monthStart && (!typeParam || typeParam === 'COMBINED' || e.expenseType === typeParam)))),
          cashExpenses: totalPaid,
          topCategory,
          // Segmented breakdowns for Combined view
          shopExpenses: shopTotal,
          shopPaid,
          shopRemaining,
          personalExpenses: personalTotal,
          personalReceived,
          personalRemaining,
        },
        expenses: periodExp.map(e => ({
          id: String(e.id),
          date: e.date,
          category: e.category,
          description: e.description || e.category,
          amount: money(e.amount || e.netExpense || 0),
          paidAmount: money(e.paidAmount || 0),
          remaining: money(e.remaining || 0),
          paymentMethod: 'Cash',
          addedBy: e.addedBy,
          expenseType: e.expenseType || 'SHOP',
          status: e.remaining <= 0 ? 'Settled' : e.paidAmount > 0 ? 'Partial' : 'Pending',
        })),
        byCategory,
        dailyTrend: fillDailyTrend(from, to, byDate),
      });
    } catch (err) { next(err); }
  }

  // ── RETURNS REPORT ──────────────────────────────────────────────────────────
  static async returns(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      const { from, to } = parseRange(req);

      const returns = await prisma.return.findMany({
        where: { date: { gte: from, lte: to } },
        include: { items: true },
        orderBy: { createdAt: 'desc' },
      });

      const returnAmount = money(returns.reduce((s, r) => s + r.refundAmount, 0));
      const cashRefunds = money(returns.filter(r => r.paymentMethod === 'Cash').reduce((s, r) => s + r.refundAmount, 0));
      const byDate: Record<string, number> = {};
      const byCat: Record<string, number> = {};
      const byReason: Record<string, number> = {};

      for (const r of returns) {
        byDate[r.date] = money((byDate[r.date] || 0) + r.refundAmount);
        byCat['General'] = money((byCat['General'] || 0) + r.refundAmount);
        byReason[r.reason] = (byReason[r.reason] || 0) + 1;
      }

      return ApiResponse.success(res, 'Returns report.', {
        summary: {
          totalReturns: returns.length,
          returnAmount,
          cashRefunds,
          creditRefunds: money(returnAmount - cashRefunds),
          returnedBills: returns.length,
          returnedItems: returns.reduce((s, r) => s + (r.items?.length || 0), 0),
        },
        returns: returns.map(r => ({
          id: `RET-${String(r.id).padStart(4, '0')}`,
          originalSaleId: r.billNumber,
          date: r.date,
          customer: r.customer,
          items: r.items?.length || 0,
          amount: r.refundAmount,
          refundMethod: r.paymentMethod === 'Cash' ? 'Cash' : 'Credit Adjustment',
          reason: r.reason,
          createdBy: r.processedBy,
          status: r.status,
        })),
        dailyTrend: fillDailyTrend(from, to, byDate),
        byCategory: Object.entries(byCat).map(([label, value]) => ({ label, value })),
        byReason: Object.entries(byReason).map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value),
      });
    } catch (err) { next(err); }
  }

  // ── SHIFTS REPORT ───────────────────────────────────────────────────────────
  static async shifts(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      const { from, to, start, end } = parseRange(req);

      const shifts = await prisma.shift.findMany({
        where: {
          OR: [
            { shiftDate: { gte: from, lte: to } },
            { openedAt: { gte: start, lte: end } },
          ],
        },
        include: { openedBy: true, closedBy: true },
        orderBy: { openedAt: 'desc' },
      });

      if (shifts.length === 0) {
        return ApiResponse.success(res, 'Shifts report.', {
          summary: {
            totalShifts: 0,
            openShifts: 0,
            closedShifts: 0,
            totalHours: 0,
            openingCash: 0,
            expectedCash: 0,
            countedCash: 0,
            totalVariance: 0,
          },
          shifts: [],
          salesByShift: [],
          byCashier: [],
          varianceByShift: [],
        });
      }

      const shiftIds = shifts.map(s => s.id);
      const earliestOpened = shifts.reduce((min, s) => s.openedAt < min ? s.openedAt : min, shifts[0].openedAt);
      const latestClosed = shifts.reduce((max, s) => {
        const c = s.closedAt ?? new Date();
        return c > max ? c : max;
      }, shifts[0].closedAt ?? new Date());

      // Fetch all sales, expense payments, supplier cash payments, and cash returns in shift windows
      const [allSalesInRange, allExpensePayments, allSupplierPayments, allReturns] = await Promise.all([
        prisma.sale.findMany({
          where: { createdAt: { gte: earliestOpened, lte: latestClosed } },
          include: { payments: true },
        }),
        prisma.expensePayment.findMany({ where: { shiftId: { in: shiftIds } } }),
        prisma.supplierPayment.findMany({ where: { shiftId: { in: shiftIds }, method: 'cash' } }),
        prisma.return.findMany({
          where: { createdAt: { gte: earliestOpened, lte: latestClosed }, paymentMethod: 'Cash' },
        }),
      ]);

      // Map sales and outflows to their shift windows in-memory (no extra DB round trips)
      const shiftRows = shifts.map((s) => {
        const shiftEnd = s.closedAt ?? new Date();
        const sales = allSalesInRange.filter(
          (sale) => sale.createdAt >= s.openedAt && sale.createdAt <= shiftEnd
        );
        let cashSales = 0;
        for (const sale of sales) {
          const cashPmts = (sale.payments || []).filter(p => p.method === 'cash');
          if (cashPmts.length > 0) {
            cashSales += cashPmts.reduce((sum, p) => sum + (p.amount || 0), 0);
          } else if (sale.saleType === 'walk_in') {
            cashSales += (sale.paidAmount || sale.totalAmount || 0);
          } else if (sale.saleType === 'split') {
            cashSales += (sale.paidAmount || 0);
          }
        }

        const expPayments = allExpensePayments.filter(ep => ep.shiftId === s.id);
        const supPayments = allSupplierPayments.filter(sp => sp.shiftId === s.id);
        const rets = allReturns.filter(r => r.createdAt >= s.openedAt && r.createdAt <= shiftEnd);

        const expensePaidTotal = expPayments.reduce((sum, ep) => sum + ep.amount, 0);
        const supplierCashOut = supPayments.reduce((sum, sp) => sum + sp.amount, 0);
        const refundsTotal = rets.reduce((sum, r) => sum + r.refundAmount, 0);

        const cashIn = money(cashSales);
        const cashOut = money(expensePaidTotal + supplierCashOut + refundsTotal);
        const calculatedExpected = money(s.openingCash + cashIn - cashOut);
        const expectedCash = s.status === 'Open' ? calculatedExpected : (s.expectedCash || calculatedExpected);
        const countedCash = s.countedCash ?? (s.status === 'Open' ? calculatedExpected : 0);
        const variance = s.difference ?? money(countedCash - expectedCash);

        const durationH = s.closedAt
          ? Math.round((s.closedAt.getTime() - s.openedAt.getTime()) / 3600000)
          : Math.round((new Date().getTime() - s.openedAt.getTime()) / 3600000);

        return {
          id: `SHIFT-${s.shiftDate}`,
          date: s.shiftDate,
          openedBy: s.openedBy.name || s.openedBy.email,
          openTime: s.openedAt.toISOString(),
          closedBy: ((s.closedById == null && s.status === 'Closed') || (s.closingNotes || '').toLowerCase().includes('auto-close') || (s.closingNotes || '').toLowerCase().includes('midnight')) ? '—' : (s.closedBy?.name || s.closedBy?.email || '—'),
          closeTime: s.closedAt?.toISOString() || '',
          openingCash: money(s.openingCash),
          cashSales: money(cashSales),
          expectedCash: money(expectedCash),
          countedCash: money(countedCash),
          variance: money(variance),
          durationHours: durationH,
          status: s.status,
        };
      });

      const cashierMap: Record<string, { sales: number; hours: number; shifts: number }> = {};
      for (const s of shiftRows) {
        if (!cashierMap[s.openedBy]) cashierMap[s.openedBy] = { sales: 0, hours: 0, shifts: 0 };
        cashierMap[s.openedBy].sales += s.cashSales;
        cashierMap[s.openedBy].hours += s.durationHours;
        cashierMap[s.openedBy].shifts += 1;
      }

      return ApiResponse.success(res, 'Shifts report.', {
        summary: {
          totalShifts: shiftRows.length,
          openShifts: shiftRows.filter(s => s.status === 'Open').length,
          closedShifts: shiftRows.filter(s => s.status === 'Closed').length,
          totalHours: shiftRows.reduce((s, r) => s + r.durationHours, 0),
          openingCash: shiftRows.length ? shiftRows[shiftRows.length - 1].openingCash : 0,
          expectedCash: money(shiftRows.reduce((s, r) => s + r.expectedCash, 0)),
          countedCash: money(shiftRows.reduce((s, r) => s + r.countedCash, 0)),
          totalVariance: money(shiftRows.reduce((s, r) => s + Math.abs(r.variance), 0)),
        },
        shifts: shiftRows,
        salesByShift: shiftRows.slice(0, 10).map(s => ({ label: s.id, value: s.cashSales })),
        byCashier: Object.entries(cashierMap).map(([label, d]) => ({ label, value: d.sales })),
        varianceByShift: shiftRows.slice(0, 10).map(s => ({ label: s.id, value: Math.abs(s.variance) })),
      });
    } catch (err) { next(err); }
  }

  // ── CASH REGISTER REPORT ────────────────────────────────────────────────────
  static async cashRegister(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      const { from, to, start, end } = parseRange(req);

      const shifts = await prisma.shift.findMany({
        where: {
          OR: [
            { shiftDate: { gte: from, lte: to } },
            { openedAt: { gte: start, lte: end } },
          ],
        },
        include: { openedBy: true, closedBy: true },
        orderBy: { openedAt: 'asc' },
      });

      if (shifts.length === 0) {
        return ApiResponse.success(res, 'Cash register report.', { summary: {}, history: [], movementData: [] });
      }

      const shiftIds = shifts.map(s => s.id);
      const shiftDates = [...new Set(shifts.map(s => s.shiftDate))];
      const rangeStart = shifts[0].openedAt;
      const rangeEnd = shifts[shifts.length - 1].closedAt ?? new Date();

      // --- PERFORMANCE FIX: 5 bulk queries instead of 4*N per-shift queries ---
      const [allSales, allExpensePayments, allDateExpenses, allSupplierPayments, allReturns] = await Promise.all([
        prisma.sale.findMany({
          where: { createdAt: { gte: rangeStart, lte: rangeEnd } },
          include: { payments: true },
        }),
        prisma.expensePayment.findMany({ where: { shiftId: { in: shiftIds } } }),
        prisma.expense.findMany({ where: { date: { in: shiftDates } } }),
        prisma.supplierPayment.findMany({ where: { shiftId: { in: shiftIds }, method: 'cash' } }),
        prisma.return.findMany({ where: { date: { in: shiftDates }, paymentMethod: 'Cash' } }),
      ]);

      // Group lookup maps for O(1) per-shift access
      const expPayByShift = new Map<number, typeof allExpensePayments>();
      for (const ep of allExpensePayments) {
        const arr = expPayByShift.get(ep.shiftId!) || [];
        arr.push(ep); expPayByShift.set(ep.shiftId!, arr);
      }
      const dateExpByDate = new Map<string, typeof allDateExpenses>();
      for (const e of allDateExpenses) {
        const arr = dateExpByDate.get(e.date) || [];
        arr.push(e); dateExpByDate.set(e.date, arr);
      }
      const supPayByShift = new Map<number, typeof allSupplierPayments>();
      for (const sp of allSupplierPayments) {
        const arr = supPayByShift.get(sp.shiftId!) || [];
        arr.push(sp); supPayByShift.set(sp.shiftId!, arr);
      }
      const returnsByDate = new Map<string, typeof allReturns>();
      for (const r of allReturns) {
        const arr = returnsByDate.get(r.date) || [];
        arr.push(r); returnsByDate.set(r.date, arr);
      }

      // Build history rows entirely in-memory
      const history = shifts.map((s) => {
        const shiftEnd = s.closedAt ?? new Date();

        // 1. Cash sales during shift window
        const sales = allSales.filter(sale => sale.createdAt >= s.openedAt && sale.createdAt <= shiftEnd);
        let cashSales = 0;
        for (const sale of sales) {
          const cashPmts = (sale.payments || []).filter(p => p.method === 'cash');
          if (cashPmts.length > 0) {
            cashSales += cashPmts.reduce((sum, p) => sum + (p.amount || 0), 0);
          } else if (sale.saleType === 'walk_in') {
            cashSales += (sale.paidAmount || sale.totalAmount || 0);
          } else if (sale.saleType === 'split') {
            cashSales += (sale.paidAmount || 0);
          }
        }

        const expensePayments = expPayByShift.get(s.id) || [];
        const dateExpenses = dateExpByDate.get(s.shiftDate) || [];
        const supplierCashPayments = supPayByShift.get(s.id) || [];
        const returnsList = returnsByDate.get(s.shiftDate) || [];

        const expensePaidTotal = expensePayments.length > 0
          ? expensePayments.reduce((sum, ep) => sum + ep.amount, 0)
          : (s.status === 'Open' ? 0 : dateExpenses.reduce((sum, e) => sum + e.netExpense, 0));
        const supplierCashOut = supplierCashPayments.reduce((sum, sp) => sum + sp.amount, 0);
        const refundsTotal = s.status === 'Open'
          ? allReturns.filter(r => r.createdAt >= s.openedAt && r.createdAt <= shiftEnd).reduce((sum, r) => sum + r.refundAmount, 0)
          : returnsList.reduce((sum, r) => sum + r.refundAmount, 0);

        const cashIn = money(cashSales);
        const cashOut = money(expensePaidTotal + supplierCashOut + refundsTotal);
        const calculatedExpected = money(s.openingCash + cashIn - cashOut);
        const expectedCash = s.status === 'Open' ? calculatedExpected : (s.expectedCash || calculatedExpected);
        const countedCash = s.countedCash ?? (s.status === 'Open' ? calculatedExpected : 0);
        const variance = s.difference ?? money(countedCash - expectedCash);

        return {
          id: `REG-${s.shiftDate}`,
          date: s.shiftDate,
          cashier: s.openedBy?.name || s.openedBy?.email || 'Admin',
          openingCash: money(s.openingCash),
          cashSales: money(cashSales),
          cashIn,
          cashOut,
          expenses: money(expensePaidTotal + supplierCashOut),
          refunds: money(refundsTotal),
          expectedCash: money(expectedCash),
          countedCash: money(countedCash),
          variance: money(variance),
          closingCash: money(countedCash),
          status: Math.abs(variance) < 1 ? 'Balanced' : 'Variance',
        };
      });

      const totals = {
        openingCash: history.length ? history[0].openingCash : 0,
        cashSales: money(history.reduce((s, r) => s + r.cashSales, 0)),
        cashIn: money(history.reduce((s, r) => s + r.cashIn, 0)),
        cashOut: money(history.reduce((s, r) => s + r.cashOut, 0)),
        expenses: money(history.reduce((s, r) => s + r.expenses, 0)),
        refunds: money(history.reduce((s, r) => s + r.refunds, 0)),
        expectedCash: money(history.reduce((s, r) => s + r.expectedCash, 0)),
        countedCash: money(history.reduce((s, r) => s + r.countedCash, 0)),
        variance: money(history.reduce((s, r) => s + r.variance, 0)),
        closingCash: history.length ? history[history.length - 1].closingCash : 0,
      };

      const movementData = [...history].slice(0, 14).map(r => ({
        label: dayLabel(r.date),
        cashIn: r.cashIn,
        cashOut: r.cashOut,
        expected: r.expectedCash,
        actual: r.countedCash,
      }));

      return ApiResponse.success(res, 'Cash register report.', { summary: totals, history, movementData });
    } catch (err) { next(err); }
  }

  // ── CUSTOMER REPORT ─────────────────────────────────────────────────────────
  static async customers(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      const { from, to } = parseRange(req);
      const fromDate = new Date(from + 'T00:00:00');
      const toDate = new Date(to + 'T23:59:59');

      // --- PERFORMANCE FIX: load customers lightweight, fetch sales separately ---
      // Loading ALL sales for ALL customers via include was scanning the entire Sale table.
      // Instead we run 2 bounded queries and join in-memory.
      const [customers, periodSalesRaw, allOutstandingSales, backdatedKhataSummary] = await Promise.all([
        prisma.customer.findMany({ orderBy: { name: 'asc' } }),
        // Period sales with payments (only for the requested date window)
        prisma.sale.findMany({
          where: { customerId: { not: null }, createdAt: { gte: fromDate, lte: toDate } },
          select: { id: true, customerId: true, totalAmount: true, paidAmount: true, createdAt: true },
        }),
        // Outstanding balances: only unpaid sales, not time-bounded
        prisma.sale.findMany({
          where: { customerId: { not: null }, remainingBalance: { gt: 0 } },
          select: { customerId: true, remainingBalance: true },
        }),
        fetchBackdatedKhataSummary(fromDate, toDate),
      ]);

      // Build lookup maps indexed by customerId
      const periodSalesByCustomer = new Map<number, typeof periodSalesRaw>();
      for (const s of periodSalesRaw) {
        const arr = periodSalesByCustomer.get(s.customerId!) || [];
        arr.push(s); periodSalesByCustomer.set(s.customerId!, arr);
      }
      const outstandingByCustomer = new Map<number, number>();
      for (const s of allOutstandingSales) {
        outstandingByCustomer.set(s.customerId!, (outstandingByCustomer.get(s.customerId!) || 0) + s.remainingBalance);
      }

      const rows = customers.map(c => {
        const cSales = periodSalesByCustomer.get(c.id) || [];
        const totalSales = money(cSales.reduce((s, x) => s + x.totalAmount, 0));
        const paid = money(cSales.reduce((s, x) => s + x.paidAmount, 0));
        const outstanding = money(outstandingByCustomer.get(c.id) || 0);
        const lastSale = cSales.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
        return {
          id: c.id, name: c.name, phone: c.phone || '',
          totalSales, paid, credit: totalSales, outstanding,
          lastPurchase: lastSale?.createdAt.toISOString() || c.updatedAt.toISOString(),
          isActive: c.status === 'active',
        };
      }).filter(c => c.totalSales > 0 || c.outstanding > 0);

      rows.sort((a, b) => b.totalSales - a.totalSales);

      const byDate: Record<string, number> = {};
      for (const s of periodSalesRaw) {
        const key = toYMD(s.createdAt);
        byDate[key] = money((byDate[key] || 0) + s.totalAmount);
      }

      const periodOnlinePaymentsRaw = await prisma.payment.findMany({
        where: {
          createdAt: { gte: from, lte: to },
        },
        include: {
          sale: {
            include: {
              customer: { select: { id: true, name: true, phone: true } },
              createdBy: { select: { id: true, name: true, role: true } },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      });

      const onlineMethods = new Set(['online', 'easypaisa', 'raast', 'bank', 'bank_transfer', 'jazzcash']);
      const onlinePayments = periodOnlinePaymentsRaw.filter((p) =>
        onlineMethods.has((p.method || '').toLowerCase())
      );

      const onlineByCustomer = new Map<number, {
        customerId: number;
        customerName: string;
        customerPhone: string;
        totalAmount: number;
        count: number;
        lastPaymentDate: string;
      }>();

      for (const p of onlinePayments) {
        const custId = p.sale?.customerId || 0;
        const existing = onlineByCustomer.get(custId) || {
          customerId: custId,
          customerName: p.sale?.customer?.name || 'Walk-in Customer',
          customerPhone: p.sale?.customer?.phone || '',
          totalAmount: 0,
          count: 0,
          lastPaymentDate: p.createdAt.toISOString(),
        };
        existing.totalAmount = money(existing.totalAmount + Number(p.amount || 0));
        existing.count += 1;
        if (p.createdAt.toISOString() > existing.lastPaymentDate) {
          existing.lastPaymentDate = p.createdAt.toISOString();
        }
        onlineByCustomer.set(custId, existing);
      }

      const onlineCustomers = Array.from(onlineByCustomer.values()).sort(
        (a, b) => b.totalAmount - a.totalAmount
      );
      const onlineTotalAmount = money(onlineCustomers.reduce((s, c) => s + c.totalAmount, 0));

      const onlineTransactions = onlinePayments.map((p) => ({
        id: p.id,
        customerId: p.sale?.customerId || 0,
        customerName: p.sale?.customer?.name || 'Walk-in Customer',
        customerPhone: p.sale?.customer?.phone || '',
        amount: money(Number(p.amount || 0)),
        method: p.method || 'online',
        role: p.sale?.createdBy?.role || 'USER',
        recordedBy: p.sale?.createdBy?.name || 'Admin',
        createdAt: p.createdAt.toISOString(),
      }));

      return ApiResponse.success(res, 'Customer report.', {
        summary: {
          totalCustomers: customers.length,
          activeCustomers: customers.filter(c => c.status === 'active').length,
          totalCustomerSales: money(rows.reduce((s, c) => s + c.totalSales, 0)),
          totalCollected: money(rows.reduce((s, c) => s + c.paid, 0)),
          totalOutstanding: money(rows.reduce((s, c) => s + c.outstanding, 0)),
          creditSales: money(rows.reduce((s, c) => s + c.credit, 0)),
          customerReturns: 0,
        },
        customers: rows,
        backdatedKhataSummary,
        advanceSummary: await fetchCustomerAdvanceReport(from, to, customers),
        onlineSummary: {
          totalAmount: onlineTotalAmount,
          count: onlinePayments.length,
          customers: onlineCustomers,
          transactions: onlineTransactions,
        },
        trendData: fillDailyTrend(from, to, byDate),
        topCustomers: rows.slice(0, 5).map(c => ({ label: c.name.split(' ')[0], value: c.totalSales })),
        outstandingChart: rows.filter(c => c.outstanding > 0).map(c => ({ label: c.name.split(' ')[0], value: c.outstanding })),
      });
    } catch (err) { next(err); }
  }

  // ── SUPPLIER REPORT ─────────────────────────────────────────────────────────
  static async suppliers(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      const { from, to } = parseRange(req);
      const suppliers = await prisma.supplier.findMany({
        include: {
          collections: { where: { date: { gte: from, lte: to } } },
          payments: { where: { date: { gte: from, lte: to } } },
        },
        orderBy: { name: 'asc' },
      });

      const rows = suppliers.map(s => {
        const totalPurchases = money(s.collections.reduce((sum, c) => sum + c.amount, 0));
        const paid = money(s.payments.reduce((sum, p) => sum + p.amount, 0));
        const outstanding = money(Math.max(0, totalPurchases - paid));
        const allDates = [...s.collections.map(c => c.date), ...s.payments.map(p => p.date)].sort().reverse();
        return {
          id: String(s.id), name: s.name, phone: s.phone || '',
          totalPurchases, paid,
          returns: 0,
          incentives: 0,
          outstanding,
          lastTransaction: allDates[0] ? new Date(allDates[0] + 'T12:00:00').toISOString() : s.updatedAt.toISOString(),
          status: outstanding <= 0 ? 'Cleared' : 'Pending',
        };
      });

      return ApiResponse.success(res, 'Supplier report.', {
        summary: {
          totalSuppliers: rows.length,
          totalPurchases: money(rows.reduce((s, r) => s + r.totalPurchases, 0)),
          totalPaid: money(rows.reduce((s, r) => s + r.paid, 0)),
          totalPayable: money(rows.reduce((s, r) => s + r.outstanding, 0)),
          totalReturns: 0,
          totalIncentives: 0,
          outstandingBalance: money(rows.reduce((s, r) => s + r.outstanding, 0)),
        },
        suppliers: rows,
        purchasesBySupplier: rows.map(r => ({ label: r.name.split(' ')[0], value: r.totalPurchases })),
        outstandingBySupplier: rows.filter(r => r.outstanding > 0).map(r => ({ label: r.name.split(' ')[0], value: r.outstanding })),
      });
    } catch (err) { next(err); }
  }

  // ── INVENTORY REPORT ────────────────────────────────────────────────────────
  static async inventory(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      const fromQuery = req.query.from as string | undefined;
      const toQuery = req.query.to as string | undefined;
      const supplierQuery = req.query.supplierId as string | undefined || req.query.supplier as string | undefined;

      const from = fromQuery;
      const to = toQuery;
      const isAllTime = !from && !to;

      // ── Build UTC DateTime bounds from YYYY-MM-DD strings (PKT = UTC+5) ──
      // A local calendar day in PKT: 00:00:00 PKT = previous day 19:00:00 UTC
      //                              23:59:59 PKT = same day 18:59:59 UTC
      // We subtract 5 hours to convert PKT midnight→UTC.
      let movementStart: Date | undefined;
      let movementEnd: Date | undefined;
      if (!isAllTime) {
        if (from) {
          // Start of day in PKT: YYYY-MM-DD 00:00:00 PKT = YYYY-MM-DD−1 19:00:00 UTC
          const d = new Date(from + 'T00:00:00+05:00');
          movementStart = d;
        }
        if (to) {
          // End of day in PKT: YYYY-MM-DD 23:59:59.999 PKT = YYYY-MM-DD 18:59:59.999 UTC
          const d = new Date(to + 'T23:59:59.999+05:00');
          movementEnd = d;
        }
      }

      // ── Build movement filter (date + optional supplier) ──
      const whereMovements: any = {};
      if (!isAllTime) {
        whereMovements.date = {};
        if (movementStart) whereMovements.date.gte = movementStart;
        if (movementEnd) whereMovements.date.lte = movementEnd;
      }
      let supplierIdFilter: number | undefined;
      if (supplierQuery && supplierQuery !== 'All') {
        const supIdNum = Number(supplierQuery);
        if (!Number.isNaN(supIdNum) && supIdNum > 0) {
          supplierIdFilter = supIdNum;
        }
      }
      // For supplier filter on movements: only filter STOCK_IN by supplier
      // (SALEs have no supplierId — we show all movements for the product in period)
      // We do NOT restrict non-STOCK_IN movements by supplier to show full product activity

      // ── Supplier collection filter (for milk rate calc) ──
      const whereCollections: any = {
        quantity: { gt: 0 },
        rate: { gt: 0 },
      };
      if (!isAllTime) {
        if (from) whereCollections.date = { ...(whereCollections.date || {}), gte: from };
        if (to) whereCollections.date = { ...(whereCollections.date || {}), lte: to };
      }
      if (supplierIdFilter) {
        whereCollections.supplierId = supplierIdFilter;
      } else if (supplierQuery && supplierQuery !== 'All') {
        whereCollections.supplier = { name: supplierQuery };
      }

      const [products, rate, supplierCollections, allSuppliers, periodMovementsRaw] = await Promise.all([
        prisma.inventoryProduct.findMany({
          where: { isActive: true },
          include: {
            movements: {
              orderBy: { date: 'asc' },
            },
          },
          orderBy: { name: 'asc' },
        }),
        prisma.dailyRate.findFirst({ orderBy: { id: 'desc' } }),
        prisma.supplierCollection.findMany({
          where: whereCollections,
          select: {
            id: true,
            date: true,
            shift: true,
            milkType: true,
            quantity: true,
            rate: true,
            amount: true,
            supplierId: true,
            supplier: { select: { id: true, name: true, code: true } },
          },
          orderBy: [{ date: 'desc' }, { id: 'desc' }],
        }),
        prisma.supplier.findMany({
          where: { isActive: true },
          select: { id: true, name: true, code: true },
          orderBy: { name: 'asc' },
        }),
        prisma.inventoryMovement.findMany({
          where: Object.keys(whereMovements).length > 0 ? whereMovements : undefined,
          select: {
            productId: true,
            movementType: true,
            quantity: true,
            unitCost: true,
            supplierId: true,
            date: true,
          },
          orderBy: { date: 'asc' },
        }),
      ]);

      // Map period movements by productId
      const periodMovementsByProduct: Record<number, typeof periodMovementsRaw> = {};
      for (const m of periodMovementsRaw) {
        if (!periodMovementsByProduct[m.productId]) {
          periodMovementsByProduct[m.productId] = [];
        }
        periodMovementsByProduct[m.productId].push(m);
      }

      // Calculate dynamic weighted average milk purchase rate from supplier collections inside selected filter
      let totalMilkQty = 0;
      let totalMilkCost = 0;
      for (const sc of supplierCollections) {
        const q = sc.quantity || 0;
        const r = sc.rate || 0;
        totalMilkQty += q;
        totalMilkCost += q * r;
      }
      const supplierMilkAvgCost = totalMilkQty > 0 ? money(totalMilkCost / totalMilkQty) : 0;

      const rows = products.map(p => {
        // Actual current stock-on-hand = ALL lifetime cumulative movements
        const currentStock = money(p.movements.reduce((s, m) => s + m.quantity, 0));

        // Opening stock before the selected date filter
        const openingStock = isAllTime || !movementStart
          ? 0
          : money(p.movements.filter(m => m.date < movementStart!).reduce((s, m) => s + m.quantity, 0));

        // Period movements for this product within selected date filter
        const pMoves = periodMovementsByProduct[p.id] || [];
        const periodReturns = money(
          pMoves.filter(m => m.movementType === 'RETURN').reduce((s, m) => s + m.quantity, 0)
        );
        const periodStockIn = money(
          pMoves.filter(m => m.quantity > 0 && m.movementType !== 'RETURN').reduce((s, m) => s + m.quantity, 0)
        );
        const periodSales = money(
          Math.abs(pMoves.filter(m => m.movementType === 'SALE').reduce((s, m) => s + m.quantity, 0))
        );
        const periodStockOut = money(
          Math.abs(pMoves.filter(m => m.quantity < 0).reduce((s, m) => s + m.quantity, 0))
        );
        const periodNetMovement = money(
          pMoves.reduce((s, m) => s + m.quantity, 0)
        );

        // Remaining (closing) stock as of the end of the selected filter
        const remainingStock = isAllTime
          ? currentStock
          : money(openingStock + periodNetMovement);

        // Period purchase cost calculation
        const periodStockInRows = pMoves.filter(m => m.movementType === 'STOCK_IN' && m.unitCost && m.unitCost > 0);
        const periodStockInQty = periodStockInRows.reduce((s, m) => s + m.quantity, 0);
        const periodStockInCost = periodStockInRows.reduce((s, m) => s + m.quantity * (m.unitCost || 0), 0);
        const periodWeightedCost = periodStockInQty > 0 ? money(periodStockInCost / periodStockInQty) : 0;

        // Lifetime stock in weighted cost (fallback for products without period stock-in)
        const allStockInRows = p.movements.filter(m => m.movementType === 'STOCK_IN' && m.unitCost && m.unitCost > 0);
        const allStockInQty = allStockInRows.reduce((s, m) => s + m.quantity, 0);
        const allStockInCost = allStockInRows.reduce((s, m) => s + m.quantity * (m.unitCost || 0), 0);
        const allWeightedCost = allStockInQty > 0 ? money(allStockInCost / allStockInQty) : 0;

        const name = p.name.toLowerCase();
        const code = (p.code || '').toLowerCase();
        const isMilk = name.includes('milk') || code.includes('milk');

        const costPrice = isMilk
          ? (supplierMilkAvgCost > 0 ? supplierMilkAvgCost : allWeightedCost)
          : (periodWeightedCost > 0 ? periodWeightedCost : allWeightedCost);

        const salePrice = name.includes('milk')
          ? rate?.milkRate || 0
          : name.includes('yogurt')
            ? rate?.yogurtRate || 0
            : name.includes('lassi')
              ? rate?.lassiRate || 0
              : name.includes('butter')
                ? rate?.butterRate || 0
                : name.includes('ghee')
                  ? rate?.gheeRate || 0
                  : (p.sellPrice > 0 ? p.sellPrice : costPrice);

        const stockStatus = remainingStock <= 0 ? 'Out of Stock' : remainingStock <= p.lowStockThreshold ? 'Low Stock' : 'In Stock';
        const periodSortedMoves = [...pMoves].sort((a, b) => b.date.getTime() - a.date.getTime());
        const sortedMoves = [...p.movements].sort((a, b) => b.date.getTime() - a.date.getTime());
        const lastMove = periodSortedMoves[0] || sortedMoves[0];

        return {
          sku: p.code,
          name: p.name,
          category: p.category,
          unit: p.unit,
          supplier: 'N/A',
          stock: remainingStock,
          openingStock,
          stockIn: periodStockIn,
          stockOut: periodStockOut,
          remainingStock,
          currentStock,
          periodStockIn,
          periodSales,
          periodReturns,
          periodNetMovement,
          periodPurchaseCost: periodWeightedCost,
          costPrice,
          salePrice,
          inventoryValue: money(remainingStock * costPrice),
          retailValue: money(remainingStock * salePrice),
          stockStatus,
          lastUpdated: lastMove?.date?.toISOString() || p.updatedAt.toISOString(),
        };
      });

      // Build daily date-wise stock breakdown within selected filter
      const dailyBreakdown: Array<{
        date: string;
        sku: string;
        productName: string;
        unit: string;
        openingStock: number;
        stockIn: number;
        returns: number;
        stockOut: number;
        remainingStock: number;
      }> = [];

      for (const p of products) {
        const pMoves = periodMovementsByProduct[p.id] || [];
        if (pMoves.length === 0) continue;

        let running = isAllTime || !movementStart
          ? 0
          : money(p.movements.filter(m => m.date < movementStart!).reduce((s, m) => s + m.quantity, 0));

        const byDate = new Map<string, typeof pMoves>();
        for (const m of pMoves) {
          const dKey = toYMD(m.date);
          const list = byDate.get(dKey) || [];
          list.push(m);
          byDate.set(dKey, list);
        }

        const sortedDates = Array.from(byDate.keys()).sort();
        for (const dKey of sortedDates) {
          const dayMoves = byDate.get(dKey)!;
          const dayOpening = running;
          const dayReturns = money(dayMoves.filter(m => m.movementType === 'RETURN').reduce((s, m) => s + m.quantity, 0));
          const dayIn = money(dayMoves.filter(m => m.quantity > 0 && m.movementType !== 'RETURN').reduce((s, m) => s + m.quantity, 0));
          const dayOut = money(Math.abs(dayMoves.filter(m => m.quantity < 0).reduce((s, m) => s + m.quantity, 0)));
          const dayNet = money(dayMoves.reduce((s, m) => s + m.quantity, 0));
          const dayRemaining = money(dayOpening + dayNet);
          running = dayRemaining;

          dailyBreakdown.push({
            date: dKey,
            sku: p.code,
            productName: p.name,
            unit: p.unit,
            openingStock: dayOpening,
            stockIn: dayIn,
            returns: dayReturns,
            stockOut: dayOut,
            remainingStock: dayRemaining,
          });
        }
      }
      dailyBreakdown.sort((a, b) => b.date.localeCompare(a.date) || a.productName.localeCompare(b.productName));

      const categories = [...new Set(rows.map(r => r.category))];
      const supplierOptions = allSuppliers.map(s => ({ id: String(s.id), name: s.name, code: s.code }));
      const valueByCategory: Record<string, number> = {};
      const stockByCategory: Record<string, number> = {};
      rows.forEach(r => {
        valueByCategory[r.category] = money((valueByCategory[r.category] || 0) + r.inventoryValue);
        stockByCategory[r.category] = money((stockByCategory[r.category] || 0) + r.remainingStock);
      });

      const supplierMilkReceipts = supplierCollections.map(sc => ({
        id: String(sc.id),
        date: sc.date,
        supplierId: String(sc.supplierId),
        supplierName: sc.supplier?.name || 'Unknown',
        supplierCode: sc.supplier?.code || '',
        shift: sc.shift,
        milkType: sc.milkType,
        quantity: sc.quantity,
        rate: sc.rate,
        purchaseCost: money(sc.quantity * sc.rate),
      }));

      return ApiResponse.success(res, 'Inventory report.', {
        summary: {
          totalProducts: rows.length,
          totalStock: money(rows.reduce((s, r) => s + r.stock, 0)),
          lowStockItems: rows.filter(r => r.stockStatus === 'Low Stock').length,
          outOfStockItems: rows.filter(r => r.stockStatus === 'Out of Stock').length,
          inventoryValue: money(rows.reduce((s, r) => s + r.inventoryValue, 0)),
          costValue: money(rows.reduce((s, r) => s + r.inventoryValue, 0)),
          estimatedRetailValue: money(rows.reduce((s, r) => s + r.retailValue, 0)),
          // Milk Receiving dynamic metrics for the selected period & supplier
          totalMilkReceived: money(totalMilkQty),
          totalMilkCost: money(totalMilkCost),
          averageMilkRate: supplierMilkAvgCost,
          supplierReceiptCount: supplierCollections.length,
          totalPeriodStockIn: money(rows.reduce((s, r) => s + r.stockIn, 0)),
          totalPeriodStockOut: money(rows.reduce((s, r) => s + r.stockOut, 0)),
        },
        products: rows,
        dailyBreakdown,
        categories,
        suppliers: supplierOptions.map(s => s.name),
        supplierOptions,
        supplierMilkReceipts,
        stockByCategory: Object.entries(stockByCategory).map(([label, value]) => ({ label, value })),
        valueByCategory: Object.entries(valueByCategory).map(([label, value]) => ({ label, value })),
        lowStockProducts: rows.filter(r => r.stockStatus !== 'In Stock').map(r => {
          const prod = products.find(p => p.code === r.sku);
          return { label: r.name.split(' ')[0], value: Math.max(0, r.stock), max: prod?.lowStockThreshold || 0 };
        }),
        topSellingProducts: [],
      });
    } catch (err) { next(err); }
  }

  // ── PROFIT & LOSS REPORT ────────────────────────────────────────────────────
  static async profitLoss(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      const { from, to, toISOEnd, start, end } = parseRange(req);

      // F2 cost engine needs historical data to compute carrying costs correctly.
      // Cap the lookback to 2 years before the report start date so SQLite never
      // performs a full-table scan after a large data restore.
      const f2LookbackStart = new Date(start);
      f2LookbackStart.setFullYear(f2LookbackStart.getFullYear() - 2);
      const f2LookbackYMD = toYMD(f2LookbackStart);

      // Fetch all required domain records in parallel
      const [
        sales,
        returns,
        periodExpenses,
        periodPayments,
        periodSupplierPayments,
        allProducts,
        inventoryCostMovements,
        conversionsUpToTo,
        stockMovementsUpToTo,
        drawerCash,
        totalDrawerCash,
        f2Batches,
        f2HistoricalSales,
        f2HistoricalReturns,
        f2InventoryMovements,
        allTimeSupplierPaymentsResult,
        supplierCollectionsUpToTo,
        latestDailyRate,
      ] = await Promise.all([
        prisma.sale.findMany({
          where: {
            status: { not: 'voided' },
            createdAt: { gte: start, lte: end },
          },
          include: { items: true, payments: true },
        }),
        prisma.return.findMany({
          where: {
            status: { not: 'Cancelled' },
            OR: [
              { createdAt: { gte: start, lte: end } },
              { date: { gte: from, lte: toISOEnd } },
            ],
          },
          include: { items: true },
        }),
        prisma.expense.findMany({
          where: { date: { gte: from, lte: toISOEnd } },
          orderBy: [{ category: 'asc' }, { id: 'asc' }],
        }),
        prisma.payment.findMany({
          where: {
            createdAt: { gte: start, lte: end },
            status: { in: ['completed', 'partial'] },
          },
          include: { sale: true },
        }),
        prisma.supplierPayment.findMany({
          where: { date: { gte: from, lte: toISOEnd } },
          select: { id: true, amount: true, method: true, date: true, supplierId: true },
        }),
        prisma.inventoryProduct.findMany({
          select: { id: true, code: true, name: true, category: true, unit: true, sellPrice: true, isActive: true },
        }),
        // Limit to 2-year lookback: WACC converges quickly; older data adds no precision
        prisma.inventoryMovement.findMany({
          where: { unitCost: { gt: 0 }, date: { gte: f2LookbackStart } },
          select: { productId: true, unitCost: true, date: true },
        }),
        prisma.butterGheeConversion.findMany({
          where: { date: { gte: f2LookbackStart, lte: end } },
          orderBy: { date: 'asc' },
        }),
        prisma.inventoryMovement.findMany({
          where: {
            date: { gte: f2LookbackStart, lte: end },
            movementType: { in: ['STOCK_IN', 'OPENING', 'PURCHASE'] },
            unitCost: { gt: 0 },
          },
          select: { productId: true, date: true, unitCost: true, quantity: true },
          orderBy: { date: 'asc' },
        }),
        currentDrawerCash(start, end),
        // Total cash-in-hand: use 2-year lookback instead of all-time scan
        currentDrawerCash(f2LookbackStart, end),
        prisma.milkProductDailyStock.findMany({ where: { date: { gte: f2LookbackStart, lte: end } }, orderBy: { date: 'asc' } }),
        prisma.sale.findMany({
          where: { status: { not: 'voided' }, createdAt: { gte: f2LookbackStart, lte: end }, items: { some: { itemName: { in: ['lassi', 'butter', 'ghee'] } } } },
          include: { items: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        }),
        prisma.return.findMany({
          where: {
            status: { not: 'Cancelled' },
            OR: [
              { createdAt: { gte: f2LookbackStart, lte: end } },
              { date: { gte: f2LookbackYMD, lte: toISOEnd } },
            ],
          },
          include: { items: true },
        }),
        prisma.inventoryMovement.findMany({
          where: { date: { gte: f2LookbackStart, lte: end }, product: { OR: [{ code: { in: ['LASSI', 'BUTTER', 'GHEE'] } }, { name: { in: ['Lassi', 'Butter', 'Ghee', 'lassi', 'butter', 'ghee'] } }] } },
          include: { product: { select: { code: true, name: true } } }, orderBy: [{ date: 'asc' }, { id: 'asc' }],
        }),
        prisma.supplierPayment.aggregate({ _sum: { amount: true } }),
        prisma.supplierCollection.findMany({
          where: {
            date: { lte: toISOEnd },
            quantity: { gt: 0 },
            rate: { gt: 0 },
          },
          select: { date: true, quantity: true, rate: true },
          orderBy: { date: 'asc' },
        }),
        prisma.dailyRate.findFirst({ orderBy: { id: 'desc' } }),
      ]);

      // Fetch all-time returns for the period's sales to correctly compute per-sale returned amounts.
      // This is a lightweight query (saleId + refundAmount only) and needed because the return service
      // reduces sale.totalAmount when a return is processed — even if the return date is outside this period.
      // Chunked to avoid SQLite parameter limits when sales list has thousands of records (e.g. All Time).
      let allReturnsBySaleInPeriod: Array<{ saleId: number | null; refundAmount: number }> = [];
      if (sales.length > 0) {
        const saleIds = Array.from(new Set(sales.map(s => s.id)));
        const CHUNK_SIZE = 500;
        for (let i = 0; i < saleIds.length; i += CHUNK_SIZE) {
          const chunk = saleIds.slice(i, i + CHUNK_SIZE);
          const chunkReturns = await prisma.return.findMany({
            where: {
              saleId: { in: chunk },
              status: { not: 'Cancelled' },
            },
            select: { saleId: true, refundAmount: true },
          });
          allReturnsBySaleInPeriod.push(...chunkReturns);
        }
      }


      // Dynamic Milk Cost: Weighted average purchase rate paid to suppliers from SupplierCollection
      // Formula: SUM(quantity * rate) / SUM(quantity)
      const milkProduct = allProducts.find(p => p.code?.toUpperCase() === 'MILK')
        ?? allProducts.find(p => p.name.trim().toLowerCase() === 'milk');
      const milkCostRows = inventoryCostMovements.filter(m => m.productId === milkProduct?.id);
      const fallbackInventoryCost = averageInventoryCost(milkCostRows);

      // Helper function to calculate weighted average milk cost from supplier collections
      const calcWeightedAvgMilkRate = (collections: Array<{ quantity: number; rate: number }>): number => {
        let totalQty = 0;
        let totalCost = 0;
        for (const c of collections) {
          totalQty += c.quantity;
          totalCost += c.quantity * c.rate;
        }
        return totalQty > 0 ? money(totalCost / totalQty) : 0;
      };

      // 1. First preference: Supplier collections within the selected date range (from .. to)
      const periodSupplierCollections = supplierCollectionsUpToTo.filter(c => c.date >= from && c.date <= toISOEnd);
      const periodSupplierMilkRate = calcWeightedAvgMilkRate(periodSupplierCollections);

      // 2. Second preference: Latest collection date on or before 'to'
      let latestDaySupplierMilkRate = 0;
      if (periodSupplierMilkRate <= 0 && supplierCollectionsUpToTo.length > 0) {
        const latestDate = supplierCollectionsUpToTo[supplierCollectionsUpToTo.length - 1].date;
        const latestDayCollections = supplierCollectionsUpToTo.filter(c => c.date === latestDate);
        latestDaySupplierMilkRate = calcWeightedAvgMilkRate(latestDayCollections);
      }

      // 3. Third preference: Cumulative all-time supplier rate up to 'to'
      const cumulativeSupplierMilkRate = calcWeightedAvgMilkRate(supplierCollectionsUpToTo);

      const supplierMilkUnitCost = periodSupplierMilkRate > 0
        ? periodSupplierMilkRate
        : (latestDaySupplierMilkRate > 0 ? latestDaySupplierMilkRate : cumulativeSupplierMilkRate);

      // Use dynamic supplier weighted average rate, or fallback to inventory movements if no supplier collections exist
      const milkInventoryUnitCost = supplierMilkUnitCost > 0 ? supplierMilkUnitCost : fallbackInventoryCost;

      const f2Costs = calculateF2Costs({
        milkUnitCost: milkInventoryUnitCost,
        milkCostsByDate: Object.fromEntries(f2Batches.map(batch => {
          const date = toYMD(batch.date);
          const collectionsUpToDate = supplierCollectionsUpToTo.filter(c => c.date <= date);
          const waCost = calcWeightedAvgMilkRate(collectionsUpToDate);
          if (waCost > 0) {
            return [date, waCost];
          }
          const cutoff = new Date(`${date}T23:59:59.999`);
          return [date, averageInventoryCost(milkCostRows.filter(movement => movement.date <= cutoff))];
        })),
        batches: f2Batches,
        conversions: conversionsUpToTo,
        sales: f2HistoricalSales,
        returns: f2HistoricalReturns,
        movements: f2InventoryMovements.map(movement => ({ ...movement, product: movement.product.code || movement.product.name })),
      });

      // Unit cost resolver for any product item
      const getUnitCostForProduct = (itemName: string, saleDate: Date): number => {
        const rawName = (itemName || '').trim().toLowerCase();
        const milkCost = milkInventoryUnitCost;

        if (rawName === 'milk') {
          return milkCost;
        }
        if (rawName === 'yogurt' || rawName === 'yog') {
          // Yogurt production uses 1 kg milk (at milk cost)
          return milkCost;
        }
        // F2 costs come from daily Lassi recovery and residual butter cost.
        if (['lassi', 'butter', 'ghee'].includes(rawName)) return 0;

        // Generic inventory product cost lookup from purchase/stock movements
        const matchedProd = allProducts.find(
          (p) => p.code?.toLowerCase() === rawName || p.name?.toLowerCase() === rawName
        );
        if (matchedProd) {
          const allProdMoves = stockMovementsUpToTo.filter((m) => m.productId === matchedProd.id);
          const eligibleMoves = allProdMoves.filter((m) => m.date <= saleDate);
          const movesToUse = eligibleMoves.length > 0 ? eligibleMoves : allProdMoves;
          if (movesToUse.length > 0) {
            const totalQty = movesToUse.reduce((s, m) => s + Math.max(0, m.quantity || 0), 0);
            if (totalQty > 0) {
              const weightedSum = movesToUse.reduce((s, m) => s + Math.max(0, m.quantity || 0) * (m.unitCost || 0), 0);
              return money(weightedSum / totalQty);
            }
            const sumCost = movesToUse.reduce((s, m) => s + (m.unitCost || 0), 0);
            return money(sumCost / movesToUse.length);
          }
        }
        return 0;
      };

      // ── 2. SALES, DISCOUNTS, AND PRODUCT REVENUE/COGS ──────────────────────
      let grossSales = 0;
      let posDiscounts = 0;
      let regularSalesNet = 0;

      // Build a map: saleId → total refund amount already booked against that sale.
      // When a return is processed, return.service.ts reduces sale.totalAmount by refundAmount.
      // Without this correction, (itemSubtotal - reducedTotalAmount) looks like a discount.
      // We use allReturnsBySaleInPeriod (all-time, not date-filtered) so cross-period returns
      // are also accounted for correctly.
      const returnedBySaleId = new Map<number, number>();
      for (const ret of allReturnsBySaleInPeriod) {
        if (ret.saleId != null) {
          returnedBySaleId.set(ret.saleId, money((returnedBySaleId.get(ret.saleId) || 0) + ret.refundAmount));
        }
      }

      type ProductCalculationLine = { kind: 'Sale' | 'Return'; quantity: number; revenue: number; unitCost: number; cost: number; basis?: string; missingQuantity?: number; provisional?: boolean };
      // Product aggregator map
      const productAgg = new Map<
        string,
        {
          product: string;
          displayName: string;
          quantitySold: number;
          revenue: number;
          cogs: number;
          grossProfit: number;
          margin: number;
          calculationLines: ProductCalculationLine[];
        }
      >();

      const ensureProductAgg = (key: string, displayName: string) => {
        if (!productAgg.has(key)) {
          productAgg.set(key, {
            product: key,
            displayName,
            quantitySold: 0,
            revenue: 0,
            cogs: 0,
            grossProfit: 0,
            margin: 0,
            calculationLines: [],
          });
        }
        return productAgg.get(key)!;
      };

      // Sales breakdown by type
      let cashSales = 0;
      let onlineSales = 0;
      const onlineTransactions: Array<{
        id: number;
        customerName: string;
        customerPhone: string;
        amount: number;
        method: string;
        role: string;
        recordedBy: string;
        createdAt: string;
      }> = [];
      let khataSales = 0;
      let splitSales = 0;
      let otherSales = 0;

      for (const sale of sales) {
        const saleFinalTotal = money(sale.totalAmount);
        const saleItemSubtotal = money(
          sale.items.reduce((sum, item) => sum + (item.totalPrice || money(item.quantity * item.unitPrice)), 0)
        );

        // POS bill discount: read directly from sale.discountAmount (authoritative — stored by Rust).
        // For backward compatibility with sales whose totalAmount was mutated by prior return service
        // versions, also detect the gap between item subtotal and adjusted total. In new data, 
        // totalAmount is NOT mutated by returns, so adjustedTotal === saleFinalTotal.
        const explicitDiscount = money(Number((sale as any).discountAmount) || 0);
        const alreadyReturned = returnedBySaleId.get(sale.id) || 0;
        const adjustedTotal = money(saleFinalTotal + alreadyReturned); // restore if totalAmount was mutated
        const subtotalDiff = Math.max(0, money(saleItemSubtotal - adjustedTotal));
        // Use explicit discount as authoritative; only fall back to subtotal gap detection if no explicit discount
        const billDiscount = explicitDiscount > 0 ? explicitDiscount : subtotalDiff;
        // Gross Sales = item subtotal (before any discount or return)
        const saleGross = money(saleItemSubtotal);

        grossSales = money(grossSales + saleGross);
        posDiscounts = money(posDiscounts + billDiscount);
        regularSalesNet = money(regularSalesNet + saleFinalTotal);

        // Sales method categorisation (use saleFinalTotal for reported amounts)
        if (sale.saleType === 'walk_in') {
          const method = sale.payments?.[0]?.method;
          if (method === 'online') {
            onlineSales = money(onlineSales + saleFinalTotal);
          } else if (method === 'cash') {
            cashSales = money(cashSales + saleFinalTotal);
          } else {
            otherSales = money(otherSales + saleFinalTotal);
          }
        } else if (sale.saleType === 'split') {
          splitSales = money(splitSales + saleFinalTotal);
        } else if (sale.saleType === 'ledger_daily' || sale.saleType === 'ledger_monthly') {
          khataSales = money(khataSales + saleFinalTotal);
        } else {
          otherSales = money(otherSales + saleFinalTotal);
        }

        // Aggregate product line items
        for (const item of sale.items) {
          const rawKey = (item.itemName || 'other').trim().toLowerCase();
          const capName = rawKey.charAt(0).toUpperCase() + rawKey.slice(1);
          const pEntry = ensureProductAgg(rawKey, capName);

          const qty = Number(item.quantity) || 0;
          const lineTotal = item.totalPrice || money(qty * item.unitPrice);
          const f2Cost = f2Costs.saleCosts.get(item.id);
          const unitCost = f2Cost?.unitCost ?? getUnitCostForProduct(rawKey, sale.createdAt);
          const lineCost = f2Cost?.cost ?? money(qty * unitCost);

          pEntry.quantitySold = Math.round((pEntry.quantitySold + qty) * 1000) / 1000;
          pEntry.revenue = money(pEntry.revenue + lineTotal);
          pEntry.cogs = money(pEntry.cogs + lineCost);
          pEntry.calculationLines.push({ kind: 'Sale', quantity: qty, revenue: lineTotal, unitCost, cost: lineCost, basis: f2Cost?.basis, missingQuantity: f2Cost?.missingQuantity, provisional: f2Cost?.provisional });
        }
      }

      // ── 3. KHATA WRITE-OFF DISCOUNTS ─────────────────────────────────────────
      // Payments in selected period with method='discount' represent customer settlement write-offs
      const khataDiscountPayments = periodPayments.filter((p) => p.method === 'discount');
      const khataDiscounts = money(khataDiscountPayments.reduce((s, p) => s + p.amount, 0));
      const totalDiscounts = money(posDiscounts + khataDiscounts);
      const discountedSalesCount = sales.filter((s) => {
        const explicitD = Number((s as any).discountAmount) || 0;
        if (explicitD > 0) return true;
        const sub = money(s.items.reduce((sum, i) => sum + (i.totalPrice || money(i.quantity * i.unitPrice)), 0));
        const alreadyRet = returnedBySaleId.get(s.id) || 0;
        return sub > money(money(s.totalAmount + alreadyRet));
      }).length + (khataDiscounts > 0 ? khataDiscountPayments.length : 0);

      // ── 4. RETURNS & COGS REVERSALS ──────────────────────────────────────────
      let totalReturnAmount = 0;
      let totalReturnCount = returns.length;
      let totalCogsReversed = 0;

      const returnsBreakdown: Array<{
        id: string;
        billNumber: string;
        date: string;
        customer: string;
        refundAmount: number;
        paymentMethod: string;
        cogsReversed: number;
        items: Array<{ name: string; returnQty: number; unitPrice: number; refundAmount: number; cogsReversed: number }>;
      }> = [];

      for (const ret of returns) {
        const retAmount = money(ret.refundAmount);
        totalReturnAmount = money(totalReturnAmount + retAmount);

        let retCogsSum = 0;
        const shapedItems: Array<{ name: string; returnQty: number; unitPrice: number; refundAmount: number; cogsReversed: number }> = [];

        for (const item of ret.items) {
          const rawName = (item.name || '').trim().toLowerCase();
          const returnQty = Number(item.returnQty) || 0;
          const retItemRefund = money(Number(item.refundAmount) || 0);

          let retDate = new Date(ret.date + 'T12:00:00');
          if (isNaN(retDate.getTime())) {
            retDate = ret.createdAt || new Date();
          }
          const f2ReturnCost = f2Costs.returnCosts.get(item.id);
          const unitCost = f2ReturnCost?.unitCost ?? getUnitCostForProduct(rawName, retDate);
          const itemCogsReversed = f2ReturnCost?.cost ?? money(returnQty * unitCost);

          retCogsSum = money(retCogsSum + itemCogsReversed);
          shapedItems.push({
            name: item.name,
            returnQty,
            unitPrice: Number(item.unitPrice) || 0,
            refundAmount: retItemRefund,
            cogsReversed: itemCogsReversed,
          });

          // Returns of earlier sales must still reverse cost in this period.
          {
            const p = ensureProductAgg(rawName, rawName.charAt(0).toUpperCase() + rawName.slice(1));
            p.quantitySold = Math.round((p.quantitySold - returnQty) * 1000) / 1000;
            p.revenue = money(p.revenue - retItemRefund);
            p.cogs = money(p.cogs - itemCogsReversed);
            p.calculationLines.push({ kind: 'Return', quantity: returnQty, revenue: retItemRefund, unitCost, cost: itemCogsReversed, basis: f2ReturnCost?.basis, missingQuantity: f2ReturnCost?.missingQuantity, provisional: f2ReturnCost?.provisional });
          }
        }

        totalCogsReversed = money(totalCogsReversed + retCogsSum);
        returnsBreakdown.push({
          id: `RET-${String(ret.id).padStart(4, '0')}`,
          billNumber: ret.billNumber,
          date: ret.date,
          customer: ret.customer,
          refundAmount: retAmount,
          paymentMethod: ret.paymentMethod || 'Cash',
          cogsReversed: retCogsSum,
          items: shapedItems,
        });
      }

      // Final Net Sales = Gross Sales - Discounts - Returns
      const netSales = money(grossSales - totalDiscounts - totalReturnAmount);

      // Ensure every active inventory product automatically has a P&L card/entry
      for (const invProd of allProducts) {
        if (!invProd.isActive) continue;
        const pKey = invProd.name.trim().toLowerCase();
        if (!pKey) continue;
        const codeKey = (invProd.code || '').trim().toLowerCase();
        if (codeKey && codeKey !== pKey && productAgg.has(codeKey)) continue;
        ensureProductAgg(pKey, invProd.name.trim());
      }

      // Final COGS and Product Profitability
      let totalCogs = 0;
      const productProfitabilityList: Array<{
        product: string;
        displayName: string;
        quantitySold: number;
        revenue: number;
        cogs: number;
        grossProfit: number;
        margin: number;
        unitCost: number;
        sellPrice: number;
        category: string;
        unit: string;
      }> = [];

      for (const [, p] of productAgg) {
        p.grossProfit = money(p.revenue - p.cogs);
        p.margin = p.revenue > 0 ? parseFloat(((p.grossProfit / p.revenue) * 100).toFixed(2)) : 0;
        totalCogs = money(totalCogs + p.cogs);

        const matchedProd = allProducts.find(
          (ap) => ap.name.trim().toLowerCase() === p.product || (ap.code || '').trim().toLowerCase() === p.product
        );
        const unitCost = getUnitCostForProduct(p.product, end);
        const rawLower = p.product;
        const sellPrice = rawLower === 'milk'
          ? (latestDailyRate?.milkRate || matchedProd?.sellPrice || 0)
          : (rawLower === 'yogurt' || rawLower === 'yog')
            ? (latestDailyRate?.yogurtRate || matchedProd?.sellPrice || 0)
            : rawLower === 'lassi'
              ? (latestDailyRate?.lassiRate || matchedProd?.sellPrice || 0)
              : rawLower === 'butter'
                ? (latestDailyRate?.butterRate || matchedProd?.sellPrice || 0)
                : rawLower === 'ghee'
                  ? (latestDailyRate?.gheeRate || matchedProd?.sellPrice || 0)
                  : (matchedProd?.sellPrice || 0);

        productProfitabilityList.push({
          ...p,
          unitCost,
          sellPrice,
          category: matchedProd?.category || 'Dairy',
          unit: matchedProd?.unit || 'kg',
        });
      }

      // Sort products by revenue descending
      productProfitabilityList.sort((a, b) => b.revenue - a.revenue);

      // ── INVENTORY VALUE: current stock × avg purchase cost ───────────────────
      // Per requirement: product cost = total inventory qty × purchase price.
      // We compute closing stock as net sum of all InventoryMovement records up to 'end'.
      const inventoryValueLines: Array<{ name: string; code: string; closingQty: number; avgCost: number; value: number; unit: string }> = [];
      let totalInventoryValue = 0;

      const closingStockByProduct = await prisma.inventoryMovement.groupBy({
        by: ['productId'],
        where: { date: { lte: end } },
        _sum: { quantity: true },
      });

      for (const product of allProducts) {
        const stockEntry = closingStockByProduct.find(s => s.productId === product.id);
        const closingQty = money(Math.max(0, Number(stockEntry?._sum?.quantity ?? 0)));
        const isMilk = product.code?.toUpperCase() === 'MILK' || product.name.trim().toLowerCase() === 'milk';
        // Average purchase cost: for milk, use supplier collections weighted average if available; otherwise from stock movements
        const costMoves = stockMovementsUpToTo.filter(m => m.productId === product.id && (m.unitCost ?? 0) > 0);
        let avgCost = 0;
        if (isMilk && milkInventoryUnitCost > 0) {
          avgCost = milkInventoryUnitCost;
        } else if (costMoves.length > 0) {
          avgCost = money(costMoves.reduce((s, m) => s + (m.unitCost ?? 0), 0) / costMoves.length);
        }
        if (closingQty > 0 && avgCost > 0) {
          const value = money(closingQty * avgCost);
          totalInventoryValue = money(totalInventoryValue + value);
          inventoryValueLines.push({ name: product.name, code: product.code, closingQty, avgCost, value, unit: product.unit });
        }
      }
      inventoryValueLines.sort((a, b) => b.value - a.value);

      // Gross Profit
      const grossProfit = money(netSales - totalCogs);
      const grossMargin = netSales > 0 ? parseFloat(((grossProfit / netSales) * 100).toFixed(2)) : 0;

      // ── 5. OPERATING EXPENSES WITH SUBCATEGORIES ─────────────────────────────
      // Shop Expenses (paidExpenses) = sum of netExpense for SHOP expenses — cash already paid out, affects P&L.
      // Personal Expenses = tracked separately as an informational line (does NOT change Net Profit business logic).
      let totalExpenses = 0;   // Shop Expenses (paid / P&L-affecting)
      let grossExpenses = 0;   // full Shop bill total (visual reference)
      let personalExpensesTotal = 0; // Total Personal Expenses in period (display line)
      let personalCashReceivedTotal = 0; // Personal cash received/repaid in period
      let personalOutstandingTotal = 0; // Personal remaining balance in period

      const expenseCategoryMap = new Map<string, { total: number; subcategories: Record<string, number> }>();

      for (const exp of periodExpenses) {
        const isPersonal = exp.expenseType === 'PERSONAL';
        const paidAmt = money(exp.paidAmount > 0 ? exp.paidAmount : (exp.netExpense || 0));
        const billAmt = money(exp.amount || exp.netExpense || 0);

        if (isPersonal) {
          personalExpensesTotal = money(personalExpensesTotal + billAmt);
          personalCashReceivedTotal = money(personalCashReceivedTotal + (exp.paidAmount || 0));
          personalOutstandingTotal = money(personalOutstandingTotal + (exp.remaining || 0));
          continue; // Do NOT add personal expenses to shop operating expenses
        }

        const cat = (exp.category || 'Other').trim() || 'Other';
        const sub = (exp.description || exp.category || 'General').trim() || 'General';

        totalExpenses = money(totalExpenses + paidAmt);
        grossExpenses = money(grossExpenses + billAmt);

        if (!expenseCategoryMap.has(cat)) {
          expenseCategoryMap.set(cat, { total: 0, subcategories: {} });
        }
        const catEntry = expenseCategoryMap.get(cat)!;
        catEntry.total = money(catEntry.total + paidAmt);
        catEntry.subcategories[sub] = money((catEntry.subcategories[sub] || 0) + paidAmt);
      }

      const expenseBreakdown: Array<{
        category: string;
        total: number;
        subcategories: Array<{ subcategory: string; amount: number }>;
      }> = [];

      for (const [catName, catData] of expenseCategoryMap) {
        expenseBreakdown.push({
          category: catName,
          total: catData.total,
          subcategories: Object.entries(catData.subcategories).map(([subName, subAmt]) => ({
            subcategory: subName,
            amount: subAmt,
          })),
        });
      }
      expenseBreakdown.sort((a, b) => b.total - a.total);

      // ── 6. NET PROFIT & MARGIN ──────────────────────────────────────────────
      // Existing Net Profit logic PRESERVED: Net Profit = Gross Profit - Shop Expenses (totalExpenses)
      const netProfit = money(grossProfit - totalExpenses);
      const netProfitMargin = netSales > 0 ? parseFloat(((netProfit / netSales) * 100).toFixed(2)) : 0;

      // ── 7. AMOUNT COLLECTED BREAKDOWN & SUPPLIER PAYMENTS ─────────────────────
      const totalSupplierPaid = money(periodSupplierPayments.reduce((sum, p) => sum + (p.amount || 0), 0));
      const supplierCashPaid = money(periodSupplierPayments.filter(p => (p.method || 'cash').toLowerCase() === 'cash').reduce((sum, p) => sum + (p.amount || 0), 0));
      const supplierOnlinePaid = money(periodSupplierPayments.filter(p => (p.method || '').toLowerCase() === 'online').reduce((sum, p) => sum + (p.amount || 0), 0));
      const allTimeSupplierPaid = money(allTimeSupplierPaymentsResult._sum.amount || 0);

      // ── Amount Collected: ONLY walk-in cash/online + split cash portion (excluding khata sales) ──
      // Per business requirement: khata sales are credit — not counted as "collected".
      // Split customers: only the cash they paid upfront is counted (paidAmount).
      let cashCollected = 0;
      let onlineCollected = 0;
      let khataReceived = 0;   // Khata settlement receipts tracked separately (info only)
      let otherCollected = 0;

      for (const pmt of periodPayments) {
        if (pmt.method === 'discount') continue; // Write-offs are discounts, not cash inflows
        const amt = money(pmt.amount);
        const pMethod = (pmt.method || 'cash').toLowerCase();
        const saleType = pmt.sale?.saleType;
        const isKhata = saleType === 'ledger_daily' || saleType === 'ledger_monthly';

        if (isKhata) {
          // Khata settlement payments received — track separately, NOT in amountCollected
          khataReceived = money(khataReceived + amt);
          continue; // Skip from collected totals
        }

        // Walk-in and split sales only
        if (pMethod === 'cash') {
          cashCollected = money(cashCollected + amt);
        } else if (pMethod === 'online') {
          onlineCollected = money(onlineCollected + amt);
          onlineTransactions.push({
            id: pmt.id,
            customerName: (pmt.sale as any)?.customer?.name || 'Walk-in Customer',
            customerPhone: (pmt.sale as any)?.customer?.phone || '',
            amount: amt,
            method: pmt.method || 'online',
            role: (pmt.sale as any)?.createdBy?.role || 'USER',
            recordedBy: (pmt.sale as any)?.createdBy?.name || 'Admin',
            createdAt: pmt.createdAt.toISOString(),
          });
        } else {
          otherCollected = money(otherCollected + amt);
        }
      }

      // Cash & online refunds paid out on returns (Khata returns are credit adjustments, not cash/online outflows)
      let cashRefunds = 0;
      let onlineRefunds = 0;
      for (const ret of returns) {
        const method = (ret.paymentMethod || 'cash').toLowerCase();
        const amt = money(ret.refundAmount);
        if (method === 'khata') continue;
        if (method === 'online') {
          onlineRefunds = money(onlineRefunds + amt);
        } else {
          cashRefunds = money(cashRefunds + amt);
        }
      }
      const totalCashAndOnlineRefunds = money(cashRefunds + onlineRefunds);

      // totalAmountCollected = net cash/online collected after cash/online refunds (no khata)
      const netCashCollected = money(cashCollected - cashRefunds);
      const netOnlineCollected = money(onlineCollected - onlineRefunds);
      const totalAmountCollected = money(netCashCollected + netOnlineCollected + otherCollected);
      // Current unpaid balance on bills created in the selected period.
      const borrowedAmount = money(sales.reduce((sum, sale) => sum + Math.max(0, sale.remainingBalance), 0));

      // ── 8. DAILY CHARTS & TRENDS ─────────────────────────────────────────────
      const byDateRevenue: Record<string, number> = {};
      const byDateCogs: Record<string, number> = {};

      for (const sale of sales) {
        const dKey = toYMD(sale.createdAt);
        byDateRevenue[dKey] = money((byDateRevenue[dKey] || 0) + sale.totalAmount);

        let saleCogs = 0;
        for (const item of sale.items) {
          const uCost = getUnitCostForProduct(item.itemName, sale.createdAt);
          saleCogs = money(saleCogs + (f2Costs.saleCosts.get(item.id)?.cost ?? money((item.quantity || 0) * uCost)));
        }
        byDateCogs[dKey] = money((byDateCogs[dKey] || 0) + saleCogs);
      }

      // Subtract returns from daily trend
      for (const ret of returns) {
        const dKey = ret.date;
        byDateRevenue[dKey] = money((byDateRevenue[dKey] || 0) - ret.refundAmount);
        const reversal = returnsBreakdown.find(r => r.id === `RET-${String(ret.id).padStart(4, '0')}`)?.cogsReversed || 0;
        byDateCogs[dKey] = money((byDateCogs[dKey] || 0) - reversal);
      }

      const dailyTrend = fillDailyTrend(from, to, byDateRevenue);
      const revVsCost = dailyTrend.map((p) => {
        const dateKey = Object.keys(byDateRevenue).find((k) => dayLabel(k) === p.label) || from;
        const cost = byDateCogs[dateKey] || 0;
        return {
          label: p.label,
          revenue: Math.max(0, p.value),
          cost,
        };
      });

      const profitTrend = revVsCost.map((p) => ({
        label: p.label,
        value: money(p.revenue - p.cost),
      }));

      // ── 8b. PREVIOUS-DAY (BACKDATED) KHATA ENTRIES IN PERIOD ─────────────────
      const backdatedKhataSummary = await fetchBackdatedKhataSummary(start, end);
      const backdatedKhataAmount = backdatedKhataSummary.totalAmount;
      const backdatedKhataQty = backdatedKhataSummary.totalQty;
      const backdatedKhataList = backdatedKhataSummary.list;

      // ── 8c. COMBINED ADVANCE PAYMENTS SUMMARY (CUSTOMER & SUPPLIER) ──────────
      const periodAdvRows = await prisma.advanceTransaction.findMany({
        where: { date: { gte: from, lte: toISOEnd } },
        select: { partyType: true, transactionType: true, amount: true },
      });
      const allCustomerAdvRows = await prisma.advanceTransaction.findMany({
        where: { partyType: 'customer' },
        select: { transactionType: true, amount: true },
      });
      const customerAdvanceReceived = money(
        periodAdvRows.filter((r) => r.partyType === 'customer' && r.transactionType === 'ADVANCE_IN').reduce((s, r) => s + r.amount, 0)
      );
      const customerAdvanceUsed = money(
        periodAdvRows.filter((r) => r.partyType === 'customer' && r.transactionType === 'ADVANCE_USED').reduce((s, r) => s + r.amount, 0)
      );
      const supplierAdvanceGiven = money(
        periodAdvRows.filter((r) => r.partyType === 'supplier' && r.transactionType === 'ADVANCE_OUT').reduce((s, r) => s + r.amount, 0)
      );
      const customerAdvanceRemaining = money(
        Math.max(
          0,
          allCustomerAdvRows.filter((r) => r.transactionType === 'ADVANCE_IN').reduce((s, r) => s + r.amount, 0) -
            allCustomerAdvRows.filter((r) => r.transactionType === 'ADVANCE_USED').reduce((s, r) => s + r.amount, 0)
        )
      );
      const combinedAdvancePayments = money(customerAdvanceReceived + supplierAdvanceGiven);

      // ── 9. FINAL RECONCILED PAYLOAD ──────────────────────────────────────────
      return ApiResponse.success(res, 'P&L report fetched successfully.', {
        dateRange: { from, to },
        summary: {
          grossSales,
          discounts: totalDiscounts,
          returns: totalReturnAmount,
          netSales,
          cogs: totalCogs,
          grossProfit,
          grossMargin,
          totalExpenses,       // paid shop expenses — affects P&L
          grossExpenses,        // full bill shop total — display only
          shopExpenses: totalExpenses, // Explicit Shop Expenses
          personalExpenses: personalCashReceivedTotal, // User requested: Personal expense just show the received amount
          personalGrossExpenses: personalExpensesTotal,
          personalCashReceived: personalCashReceivedTotal,
          personalOutstanding: personalOutstandingTotal,
          totalSupplierPaid,
          supplierCashPaid,
          supplierOnlinePaid,
          supplierPaymentsCount: periodSupplierPayments.length,
          allTimeSupplierPaid,
          netProfit,
          netProfitMargin,
          amountCollected: totalAmountCollected,
          onlineAmount: netOnlineCollected || money(onlineSales - onlineRefunds),
          onlineTransactions,
          borrowedAmount,
          cashInHand: drawerCash.amount,
          cashInHandBasis: drawerCash.basis,
          cashInHandAsOf: drawerCash.asOf,
          drawerCashBreakdown: drawerCash.breakdown,
          totalCashInHand: totalDrawerCash.amount,
          totalCashInHandBasis: totalDrawerCash.basis,
          milkInventoryUnitCost,
          milkCostAvailable: supplierMilkUnitCost > 0 || milkCostRows.length > 0,
          f2CostComplete: f2Costs.warnings.length === 0,
          f2DayEndPending: f2Costs.allocations.some(batch => batch.date >= from && batch.date <= to && batch.provisional),
          numberOfSales: sales.length,
          numberOfReturns: totalReturnCount,
          backdatedKhataAmount,
          backdatedKhataQty,
          backdatedKhataCount: backdatedKhataList.length,
          customerAdvanceReceived,
          customerAdvanceUsed,
          customerAdvanceRemaining,
          supplierAdvanceGiven,
          combinedAdvancePayments,
        },
        salesBreakdown: {
          cashSales,
          onlineSales,
          khataSales,
          splitSales,
          otherSales,
          netSales,
        },
        collectionsBreakdown: {
          cashCollected: netCashCollected,
          onlineCollected: netOnlineCollected,
          grossCashCollected: cashCollected,
          grossOnlineCollected: onlineCollected,
          cashRefunds,
          onlineRefunds,
          totalRefunds: totalCashAndOnlineRefunds,
          khataReceived,
          otherCollected,
          totalAmountCollected,
        },
        productProfitability: productProfitabilityList,
        f2CostAllocation: {
          method: 'Daily Lassi revenue recovery; unrecovered milk cost carried by butter',
          batches: f2Costs.allocations.filter(batch => batch.date >= from && batch.date <= to),
          conversions: f2Costs.conversions.filter(conversion => conversion.date >= from && conversion.date <= to),
          warnings: f2Costs.warnings,
        },
        returnsSummary: {
          totalReturnAmount,
          totalReturnCount,
          totalCogsReversed,
          list: returnsBreakdown,
        },
        backdatedKhataSummary: {
          totalAmount: backdatedKhataAmount,
          totalQty: backdatedKhataQty,
          count: backdatedKhataList.length,
          list: backdatedKhataList,
        },
        discountsSummary: {
          totalDiscounts,
          posDiscounts,
          khataDiscounts,
          discountedSalesCount,
        },
        expensesSummary: {
          totalExpenses,
          grossExpenses,
          unpaidExpenses: money(grossExpenses - totalExpenses),
          categories: expenseBreakdown,
        },
        inventoryValue: {
          totalInventoryValue,
          lines: inventoryValueLines,
        },
        reconciliation: {
          grossSalesMinusDiscountsAndReturns: money(grossSales - totalDiscounts - totalReturnAmount),
          netSalesMatches: money(grossSales - totalDiscounts - totalReturnAmount) === netSales,
          netSalesMinusCogs: money(netSales - totalCogs),
          grossProfitMatches: money(netSales - totalCogs) === grossProfit,
          grossProfitMinusExpenses: money(grossProfit - totalExpenses),
          netProfitMatches: money(grossProfit - totalExpenses) === netProfit,
        },
        charts: {
          revVsCost,
          profitTrend,
          expBreakdown: expenseBreakdown.map((e) => ({ label: e.category, value: e.total })),
        },
      });
    } catch (err) {
      next(err);
    }
  }

  // ── F2 SALES REPORT ─────────────────────────────────────────────────────────
  static async f2Sales(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      const { from, to } = parseRange(req);

      const allSales = await prisma.sale.findMany({
        where: { createdAt: { gte: new Date(from + 'T00:00:00'), lte: new Date(to + 'T23:59:59') } },
        include: { items: true, payments: true, customer: true },
        orderBy: { createdAt: 'desc' },
      });

      const f2Names = ['lassi', 'butter', 'ghee'];
      const isF2Item = (name: string) => f2Names.includes((name || '').trim().toLowerCase());

      const sales = allSales.filter(s => s.items.some(i => isF2Item(i.itemName)));

      let netSales = 0, cashSales = 0, onlineSales = 0, splitSales = 0;
      const catTotals: Record<string, number> = {};
      const byDate: Record<string, number> = {};

      for (const sale of sales) {
        netSales = money(netSales + sale.totalAmount);
        const key = toYMD(sale.createdAt);
        byDate[key] = money((byDate[key] || 0) + sale.totalAmount);

        if (sale.saleType === 'walk_in') {
          if (sale.payments[0]?.method === 'online') onlineSales = money(onlineSales + sale.totalAmount);
          else cashSales = money(cashSales + sale.totalAmount);
        } else if (sale.saleType === 'split') {
          splitSales = money(splitSales + (sale.payments[0]?.amount ?? 0));
        }

        for (const item of sale.items) {
          if (isF2Item(item.itemName)) {
            const raw = item.itemName.trim().toLowerCase();
            const label = raw.charAt(0).toUpperCase() + raw.slice(1);
            catTotals[label] = money((catTotals[label] || 0) + item.totalPrice);
          }
        }
      }

      const catTotal = money(Object.values(catTotals).reduce((s, v) => s + v, 0));
      const categoryBreakdown = Object.entries(catTotals).map(([label, amount]) => ({
        label, amount, value: catTotal > 0 ? Math.round((amount / catTotal) * 100) : 0,
      }));

      return ApiResponse.success(res, 'F2 sales report.', {
        sales: sales.map(s => ({
          id: s.id, createdAt: s.createdAt.toISOString(),
          saleType: s.saleType,
          customerId: s.customerId, customerName: s.customerName || s.customer?.name || null,
          customerPhone: s.customerPhone,
          totalAmount: s.totalAmount, paidAmount: s.paidAmount, remainingBalance: s.remainingBalance,
          status: s.status, updatedAt: s.updatedAt.toISOString(),
          items: s.items.map(i => ({ id: i.id, saleId: i.saleId, itemName: i.itemName, quantity: i.quantity, unitPrice: i.unitPrice, totalPrice: i.totalPrice, createdAt: i.createdAt.toISOString() })),
          payments: s.payments.map(p => ({ id: p.id, saleId: p.saleId, method: p.method, amount: p.amount, status: p.status, createdAt: p.createdAt.toISOString() })),
        })),
        analytics: {
          summary: { netSales, cashSales, onlineSales, splitSales, totalBills: sales.length },
          trend: fillDailyTrend(from, to, byDate),
          paymentMethods: [],
          categoryBreakdown,
        },
      });
    } catch (err) { next(err); }
  }

  // ── F2 ITEM SUMMARY ────────────────────────────────────────────────────────
  static async f2ItemSummary(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      const { from, to, start, end } = parseRange(req);
      const [dailyRows, products, rate, supplierCost] = await Promise.all([
        prisma.milkProductDailyStock.findMany({ where: { date: { gte: start, lte: end } } }),
        prisma.inventoryProduct.findMany({ where: { code: { in: ['LASSI', 'BUTTER', 'GHEE'] } }, select: { id: true, code: true } }),
        prisma.dailyRate.findFirst({ where: { date: { lte: end } }, orderBy: [{ date: 'desc' }, { id: 'desc' }] }),
        prisma.supplierCollection.aggregate({ where: { quantity: { gt: 0 }, rate: { gt: 0 }, date: { lte: to } }, _avg: { rate: true } }),
      ]);

      const totals = dailyRows.reduce((sum, row) => ({
        milkTotal: money(sum.milkTotal + row.milkTotal),
        lassiProduced: money(sum.lassiProduced + row.lassiProduced),
        lassiSold: money(sum.lassiSold + row.lassiSold),
        butterProduced: money(sum.butterProduced + row.butterProduced),
        butterSold: money(sum.butterSold + row.butterSold),
        butterConverted: money(sum.butterConverted + row.butterConverted),
        gheeProduced: money(sum.gheeProduced + row.gheeProduced),
        gheeSold: money(sum.gheeSold + row.gheeSold),
      }), {
        milkTotal: 0, lassiProduced: 0, lassiSold: 0, butterProduced: 0,
        butterSold: 0, butterConverted: 0, gheeProduced: 0, gheeSold: 0,
      });

      // Sum stock added directly in inventory within date range
      const addedByCode: Record<string, number> = {};
      await Promise.all(products.map(async (product) => {
        const moves = await prisma.inventoryMovement.findMany({
          where: { productId: product.id, date: { gte: start, lte: end } },
          select: { quantity: true },
        });
        let sumAdded = 0;
        for (const m of moves) {
          const q = Number(m.quantity) || 0;
          if (q > 0) sumAdded = money(sumAdded + q);
        }
        addedByCode[product.code] = sumAdded;
      }));

      totals.butterProduced = Math.max(totals.butterProduced, addedByCode.BUTTER || 0);
      totals.lassiProduced = Math.max(totals.lassiProduced, addedByCode.LASSI || 0);
      totals.gheeProduced = Math.max(totals.gheeProduced, addedByCode.GHEE || 0);

      const closingByCode: Record<string, number> = {};
      await Promise.all(products.map(async (product) => {
        const result = await prisma.inventoryMovement.aggregate({
          where: { productId: product.id, date: { lte: end } },
          _sum: { quantity: true },
        });
        closingByCode[product.code] = money(Number(result._sum.quantity || 0));
      }));

      // Pick weighted average supplier rate (by kg) in the selected date range
      const rangeCollections = await prisma.supplierCollection.findMany({
        where: { quantity: { gt: 0 }, rate: { gt: 0 }, date: { gte: from, lte: to } },
        select: { quantity: true, rate: true },
      });

      let rangeQty = 0;
      let rangeWeightedSum = 0;
      for (const c of rangeCollections) {
        const qty = Number(c.quantity || 0);
        const r = Number(c.rate || 0);
        if (qty > 0 && r > 0) {
          rangeQty += qty;
          rangeWeightedSum += qty * r;
        }
      }
      const rangeWeightedRate = rangeQty > 0 ? rangeWeightedSum / rangeQty : 0;

      const milkCostPerKg = money(
        rangeWeightedRate ||
        Number(supplierCost._avg.rate ?? 0) ||
        Number(rate?.milkRate || 0) * 0.65
      );
      const lassiRatePerKg = Number(rate?.lassiRate || 0);
      const butterRatePerKg = Number(rate?.butterRate || 0);
      const gheeRatePerKg = Number(rate?.gheeRate || 0);

      const milkAddedCost = money(totals.milkTotal * milkCostPerKg);

      const butterClosing = Math.max(closingByCode.BUTTER || 0, 0);
      const gheeClosing = Math.max(closingByCode.GHEE || 0, 0);

      // 1. Butter & Lassi Market Values (use closing stock when no production recorded)
      const effectiveButterKg = totals.butterProduced > 0 ? totals.butterProduced : butterClosing;
      const butterPriceValue = money(effectiveButterKg * butterRatePerKg);
      const lassiPriceValue = money(totals.lassiProduced * lassiRatePerKg);
      const totalButterLassiPrice = money(butterPriceValue + lassiPriceValue);

      // 2. Profit and Loss (Butter + Lassi) = total value - added milk cost
      const butterLassiProfitLoss = milkAddedCost > 0 || totalButterLassiPrice > 0
        ? money(totalButterLassiPrice - milkAddedCost)
        : 0;

      // 3. Cost Allocation proportionally between Butter and Lassi (use effectiveButterKg as denominator)
      let butterCostPerKg = 0;
      let lassiCostPerKg = 0;
      if (totalButterLassiPrice > 0 && milkAddedCost > 0) {
        const butterShare = butterPriceValue / totalButterLassiPrice;
        const lassiShare = lassiPriceValue / totalButterLassiPrice;
        const totalButterCost = money(milkAddedCost * butterShare);
        const totalLassiCost = money(milkAddedCost * lassiShare);
        butterCostPerKg = effectiveButterKg > 0 ? money(totalButterCost / effectiveButterKg) : 0;
        lassiCostPerKg = totals.lassiProduced > 0 ? money(totalLassiCost / totals.lassiProduced) : 0;
      } else if (milkAddedCost > 0 && effectiveButterKg > 0) {
        butterCostPerKg = money(milkAddedCost / effectiveButterKg);
      }

      // 4. Remaining Butter Cost = remaining butter weight * butter cost per kg
      const remainingButterCost = money(butterClosing * butterCostPerKg);

      // 5. Ghee Cost (only calculate conversion cost when butter is actually converted to ghee)
      const hasGheeConversion = totals.butterConverted > 0 && totals.gheeProduced > 0;
      const gheeTotalCost = hasGheeConversion ? money(totals.butterConverted * butterCostPerKg) : 0;
      const gheeCostPerKg = hasGheeConversion ? money(gheeTotalCost / totals.gheeProduced) : 0;
      const gheeTotalSellValue = totals.gheeProduced > 0 ? money(totals.gheeProduced * gheeRatePerKg) : 0;
      const gheeClosingSellValue = money(gheeClosing * gheeRatePerKg);
      const gheeClosingCostValue = hasGheeConversion ? money(gheeClosing * gheeCostPerKg) : 0;

      const lassiRecovery = money(totals.lassiSold * lassiRatePerKg);
      const butterInventoryValue = money(butterClosing * butterRatePerKg);
      const butterTotalValue = money(butterInventoryValue + lassiRecovery);
      const butterRecoveryResult = money(butterTotalValue - milkAddedCost);

      return ApiResponse.success(res, "F2 item summary.", {
        date: to,
        milkTotal: totals.milkTotal,
        milkRatePerKg: milkCostPerKg,
        milkCostPerKg,
        lassiRatePerKg,
        butterRatePerKg,
        gheeRatePerKg,
        milkAddedCost,
        milkRecoveredFromLassi: lassiRecovery,
        milkRecoveredFromButter: money(Math.min(totals.butterSold * butterRatePerKg, milkAddedCost)),
        milkLossCost: money(Math.max(milkAddedCost - lassiRecovery, 0)),
        butterInventoryValue,
        butterTotalValue,
        butterRecoveryResult,
        lassiProduced: totals.lassiProduced,
        lassiSold: totals.lassiSold,
        lassiRemaining: Math.max(closingByCode.LASSI || 0, 0),
        butterOpening: 0,
        butterProduced: totals.butterProduced,
        butterSold: totals.butterSold,
        butterConverted: totals.butterConverted,
        butterClosing,
        gheeOpening: 0,
        gheeProduced: totals.gheeProduced,
        gheeSold: totals.gheeSold,
        gheeClosing,
        butterPriceValue,
        lassiPriceValue,
        totalButterLassiPrice,
        butterLassiProfitLoss,
        butterCostPerKg,
        lassiCostPerKg,
        remainingButterCost,
        gheeTotalCost,
        gheeCostPerKg,
        gheeTotalSellValue,
        gheeClosingSellValue,
        gheeClosingCostValue,
      });

    } catch (err) { next(err); }
  }
}
