import React, { useState, useEffect } from 'react';
import { DateFilterType } from '../../types';
import { getCustomerReport } from '../../services/reportsApi';
import { ReportLayout } from '../../components/reports/ReportLayout';
import { ReportHeader } from '../../components/reports/ReportHeader';
import { ReportFilters } from '../../components/reports/ReportFilters';
import { SummaryCard } from '../../components/reports/SummaryCard';
import { LoadingState, EmptyState, ErrorState } from '../../components/reports/ReportStates';
import { Users, Banknote, CreditCard, AlertCircle, TrendingUp, Undo2, ClipboardList, History, Wallet, X, Download, FileSpreadsheet } from 'lucide-react';
import * as XLSX from 'xlsx';
import { savePdfDocument, saveExcelDocument } from '../../utils/exportUtils';
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip as RechartsTooltip,
  ResponsiveContainer, LineChart, Line, Legend
} from 'recharts';
import { CustomerMonthlyStatement } from '../../components/reports/CustomerMonthlyStatement';
import { Pagination } from '../../components/common/Pagination';
import { useChartTheme } from '../../hooks/useChartTheme';

const COLORS = ['#3B82F6', '#10B981', '#F59E0B', '#8B5CF6', '#EC4899', '#14B8A6'];

interface SelectedCustomer {
  id: number;
  name: string;
  phone: string | null;
}

export const CustomerReport: React.FC = () => {
  const { grid, axis, tooltipStyle, tooltipLabelStyle } = useChartTheme();
  const [filter, setFilter] = useState<DateFilterType>({
    label: 'This Month',
    startDate: new Date(new Date().getFullYear(), new Date().getMonth(), 1),
    endDate: new Date(new Date().getFullYear(), new Date().getMonth() + 1, 0, 23, 59, 59)
  });
  const [isLoading, setIsLoading] = useState(false);
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedCustomer, setSelectedCustomer] = useState<SelectedCustomer | null>(null);
  const [advanceModalOpen, setAdvanceModalOpen] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(25);

  useEffect(() => {
    setCurrentPage(1);
  }, [filter.label, filter.startDate?.toISOString(), filter.endDate?.toISOString(), searchTerm]);

  const loadReport = async () => {
    setIsLoading(true); setError(null);
    try {
      const result = await getCustomerReport(filter);
      setData(result);
    } catch (e) {
      setError('Failed to load Customer report.');
      console.error(e);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => { loadReport(); }, [filter.label, filter.startDate?.toISOString(), filter.endDate?.toISOString()]);

  const fmt = (n: number) => `Rs. ${Math.round(n || 0).toLocaleString()}`;
  const fmtQty = (n: number) => Number(n || 0).toLocaleString('en-PK', { minimumFractionDigits: 2, maximumFractionDigits: 3 });

  const filtered = (data?.customers || []).filter((c: any) =>
    c.name.toLowerCase().includes(searchTerm.toLowerCase()) || c.phone.includes(searchTerm)
  );

  const filteredBackdated = (data?.backdatedKhataSummary?.list || []).filter((e: any) => {
    const q = searchTerm.toLowerCase().trim();
    if (!q) return true;
    return (
      (e.customerName || '').toLowerCase().includes(q) ||
      (e.customerPhone || '').toLowerCase().includes(q) ||
      (e.itemNames || '').toLowerCase().includes(q)
    );
  });
  const backdatedTotalAmount = filteredBackdated.reduce((s: number, e: any) => s + (Number(e.totalAmount) || 0), 0);
  const backdatedTotalQty = filteredBackdated.reduce((s: number, e: any) => s + (Number(e.quantity) || 0), 0);

  const handleDownloadAdvancePdf = async () => {
    const adv = data?.advanceSummary;
    if (!adv) return;
    const { default: jsPDF } = await import('jspdf');
    const { default: autoTable } = await import('jspdf-autotable');
    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });

    doc.setFontSize(15);
    doc.setFont('helvetica', 'bold');
    doc.text('Customer Advance Payments & Milk Sent', 14, 16);
    doc.setFontSize(9);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(100, 116, 139);
    doc.text(`Period: ${filter.label} · Generated: ${new Date().toLocaleDateString()}`, 14, 22);

    autoTable(doc, {
      startY: 27,
      body: [
        ['Total Advance Received', fmt(adv.allTimeAdvanceReceived ?? 0)],
        ['Milk Cut from Advance', fmt((adv.allTimeAdvanceReceived ?? 0) - (adv.totalRemainingAdvance ?? 0))],
        ['Remaining Advance', fmt(adv.totalRemainingAdvance ?? 0)],
      ],
      styles: { fontSize: 9, cellPadding: 2.5 },
      columnStyles: { 0: { fontStyle: 'bold' }, 1: { halign: 'right', fontStyle: 'bold' } },
      theme: 'grid',
    });

    const summaryRows = (adv.customers || []).map((c: any) => [
      c.customerName,
      c.customerPhone || '—',
      fmt(c.totalAdvanceReceived),
      `${fmtQty(c.milkSentQty)} kg (${fmt(c.totalAdvanceUsed)})`,
      fmt(c.remainingAdvance),
    ]);

    autoTable(doc, {
      startY: ((doc as any).lastAutoTable?.finalY || 55) + 6,
      head: [['Customer', 'Phone', 'Advance Given', 'Sent on Advance', 'Remaining']],
      body: summaryRows,
      styles: { fontSize: 8.5, cellPadding: 2.5 },
      headStyles: { fillColor: [15, 23, 42] },
    });

    const deliveryRows = (adv.customers || []).flatMap((c: any) =>
      (c.deliveries || []).map((d: any) => [
        c.customerName,
        d.date,
        d.saleId ? `#${d.saleId}` : '—',
        d.itemsSummary,
        fmt(d.amount),
      ])
    );

    if (deliveryRows.length > 0) {
      autoTable(doc, {
        startY: ((doc as any).lastAutoTable?.finalY || 90) + 6,
        head: [['Customer', 'Date', 'Bill #', 'Items', 'Deducted']],
        body: deliveryRows,
        styles: { fontSize: 8, cellPadding: 2 },
        headStyles: { fillColor: [20, 83, 45] },
      });
    }

    await savePdfDocument(doc, `Customer_Advance_Report_${new Date().toISOString().slice(0, 10)}.pdf`);
  };

  const handleDownloadAdvanceExcel = async () => {
    const adv = data?.advanceSummary;
    if (!adv) return;
    const wb = XLSX.utils.book_new();
    const summarySheet = XLSX.utils.json_to_sheet(
      (adv.customers || []).map((c: any) => ({
        Customer: c.customerName,
        Phone: c.customerPhone || '',
        'Total Advance': c.totalAdvanceReceived,
        'Milk Sent (kg)': c.milkSentQty,
        'Amount Cut from Advance': c.totalAdvanceUsed,
        'Remaining Advance': c.remainingAdvance,
      }))
    );
    XLSX.utils.book_append_sheet(wb, summarySheet, 'Customer Advances');

    const deliveryRows = (adv.customers || []).flatMap((c: any) =>
      (c.deliveries || []).map((d: any) => ({
        Customer: c.customerName,
        Date: d.date,
        'Bill #': d.saleId || '',
        Items: d.itemsSummary,
        'Qty (kg)': d.quantity,
        'Deducted (Rs.)': d.amount,
      }))
    );
    if (deliveryRows.length > 0) {
      const deliverySheet = XLSX.utils.json_to_sheet(deliveryRows);
      XLSX.utils.book_append_sheet(wb, deliverySheet, 'Advance Deliveries');
    }

    await saveExcelDocument(wb, `Customer_Advance_Report_${new Date().toISOString().slice(0, 10)}.xlsx`);
  };

  // ── Drill-down: show monthly statement for selected customer ──
  if (selectedCustomer) {
    return (
      <ReportLayout>
        <CustomerMonthlyStatement
          customerId={selectedCustomer.id}
          customerName={selectedCustomer.name}
          customerPhone={selectedCustomer.phone}
          onBack={() => setSelectedCustomer(null)}
        />
      </ReportLayout>
    );
  }

  return (
    <ReportLayout>
      <ReportHeader
        title="Customer Report"
        description="Analysis of customer sales, payments, and outstanding credit. Click a customer to view their Monthly Milk Statement."
        exportData={filtered}
        exportColumns={[
          { header: 'Customer', dataKey: 'name' }, { header: 'Phone', dataKey: 'phone' },
          { header: 'Total Sales', dataKey: 'totalSales' }, { header: 'Paid', dataKey: 'paid' },
          { header: 'Credit Sales', dataKey: 'credit' }, { header: 'Outstanding', dataKey: 'outstanding' },
          { header: 'Last Purchase', dataKey: 'lastPurchase' }, { header: 'Status', dataKey: 'isActive' }
        ]}
        exportSummary={data?.summary ? {
          totalCustomers: data.summary.totalCustomers,
          totalSales: fmt(data.summary.totalCustomerSales),
          totalCollected: fmt(data.summary.totalCollected),
          totalOutstanding: fmt(data.summary.totalOutstanding),
          creditSales: fmt(data.summary.creditSales),
          customerReturns: fmt(data.summary.customerReturns),
        } : undefined}
      />
      <ReportFilters currentFilter={filter} onFilterChange={setFilter} onRefresh={loadReport} searchTerm={searchTerm} onSearchChange={setSearchTerm} isLoading={isLoading} />

      {isLoading && <LoadingState />}
      {error && <ErrorState message={error} onRetry={loadReport} />}

      {!isLoading && !error && data && (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-7 gap-4">
            <SummaryCard title="Total Customers" value={data.summary.totalCustomers} icon={Users} />
            <SummaryCard title="Total Sales" value={fmt(data.summary.totalCustomerSales)} icon={TrendingUp} valueColor="text-blue-600 dark:text-blue-400" />
            <SummaryCard title="Total Collected" value={fmt(data.summary.totalCollected)} icon={Banknote} valueColor="text-emerald-600 dark:text-emerald-400" />
            <SummaryCard title="Total Outstanding" value={fmt(data.summary.totalOutstanding)} icon={AlertCircle} valueColor="text-rose-600 dark:text-rose-400" />
            <SummaryCard title="Credit Sales" value={fmt(data.summary.creditSales)} icon={CreditCard} valueColor="text-amber-600 dark:text-amber-400" />
            <SummaryCard title="Customer Returns" value={fmt(data.summary.customerReturns)} icon={Undo2} />
            <SummaryCard
              title="Prev-Day Khata Milk"
              value={fmt(data.backdatedKhataSummary?.totalAmount ?? 0)}
              subtitle={`${data.backdatedKhataSummary?.count ?? 0} entries · ${fmtQty(data.backdatedKhataSummary?.totalQty ?? 0)} kg`}
              icon={History}
              valueColor="text-teal-600 dark:text-teal-400"
            />
            <div
              onClick={() => setAdvanceModalOpen(true)}
              className="cursor-pointer transition-transform hover:scale-[1.01]"
              title="Click to view customers who gave advance and milk sent against advance"
            >
              <SummaryCard
                title="Advance Received"
                value={fmt(data.advanceSummary?.totalAdvanceReceived ?? 0)}
                subtitle={`Remaining: ${fmt(data.advanceSummary?.totalRemainingAdvance ?? 0)} · Click details`}
                icon={Wallet}
                valueColor="text-indigo-600 dark:text-indigo-400"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
            <div className="xl:col-span-2 bg-white dark:bg-[#1a2e1f] rounded-xl shadow-sm border border-slate-200 dark:border-[#2d4a35] p-5 h-[300px]">
              <h3 className="font-bold text-slate-800 dark:text-[#e2f5e8] mb-4">Customer Sales Trend</h3>
              <ResponsiveContainer width="100%" height={220}>
                <LineChart data={data.trendData}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={grid} />
                  <XAxis dataKey="label" stroke={axis} fontSize={10} tickLine={false} axisLine={false} />
                  <YAxis stroke={axis} fontSize={10} tickLine={false} axisLine={false} tickFormatter={v => `Rs.${v/1000}k`} />
                  <RechartsTooltip formatter={(v: any) => `Rs. ${v.toLocaleString()}`} contentStyle={tooltipStyle} labelStyle={tooltipLabelStyle} />
                  <Line type="monotone" dataKey="value" name="Sales" stroke="#3B82F6" strokeWidth={3} dot={{ r: 4, strokeWidth: 2 }} activeDot={{ r: 6 }} />
                </LineChart>
              </ResponsiveContainer>
            </div>

            <div className="bg-white dark:bg-[#1a2e1f] rounded-xl shadow-sm border border-slate-200 dark:border-[#2d4a35] p-5 h-[300px]">
              <h3 className="font-bold text-slate-800 dark:text-[#e2f5e8] mb-4">Top Customers</h3>
              <ResponsiveContainer width="100%" height={220}>
                <BarChart data={data.topCustomers} layout="vertical">
                  <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke={grid} />
                  <XAxis type="number" stroke={axis} fontSize={10} tickLine={false} axisLine={false} tickFormatter={v => `Rs.${v/1000}k`} />
                  <YAxis type="category" dataKey="label" stroke={axis} fontSize={11} tickLine={false} axisLine={false} width={80} />
                  <RechartsTooltip formatter={(v: any) => `Rs. ${v.toLocaleString()}`} contentStyle={tooltipStyle} labelStyle={tooltipLabelStyle} />
                  <Bar dataKey="value" name="Sales" fill="#10B981" radius={[0, 4, 4, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>

            <div className="xl:col-span-3 bg-white dark:bg-[#1a2e1f] rounded-xl shadow-sm border border-slate-200 dark:border-[#2d4a35] p-5 h-[280px]">
              <h3 className="font-bold text-slate-800 dark:text-[#e2f5e8] mb-4">Outstanding Customer Balances</h3>
              <ResponsiveContainer width="100%" height={200}>
                <BarChart data={data.outstandingChart}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={grid} />
                  <XAxis dataKey="label" stroke={axis} fontSize={11} tickLine={false} axisLine={false} />
                  <YAxis stroke={axis} fontSize={11} tickLine={false} axisLine={false} tickFormatter={v => `Rs.${v/1000}k`} />
                  <RechartsTooltip formatter={(v: any) => `Rs. ${v.toLocaleString()}`} contentStyle={tooltipStyle} labelStyle={tooltipLabelStyle} />
                  <Bar dataKey="value" name="Outstanding Balance" fill="#EF4444" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="bg-white dark:bg-[#1a2e1f] rounded-xl shadow-sm border border-teal-200 dark:border-[#2d4a35] overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-[#2d4a35] flex justify-between items-center flex-wrap gap-2">
              <div>
                <h3 className="font-bold text-slate-800 dark:text-[#e2f5e8] flex items-center gap-2">
                  <History className="w-4 h-4 text-teal-600 dark:text-teal-400" />
                  Previous-Day Khata Milk Entries
                </h3>
                <p className="text-xs text-slate-500 dark:text-[#8ba895] mt-0.5">
                  Customers who took missed/previous-day khata milk or yogurt in the selected date filter
                </p>
              </div>
              <div className="flex items-center gap-5 text-right">
                <div>
                  <span className="text-[10px] uppercase font-bold text-slate-400 dark:text-[#64916e] block">Entries</span>
                  <span className="text-sm font-bold text-slate-800 dark:text-[#e2f5e8]">{filteredBackdated.length}</span>
                </div>
                <div>
                  <span className="text-[10px] uppercase font-bold text-slate-400 dark:text-[#64916e] block">Total Qty</span>
                  <span className="text-sm font-bold text-slate-800 dark:text-[#e2f5e8]">{fmtQty(backdatedTotalQty)} kg</span>
                </div>
                <div>
                  <span className="text-[10px] uppercase font-bold text-slate-400 dark:text-[#64916e] block">Total Amount</span>
                  <span className="text-base font-extrabold text-teal-600 dark:text-teal-400">{fmt(backdatedTotalAmount)}</span>
                </div>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse min-w-[760px]">
                <thead className="bg-slate-50 dark:bg-[#142119]">
                  <tr>
                    {['Customer Name', 'Phone', 'Item', 'Quantity (kg)', 'Entry Date', 'Added On', 'Amount'].map(h => (
                      <th key={h} className={`px-4 py-3 text-xs font-semibold text-slate-600 dark:text-[#a7c4ae] uppercase ${h === 'Quantity (kg)' || h === 'Amount' ? 'text-right' : ''}`}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-[#2d4a35]">
                  {filteredBackdated.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-6 text-center text-slate-400 dark:text-[#64916e] text-sm">
                        No previous-day khata milk entries found for this date filter.
                      </td>
                    </tr>
                  ) : (
                    filteredBackdated.map((entry: any) => (
                      <tr
                        key={entry.id}
                        className={`hover:bg-teal-50/50 dark:hover:bg-[#22c55e]/10 transition-colors ${entry.customerId ? 'cursor-pointer' : ''}`}
                        onClick={() => entry.customerId && setSelectedCustomer({ id: entry.customerId, name: entry.customerName, phone: entry.customerPhone || null })}
                      >
                        <td className="px-4 py-3 text-sm font-semibold text-slate-800 dark:text-[#e2f5e8]">{entry.customerName}</td>
                        <td className="px-4 py-3 text-sm text-slate-500 dark:text-[#8ba895]">{entry.customerPhone || '—'}</td>
                        <td className="px-4 py-3 text-sm font-medium text-slate-700 dark:text-[#a7c4ae] capitalize">{entry.itemNames || 'Milk'}</td>
                        <td className="px-4 py-3 text-sm font-mono text-right text-slate-700 dark:text-[#e2f5e8]">{fmtQty(entry.quantity)} kg</td>
                        <td className="px-4 py-3 text-sm font-medium text-slate-600 dark:text-[#a7c4ae]">{entry.entryDate}</td>
                        <td className="px-4 py-3 text-xs text-slate-500 dark:text-[#8ba895]">{entry.addedAt}</td>
                        <td className="px-4 py-3 text-sm font-bold text-right text-teal-600 dark:text-teal-400">{fmt(entry.totalAmount)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="bg-white dark:bg-[#1a2e1f] rounded-xl shadow-sm border border-slate-200 dark:border-[#2d4a35] overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-[#2d4a35] flex justify-between items-center">
              <h3 className="font-bold text-slate-800 dark:text-[#e2f5e8]">Customer Directory</h3>
              <span className="text-xs text-slate-500 dark:text-[#8ba895] flex items-center gap-1">
                <ClipboardList className="w-3.5 h-3.5" />
                Click a customer to view Monthly Milk Statement
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse min-w-[900px]">
                <thead className="bg-slate-50 dark:bg-[#142119] sticky top-0">
                  <tr>
                    {['Customer', 'Phone', 'Total Sales', 'Paid', 'Credit Sales', 'Outstanding', 'Last Purchase', 'Status'].map(h => (
                      <th key={h} className="px-4 py-3 text-xs font-semibold text-slate-600 dark:text-[#a7c4ae] uppercase">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-[#2d4a35]">
                  {filtered.length === 0 && (
                    <tr><td colSpan={8} className="px-4 py-8 text-center text-slate-400 dark:text-[#64916e] text-sm">No customers found.</td></tr>
                  )}
                  {filtered
                    .slice((currentPage - 1) * itemsPerPage, currentPage * itemsPerPage)
                    .map((c: any) => (
                    <tr
                      key={c.id}
                      className="hover:bg-blue-50 dark:hover:bg-[#22c55e]/10 transition-colors cursor-pointer group"
                      onClick={() => setSelectedCustomer({ id: c.id, name: c.name, phone: c.phone })}
                      title="Click to view Monthly Milk Statement"
                    >
                      <td className="px-4 py-3 text-sm font-medium text-slate-800 dark:text-[#e2f5e8] group-hover:text-blue-700 dark:group-hover:text-blue-400">
                        <span className="flex items-center gap-1.5">
                          {c.name}
                          <ClipboardList className="w-3 h-3 text-slate-300 dark:text-[#64916e] group-hover:text-blue-400 transition-colors" />
                        </span>
                      </td>
                      <td className="px-4 py-3 text-sm text-slate-600 dark:text-[#a7c4ae]">{c.phone}</td>
                      <td className="px-4 py-3 text-sm font-medium text-blue-600 dark:text-blue-400">{fmt(c.totalSales)}</td>
                      <td className="px-4 py-3 text-sm text-emerald-600 dark:text-emerald-400">{fmt(c.paid)}</td>
                      <td className="px-4 py-3 text-sm text-slate-600 dark:text-[#a7c4ae]">{fmt(c.credit)}</td>
                      <td className={`px-4 py-3 text-sm font-bold ${c.outstanding > 0 ? 'text-rose-600 dark:text-rose-400' : 'text-slate-500 dark:text-[#8ba895]'}`}>
                        {fmt(c.outstanding)}
                      </td>
                      <td className="px-4 py-3 text-sm text-slate-500 dark:text-[#8ba895]">{new Date(c.lastPurchase).toLocaleDateString()}</td>
                      <td className="px-4 py-3 text-sm">
                        <span className={`px-2 py-0.5 rounded text-xs font-medium ${c.isActive ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400' : 'bg-slate-100 text-slate-600 dark:bg-slate-500/15 dark:text-[#8ba895]'}`}>
                          {c.isActive ? 'Active' : 'Inactive'}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {filtered.length > 0 && (
              <Pagination
                currentPage={currentPage}
                totalItems={filtered.length}
                itemsPerPage={itemsPerPage}
                onPageChange={setCurrentPage}
                onItemsPerPageChange={setItemsPerPage}
                itemLabel="customers"
              />
            )}
          </div>
        </>
      )}
      {!isLoading && !error && !data && <EmptyState onRefresh={loadReport} />}

      {/* Advance Payment Details Modal */}
      {advanceModalOpen && data?.advanceSummary && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#1a2e1f] rounded-2xl shadow-xl w-full max-w-4xl max-h-[88vh] flex flex-col overflow-hidden border border-slate-200 dark:border-[#2d4a35]">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-[#2d4a35] flex justify-between items-center bg-slate-50 dark:bg-[#142119]">
              <div className="flex items-center gap-2.5">
                <Wallet className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                <div>
                  <h3 className="font-bold text-slate-800 dark:text-[#e2f5e8] text-lg">
                    Customer Advance Payments &amp; Milk Sent
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-[#8ba895]">
                    All-time &amp; period advances received, milk delivered against advance, and remaining balance
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleDownloadAdvanceExcel}
                  className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-semibold transition-colors"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                  Excel
                </button>
                <button
                  type="button"
                  onClick={handleDownloadAdvancePdf}
                  className="flex items-center gap-1.5 px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-semibold transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  PDF
                </button>
                <button
                  type="button"
                  onClick={() => setAdvanceModalOpen(false)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-[#e2f5e8]"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3 p-4 border-b border-slate-100 dark:border-[#2d4a35] bg-slate-50/50 dark:bg-[#142119]/40">
              <div className="rounded-xl bg-white dark:bg-[#1a2e1f] border border-slate-200 dark:border-[#2d4a35] p-3">
                <span className="text-[10px] font-bold uppercase text-slate-400">Total Advance Received</span>
                <p className="text-base font-extrabold text-indigo-600 dark:text-indigo-400 mt-0.5">
                  {fmt(data.advanceSummary.allTimeAdvanceReceived ?? 0)}
                </p>
              </div>
              <div className="rounded-xl bg-white dark:bg-[#1a2e1f] border border-slate-200 dark:border-[#2d4a35] p-3">
                <span className="text-[10px] font-bold uppercase text-slate-400">Milk Cut from Advance</span>
                <p className="text-base font-extrabold text-amber-600 dark:text-amber-400 mt-0.5">
                  {fmt((data.advanceSummary.allTimeAdvanceReceived ?? 0) - (data.advanceSummary.totalRemainingAdvance ?? 0))}
                </p>
              </div>
              <div className="rounded-xl bg-white dark:bg-[#1a2e1f] border border-slate-200 dark:border-[#2d4a35] p-3">
                <span className="text-[10px] font-bold uppercase text-slate-400">Remaining Advance</span>
                <p className="text-base font-extrabold text-teal-600 dark:text-teal-400 mt-0.5">
                  {fmt(data.advanceSummary.totalRemainingAdvance ?? 0)}
                </p>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-3">
              {(!data.advanceSummary.customers || data.advanceSummary.customers.length === 0) ? (
                <p className="text-center text-sm text-slate-400 py-8">No customer advance payments recorded yet.</p>
              ) : (
                data.advanceSummary.customers.map((c: any) => (
                  <div key={c.customerId} className="rounded-xl border border-slate-200 dark:border-[#2d4a35] overflow-hidden">
                    <div className="px-4 py-3 bg-slate-50 dark:bg-[#142119] flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="font-bold text-sm text-slate-800 dark:text-[#e2f5e8]">{c.customerName}</span>
                        {c.customerPhone && <span className="text-xs text-slate-500 ml-2">{c.customerPhone}</span>}
                      </div>
                      <div className="flex items-center gap-4 text-xs font-bold">
                        <span className="text-indigo-600 dark:text-indigo-400">
                          Advance: {fmt(c.totalAdvanceReceived)}
                        </span>
                        <span className="text-amber-600 dark:text-amber-400">
                          Sent: {fmtQty(c.milkSentQty)} kg ({fmt(c.totalAdvanceUsed)})
                        </span>
                        <span className="px-2 py-0.5 rounded bg-teal-100 dark:bg-teal-900/40 text-teal-700 dark:text-teal-300">
                          Remaining: {fmt(c.remainingAdvance)}
                        </span>
                      </div>
                    </div>
                    {c.deliveries && c.deliveries.length > 0 && (
                      <div className="overflow-x-auto bg-white dark:bg-[#1a2e1f]">
                        <table className="w-full text-left text-xs">
                          <thead className="bg-slate-50/70 dark:bg-[#142119]/60 border-b border-slate-100 dark:border-[#2d4a35] text-slate-500 dark:text-[#8ba895] uppercase">
                            <tr>
                              <th className="px-4 py-2 font-semibold">Date</th>
                              <th className="px-4 py-2 font-semibold">Bill #</th>
                              <th className="px-4 py-2 font-semibold">Items</th>
                              <th className="px-4 py-2 font-semibold text-right">Deducted</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 dark:divide-[#2d4a35]">
                            {c.deliveries.slice(0, 15).map((d: any, idx: number) => (
                              <tr key={idx} className="hover:bg-slate-50/60 dark:hover:bg-[#1e3124]">
                                <td className="px-4 py-2 whitespace-nowrap font-medium text-slate-600 dark:text-[#a7c4ae]">{d.date}</td>
                                <td className="px-4 py-2 whitespace-nowrap font-mono text-slate-500 dark:text-[#8ba895]">
                                  {d.saleId ? `#${d.saleId}` : '—'}
                                </td>
                                <td className="px-4 py-2 text-slate-700 dark:text-[#e2f5e8]">{d.itemsSummary}</td>
                                <td className="px-4 py-2 whitespace-nowrap text-right font-bold text-amber-600 dark:text-amber-400">
                                  − {fmt(d.amount)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </ReportLayout>
  );
};
