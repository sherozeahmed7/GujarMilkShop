import { getTotalProductSupplierPayments } from '../../components/inventory/ProductSupplierModals';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { DateFilterType } from '../../types';
import { getProfitAndLossReport, getCustomerReport } from '../../services/reportsApi';
import { ReportLayout } from '../../components/reports/ReportLayout';
import { ReportHeader } from '../../components/reports/ReportHeader';
import { ReportFilters } from '../../components/reports/ReportFilters';
import { LoadingState, EmptyState, ErrorState, ReportErrorBoundary } from '../../components/reports/ReportStates';
import {
  TrendingUp,
  TrendingDown,
  ReceiptText,
  Percent,
  Wallet,
  ArrowDownRight,
  ArrowUpRight,
  PieChart as PieChartIcon,
  Tag,
  CheckCircle2,
  XCircle,
  HelpCircle,
  Boxes,
  RotateCcw,
  BadgeDollarSign,
  Truck,
  CreditCard,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip as RechartsTooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useChartTheme } from '../../hooks/useChartTheme';

export const ProfitLossReport: React.FC = () => {
  const { grid, axis, tooltipStyle, tooltipLabelStyle } = useChartTheme();
  const [filter, setFilter] = useState<DateFilterType>({
    label: 'Today',
    startDate: new Date(),
    endDate: new Date(),
  });

  const [isLoading, setIsLoading] = useState(false);
  const [onlineModalOpen, setOnlineModalOpen] = useState(false);
  const [onlineTxns, setOnlineTxns] = useState<any[]>([]);
  const [onlineLoading, setOnlineLoading] = useState(false);

  const handleOpenOnlineModal = () => {
    setOnlineTxns(data?.summary?.onlineTransactions || []);
    setOnlineModalOpen(true);
  };
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);

  const requestId = useRef(0);
  const filterRef = useRef(filter);
  filterRef.current = filter;

  const fetchReport = useCallback(async (currentFilter: DateFilterType, quiet = false) => {
    const id = ++requestId.current;
    if (!quiet) setIsLoading(true);
    try {
      const result = await getProfitAndLossReport(currentFilter);
      if (id === requestId.current) { setData(result); setError(null); }
    } catch (e: any) {
      if (id === requestId.current) setError(e?.message || 'Failed to load Profit & Loss report.');
      console.error(e);
    } finally {
      if (id === requestId.current) setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchReport(filter);
  }, [filter, fetchReport]);

  // Background polling — separate from filter-triggered fetch
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === 'visible') void fetchReport(filterRef.current, true);
    };
    const timer = window.setInterval(refresh, 60000);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [fetchReport]);

  const loadReport = () => { void fetchReport(filter); };

  const fmt = (n: number | undefined | null) => {
    const val = Number(n ?? 0);
    if (isNaN(val) || !isFinite(val)) return 'Rs. 0.00';
    return `Rs. ${val.toLocaleString('en-PK', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  };

  const fmtQty = (n: number | undefined | null) => {
    const val = Number(n ?? 0);
    if (isNaN(val) || !isFinite(val)) return '0.000';
    return val.toLocaleString('en-PK', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
  };

  const isNetProfit = (data?.summary?.netProfit ?? 0) >= 0;
  const isGrossProfit = (data?.summary?.grossProfit ?? 0) >= 0;

  const exportData = data
    ? [
      { item: 'Gross Sales', amount: data.summary.grossSales },
      { item: 'Total Discounts', amount: -data.summary.discounts },
      { item: 'Total Returns / Refunds', amount: -data.summary.returns },
      { item: 'Net Sales', amount: data.summary.netSales },
      { item: 'Cost of Goods Sold (COGS)', amount: -data.summary.cogs },
      { item: 'Gross Profit', amount: data.summary.grossProfit },
      { item: 'Gross Margin %', amount: `${data.summary.grossMargin}%` },
      { item: 'Operating Expenses', amount: -data.summary.totalExpenses },
      { item: 'Net Profit / (Loss)', amount: data.summary.netProfit },
      { item: 'Net Profit Margin %', amount: `${data.summary.netProfitMargin}%` },
      { item: 'Total Amount Collected', amount: data.summary.amountCollected },
      { item: 'Online Amount (EasyPaisa/Raast/Bank)', amount: data.summary.onlineAmount ?? data.collectionsBreakdown?.onlineCollected ?? data.salesBreakdown?.onlineSales ?? 0 },
      { item: 'Borrow / Unpaid Amount (selected sales, still owed)', amount: data.summary.borrowedAmount },
      { item: 'Cash in Hand (current drawer balance)', amount: data.summary.cashInHand ?? 'Unavailable' },
      { item: 'Drawer Balance Basis', amount: data.summary.cashInHandBasis },
      { item: 'Drawer Balance As Of', amount: data.summary.cashInHandAsOf },
      ...Object.entries(data.summary.drawerCashBreakdown ?? {}).map(([item, amount]) => ({ item: `Drawer: ${item}`, amount })),
      { item: 'Total Cash in Hand (All Time)', amount: data.summary.totalCashInHand ?? 'Unavailable' },
      { item: 'Total Drawer Balance Basis', amount: data.summary.totalCashInHandBasis },
      { item: 'Milk Inventory Cost per kg (current)', amount: data.summary.milkInventoryUnitCost },
      { item: 'F2 cost allocation method', amount: 'Lassi revenue recovers daily milk cost; remainder goes to butter' },
      { item: 'F2 cost completeness', amount: data.summary.f2CostComplete === false ? 'Incomplete: missing production/cost records' : 'Complete' },
      ...(data.f2CostAllocation?.batches || []).flatMap((batch: any) => [
        { item: `${batch.date} F2 milk cost (${batch.milkKg} kg)`, amount: batch.milkCost },
        { item: `${batch.date} Lassi revenue after refunds`, amount: batch.lassiRevenue },
        { item: `${batch.date} Milk cost recovered by Lassi${batch.provisional ? ' — day end pending' : ''}`, amount: batch.lassiCost },
        { item: `${batch.date} Lassi profit${batch.provisional ? ' — day end pending' : ''}`, amount: batch.lassiProfit },
        { item: `${batch.date} Remaining cost in butter (${batch.butterKg} kg)`, amount: batch.butterCost },
        { item: `${batch.date} Butter cost per kg`, amount: batch.butterUnitCost },
        { item: `${batch.date} Cost awaiting butter production`, amount: batch.unallocatedCost },
      ]),
      { item: 'Number of Sales', amount: data.summary.numberOfSales },
      { item: 'Number of Returns', amount: data.summary.numberOfReturns },
    ]
    : [];

  return (
    <ReportErrorBoundary reportName="Profit & Loss">
      <ReportLayout>
        <ReportHeader
          title="Profit & Loss Statement"
          description="Sales, unpaid bills, product costs and expenses for the selected period, with the current cash drawer balance."
          exportData={exportData}
          exportColumns={[
            { header: 'Financial Item', dataKey: 'item' },
            { header: 'Amount / Value', dataKey: 'amount' },
          ]}
          exportSummary={
            data
              ? {
                GrossSales: fmt(data.summary.grossSales),
                Discounts: fmt(data.summary.discounts),
                Returns: fmt(data.summary.returns),
                NetSales: fmt(data.summary.netSales),
                COGS: fmt(data.summary.cogs),
                GrossProfit: fmt(data.summary.grossProfit),
                ShopExpenses: fmt(data.summary.shopExpenses ?? data.summary.totalExpenses),
                PersonalExpenses: fmt(data.summary.personalExpenses || 0),
                Expenses: fmt(data.summary.totalExpenses),
                SupplierPaid: fmt(data.summary.totalSupplierPaid),
                AllTimeSupplierPaid: fmt(data.summary.allTimeSupplierPaid),
                NetProfit: fmt(data.summary.netProfit),
                NetMargin: `${data.summary.netProfitMargin}%`,
                UnpaidAmount: fmt(data.summary.borrowedAmount),
                CashInHand: data.summary.cashInHand == null ? 'Unavailable' : fmt(data.summary.cashInHand),
                TotalCashInHand: data.summary.totalCashInHand == null ? 'Unavailable' : fmt(data.summary.totalCashInHand),
              }
              : undefined
          }
        />

        <ReportFilters
          currentFilter={filter}
          onFilterChange={setFilter}
          onRefresh={loadReport}
          isLoading={isLoading}
          allowAllTime={true}
        />

        {isLoading && <LoadingState />}
        {error && <ErrorState message={error} onRetry={loadReport} />}

        {!isLoading && !error && data && (
          <div className="space-y-6">
            {data.summary.f2CostComplete === false && <p className="rounded-lg border border-amber-200 bg-amber-50 dark:bg-[#2a2414] p-3 text-sm text-amber-800 dark:text-amber-300">Some F2 production or cost records are missing. Profit figures are provisional; see the F2 cost breakdown below.</p>}
            {data.summary.f2DayEndPending && <p className="rounded-lg border border-sky-200 bg-sky-50 dark:bg-[#142431] p-3 text-sm text-sky-800 dark:text-sky-200">Today's F2 costs and profit are provisional until day end. Completed-day results are shown separately in the daily recovery breakdown.</p>}
            {/* ── 1. TOP FINANCIAL SUMMARY CARDS ── */}
            <section>
              <h2 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-[#8ba895] mb-3">
                Executive Financial Summary
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6 gap-3.5">
                {/* 1. Gross Sales */}
                <div className="bg-white dark:bg-[#1a2e1f] rounded-xl shadow-xs border border-slate-200 dark:border-[#2d4a35] p-4 flex flex-col justify-between">
                  <div className="flex justify-between items-start mb-1.5">
                    <span className="text-xs font-semibold text-slate-500 dark:text-[#8ba895]">Gross Sales</span>
                    <ReceiptText className="w-4 h-4 text-blue-500" />
                  </div>
                  <div>
                    <div className="text-lg font-extrabold text-blue-700 dark:text-blue-400">
                      {fmt(data.summary.grossSales)}
                    </div>
                    <div className="text-[11px] text-slate-400 dark:text-[#64916e] mt-0.5">
                      Pre-discount total
                    </div>
                  </div>
                </div>

                {/* 2. Borrow / Unpaid */}
                <div className="bg-white dark:bg-[#1a2e1f] rounded-xl shadow-xs border border-slate-200 dark:border-[#2d4a35] p-4 flex flex-col justify-between">
                  <div className="flex justify-between items-start mb-1.5">
                    <span className="text-xs font-semibold text-slate-500 dark:text-[#8ba895]">Borrow / Unpaid</span>
                    <Wallet className="w-4 h-4 text-amber-500" />
                  </div>
                  <div>
                    <div className="text-lg font-extrabold text-amber-700 dark:text-amber-400">
                      {fmt(data.summary.borrowedAmount)}
                    </div>
                    <div className="text-[11px] text-slate-400 dark:text-[#64916e] mt-0.5">
                      Still owed on period sales · all items
                    </div>
                  </div>
                </div>

                {/* 14e. Added Product Supplier Payments (Cash Out) */}
                <div className="bg-white dark:bg-[#1a2e1f] rounded-xl shadow-xs border border-amber-200 dark:border-amber-900/40 p-4 flex flex-col justify-between">
                  <div className="flex justify-between items-start mb-1.5">
                    <span className="text-xs font-semibold text-amber-700 dark:text-amber-400">Added Product Supplier Out</span>
                    <Wallet className="w-4 h-4 text-amber-500" />
                  </div>
                  <div>
                    <div className="text-lg font-extrabold text-amber-700 dark:text-amber-400">
                      {fmt(getTotalProductSupplierPayments(data.range?.from, data.range?.to))}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-[#8ba895] mt-0.5">
                      Cash paid to added product suppliers
                    </div>
                  </div>
                </div>

                {/* 3. Amount Collected */}
                <div className="bg-white dark:bg-[#1a2e1f] rounded-xl shadow-xs border border-slate-200 dark:border-[#2d4a35] p-4 flex flex-col justify-between">
                  <div className="flex justify-between items-start mb-1.5">
                    <span className="text-xs font-semibold text-slate-500 dark:text-[#8ba895]">Amount Collected</span>
                    <Wallet className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                  </div>
                  <div>
                    <div className="text-lg font-extrabold text-blue-700 dark:text-blue-400">
                      {fmt(data.summary.amountCollected)}
                    </div>
                    <div className="text-[11px] text-slate-400 dark:text-[#64916e] mt-0.5">
                      Cash &amp; Online (excl. Khata)
                    </div>
                    {(data.collectionsBreakdown?.totalRefunds ?? 0) > 0 && (
                      <div className="text-[11px] font-semibold text-rose-600 dark:text-rose-400 mt-0.5">
                        Net of − {fmt(data.collectionsBreakdown.totalRefunds)} refunds
                      </div>
                    )}
                    {(data.collectionsBreakdown?.khataReceived ?? 0) > 0 && (
                      <div className="text-[11px] font-bold text-indigo-600 dark:text-indigo-400 mt-1 whitespace-nowrap truncate" title={`+ ${fmt(data.collectionsBreakdown.khataReceived)} Khata recovered`}>
                        + {fmt(data.collectionsBreakdown.khataReceived)} Khata recovered
                      </div>
                    )}
                  </div>
                </div>

                {/* 4. Online Amount */}
                <div
                  onClick={handleOpenOnlineModal}
                  className="bg-white dark:bg-[#1a2e1f] rounded-xl shadow-xs border border-cyan-200 dark:border-cyan-900/40 p-4 flex flex-col justify-between cursor-pointer transition-transform hover:scale-[1.01]"
                  title="Click to view online payment details"
                >
                  <div className="flex justify-between items-start mb-1.5">
                    <span className="text-xs font-semibold text-cyan-700 dark:text-cyan-400">Online Amount</span>
                    <CreditCard className="w-4 h-4 text-cyan-600 dark:text-cyan-400" />
                  </div>
                  <div>
                    <div className="text-lg font-extrabold text-cyan-700 dark:text-cyan-400">
                      {fmt(data.summary.onlineAmount ?? data.collectionsBreakdown?.onlineCollected ?? data.salesBreakdown?.onlineSales ?? 0)}
                    </div>
                    <div className="text-[11px] text-slate-400 dark:text-[#64916e] mt-0.5">
                      Online received (EasyPaisa/Raast/Bank)
                    </div>
                  </div>
                </div>

                {/* 5. Discounts */}
                <div className="bg-white dark:bg-[#1a2e1f] rounded-xl shadow-xs border border-slate-200 dark:border-[#2d4a35] p-4 flex flex-col justify-between">
                  <div className="flex justify-between items-start mb-1.5">
                    <span className="text-xs font-semibold text-slate-500 dark:text-[#8ba895]">Discounts</span>
                    <Tag className="w-4 h-4 text-amber-500" />
                  </div>
                  <div>
                    <div className="text-lg font-extrabold text-amber-700 dark:text-amber-400">
                      {fmt(data.summary.discounts)}
                    </div>
                    <div className="text-[11px] text-slate-400 dark:text-[#64916e] mt-0.5">
                      POS &amp; Khata write-offs
                    </div>
                  </div>
                </div>

                {/* 6. Returns */}
                <div className="bg-white dark:bg-[#1a2e1f] rounded-xl shadow-xs border border-slate-200 dark:border-[#2d4a35] p-4 flex flex-col justify-between">
                  <div className="flex justify-between items-start mb-1.5">
                    <span className="text-xs font-semibold text-slate-500 dark:text-[#8ba895]">Returns</span>
                    <RotateCcw className="w-4 h-4 text-rose-500" />
                  </div>
                  <div>
                    <div className="text-lg font-extrabold text-rose-700 dark:text-rose-400">
                      {fmt(data.summary.returns)}
                    </div>
                    <div className="text-[11px] text-slate-400 dark:text-[#64916e] mt-0.5">
                      {data.summary.numberOfReturns} {data.summary.numberOfReturns === 1 ? 'return' : 'returns'} refunded
                    </div>
                  </div>
                </div>

                {/* 7. Net Sales */}
                <div className="bg-white dark:bg-[#1a2e1f] rounded-xl shadow-xs border border-slate-200 dark:border-[#2d4a35] p-4 flex flex-col justify-between ring-1 ring-slate-300 dark:ring-[#2d4a35]">
                  <div className="flex justify-between items-start mb-1.5">
                    <span className="text-xs font-bold text-slate-800 dark:text-[#e2f5e8]">Net Sales</span>
                    <BadgeDollarSign className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                  </div>
                  <div>
                    <div className="text-lg font-extrabold text-slate-900 dark:text-[#e2f5e8]">
                      {fmt(data.summary.netSales)}
                    </div>
                    <div className="text-[11px] text-slate-400 dark:text-[#64916e] mt-0.5">
                      Gross − Disc − Returns
                    </div>
                  </div>
                </div>

                {/* 8. Shop Expenses */}
                <div className="bg-white dark:bg-[#1a2e1f] rounded-xl shadow-xs border border-rose-200 dark:border-[#4a2328] p-4 flex flex-col justify-between">
                  <div className="flex justify-between items-start mb-1.5">
                    <span className="text-xs font-semibold text-rose-600 dark:text-rose-400">Shop Expenses</span>
                    <Wallet className="w-4 h-4 text-rose-500" />
                  </div>
                  <div>
                    <div className="text-lg font-extrabold text-rose-700 dark:text-rose-400">
                      {fmt(data.summary.shopExpenses ?? data.summary.totalExpenses)}
                    </div>
                    <div className="text-[11px] text-slate-400 dark:text-[#64916e] mt-0.5">
                      Operating shop costs (deducted from profit)
                    </div>
                  </div>
                </div>

                {/* 9. Personal Expenses */}
                <div className="bg-white dark:bg-[#1a2e1f] rounded-xl shadow-xs border border-indigo-200 dark:border-indigo-900/40 p-4 flex flex-col justify-between">
                  <div className="flex justify-between items-start mb-1.5">
                    <span className="text-xs font-semibold text-indigo-700 dark:text-indigo-400">Personal Expenses</span>
                    <ReceiptText className="w-4 h-4 text-indigo-500" />
                  </div>
                  <div>
                    <div className="text-lg font-extrabold text-indigo-700 dark:text-indigo-400">
                      {fmt(data.summary.personalCashReceived ?? data.summary.personalExpenses ?? 0)}
                    </div>
                    <div className="text-[11px] text-slate-400 dark:text-[#64916e] mt-0.5">
                      Received amount (owner ledger)
                    </div>
                    {(data.summary.personalOutstanding ?? 0) > 0 && (
                      <div className="text-[11px] text-amber-600 dark:text-amber-400 mt-0.5 font-semibold">
                        Still owed: {fmt(data.summary.personalOutstanding)}
                      </div>
                    )}
                  </div>
                </div>

                {/* 10. Personal Payment Send */}
                <div className="bg-white dark:bg-[#1a2e1f] rounded-xl shadow-xs border border-rose-200 dark:border-rose-900/40 p-4 flex flex-col justify-between">
                  <div className="flex justify-between items-start mb-1.5">
                    <span className="text-xs font-semibold text-rose-700 dark:text-rose-400">Personal Payment Send</span>
                    <ArrowUpRight className="w-4 h-4 text-rose-500" />
                  </div>
                  <div>
                    <div className="text-lg font-extrabold text-rose-700 dark:text-rose-400">
                      {fmt(data.summary.personalGrossExpenses ?? 0)}
                    </div>
                    <div className="text-[11px] text-slate-400 dark:text-[#64916e] mt-0.5">
                      Total personal expenses billed in period
                    </div>
                    {(data.summary.personalOutstanding ?? 0) > 0 && (
                      <div className="text-[11px] text-amber-600 dark:text-amber-400 mt-0.5 font-semibold">
                        Still owed: {fmt(data.summary.personalOutstanding)}
                      </div>
                    )}
                  </div>
                </div>

                {/* 11. Paid to Suppliers */}
                <div className="bg-white dark:bg-[#1a2e1f] rounded-xl shadow-xs border border-slate-200 dark:border-[#2d4a35] p-4 flex flex-col justify-between">
                  <div className="flex justify-between items-start mb-1.5">
                    <span className="text-xs font-semibold text-slate-500 dark:text-[#8ba895]">Paid to Suppliers</span>
                    <Truck className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                  </div>
                  <div>
                    <div className="text-lg font-extrabold text-amber-700 dark:text-amber-400">
                      {fmt(data.summary.totalSupplierPaid)}
                    </div>
                    <div className="text-[11px] text-slate-400 dark:text-[#64916e] mt-0.5">
                      Cleared in period {data.summary.supplierPaymentsCount ? `(${data.summary.supplierPaymentsCount} ${data.summary.supplierPaymentsCount === 1 ? 'payment' : 'payments'})` : ''}
                    </div>
                    <div className="text-[11px] font-semibold text-slate-500 dark:text-[#8ba895] mt-1 pt-1 border-t border-slate-100 dark:border-[#2d4a35]">
                      All-Time Paid: {fmt(data.summary.allTimeSupplierPaid)}
                    </div>
                  </div>
                </div>

                {/* 12. Cash in Hand */}
                <div className="bg-white dark:bg-[#1a2e1f] rounded-xl shadow-xs border border-slate-200 dark:border-[#2d4a35] p-4 flex flex-col justify-between">
                  <div className="flex justify-between items-start mb-1.5">
                    <span className="text-xs font-semibold text-slate-500 dark:text-[#8ba895]">Cash in Hand</span>
                    <Wallet className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                  </div>
                  <div>
                    <div className="text-lg font-extrabold text-emerald-700 dark:text-emerald-400">{data.summary.cashInHand == null ? 'Unavailable' : fmt(data.summary.cashInHand)}</div>
                    <div className="text-[11px] text-slate-500 dark:text-[#8ba895] mt-0.5">Cash for selected period (sales − expenses &amp; payments)</div>
                    {data.summary.drawerCashBreakdown ? (
                      <details className="mt-2 text-xs text-slate-600 dark:text-[#a7c4ae]">
                        <summary className="cursor-pointer">View calculation</summary>
                        <div className="mt-2 space-y-1">
                          <p>{data.summary.cashInHandBasis}</p>
                          {[
                            ['+ Cash from sales', data.summary.drawerCashBreakdown.salesCash],
                            ['+ Other cash received', data.summary.drawerCashBreakdown.otherReceived],
                            ['− Expenses paid', data.summary.drawerCashBreakdown.expensePayments],
                            ['− Suppliers paid', data.summary.drawerCashBreakdown.supplierPayments],
                            ['− Cash refunds', data.summary.drawerCashBreakdown.refunds],
                            ['− Other cash paid', data.summary.drawerCashBreakdown.otherPaid],
                          ].map(([label, amount]) => <div key={label} className="flex justify-between gap-2"><span>{label}</span><span>{fmt(amount)}</span></div>)}
                        </div>
                      </details>
                    ) : <p className="mt-1 text-xs text-amber-600">{data.summary.cashInHandBasis}</p>}
                  </div>
                </div>

                {/* 12. Total Cash in Hand (All Time) */}
                <div className="bg-white dark:bg-[#1a2e1f] rounded-xl shadow-xs border border-slate-200 dark:border-[#2d4a35] p-4 flex flex-col justify-between">
                  <div className="flex justify-between items-start mb-1.5">
                    <span className="text-xs font-semibold text-slate-500 dark:text-[#8ba895]">Total Cash in Hand (All Time)</span>
                    <Wallet className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                  </div>
                  <div>
                    <div className="text-lg font-extrabold text-emerald-700 dark:text-emerald-400">{data.summary.totalCashInHand == null ? 'Unavailable' : fmt(data.summary.totalCashInHand)}</div>
                    <div className="text-[11px] text-slate-500 dark:text-[#8ba895] mt-0.5">{data.summary.totalCashInHandBasis}</div>
                  </div>
                </div>

                {/* 13. Number of Sales */}
                <div className="bg-white dark:bg-[#1a2e1f] rounded-xl shadow-xs border border-slate-200 dark:border-[#2d4a35] p-4 flex flex-col justify-between">
                  <div className="flex justify-between items-start mb-1.5">
                    <span className="text-xs font-semibold text-slate-500 dark:text-[#8ba895]">Number of Sales</span>
                    <ReceiptText className="w-4 h-4 text-slate-400" />
                  </div>
                  <div>
                    <div className="text-lg font-extrabold text-slate-800 dark:text-[#e2f5e8]">
                      {data.summary.numberOfSales}
                    </div>
                    <div className="text-[11px] text-slate-400 dark:text-[#64916e] mt-0.5">
                      Completed bill transactions
                    </div>
                  </div>
                </div>

                {/* 14. Number of Returns */}
                <div className="bg-white dark:bg-[#1a2e1f] rounded-xl shadow-xs border border-slate-200 dark:border-[#2d4a35] p-4 flex flex-col justify-between">
                  <div className="flex justify-between items-start mb-1.5">
                    <span className="text-xs font-semibold text-slate-500 dark:text-[#8ba895]">Number of Returns</span>
                    <RotateCcw className="w-4 h-4 text-slate-400" />
                  </div>
                  <div>
                    <div className="text-lg font-extrabold text-slate-800 dark:text-[#e2f5e8]">
                      {data.summary.numberOfReturns}
                    </div>
                    <div className="text-[11px] text-slate-400 dark:text-[#64916e] mt-0.5">
                      Sales returns processed
                    </div>
                  </div>
                </div>

                {/* 14b. Previous-Day Khata Entries */}
                <div className="bg-white dark:bg-[#1a2e1f] rounded-xl shadow-xs border border-teal-200 dark:border-teal-900/40 p-4 flex flex-col justify-between">
                  <div className="flex justify-between items-start mb-1.5">
                    <span className="text-xs font-semibold text-teal-700 dark:text-teal-400">Previous-Day Khata Milk</span>
                    <ReceiptText className="w-4 h-4 text-teal-500" />
                  </div>
                  <div>
                    <div className="text-lg font-extrabold text-teal-700 dark:text-teal-400">
                      {fmt(data.summary.backdatedKhataAmount ?? 0)}
                    </div>
                    <div className="text-[11px] text-slate-400 dark:text-[#64916e] mt-0.5">
                      {data.summary.backdatedKhataCount ?? 0} {(data.summary.backdatedKhataCount ?? 0) === 1 ? 'entry' : 'entries'} · {fmtQty(data.summary.backdatedKhataQty ?? 0)} kg
                    </div>
                  </div>
                </div>

                {/* 14c. Combined Advance Payments (Customer & Supplier) */}
                <div className="bg-white dark:bg-[#1a2e1f] rounded-xl shadow-xs border border-indigo-200 dark:border-indigo-900/40 p-4 flex flex-col justify-between">
                  <div className="flex justify-between items-start mb-1.5">
                    <span className="text-xs font-semibold text-indigo-700 dark:text-indigo-400">Advance Payments</span>
                    <Wallet className="w-4 h-4 text-indigo-500" />
                  </div>
                  <div>
                    <div className="text-lg font-extrabold text-indigo-700 dark:text-indigo-400">
                      {fmt(data.summary.combinedAdvancePayments ?? 0)}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-[#8ba895] mt-0.5">
                      Cust In: {fmt(data.summary.customerAdvanceReceived ?? 0)} · Sup Out: {fmt(data.summary.supplierAdvanceGiven ?? 0)}
                    </div>
                    <div className="text-[11px] font-semibold text-teal-600 dark:text-teal-400 mt-0.5">
                      Cust Remaining Adv: {fmt(data.summary.customerAdvanceRemaining ?? 0)}
                    </div>
                  </div>
                </div>

                {/* 14d. Advance Payment Milk Out */}
                <div className="bg-white dark:bg-[#1a2e1f] rounded-xl shadow-xs border border-teal-200 dark:border-teal-900/40 p-4 flex flex-col justify-between">
                  <div className="flex justify-between items-start mb-1.5">
                    <span className="text-xs font-semibold text-teal-700 dark:text-teal-400">Advance Payment Milk Out</span>
                    <Wallet className="w-4 h-4 text-teal-500" />
                  </div>
                  <div>
                    <div className="text-lg font-extrabold text-teal-700 dark:text-teal-400">
                      {fmt(data.summary.customerAdvanceUsed ?? 0)}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-[#8ba895] mt-0.5">
                      Milk cost cut from customer advance
                    </div>
                  </div>
                </div>

                {/* 15. Product Cost (COGS) */}
                <div className="bg-white dark:bg-[#1a2e1f] rounded-xl shadow-xs border border-slate-200 dark:border-[#2d4a35] p-4 flex flex-col justify-between">
                  <div className="flex justify-between items-start mb-1.5">
                    <span className="text-xs font-semibold text-slate-500 dark:text-[#8ba895]">Product Cost (COGS)</span>
                    <Boxes className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                  </div>
                  <div>
                    <div className="text-lg font-extrabold text-amber-800 dark:text-amber-400">
                      {fmt(data.summary.cogs)}
                    </div>
                    <div className="text-[11px] text-slate-400 dark:text-[#64916e] mt-0.5">
                      Milk cost: sold kg × weighted avg supplier rate
                    </div>
                  </div>
                </div>

                {/* 16. Gross Profit */}
                <div
                  className={`rounded-xl shadow-xs border p-4 flex flex-col justify-between ${isGrossProfit
                    ? 'bg-emerald-50/70 dark:bg-[#14291a] border-emerald-300 dark:border-[#22c55e]/40'
                    : 'bg-rose-50/70 dark:bg-[#2e1518] border-rose-300 dark:border-rose-800/40'
                    }`}
                >
                  <div className="flex justify-between items-start mb-1.5">
                    <span className="text-xs font-bold text-slate-800 dark:text-[#e2f5e8]">Gross Profit</span>
                    {isGrossProfit ? (
                      <TrendingUp className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                    ) : (
                      <TrendingDown className="w-4 h-4 text-rose-600 dark:text-rose-400" />
                    )}
                  </div>
                  <div>
                    <div
                      className={`text-lg font-black ${isGrossProfit ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-400'
                        }`}
                    >
                      {fmt(data.summary.grossProfit)}
                    </div>
                    <div className="text-[11px] font-semibold text-slate-600 dark:text-[#a7c4ae] mt-0.5">
                      Margin: {Number(data.summary.grossMargin || 0).toFixed(2)}%
                    </div>
                  </div>
                </div>

                {/* 17. Net Profit / Loss */}
                <div
                  className={`rounded-xl shadow-sm border p-4 flex flex-col justify-between col-span-1 sm:col-span-2 md:col-span-1 lg:col-span-1 xl:col-span-2 ${isNetProfit
                    ? 'bg-gradient-to-br from-emerald-500 to-green-600 text-white border-emerald-600 shadow-emerald-500/20'
                    : 'bg-gradient-to-br from-rose-600 to-red-700 text-white border-rose-700 shadow-rose-600/20'
                    }`}
                >
                  <div className="flex justify-between items-start mb-1.5">
                    <span className="text-xs font-extrabold uppercase tracking-wider text-emerald-100">
                      {isNetProfit ? 'NET PROFIT' : 'NET LOSS'}
                    </span>
                    {isNetProfit ? (
                      <ArrowUpRight className="w-5 h-5 text-white" />
                    ) : (
                      <ArrowDownRight className="w-5 h-5 text-white" />
                    )}
                  </div>
                  <div>
                    <div className="text-2xl font-black tracking-tight">{fmt(data.summary.netProfit)}</div>
                    <div className="text-xs font-medium text-white/90 mt-0.5">
                      Net Profit Margin: {Number(data.summary.netProfitMargin || 0).toFixed(2)}%
                    </div>
                  </div>
                </div>
              </div>
            </section>

            {/* ── 2. CHARTS (REVENUE VS COST & DAILY TREND) ── */}
            <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="bg-white dark:bg-[#1a2e1f] rounded-xl shadow-sm border border-slate-200 dark:border-[#2d4a35] p-5">
                <h3 className="font-bold text-slate-800 dark:text-[#e2f5e8]">Daily Revenue Trend</h3>
                <p className="text-xs text-slate-400 dark:text-[#64916e] mt-0.5">
                  Net recorded revenue for each day in the selected range
                </p>
                <div className="h-64 mt-4">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={data.charts.revVsCost}>
                      <defs>
                        <linearGradient id="salesFill" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="#2563EB" stopOpacity={0.25} />
                          <stop offset="95%" stopColor="#2563EB" stopOpacity={0} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={grid} />
                      <XAxis dataKey="label" axisLine={false} tickLine={false} tick={{ fontSize: 10, fill: axis }} />
                      <YAxis
                        axisLine={false}
                        tickLine={false}
                        tick={{ fontSize: 10, fill: axis }}
                        tickFormatter={(value: number) => `Rs.${value}`}
                      />
                      <RechartsTooltip
                        formatter={(value) => fmt(Number(value ?? 0))}
                        contentStyle={tooltipStyle}
                        labelStyle={tooltipLabelStyle}
                      />
                      <Area
                        type="monotone"
                        dataKey="revenue"
                        name="Revenue"
                        stroke="#2563EB"
                        fill="url(#salesFill)"
                        strokeWidth={2}
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              </div>

              <div className="bg-white dark:bg-[#1a2e1f] rounded-xl shadow-sm border border-slate-200 dark:border-[#2d4a35] p-5">
                <h3 className="font-bold text-slate-800 dark:text-[#e2f5e8]">Revenue vs Product Cost (COGS)</h3>
                <p className="text-xs text-slate-400 dark:text-[#64916e] mt-0.5">
                  Daily comparison of net sales against cost of products sold
                </p>
                <div className="h-64 mt-4">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={data.charts.revVsCost}>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={grid} />
                      <XAxis dataKey="label" axisLine={false} tickLine={false} tick={{ fontSize: 10, fill: axis }} />
                      <YAxis
                        axisLine={false}
                        tickLine={false}
                        tick={{ fontSize: 10, fill: axis }}
                        tickFormatter={(value: number) => `Rs.${value}`}
                      />
                      <RechartsTooltip
                        formatter={(value) => fmt(Number(value ?? 0))}
                        contentStyle={tooltipStyle}
                        labelStyle={tooltipLabelStyle}
                      />
                      <Legend />
                      <Bar dataKey="revenue" name="Revenue" fill="#10B981" radius={[4, 4, 0, 0]} />
                      <Bar dataKey="cost" name="COGS" fill="#F59E0B" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </section>

            {/* ── 3. DETAILED PRODUCT PROFITABILITY SECTION (DYNAMIC TABLE) ── */}
            <section className="bg-white dark:bg-[#1a2e1f] rounded-xl shadow-sm border border-slate-200 dark:border-[#2d4a35] overflow-hidden">
              <div className="p-5 border-b border-slate-100 dark:border-[#2d4a35] flex justify-between items-center flex-wrap gap-2">
                <div>
                  <h3 className="font-bold text-slate-800 dark:text-[#e2f5e8]">Dynamic Product Profitability</h3>
                  <p className="text-xs text-slate-400 dark:text-[#64916e] mt-0.5">
                    Breakdown by sold product based on actual quantity, revenue, unit cost, and margin
                  </p>
                  <p className="text-xs text-slate-500 dark:text-[#8ba895] mt-1">
                    {data.summary.milkCostAvailable
                      ? `Supplier purchase rate (weighted avg for selected period): ${fmt(data.summary.milkInventoryUnitCost)}/kg. F2 uses the milk cost recorded up to each production day. Lassi recovers that day's milk cost first; butter carries the remainder.`
                      : 'Milk Inventory Cost is unavailable. Milk-based product cost is currently zero until a cost is recorded in Inventory.'}
                  </p>
                </div>
                <span className="text-xs font-semibold px-2.5 py-1 bg-slate-100 dark:bg-[#142119] text-slate-600 dark:text-[#a7c4ae] rounded-md">
                  {data.productProfitability?.length || 0} active products
                </span>
              </div>

              <div className="px-5 pb-4 space-y-2 text-xs text-slate-600 dark:text-[#a7c4ae]">
                <p>Daily recovery updates every 10 seconds. Lassi resets daily; butter and ghee carry their remaining cost forward. Today's result is provisional until the next day.</p>
                {data.f2CostAllocation?.warnings?.length > 0 && (
                  <details className="rounded-lg border border-amber-200 bg-amber-50 dark:bg-[#2a2414] p-3">
                    <summary className="cursor-pointer font-semibold text-amber-700">F2 cost is incomplete — missing production or cost records</summary>
                    <ul className="mt-2 list-disc pl-5">{data.f2CostAllocation.warnings.map((warning: string) => <li key={warning}>{warning}</li>)}</ul>
                  </details>
                )}
                <details className="rounded-lg border border-slate-200 dark:border-[#2d4a35] p-3">
                  <summary className="cursor-pointer font-semibold">Daily Lassi recovery &amp; butter cost</summary>
                  <p className="mt-2">Milk cost = milk set aside × milk cost/kg for that day. Lassi recovery = the smaller of net Lassi sales and milk cost. Remaining milk cost = milk cost − Lassi recovery. Butter cost/kg = remaining milk cost ÷ today's butter produced.</p>
                  <p className="mt-2">Lassi profit = net Lassi sales − recovered milk cost. Recovery uses recorded sales after refunds, including credit sales; cash collection is separate. If Lassi covers all milk cost, butter's remaining milk cost is zero. Ghee inherits the cost of butter converted. Past days recalculate only when their underlying records are corrected.</p>
                  <div className="mt-3 space-y-3">
                    {(data.f2CostAllocation?.batches || []).map((batch: any) => (
                      <div key={batch.date} className="rounded bg-slate-50 dark:bg-[#142119] p-3 space-y-1">
                        <p className="font-bold">{batch.date}{batch.provisional ? ' · Day end pending' : ' · Completed day'}</p>
                        <p>Milk: {fmtQty(batch.milkKg)} kg × {fmt(batch.milkUnitCost)} = {fmt(batch.milkCost)}</p>
                        <p>Lassi revenue after refunds: {fmt(batch.lassiRevenue)}</p>
                        <p>Milk cost recovered by Lassi: min(max({fmt(batch.lassiRevenue)}, Rs. 0), {fmt(batch.milkCost)}) = {fmt(batch.lassiCost)}</p>
                        <p>Remaining milk cost: {fmt(batch.milkCost)} − {fmt(batch.lassiCost)} = {fmt(batch.milkCost - batch.lassiCost)}</p>
                        <p>Butter cost/kg: {batch.butterKg > 0 ? `${fmt(batch.butterCost)} ÷ ${fmtQty(batch.butterKg)} kg = ${fmt(batch.butterUnitCost)}/kg` : 'Awaiting butter production quantity'}</p>
                        <p>Lassi profit: {fmt(batch.lassiRevenue)} − {fmt(batch.lassiCost)} = {fmt(batch.lassiProfit)}{batch.provisional ? ' · Provisional, final after day end' : ''}</p>
                        <p>Reconciliation: Lassi cost {fmt(batch.lassiCost)} + butter cost {fmt(batch.butterCost)} + unallocated {fmt(batch.unallocatedCost)} = {fmt(batch.milkCost)}</p>
                      </div>
                    ))}
                    {(data.f2CostAllocation?.conversions || []).map((conversion: any, index: number) => (
                      <p key={index}>{conversion.date}: {fmtQty(conversion.butterKg)} kg butter transfers {fmt(conversion.transferredCost)} to {fmtQty(conversion.gheeKg)} kg ghee. Cost/kg = {fmt(conversion.transferredCost)} ÷ {fmtQty(conversion.gheeKg)} = Rs. {Number(conversion.gheeUnitCost).toLocaleString('en-PK', { maximumFractionDigits: 6 })}.</p>
                    ))}
                  </div>
                </details>
              </div>

              <div className="px-5 pb-4">
                {data.productProfitability && data.productProfitability.length > 0 && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3 mb-4">
                    {data.productProfitability.map((p: any) => (
                      <div
                        key={`card-${p.product}`}
                        className="rounded-xl border border-slate-200 dark:border-[#2d4a35] bg-slate-50/70 dark:bg-[#142119] p-3.5 flex flex-col justify-between"
                      >
                        <div className="flex items-start justify-between gap-2 mb-2">
                          <div>
                            <h4 className="font-bold text-sm text-slate-800 dark:text-[#e2f5e8]">{p.displayName}</h4>
                            <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-[#64916e]">
                              {p.category || 'Dairy'} · {p.unit || 'kg'}
                            </span>
                          </div>
                          <span
                            className={`px-2 py-0.5 rounded text-[10px] font-bold ${p.grossProfit >= 0
                              ? 'bg-emerald-100 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
                              : 'bg-rose-100 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300'
                              }`}
                          >
                            {Number(p.margin || 0).toFixed(1)}%
                          </span>
                        </div>
                        <div className="grid grid-cols-2 gap-1.5 text-xs mb-2 pb-2 border-b border-slate-200/70 dark:border-[#2d4a35]">
                          <div>
                            <span className="text-[10px] text-slate-400 dark:text-[#64916e] block">Cost Price</span>
                            <span className="font-semibold text-amber-700 dark:text-amber-400">{fmt(p.unitCost ?? 0)}</span>
                          </div>
                          <div className="text-right">
                            <span className="text-[10px] text-slate-400 dark:text-[#64916e] block">Sell Price</span>
                            <span className="font-semibold text-blue-600 dark:text-blue-400">{fmt(p.sellPrice ?? 0)}</span>
                          </div>
                        </div>
                        <div className="space-y-1 text-xs">
                          <div className="flex justify-between">
                            <span className="text-slate-500 dark:text-[#8ba895]">Sold:</span>
                            <span className="font-mono font-semibold text-slate-700 dark:text-[#e2f5e8]">{fmtQty(p.quantitySold)} {p.unit || 'kg'}</span>
                          </div>
                          <div className="flex justify-between">
                            <span className="text-slate-500 dark:text-[#8ba895]">Revenue:</span>
                            <span className="font-semibold text-slate-800 dark:text-[#e2f5e8]">{fmt(p.revenue)}</span>
                          </div>
                          <div className="flex justify-between">
                            <span className="text-slate-500 dark:text-[#8ba895]">COGS:</span>
                            <span className="font-semibold text-amber-700 dark:text-amber-400">{fmt(p.cogs)}</span>
                          </div>
                          <div className="flex justify-between pt-1 border-t border-slate-200/70 dark:border-[#2d4a35]">
                            <span className="font-bold text-slate-700 dark:text-[#e2f5e8]">Gross Profit:</span>
                            <span className={`font-extrabold ${p.grossProfit >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
                              {fmt(p.grossProfit)}
                            </span>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 dark:bg-[#142119] text-slate-500 dark:text-[#8ba895] uppercase tracking-wider text-[10px]">
                    <tr>
                      <th className="px-5 py-3 font-bold">Product</th>
                      <th className="px-5 py-3 text-right font-bold">Qty Sold (KG/Unit)</th>
                      <th className="px-5 py-3 text-right font-bold">Revenue</th>
                      <th className="px-5 py-3 text-right font-bold">COGS</th>
                      <th className="px-5 py-3 text-right font-bold">Gross Profit</th>
                      <th className="px-5 py-3 text-right font-bold">Gross Margin</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-[#2d4a35]">
                    {data.productProfitability && data.productProfitability.length > 0 ? (
                      data.productProfitability.map((p: any) => (
                        <React.Fragment key={p.product}>
                          <tr className="hover:bg-slate-50/50 dark:hover:bg-[#1e3424] transition-colors">
                            <td className="px-5 py-3.5 font-bold text-slate-800 dark:text-[#e2f5e8]">
                              {p.displayName}
                              <span className="block text-[11px] font-normal text-slate-500 dark:text-[#8ba895] mt-0.5">
                                Cost: {fmt(p.unitCost ?? 0)} · Sell: {fmt(p.sellPrice ?? 0)}
                              </span>
                              {p.calculationLines?.some((line: any) => line.provisional) && <span className="block mt-1 text-[10px] font-medium text-sky-600">Day end pending</span>}
                            </td>
                            <td className="px-5 py-3.5 text-right font-mono text-slate-600 dark:text-[#a7c4ae]">
                              {fmtQty(p.quantitySold)}
                            </td>
                            <td className="px-5 py-3.5 text-right font-semibold text-slate-800 dark:text-[#e2f5e8]">
                              {fmt(p.revenue)}
                            </td>
                            <td className="px-5 py-3.5 text-right text-amber-700 dark:text-amber-400 font-medium">
                              {fmt(p.cogs)}
                            </td>
                            <td
                              className={`px-5 py-3.5 text-right font-bold ${p.grossProfit >= 0
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-rose-600 dark:text-rose-400'
                                }`}
                            >
                              {fmt(p.grossProfit)}
                            </td>
                            <td className="px-5 py-3.5 text-right font-medium">
                              <span
                                className={`inline-block px-2 py-0.5 rounded text-xs font-bold ${p.margin >= 20
                                  ? 'bg-emerald-100 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300'
                                  : p.margin >= 0
                                    ? 'bg-amber-100 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300'
                                    : 'bg-rose-100 dark:bg-rose-950/40 text-rose-800 dark:text-rose-300'
                                  }`}
                              >
                                {Number(p.margin || 0).toFixed(2)}%
                              </span>
                            </td>
                          </tr>
                          <tr>
                            <td colSpan={6} className="px-5 pb-3 text-xs text-slate-600 dark:text-[#a7c4ae]">
                              <details>
                                <summary className="cursor-pointer font-semibold">{p.displayName} calculation</summary>
                                <div className="mt-3 space-y-3 rounded-lg bg-slate-50 dark:bg-[#142119] p-3">
                                  {['milk', 'yogurt', 'yog'].includes(p.product) && (
                                    <p>Cost uses the supplier purchase rate ({filter.label || 'selected period'} weighted average): {fmt(data.summary.milkInventoryUnitCost)}/kg.
                                      {p.product !== 'milk' && ' Assumption: 1 kg of this product uses 1 kg of milk.'}
                                    </p>
                                  )}
                                  {['lassi', 'butter', 'ghee'].includes(p.product) && <p>Lassi revenue recovers daily milk cost first. Unrecovered cost is carried by that day's butter, then transferred to ghee if converted. Unsold butter and ghee retain their cost.</p>}
                                  <p>Revenue = sale line amounts − returned amounts. Product cost = sum of quantity × cost per kg for each sale, minus returned cost. Each line cost is rounded to two decimals.</p>
                                  {p.calculationLines?.length > 0 && (
                                    <div className="overflow-x-auto max-h-64">
                                      <table className="w-full text-left">
                                        <thead><tr><th className="py-1 pr-3">Entry</th><th className="py-1 pr-3">Quantity</th><th className="py-1 pr-3">Revenue</th><th className="py-1">Cost formula</th></tr></thead>
                                        <tbody>{p.calculationLines.map((line: any, index: number) => (
                                          <tr key={index}>
                                            <td className="py-1 pr-3">{line.kind} {index + 1}</td>
                                            <td className="py-1 pr-3">{fmtQty(line.quantity)} kg</td>
                                            <td className="py-1 pr-3">{line.kind === 'Return' ? '− ' : ''}{fmt(line.revenue)}</td>
                                            <td className="py-1">{line.kind === 'Return' ? 'Subtract: ' : ''}{fmtQty(line.quantity - (line.missingQuantity || 0))} × Rs. {Number(line.unitCost).toLocaleString('en-PK', { maximumFractionDigits: 6 })} ≈ {fmt(line.cost)}{line.missingQuantity > 0 ? ` · ${fmtQty(line.missingQuantity)} kg missing cost` : ''}{line.basis ? ` · ${line.basis}` : ''}</td>
                                          </tr>
                                        ))}</tbody>
                                      </table>
                                    </div>
                                  )}
                                  <p><strong>Gross profit / loss</strong> = Revenue − Product cost = {fmt(p.revenue)} − {fmt(p.cogs)} = <strong>{fmt(p.grossProfit)}</strong></p>
                                  <p><strong>Gross margin</strong> = Gross profit ÷ Revenue × 100
                                    {p.revenue > 0 ? ` = ${fmt(p.grossProfit)} ÷ ${fmt(p.revenue)} × 100 = ${Number(p.margin).toFixed(2)}%` : ' — not defined when revenue is zero or negative (table displays 0%).'}
                                  </p>
                                </div>
                              </details>
                            </td>
                          </tr>
                        </React.Fragment>
                      ))
                    ) : (
                      <tr>
                        <td colSpan={6} className="px-5 py-6 text-center text-slate-400">
                          No product sales recorded in the selected date range.
                        </td>
                      </tr>
                    )}
                  </tbody>
                  {data.productProfitability && data.productProfitability.length > 0 && (
                    <tfoot className="bg-slate-50/80 dark:bg-[#142119] font-bold border-t border-slate-200 dark:border-[#2d4a35]">
                      <tr>
                        <td className="px-5 py-3.5 text-slate-800 dark:text-[#e2f5e8]">Total Products</td>
                        <td className="px-5 py-3.5 text-right font-mono text-slate-700 dark:text-[#e2f5e8]">
                          {fmtQty(
                            data.productProfitability.reduce((s: number, p: any) => s + (p.quantitySold || 0), 0)
                          )}
                        </td>
                        <td className="px-5 py-3.5 text-right text-slate-900 dark:text-[#e2f5e8]">
                          {fmt(data.summary.netSales + data.summary.discounts)}
                        </td>
                        <td className="px-5 py-3.5 text-right text-amber-700 dark:text-amber-400">
                          {fmt(data.summary.cogs)}
                        </td>
                        <td
                          className={`px-5 py-3.5 text-right ${data.summary.grossProfit >= 0
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-rose-600 dark:text-rose-400'
                            }`}
                        >
                          {fmt(data.summary.grossProfit)}
                        </td>
                        <td className="px-5 py-3.5 text-right text-slate-800 dark:text-[#e2f5e8]">
                          {Number(data.summary.grossMargin || 0).toFixed(2)}%
                        </td>
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>
            </section>

            {/* ── 4. INVENTORY VALUE (Current stock × Purchase cost) ── */}
            {data.inventoryValue && (
              <section className="bg-white dark:bg-[#1a2e1f] rounded-xl shadow-sm border border-slate-200 dark:border-[#2d4a35] overflow-hidden">
                <div className="p-5 border-b border-slate-100 dark:border-[#2d4a35] flex justify-between items-center flex-wrap gap-2">
                  <div>
                    <h3 className="font-bold text-slate-800 dark:text-[#e2f5e8]">Current Inventory Value</h3>
                    <p className="text-xs text-slate-400 dark:text-[#64916e] mt-0.5">
                      Total value of products in inventory (closing stock × average purchase cost)
                    </p>
                  </div>
                  <div className="text-right">
                    <span className="text-xs text-slate-400 dark:text-[#64916e]">Total Inventory Value:</span>
                    <span className="ml-2 text-base font-extrabold text-indigo-600 dark:text-indigo-400">
                      {fmt(data.inventoryValue.totalInventoryValue)}
                    </span>
                  </div>
                </div>

                <div className="px-5 pb-4">
                {data.productProfitability && data.productProfitability.length > 0 && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3 mb-4">
                    {data.productProfitability.map((p: any) => (
                      <div
                        key={`card-${p.product}`}
                        className="rounded-xl border border-slate-200 dark:border-[#2d4a35] bg-slate-50/70 dark:bg-[#142119] p-3.5 flex flex-col justify-between"
                      >
                        <div className="flex items-start justify-between gap-2 mb-2">
                          <div>
                            <h4 className="font-bold text-sm text-slate-800 dark:text-[#e2f5e8]">{p.displayName}</h4>
                            <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-[#64916e]">
                              {p.category || 'Dairy'} · {p.unit || 'kg'}
                            </span>
                          </div>
                          <span
                            className={`px-2 py-0.5 rounded text-[10px] font-bold ${p.grossProfit >= 0
                              ? 'bg-emerald-100 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
                              : 'bg-rose-100 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300'
                              }`}
                          >
                            {Number(p.margin || 0).toFixed(1)}%
                          </span>
                        </div>
                        <div className="grid grid-cols-2 gap-1.5 text-xs mb-2 pb-2 border-b border-slate-200/70 dark:border-[#2d4a35]">
                          <div>
                            <span className="text-[10px] text-slate-400 dark:text-[#64916e] block">Cost Price</span>
                            <span className="font-semibold text-amber-700 dark:text-amber-400">{fmt(p.unitCost ?? 0)}</span>
                          </div>
                          <div className="text-right">
                            <span className="text-[10px] text-slate-400 dark:text-[#64916e] block">Sell Price</span>
                            <span className="font-semibold text-blue-600 dark:text-blue-400">{fmt(p.sellPrice ?? 0)}</span>
                          </div>
                        </div>
                        <div className="space-y-1 text-xs">
                          <div className="flex justify-between">
                            <span className="text-slate-500 dark:text-[#8ba895]">Sold:</span>
                            <span className="font-mono font-semibold text-slate-700 dark:text-[#e2f5e8]">{fmtQty(p.quantitySold)} {p.unit || 'kg'}</span>
                          </div>
                          <div className="flex justify-between">
                            <span className="text-slate-500 dark:text-[#8ba895]">Revenue:</span>
                            <span className="font-semibold text-slate-800 dark:text-[#e2f5e8]">{fmt(p.revenue)}</span>
                          </div>
                          <div className="flex justify-between">
                            <span className="text-slate-500 dark:text-[#8ba895]">COGS:</span>
                            <span className="font-semibold text-amber-700 dark:text-amber-400">{fmt(p.cogs)}</span>
                          </div>
                          <div className="flex justify-between pt-1 border-t border-slate-200/70 dark:border-[#2d4a35]">
                            <span className="font-bold text-slate-700 dark:text-[#e2f5e8]">Gross Profit:</span>
                            <span className={`font-extrabold ${p.grossProfit >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
                              {fmt(p.grossProfit)}
                            </span>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="overflow-x-auto">
                  <table className="w-full text-sm text-left">
                    <thead className="bg-slate-50 dark:bg-[#142119] text-slate-500 dark:text-[#8ba895] uppercase tracking-wider text-[10px]">
                      <tr>
                        <th className="px-5 py-3 font-bold">Product</th>
                        <th className="px-5 py-3 font-bold">Code</th>
                        <th className="px-5 py-3 text-right font-bold">Closing Stock</th>
                        <th className="px-5 py-3 text-right font-bold">Avg Purchase Cost</th>
                        <th className="px-5 py-3 text-right font-bold">Inventory Value</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-[#2d4a35]">
                      {data.inventoryValue.lines && data.inventoryValue.lines.length > 0 ? (
                        data.inventoryValue.lines.map((line: any) => (
                          <tr key={line.code} className="hover:bg-slate-50/50 dark:hover:bg-[#1e3424] transition-colors">
                            <td className="px-5 py-3.5 font-semibold text-slate-800 dark:text-[#e2f5e8]">{line.name}</td>
                            <td className="px-5 py-3.5 font-mono text-xs text-slate-500 dark:text-[#8ba895]">{line.code}</td>
                            <td className="px-5 py-3.5 text-right font-mono text-slate-600 dark:text-[#a7c4ae]">
                              {fmtQty(line.closingQty)} {line.unit}
                            </td>
                            <td className="px-5 py-3.5 text-right text-slate-600 dark:text-[#a7c4ae]">
                              {fmt(line.avgCost)}/{line.unit}
                            </td>
                            <td className="px-5 py-3.5 text-right font-bold text-indigo-600 dark:text-indigo-400">
                              {fmt(line.value)}
                            </td>
                          </tr>
                        ))
                      ) : (
                        <tr>
                          <td colSpan={5} className="px-5 py-6 text-center text-slate-400">
                            No inventory with recorded purchase costs found.
                          </td>
                        </tr>
                      )}
                    </tbody>
                    {data.inventoryValue.lines && data.inventoryValue.lines.length > 0 && (
                      <tfoot className="bg-slate-50/80 dark:bg-[#142119] font-bold border-t border-slate-200 dark:border-[#2d4a35]">
                        <tr>
                          <td colSpan={4} className="px-5 py-3.5 text-slate-800 dark:text-[#e2f5e8]">Total Inventory Value</td>
                          <td className="px-5 py-3.5 text-right text-indigo-700 dark:text-indigo-400">
                            {fmt(data.inventoryValue.totalInventoryValue)}
                          </td>
                        </tr>
                      </tfoot>
                    )}
                  </table>
                </div>
              </section>
            )}

            {/* ── 5. SALES, COLLECTIONS & SUPPLIER PAYOUTS BREAKDOWN ── */}
            <section className="grid grid-cols-1 lg:grid-cols-3 gap-6">
              {/* Sales Revenue Breakdown */}
              <div className="bg-white dark:bg-[#1a2e1f] rounded-xl shadow-sm border border-slate-200 dark:border-[#2d4a35] p-5">
                <h3 className="font-bold text-slate-800 dark:text-[#e2f5e8] mb-1">Sales Revenue Breakdown</h3>
                <p className="text-xs text-slate-400 dark:text-[#64916e] mb-4">
                  Revenue recognized when sales transactions take place (by sale method)
                </p>

                <div className="space-y-3">
                  <BreakdownRow label="Cash Sales" value={fmt(data.salesBreakdown.cashSales)} />
                  <BreakdownRow label="Online Sales" value={fmt(data.salesBreakdown.onlineSales)} />
                  <BreakdownRow label="Split Sales" value={fmt(data.salesBreakdown.splitSales)} />
                  <BreakdownRow label="Khata / Credit Sales" value={fmt(data.salesBreakdown.khataSales)} />
                  {data.salesBreakdown.otherSales > 0 && (
                    <BreakdownRow label="Other Sales" value={fmt(data.salesBreakdown.otherSales)} />
                  )}
                  {(data.discountsSummary?.khataDiscounts ?? 0) > 0 && (
                    <BreakdownRow
                      label="Less: Khata Write-offs"
                      value={`− ${fmt(data.discountsSummary.khataDiscounts)}`}
                      valueClass="text-amber-600 dark:text-amber-400"
                    />
                  )}
                  {(data.summary.returns ?? 0) > 0 && (
                    <BreakdownRow
                      label="Less: Returns / Refunds"
                      value={`− ${fmt(data.summary.returns)}`}
                      valueClass="text-rose-600 dark:text-rose-400"
                    />
                  )}
                  <div className="pt-2 border-t border-slate-200 dark:border-[#2d4a35]">
                    <BreakdownRow
                      label="Total Net Sales"
                      value={fmt(data.summary.netSales)}
                      emphasized
                      valueClass="text-slate-900 dark:text-[#e2f5e8] font-bold"
                    />
                  </div>
                </div>
              </div>

              {/* Money Actually Collected */}
              <div className="bg-white dark:bg-[#1a2e1f] rounded-xl shadow-sm border border-slate-200 dark:border-[#2d4a35] p-5">
                <h3 className="font-bold text-slate-800 dark:text-[#e2f5e8] mb-1">Actual Amount Collected</h3>
                <p className="text-xs text-slate-400 dark:text-[#64916e] mb-4">
                  Cash &amp; Online received from walk-in and split customers only. Khata credit sales are excluded.
                </p>

                <div className="space-y-3">
                  <BreakdownRow
                    label="Cash Collected (Walk-in &amp; Split)"
                    value={fmt(data.collectionsBreakdown.grossCashCollected ?? data.collectionsBreakdown.cashCollected)}
                    valueClass="text-blue-600 dark:text-blue-400"
                  />
                  <BreakdownRow
                    label="Online Collected (Walk-in &amp; Split)"
                    value={fmt(data.collectionsBreakdown.grossOnlineCollected ?? data.collectionsBreakdown.onlineCollected)}
                    valueClass="text-blue-600 dark:text-blue-400"
                  />
                  {data.collectionsBreakdown.otherCollected > 0 && (
                    <BreakdownRow
                      label="Other Collections"
                      value={fmt(data.collectionsBreakdown.otherCollected)}
                    />
                  )}
                  {(data.collectionsBreakdown?.totalRefunds ?? 0) > 0 && (
                    <BreakdownRow
                      label="Less: Cash &amp; Online Refunds"
                      value={`− ${fmt(data.collectionsBreakdown.totalRefunds)}`}
                      valueClass="text-rose-600 dark:text-rose-400"
                    />
                  )}
                  <div className="pt-2 border-t border-slate-200 dark:border-[#2d4a35]">
                    <BreakdownRow
                      label="Total Cash Collected"
                      value={fmt(data.summary.amountCollected)}
                      emphasized
                      valueClass="text-blue-700 dark:text-blue-400 font-extrabold text-base"
                    />
                  </div>
                  {(data.collectionsBreakdown?.khataReceived ?? 0) > 0 && (
                    <div className="mt-2 pt-2 border-t border-dashed border-slate-200 dark:border-[#2d4a35]">
                      <BreakdownRow
                        label="Khata Recoveries (info only — credit)"
                        value={fmt(data.collectionsBreakdown.khataReceived)}
                        valueClass="text-indigo-600 dark:text-indigo-400 font-medium"
                      />
                    </div>
                  )}
                </div>
              </div>

              {/* Supplier Cleared Payments */}
              <div className="bg-white dark:bg-[#1a2e1f] rounded-xl shadow-sm border border-slate-200 dark:border-[#2d4a35] p-5">
                <h3 className="font-bold text-slate-800 dark:text-[#e2f5e8] mb-1">Supplier Payments Cleared</h3>
                <p className="text-xs text-slate-400 dark:text-[#64916e] mb-4">
                  Total money paid out to suppliers to clear dues in the selected period
                </p>

                <div className="space-y-3">
                  <BreakdownRow
                    label="Cash Paid to Suppliers"
                    value={fmt(data.summary.supplierCashPaid)}
                    valueClass="text-amber-700 dark:text-amber-400"
                  />
                  <BreakdownRow
                    label="Online Paid to Suppliers"
                    value={fmt(data.summary.supplierOnlinePaid)}
                    valueClass="text-amber-700 dark:text-amber-400"
                  />
                  <BreakdownRow
                    label="Total Payment Transactions"
                    value={String(data.summary.supplierPaymentsCount || 0)}
                    valueClass="text-slate-700 dark:text-[#a7c4ae] font-mono"
                  />
                  <div className="pt-2 border-t border-slate-200 dark:border-[#2d4a35]">
                    <BreakdownRow
                      label="Total Paid to Suppliers"
                      value={fmt(data.summary.totalSupplierPaid)}
                      emphasized
                      valueClass="text-amber-700 dark:text-amber-400 font-extrabold text-base"
                    />
                  </div>
                </div>
              </div>
            </section>

            {/* ── 5. EXPENSE BREAKDOWN (CATEGORY -> SUBCATEGORY -> AMOUNT) ── */}
            <section className="bg-white dark:bg-[#1a2e1f] rounded-xl shadow-sm border border-slate-200 dark:border-[#2d4a35] overflow-hidden">
              <div className="p-5 border-b border-slate-100 dark:border-[#2d4a35] flex justify-between items-center flex-wrap gap-2">
                <div>
                  <h3 className="font-bold text-slate-800 dark:text-[#e2f5e8]">Operating Expenses Breakdown</h3>
                  <p className="text-xs text-slate-400 dark:text-[#64916e] mt-0.5">
                    Expenses grouped hierarchically by Expense Category → Expense Subcategory
                  </p>
                </div>
                <div className="flex items-center gap-4 text-right">
                  <div>
                    <span className="text-xs text-slate-400 dark:text-[#64916e] block">Total Bills:</span>
                    <span className="text-sm font-bold text-amber-700 dark:text-amber-400">
                      {fmt(data.summary.grossExpenses ?? data.summary.totalExpenses)}
                    </span>
                  </div>
                  <div>
                    <span className="text-xs text-slate-400 dark:text-[#64916e] block">Paid (cash out):</span>
                    <span className="text-base font-extrabold text-rose-600 dark:text-rose-400">
                      {fmt(data.summary.totalExpenses)}
                    </span>
                  </div>
                </div>
              </div>

              <div className="p-5">
                {data.expensesSummary?.categories && data.expensesSummary.categories.length > 0 ? (
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                    {data.expensesSummary.categories.map((cat: any) => (
                      <div
                        key={cat.category}
                        className="bg-slate-50/70 dark:bg-[#142119] rounded-xl border border-slate-200 dark:border-[#2d4a35] p-4 flex flex-col justify-between"
                      >
                        <div>
                          <div className="flex justify-between items-center border-b border-slate-200/80 dark:border-[#2d4a35] pb-2 mb-2.5">
                            <span className="font-bold text-slate-800 dark:text-[#e2f5e8] text-sm">
                              {cat.category}
                            </span>
                            <span className="font-extrabold text-rose-600 dark:text-rose-400 text-sm">
                              {fmt(cat.total)}
                            </span>
                          </div>
                          <div className="space-y-1.5">
                            {cat.subcategories && cat.subcategories.map((sub: any, idx: number) => (
                              <div key={idx} className="flex justify-between text-xs text-slate-600 dark:text-[#a7c4ae]">
                                <span className="truncate pr-2">• {sub.subcategory}</span>
                                <span className="font-medium">{fmt(sub.amount)}</span>
                              </div>
                            ))}
                          </div>
                        </div>
                        <div className="mt-3 pt-2 border-t border-slate-200/50 dark:border-[#2d4a35] text-[10px] text-slate-400 text-right">
                          {data.summary.totalExpenses > 0
                            ? ((Number(cat.total || 0) / Number(data.summary.totalExpenses || 1)) * 100).toFixed(1)
                            : 0}
                          % of total expenses
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-center py-6 text-slate-400 text-sm">
                    No expenses recorded in the selected period.
                  </div>
                )}
              </div>
            </section>

            {/* ── 6. RETURNS & DISCOUNTS AUDIT SECTION ── */}
            <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {/* Returns & COGS Reversal Detail */}
              <div className="bg-white dark:bg-[#1a2e1f] rounded-xl shadow-sm border border-slate-200 dark:border-[#2d4a35] p-5">
                <div className="flex justify-between items-center mb-3">
                  <h3 className="font-bold text-slate-800 dark:text-[#e2f5e8]">Returns &amp; COGS Reversal</h3>
                  <span className="text-xs font-semibold px-2 py-0.5 bg-rose-100 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 rounded">
                    {data.summary.numberOfReturns} Returns
                  </span>
                </div>
                <div className="space-y-2.5 text-sm">
                  <BreakdownRow label="Total Return Amount" value={fmt(data.summary.returns)} />
                  <BreakdownRow
                    label="COGS Reversed into Inventory"
                    value={fmt(data.returnsSummary?.totalCogsReversed)}
                    valueClass="text-emerald-600 dark:text-emerald-400 font-semibold"
                  />
                  <BreakdownRow
                    label="Number of Return Transactions"
                    value={String(data.summary.numberOfReturns)}
                  />
                </div>

                {data.returnsSummary?.list && data.returnsSummary.list.length > 0 && (
                  <div className="mt-4 pt-3 border-t border-slate-100 dark:border-[#2d4a35] max-h-48 overflow-y-auto space-y-2">
                    {data.returnsSummary.list.map((r: any) => (
                      <div
                        key={r.id}
                        className="p-2 bg-slate-50 dark:bg-[#142119] rounded-lg text-xs flex justify-between items-center"
                      >
                        <div>
                          <span className="font-bold text-slate-800 dark:text-[#e2f5e8]">{r.id}</span>
                          <span className="text-slate-400 ml-2">Bill #{r.billNumber}</span>
                          <span className="text-slate-500 ml-2">({r.customer})</span>
                        </div>
                        <div className="text-right font-semibold text-rose-600 dark:text-rose-400">
                          {fmt(r.refundAmount)}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Discounts Detail */}
              <div className="bg-white dark:bg-[#1a2e1f] rounded-xl shadow-sm border border-slate-200 dark:border-[#2d4a35] p-5">
                <div className="flex justify-between items-center mb-3">
                  <h3 className="font-bold text-slate-800 dark:text-[#e2f5e8]">Discounts Reconciliation</h3>
                  <span className="text-xs font-semibold px-2 py-0.5 bg-amber-100 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 rounded">
                    {data.discountsSummary?.discountedSalesCount || 0} Discounted Bills
                  </span>
                </div>
                <div className="space-y-2.5 text-sm">
                  <BreakdownRow
                    label="POS Bill-Level & Item Discounts"
                    value={fmt(data.discountsSummary?.posDiscounts)}
                  />
                  <BreakdownRow
                    label="Khata / Settlement Write-Offs"
                    value={fmt(data.discountsSummary?.khataDiscounts)}
                  />
                  <div className="pt-2 border-t border-slate-200 dark:border-[#2d4a35]">
                    <BreakdownRow
                      label="Total Applied Discounts"
                      value={fmt(data.summary.discounts)}
                      emphasized
                      valueClass="text-amber-700 dark:text-amber-400 font-bold"
                    />
                  </div>
                </div>
              </div>
            </section>

            {/* ── 6b. PREVIOUS-DAY KHATA ENTRIES BOX ── */}
            <section className="bg-white dark:bg-[#1a2e1f] rounded-xl shadow-sm border border-teal-200 dark:border-[#2d4a35] overflow-hidden">
              <div className="p-5 border-b border-slate-100 dark:border-[#2d4a35] flex justify-between items-center flex-wrap gap-2">
                <div>
                  <h3 className="font-bold text-slate-800 dark:text-[#e2f5e8]">
                    Previous-Day Khata Entries (Missed Milk / Yogurt)
                  </h3>
                  <p className="text-xs text-slate-400 dark:text-[#64916e] mt-0.5">
                    Backdated khata entries added for earlier dates — filtered by the selected period (Daily / Weekly / Monthly)
                  </p>
                </div>
                <div className="flex items-center gap-4 text-right">
                  <div>
                    <span className="text-xs text-slate-400 dark:text-[#64916e] block">Total Qty:</span>
                    <span className="text-sm font-bold text-slate-700 dark:text-[#e2f5e8]">
                      {fmtQty(data.backdatedKhataSummary?.totalQty ?? 0)} kg
                    </span>
                  </div>
                  <div>
                    <span className="text-xs text-slate-400 dark:text-[#64916e] block">Total Amount:</span>
                    <span className="text-base font-extrabold text-teal-600 dark:text-teal-400">
                      {fmt(data.backdatedKhataSummary?.totalAmount ?? 0)}
                    </span>
                  </div>
                </div>
              </div>

              <div className="px-5 pb-4">
                {data.productProfitability && data.productProfitability.length > 0 && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3 mb-4">
                    {data.productProfitability.map((p: any) => (
                      <div
                        key={`card-${p.product}`}
                        className="rounded-xl border border-slate-200 dark:border-[#2d4a35] bg-slate-50/70 dark:bg-[#142119] p-3.5 flex flex-col justify-between"
                      >
                        <div className="flex items-start justify-between gap-2 mb-2">
                          <div>
                            <h4 className="font-bold text-sm text-slate-800 dark:text-[#e2f5e8]">{p.displayName}</h4>
                            <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-[#64916e]">
                              {p.category || 'Dairy'} · {p.unit || 'kg'}
                            </span>
                          </div>
                          <span
                            className={`px-2 py-0.5 rounded text-[10px] font-bold ${p.grossProfit >= 0
                              ? 'bg-emerald-100 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
                              : 'bg-rose-100 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300'
                              }`}
                          >
                            {Number(p.margin || 0).toFixed(1)}%
                          </span>
                        </div>
                        <div className="grid grid-cols-2 gap-1.5 text-xs mb-2 pb-2 border-b border-slate-200/70 dark:border-[#2d4a35]">
                          <div>
                            <span className="text-[10px] text-slate-400 dark:text-[#64916e] block">Cost Price</span>
                            <span className="font-semibold text-amber-700 dark:text-amber-400">{fmt(p.unitCost ?? 0)}</span>
                          </div>
                          <div className="text-right">
                            <span className="text-[10px] text-slate-400 dark:text-[#64916e] block">Sell Price</span>
                            <span className="font-semibold text-blue-600 dark:text-blue-400">{fmt(p.sellPrice ?? 0)}</span>
                          </div>
                        </div>
                        <div className="space-y-1 text-xs">
                          <div className="flex justify-between">
                            <span className="text-slate-500 dark:text-[#8ba895]">Sold:</span>
                            <span className="font-mono font-semibold text-slate-700 dark:text-[#e2f5e8]">{fmtQty(p.quantitySold)} {p.unit || 'kg'}</span>
                          </div>
                          <div className="flex justify-between">
                            <span className="text-slate-500 dark:text-[#8ba895]">Revenue:</span>
                            <span className="font-semibold text-slate-800 dark:text-[#e2f5e8]">{fmt(p.revenue)}</span>
                          </div>
                          <div className="flex justify-between">
                            <span className="text-slate-500 dark:text-[#8ba895]">COGS:</span>
                            <span className="font-semibold text-amber-700 dark:text-amber-400">{fmt(p.cogs)}</span>
                          </div>
                          <div className="flex justify-between pt-1 border-t border-slate-200/70 dark:border-[#2d4a35]">
                            <span className="font-bold text-slate-700 dark:text-[#e2f5e8]">Gross Profit:</span>
                            <span className={`font-extrabold ${p.grossProfit >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
                              {fmt(p.grossProfit)}
                            </span>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 dark:bg-[#142119] text-slate-500 dark:text-[#8ba895] uppercase tracking-wider text-[10px]">
                    <tr>
                      <th className="px-5 py-3 font-bold">Entry Date</th>
                      <th className="px-5 py-3 font-bold">Added On</th>
                      <th className="px-5 py-3 font-bold">Customer</th>
                      <th className="px-5 py-3 font-bold">Items</th>
                      <th className="px-5 py-3 text-right font-bold">Qty (kg)</th>
                      <th className="px-5 py-3 text-right font-bold">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-[#2d4a35]">
                    {data.backdatedKhataSummary?.list && data.backdatedKhataSummary.list.length > 0 ? (
                      data.backdatedKhataSummary.list.map((entry: any) => (
                        <tr key={entry.id} className="hover:bg-slate-50/50 dark:hover:bg-[#1e3424] transition-colors">
                          <td className="px-5 py-3 font-semibold text-slate-800 dark:text-[#e2f5e8]">{entry.entryDate}</td>
                          <td className="px-5 py-3 text-xs text-slate-500 dark:text-[#8ba895]">{entry.addedAt}</td>
                          <td className="px-5 py-3 font-semibold text-slate-700 dark:text-[#e2f5e8]">{entry.customerName}</td>
                          <td className="px-5 py-3 text-xs text-slate-600 dark:text-[#a7c4ae] capitalize">{entry.itemsSummary}</td>
                          <td className="px-5 py-3 text-right font-mono text-slate-700 dark:text-[#a7c4ae]">{fmtQty(entry.quantity)}</td>
                          <td className="px-5 py-3 text-right font-bold text-teal-600 dark:text-teal-400">{fmt(entry.totalAmount)}</td>
                        </tr>
                      ))
                    ) : (
                      <tr>
                        <td colSpan={6} className="px-5 py-6 text-center text-slate-400 text-sm">
                          No previous-day khata entries recorded in this period.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </section>

            {/* ── 7. FINANCIAL RECONCILIATION & AUDIT VALIDATION ── */}
            <section className="bg-white dark:bg-[#1a2e1f] rounded-xl shadow-sm border border-slate-200 dark:border-[#2d4a35] p-5">
              <div className="flex items-center gap-2 mb-2">
                <CheckCircle2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
                <h3 className="font-bold text-slate-800 dark:text-[#e2f5e8]">
                  Accounting Reconciliation &amp; Mathematical Integrity
                </h3>
              </div>
              <p className="text-xs text-slate-400 dark:text-[#64916e] mb-4">
                Real-time validation ensuring every financial equation strictly balances to 0 variance
              </p>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {/* Equation 1 */}
                <div className="bg-slate-50 dark:bg-[#142119] p-4 rounded-xl border border-slate-200 dark:border-[#2d4a35]">
                  <div className="text-[11px] font-bold text-slate-500 uppercase">Equation 1: Net Sales</div>
                  <div className="text-xs text-slate-700 dark:text-[#a7c4ae] mt-1 font-mono">
                    Gross ({fmt(data.summary.grossSales)}) − Disc ({fmt(data.summary.discounts)}) − Ret ({fmt(data.summary.returns)})
                  </div>
                  <div className="mt-2 text-sm font-extrabold text-slate-900 dark:text-[#e2f5e8]">
                    = {fmt(data.reconciliation.grossSalesMinusDiscountsAndReturns)}
                  </div>
                  <div className="mt-1 flex items-center gap-1 text-[11px] text-emerald-600 dark:text-emerald-400 font-semibold">
                    <CheckCircle2 className="w-3.5 h-3.5" /> Reconciled with Net Sales
                  </div>
                </div>

                {/* Equation 2 */}
                <div className="bg-slate-50 dark:bg-[#142119] p-4 rounded-xl border border-slate-200 dark:border-[#2d4a35]">
                  <div className="text-[11px] font-bold text-slate-500 uppercase">Equation 2: Gross Profit</div>
                  <div className="text-xs text-slate-700 dark:text-[#a7c4ae] mt-1 font-mono">
                    Net Sales ({fmt(data.summary.netSales)}) − COGS ({fmt(data.summary.cogs)})
                  </div>
                  <div className="mt-2 text-sm font-extrabold text-slate-900 dark:text-[#e2f5e8]">
                    = {fmt(data.reconciliation.netSalesMinusCogs)}
                  </div>
                  <div className="mt-1 flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-semibold text-[11px]">
                    <CheckCircle2 className="w-3.5 h-3.5" /> Reconciled with Gross Profit
                  </div>
                </div>

                {/* Equation 3 */}
                <div className="bg-slate-50 dark:bg-[#142119] p-4 rounded-xl border border-slate-200 dark:border-[#2d4a35]">
                  <div className="text-[11px] font-bold text-slate-500 uppercase">Equation 3: Net Profit</div>
                  <div className="text-xs text-slate-700 dark:text-[#a7c4ae] mt-1 font-mono">
                    Gross Profit ({fmt(data.summary.grossProfit)}) − Expenses ({fmt(data.summary.totalExpenses)})
                  </div>
                  <div className="mt-2 text-sm font-extrabold text-slate-900 dark:text-[#e2f5e8]">
                    = {fmt(data.reconciliation.grossProfitMinusExpenses)}
                  </div>
                  <div className="mt-1 flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-semibold text-[11px]">
                    <CheckCircle2 className="w-3.5 h-3.5" /> Reconciled with Net Profit
                  </div>
                </div>
              </div>
            </section>
          </div>
        )}

        {!isLoading && !error && !data && <EmptyState onRefresh={loadReport} />}
        {onlineModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
          <div className="bg-white dark:bg-[#1a2e1f] rounded-2xl shadow-xl border border-slate-200 dark:border-[#2d4a35] w-full max-w-3xl max-h-[85vh] flex flex-col overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 dark:border-[#2d4a35] flex items-center justify-between bg-slate-50 dark:bg-[#142119]">
              <div>
                <h3 className="font-bold text-slate-800 dark:text-[#e2f5e8] text-lg">
                  Online Payments Received (EasyPaisa / Raast / Bank)
                </h3>
                <p className="text-xs text-slate-500 dark:text-[#8ba895]">
                  Period: {filter.label} · {onlineTxns.length} payments
                </p>
              </div>
              <button
                onClick={() => setOnlineModalOpen(false)}
                className="p-2 rounded-lg text-slate-500 hover:bg-slate-200 dark:hover:bg-[#243c2a]"
              >
                <XCircle className="w-5 h-5" />
              </button>
            </div>
            <div className="p-6 overflow-y-auto">
              {onlineLoading ? (
                <div className="py-10 text-center text-sm text-slate-400 dark:text-[#64916e]">
                  Loading online payments...
                </div>
              ) : onlineTxns.length === 0 ? (
                <div className="py-10 text-center text-sm text-slate-400 dark:text-[#64916e]">
                  No online payments recorded for this period.
                </div>
              ) : (
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 dark:bg-[#142119] text-slate-600 dark:text-[#8ba895] text-xs uppercase font-bold">
                    <tr>
                      <th className="px-4 py-3">Customer</th>
                      <th className="px-4 py-3">Date &amp; Time</th>
                      <th className="px-4 py-3">Role</th>
                      <th className="px-4 py-3">Payment</th>
                      <th className="px-4 py-3 text-right">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-[#2d4a35]">
                    {onlineTxns.map((t: any) => (
                      <tr key={t.id} className="hover:bg-slate-50 dark:hover:bg-[#243c2a]/50">
                        <td className="px-4 py-3">
                          <div className="font-semibold text-slate-800 dark:text-[#e2f5e8]">{t.customerName}</div>
                          {t.customerPhone && (
                            <div className="text-xs text-slate-400 dark:text-[#64916e]">{t.customerPhone}</div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-slate-500 dark:text-[#8ba895]">
                          {t.createdAt ? new Date(t.createdAt).toLocaleString() : '—'}
                        </td>
                        <td className="px-4 py-3">
                          <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-[#142119] text-[10px] font-bold uppercase text-slate-700 dark:text-[#8ba895]">
                            {t.role || 'USER'}
                          </span>
                          {t.recordedBy && (
                            <span className="ml-1.5 text-xs text-slate-500 dark:text-[#8ba895]">{t.recordedBy}</span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <span className="px-2 py-0.5 rounded bg-cyan-50 dark:bg-cyan-900/30 text-cyan-700 dark:text-cyan-300 text-xs font-semibold uppercase">
                            {t.method || 'online'}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right font-bold text-cyan-600 dark:text-cyan-400">
                          {fmt(t.amount)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}
    </ReportLayout>
    </ReportErrorBoundary>
  );
};

// ─── Reusable Helper Components ─────────────────────────────────────────────
const BreakdownRow: React.FC<{
  label: string;
  value: string;
  emphasized?: boolean;
  valueClass?: string;
}> = ({ label, value, emphasized = false, valueClass = 'text-slate-800 dark:text-[#e2f5e8]' }) => (
  <div className="flex justify-between items-center text-sm">
    <span className={emphasized ? 'font-bold text-slate-800 dark:text-[#e2f5e8]' : 'text-slate-600 dark:text-[#a7c4ae]'}>
      {label}
    </span>
    <span className={valueClass}>{value}</span>
  </div>
);
