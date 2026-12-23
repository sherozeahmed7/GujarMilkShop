import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { ArrowLeft, ChevronLeft, ChevronRight, Calendar, Printer, Info, Download, FileText, Undo2, Plus, X, Wallet, Pencil, Trash2, History, Power, AlertTriangle, DollarSign } from 'lucide-react';
import { KhataCustomerFormModal } from '../../components/khata/KhataCustomerFormModal';
import { KhataReceiptModal } from '../../components/khata/KhataReceiptModal';
import { customerService } from '../../services/customer.service';
import toast from 'react-hot-toast';
import { savePdfDocument } from '../../utils/exportUtils';
import { saleService } from '../../services/sale.service';
import { rateService, StandardPrices } from '../../services/rate.service';
import { AdvancePaymentModal } from '../../components/khata/AdvancePaymentModal';
import { KhataCashCollectModal } from '../../components/khata/KhataCashCollectModal';
import { 
  customerLedgerService, 
  MilkEntry, 
  PaymentEntry, 
  ReturnEntry,
  LedgerSummary 
} from '../../services/customerLedgerService';

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];

const WEEK_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export const CustomerMonthlyMilkLedger: React.FC = () => {
  const { customerId } = useParams<{ customerId: string }>();
  const navigate = useNavigate();
  const currentUser = useMemo(() => {
    try {
      const raw =
        localStorage.getItem('user') ||
        localStorage.getItem('auth_user') ||
        localStorage.getItem('gms_user');
      if (raw) return JSON.parse(raw);

      const zustandRaw = localStorage.getItem('auth-storage');
      if (zustandRaw) {
        const parsed = JSON.parse(zustandRaw);
        if (parsed?.state?.user) return parsed.state.user;
      }

      const token = localStorage.getItem('token') || localStorage.getItem('auth_token');
      if (token && token.includes('.')) {
        const payload = JSON.parse(atob(token.split('.')[1]));
        const rawName = payload.name || payload.username;
        const emailPrefix = typeof payload.email === 'string' ? payload.email.split('@')[0] : '';
        const formattedPrefix = emailPrefix ? emailPrefix.charAt(0).toUpperCase() + emailPrefix.slice(1) : 'Admin';
        return {
          name: rawName || formattedPrefix,
          role: payload.role || 'SUPER_ADMIN',
        };
      }
      return null;
    } catch {
      return null;
    }
  }, []);

  // Date State
  const currentDate = new Date();
  const [selectedMonth, setSelectedMonth] = useState(currentDate.getMonth() + 1); // 1-12
  const [selectedYear, setSelectedYear] = useState(currentDate.getFullYear());

  // Data State
  const [loading, setLoading] = useState(true);
  const [customer, setCustomer] = useState<any>(null);
  const [showCollectCashModal, setShowCollectCashModal] = useState(false);
  const [showEditCustomerModal, setShowEditCustomerModal] = useState(false);
  const [activeReceipt, setActiveReceipt] = useState<any>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [editingEntryId, setEditingEntryId] = useState<string | null>(null);
  const [editQty, setEditQty] = useState<string>('');
  const [editRate, setEditRate] = useState<string>('');
  const [entrySaving, setEntrySaving] = useState(false);
  const [entryAuditLog, setEntryAuditLog] = useState<Array<{
    id: string;
    action: 'ADDED' | 'EDITED' | 'DELETED';
    date: string;
    product: string;
    oldQty: number;
    oldRate: number;
    oldAmount: number;
    newQty?: number;
    newRate?: number;
    newAmount?: number;
    changedBy?: string;
    changedByRole?: string;
    timestamp: string;
  }>>(() => {
    try {
      const raw = localStorage.getItem(`monthly_ledger_audit_${customerId}`);
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  });

  const appendAuditLog = (item: {
    action: 'ADDED' | 'EDITED' | 'DELETED';
    date: string;
    product: string;
    oldQty: number;
    oldRate: number;
    oldAmount: number;
    newQty?: number;
    newRate?: number;
    newAmount?: number;
  }) => {
    const next = [
      {
        ...item,
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        changedBy: currentUser?.name || currentUser?.username || 'Unknown',
        changedByRole: currentUser?.role || 'USER',
        timestamp: new Date().toISOString(),
      },
      ...entryAuditLog,
    ];
    setEntryAuditLog(next);
    try {
      localStorage.setItem(`monthly_ledger_audit_${customerId}`, JSON.stringify(next));
    } catch {
      // ignore storage quota errors
    }
  };

  const extractSaleId = (rawId: string | number): number => {
    const match = String(rawId).match(/\d+/);
    return match ? Number(match[0]) : NaN;
  };

  const handleSaveEditEntry = async (entry: any, dateStr: string) => {
    const q = Number(editQty);
    const r = Number(editRate);
    if (!Number.isFinite(q) || q <= 0 || !Number.isFinite(r) || r < 0) {
      toast.error('Please enter valid quantity (> 0) and rate (>= 0).');
      return;
    }
    const saleId = extractSaleId(entry.id);
    if (!Number.isFinite(saleId) || saleId <= 0) {
      toast.error('Invalid sale ID');
      return;
    }
    setEntrySaving(true);
    try {
      await saleService.updateSale(saleId, { quantity: q, rate: r });
      appendAuditLog({
        action: 'EDITED',
        date: dateStr,
        product: entry.product || 'Milk',
        oldQty: entry.quantity,
        oldRate: entry.rate,
        oldAmount: entry.amount,
        newQty: q,
        newRate: r,
        newAmount: Math.round(q * r * 100) / 100,
      });
      toast.success('Entry updated');
      setEditingEntryId(null);
      setSelectedDateDetails(null);
      await loadLedger();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to update entry');
    } finally {
      setEntrySaving(false);
    }
  };

  const handleDeleteEntry = async (entry: any, dateStr: string) => {
    if (!window.confirm(`Delete this ${entry.quantity.toFixed(2)} kg (Rs. ${entry.amount.toLocaleString()}) entry?`)) {
      return;
    }
    const saleId = extractSaleId(entry.id);
    if (!Number.isFinite(saleId) || saleId <= 0) {
      toast.error('Invalid sale ID');
      return;
    }
    setEntrySaving(true);
    try {
      await saleService.deleteSale(saleId);
      appendAuditLog({
        action: 'DELETED',
        date: dateStr,
        product: entry.product || 'Milk',
        oldQty: entry.quantity,
        oldRate: entry.rate,
        oldAmount: entry.amount,
      });
      toast.success('Entry deleted');
      setSelectedDateDetails(null);
      await loadLedger();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to delete entry');
    } finally {
      setEntrySaving(false);
    }
  };
  const [milkEntries, setMilkEntries] = useState<MilkEntry[]>([]);
  const [payments, setPayments] = useState<PaymentEntry[]>([]);
  const [returns, setReturns] = useState<ReturnEntry[]>([]);
  const [summary, setSummary] = useState<LedgerSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Modal State
  const [selectedDateDetails, setSelectedDateDetails] = useState<{date: string, entries: MilkEntry[]} | null>(null);
  const [standardPrices, setStandardPrices] = useState<StandardPrices | null>(null);
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [addDate, setAddDate] = useState('');
  const [addItemName, setAddItemName] = useState<'milk' | 'yogurt'>('milk');
  const [addQuantity, setAddQuantity] = useState('');
  const [addRate, setAddRate] = useState('');
  const [addSaving, setAddSaving] = useState(false);
  const [advanceModalOpen, setAdvanceModalOpen] = useState(false);

  const todayStr = useMemo(() => {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }, []);

  const loadLedger = useCallback(async () => {
    if (!customerId) return;
    setLoading(true);
    setError(null);
    try {
      const [cust, entries, pays, rets, summ, history] = await Promise.all([
        customerLedgerService.getCustomer(customerId),
        customerLedgerService.getMonthlyMilkEntries(customerId, selectedMonth, selectedYear),
        customerLedgerService.getMonthlyPayments(customerId, selectedMonth, selectedYear),
        customerLedgerService.getMonthlyReturns(customerId, selectedMonth, selectedYear),
        customerLedgerService.getMonthlySummary(customerId, selectedMonth, selectedYear),
        saleService.getLedgerHistory(Number(customerId)).catch(() => []),
      ]);
      setCustomer(cust);
      setMilkEntries(entries);
      setPayments(pays);
      setReturns(rets);
      setSummary(summ);
      if (Array.isArray(history) && history.length > 0) {
        setEntryAuditLog((prev) => {
          const seen = new Set(history.map((h) => `${h.action}|${h.date}|${h.timestamp.slice(0, 16)}`));
          const localOnly = prev.filter((p) => !seen.has(`${p.action}|${p.date}|${p.timestamp.slice(0, 16)}`));
          return [...localOnly, ...history];
        });
      }
    } catch (err: any) {
      setError(err.message || 'Failed to load ledger data');
    } finally {
      setLoading(false);
    }
  }, [customerId, selectedMonth, selectedYear]);

  useEffect(() => {
    void loadLedger();
  }, [loadLedger]);

  useEffect(() => {
    rateService.getStandardPrices().then(setStandardPrices).catch(() => {});
  }, []);

  const defaultRateForItem = useCallback((item: 'milk' | 'yogurt') => {
    if (item === 'milk') {
      if (customer?.customMilkRate != null && Number(customer.customMilkRate) > 0) {
        return String(customer.customMilkRate);
      }
      return standardPrices?.milkRatePerKg ? String(standardPrices.milkRatePerKg) : '';
    }
    if (customer?.customYogurtRate != null && Number(customer.customYogurtRate) > 0) {
      return String(customer.customYogurtRate);
    }
    return standardPrices?.yogurtRatePerKg ? String(standardPrices.yogurtRatePerKg) : '';
  }, [customer, standardPrices]);

  const openAddModal = (dateStr: string) => {
    setSelectedDateDetails(null);
    setAddDate(dateStr <= todayStr ? dateStr : todayStr);
    setAddItemName('milk');
    setAddQuantity('');
    setAddRate(defaultRateForItem('milk'));
    setAddModalOpen(true);
  };

  const handleItemChange = (item: 'milk' | 'yogurt') => {
    setAddItemName(item);
    setAddRate(defaultRateForItem(item));
  };

  const handleAddEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!customer || !customerId || addSaving) return;

    const qty = Number(addQuantity);
    const rate = Number(addRate);
    if (!addDate || !/^\d{4}-\d{2}-\d{2}$/.test(addDate)) {
      toast.error('Please select a valid date.');
      return;
    }
    if (addDate > todayStr) {
      toast.error('Cannot add entry for a future date.');
      return;
    }
    if (!qty || qty <= 0 || Number.isNaN(qty)) {
      toast.error('Quantity must be greater than 0.');
      return;
    }
    if (Number.isNaN(rate) || rate < 0) {
      toast.error('Please enter a valid rate.');
      return;
    }

    const totalAmount = Math.round(qty * rate * 100) / 100;
    if (totalAmount <= 0) {
      toast.error('Total amount must be greater than 0.');
      return;
    }

    const saleType = customer.customerType === 'monthly_ledger' ? 'ledger_monthly' : 'ledger_daily';
    setAddSaving(true);
    try {
      await saleService.createSale({
        saleType,
        customerId: Number(customerId),
        items: [{ itemName: addItemName, quantity: qty, unitPrice: rate }],
        totalAmount,
        saleDate: addDate,
      });
      appendAuditLog({
        action: 'ADDED',
        date: addDate,
        product: addItemName === 'milk' ? 'Milk' : 'Yogurt',
        oldQty: qty,
        oldRate: rate,
        oldAmount: totalAmount,
        newQty: qty,
        newRate: rate,
        newAmount: totalAmount,
      });
      toast.success(`Added ${qty} kg ${addItemName === 'milk' ? 'Milk' : 'Yogurt'} for ${addDate}`);
      setAddModalOpen(false);
      const [entryYear, entryMonth] = addDate.split('-').map(Number);
      if (entryYear !== selectedYear || entryMonth !== selectedMonth) {
        setSelectedYear(entryYear);
        setSelectedMonth(entryMonth);
      } else {
        await loadLedger();
      }
    } catch (err: any) {
      toast.error(err?.message || 'Failed to add entry');
    } finally {
      setAddSaving(false);
    }
  };

  // Calendar logic
  const { calendarDays } = useMemo(() => {
    const daysInMonth = new Date(selectedYear, selectedMonth, 0).getDate();
    const firstDayOfWeek = new Date(selectedYear, selectedMonth - 1, 1).getDay(); // 0 (Sun) to 6 (Sat)
    
    // Total cells = leading empty cells + days in month
    const totalCells = firstDayOfWeek + daysInMonth;
    const rows = Math.ceil(totalCells / 7);
    const totalGridCells = rows * 7;
    
    const calendarDays = [];
    for (let i = 0; i < totalGridCells; i++) {
      if (i < firstDayOfWeek || i >= firstDayOfWeek + daysInMonth) {
        calendarDays.push(null);
      } else {
        const dayNumber = i - firstDayOfWeek + 1;
        calendarDays.push(dayNumber);
      }
    }
    return { calendarDays };
  }, [selectedMonth, selectedYear]);

  // Aggregate entries by date string (YYYY-MM-DD) for the calendar
  const entriesByDate = useMemo(() => {
    const map = new Map<string, MilkEntry[]>();
    milkEntries.forEach(entry => {
      const existing = map.get(entry.date) || [];
      existing.push(entry);
      map.set(entry.date, existing);
    });
    return map;
  }, [milkEntries]);

  // Calendar total = sum of ALL daily amounts from milkEntries
  const calendarMonthlyTotal = useMemo(
    () => milkEntries.reduce((sum, e) => sum + e.amount, 0),
    [milkEntries]
  );

  // Navigation handlers
  const handlePrevMonth = () => {
    if (selectedMonth === 1) {
      setSelectedMonth(12);
      setSelectedYear(y => y - 1);
    } else {
      setSelectedMonth(m => m - 1);
    }
  };

  const handleNextMonth = () => {
    if (selectedMonth === 12) {
      setSelectedMonth(1);
      setSelectedYear(y => y + 1);
    } else {
      setSelectedMonth(m => m + 1);
    }
  };

  const handleCurrentMonth = () => {
    const d = new Date();
    setSelectedMonth(d.getMonth() + 1);
    setSelectedYear(d.getFullYear());
  };

  const [isGeneratingPdf, setIsGeneratingPdf] = useState(false);

  const handleGeneratePdf = async () => {
    if (!customer) return;
    setIsGeneratingPdf(true);
    try {
      const { default: jsPDF } = await import('jspdf');
      const { default: autoTable } = await import('jspdf-autotable');

      const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
      const monthLabel = `${MONTH_NAMES[selectedMonth - 1]} ${selectedYear}`;

      // Header
      doc.setFontSize(16);
      doc.setFont('helvetica', 'bold');
      doc.text('GUJJAR MILK SHOP', 14, 16);
      doc.setFontSize(11);
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(71, 85, 105);
      doc.text('Customer Monthly Milk Statement', 14, 22);

      // Customer Info Box
      doc.setDrawColor(226, 232, 240);
      doc.setFillColor(248, 250, 252);
      doc.roundedRect(14, 26, 182, 18, 2, 2, 'FD');

      doc.setFontSize(9);
      doc.setTextColor(100, 116, 139);
      doc.text('Customer:', 18, 32);
      doc.text('Phone:', 18, 38);
      doc.text('Period:', 110, 32);
      doc.text('Customer Type:', 110, 38);

      doc.setFont('helvetica', 'bold');
      doc.setTextColor(15, 23, 42);
      doc.text(customer.name || '—', 38, 32);
      doc.text(customer.phone || 'N/A', 38, 38);
      doc.text(monthLabel, 138, 32);
      doc.text(customer.customerType === 'monthly_ledger' ? 'Monthly Ledger' : 'Daily Ledger', 138, 38);

      // Financial Summary Box
      const summaryItems = [
        ['Current Purchases', `Rs. ${(summary?.currentMonthAmount ?? 0).toLocaleString()}`],
        ['Previous Balance', `Rs. ${(summary?.previousBalance ?? 0).toLocaleString()}`],
        ['Total Payable', `Rs. ${(summary?.totalPayable ?? 0).toLocaleString()}`],
        ['Total Received', `Rs. ${(summary?.totalReceived ?? 0).toLocaleString()}`],
        ...((summary?.totalReturned ?? 0) > 0
          ? [['Total Returned', `- Rs. ${(summary?.totalReturned ?? 0).toLocaleString()}`]]
          : []),
        ['Remaining Due', `Rs. ${(summary?.remaining ?? 0).toLocaleString()}`],
      ];

      autoTable(doc, {
        body: summaryItems,
        startY: 48,
        styles: { fontSize: 8.5, cellPadding: 2.5 },
        columnStyles: {
          0: { fontStyle: 'bold', cellWidth: 50, textColor: [71, 85, 105] },
          1: { fontStyle: 'bold', halign: 'right', textColor: [15, 23, 42] },
        },
        alternateRowStyles: { fillColor: [248, 250, 252] },
        theme: 'grid',
      });

      let nextY = (doc as any).lastAutoTable?.finalY + 8 || 85;

      // Calendar Table
      doc.setFontSize(10);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(15, 23, 42);
      doc.text(`Monthly Calendar Overview (${monthLabel})`, 14, nextY);

      const calRows: string[][] = [];
      const totalWeeks = Math.ceil(calendarDays.length / 7);
      for (let r = 0; r < totalWeeks; r++) {
        const rowCells = calendarDays.slice(r * 7, (r + 1) * 7).map((day) => {
          if (!day) return '';
          const dateStr = `${selectedYear}-${String(selectedMonth).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
          const dayEntries = entriesByDate.get(dateStr) || [];
          const dailyAmt = dayEntries.reduce((sum, e) => sum + e.amount, 0);
          return dailyAmt > 0 ? `${day}\nRs. ${dailyAmt.toLocaleString()}` : `${day}\n—`;
        });
        while (rowCells.length < 7) rowCells.push('');
        calRows.push(rowCells);
      }

      autoTable(doc, {
        head: [WEEK_DAYS.map(w => w.slice(0, 3))],
        body: calRows,
        startY: nextY + 3,
        styles: { fontSize: 7, cellPadding: 2, halign: 'center', valign: 'middle', minCellHeight: 11 },
        headStyles: { fillColor: [30, 58, 138], textColor: 255, fontStyle: 'bold' },
        theme: 'grid',
      });

      nextY = (doc as any).lastAutoTable?.finalY + 8 || 150;

      // Payments Table (if any)
      if (payments.length > 0) {
        if (nextY > 230) {
          doc.addPage();
          nextY = 20;
        }
        doc.setFontSize(10);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(15, 23, 42);
        doc.text('Payments Received This Month', 14, nextY);

        const paymentRows = payments.map(p => [
          p.date ? new Date(p.date).toLocaleDateString('en-GB') : '—',
          p.paymentMethod || 'Cash',
          `Rs. ${Number(p.amount || 0).toLocaleString()}`,
          p.reference || '—',
          p.addedBy || '—',
        ]);

        autoTable(doc, {
          head: [['Date', 'Method', 'Amount', 'Reference', 'Received By']],
          body: paymentRows,
          startY: nextY + 3,
          styles: { fontSize: 8, cellPadding: 2.5 },
          headStyles: { fillColor: [16, 185, 129], textColor: 255 },
          theme: 'striped',
        });

        nextY = (doc as any).lastAutoTable?.finalY + 8 || 200;
      }

      // Detailed Entries Table
      if (milkEntries.length > 0) {
        if (nextY > 230) {
          doc.addPage();
          nextY = 20;
        }
        doc.setFontSize(10);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(15, 23, 42);
        doc.text('Detailed Milk Purchases', 14, nextY);

        const entryRows = milkEntries.map(e => [
          e.date ? new Date(e.date).toLocaleDateString('en-GB') : '—',
          e.product || 'Fresh Milk',
          `${Number(e.quantity || 0).toFixed(2)} ${(e as any).unit || 'kg'}`,
          `Rs. ${Number(e.rate || 0).toLocaleString()}`,
          `Rs. ${Number(e.amount || 0).toLocaleString()}`,
        ]);

        autoTable(doc, {
          head: [['Date', 'Product', 'Quantity', 'Rate', 'Total']],
          body: entryRows,
          startY: nextY + 3,
          styles: { fontSize: 8, cellPadding: 2.5 },
          headStyles: { fillColor: [51, 65, 85], textColor: 255 },
          theme: 'striped',
        });
      }

      const safeName = (customer.name || 'Customer').replace(/[^a-zA-Z0-9_-]/g, '_');
      const filename = `Customer_Milk_Statement_${safeName}_${selectedMonth}_${selectedYear}.pdf`;
      await savePdfDocument(doc, filename);
    } catch (err) {
      console.error('[Customer Ledger] PDF generation failed:', err);
    } finally {
      setIsGeneratingPdf(false);
    }
  };

  if (loading && !customer) {
    return <div className="p-8 flex justify-center text-slate-500 dark:text-[#8ba895]">Loading ledger data...</div>;
  }

  if (error && !customer) {
    return <div className="p-8 flex justify-center text-rose-500">{error}</div>;
  }

  return (
    <div className="flex flex-col h-full overflow-y-auto custom-scrollbar bg-slate-50/50 dark:bg-[#142119]">
      {/* Header */}
      <div className="bg-white dark:bg-[#1a2e1f] border-b border-slate-200 dark:border-[#2d4a35] px-6 py-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 sticky top-0 z-10">
        <div>
          <button 
            onClick={() => navigate(-1)}
            className="flex items-center gap-1.5 text-slate-500 dark:text-[#8ba895] hover:text-blue-600 transition-colors text-sm font-medium mb-1"
          >
            <ArrowLeft className="w-4 h-4" />
            Back
          </button>
          <h1 className="text-xl font-bold text-slate-800 dark:text-[#e2f5e8]">Customer Monthly Milk Ledger</h1>
        </div>
        
        <div className="flex items-center gap-2 bg-slate-100 dark:bg-[#111e14] p-1 rounded-xl">
          <button onClick={handlePrevMonth} className="p-1.5 hover:bg-white dark:hover:bg-[#1a2e1f] rounded-lg text-slate-600 dark:text-[#a7c4ae] transition-colors shadow-sm" title="Previous Month">
            <ChevronLeft className="w-5 h-5" />
          </button>
          <button onClick={handleCurrentMonth} className="px-3 py-1.5 hover:bg-white dark:hover:bg-[#1a2e1f] rounded-lg text-sm font-bold text-slate-700 dark:text-[#e2f5e8] transition-colors shadow-sm flex items-center gap-2">
            <Calendar className="w-4 h-4" />
            {MONTH_NAMES[selectedMonth - 1]} {selectedYear}
          </button>
          <button onClick={handleNextMonth} className="p-1.5 hover:bg-white dark:hover:bg-[#1a2e1f] rounded-lg text-slate-600 dark:text-[#a7c4ae] transition-colors shadow-sm" title="Next Month">
            <ChevronRight className="w-5 h-5" />
          </button>
        </div>
        
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => openAddModal(todayStr)}
            disabled={!customer || customer.status === 'inactive'}
            className="flex items-center gap-1.5 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-xl text-sm font-semibold shadow-sm transition-colors"
            title={customer?.status === 'inactive' ? 'Inactive customer' : 'Add missed Milk/Yogurt entry'}
          >
            <Plus className="w-4 h-4" />
            Add Entry
          </button>
          <button
            type="button"
            onClick={() => setAdvanceModalOpen(true)}
            disabled={!customer || customer.status === 'inactive'}
            className="flex items-center gap-1.5 px-4 py-2 bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white rounded-xl text-sm font-semibold shadow-sm transition-colors"
            title="Receive advance payment (only when previous dues are cleared)"
          >
            <Wallet className="w-4 h-4" />
            Add Advance
          </button>
          <button 
            onClick={handleGeneratePdf}
            disabled={isGeneratingPdf || !customer}
            className="flex items-center gap-2 px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white rounded-xl text-sm font-semibold shadow-sm transition-colors"
          >
            <Download className="w-4 h-4" />
            {isGeneratingPdf ? 'Saving PDF…' : 'Generate PDF'}
          </button>
        </div>
      </div>

      <div className="p-6 max-w-7xl mx-auto w-full space-y-6">
        
        {/* Customer Info Card */}
        <div className="bg-white dark:bg-[#1a2e1f] rounded-2xl shadow-sm border border-slate-200 dark:border-[#2d4a35] p-5 flex flex-wrap gap-x-12 gap-y-4">
          <div>
            <p className="text-xs font-semibold text-slate-400 dark:text-[#64916e] uppercase tracking-wider mb-1">Customer Name</p>
            <p className={`text-lg font-bold ${customer?.status === 'inactive' ? 'line-through text-red-500 dark:text-red-400' : 'text-slate-800 dark:text-[#e2f5e8]'}`}>{customer?.name}{customer?.status === 'inactive' ? ' (Khata Ended / Inactive)' : ''}</p>
          </div>
          <div>
            <p className="text-xs font-semibold text-slate-400 dark:text-[#64916e] uppercase tracking-wider mb-1">Phone</p>
            <p className="text-lg font-semibold text-slate-700 dark:text-[#e2f5e8]">{customer?.phone || 'N/A'}</p>
          </div>
          <div>
            <p className="text-xs font-semibold text-slate-400 dark:text-[#64916e] uppercase tracking-wider mb-1">Type</p>
            <span className="px-2.5 py-1 bg-violet-100 text-violet-700 rounded-lg text-xs font-bold uppercase">{customer?.type === 'monthly_ledger' ? 'Monthly' : customer?.type}</span>
          </div>
          <div>
            <p className="text-xs font-semibold text-slate-400 dark:text-[#64916e] uppercase tracking-wider mb-1">Current Balance</p>
            <p className="text-lg font-bold text-rose-600">Rs. {customer?.balance.toLocaleString()}</p>
          </div>
          {(customer?.advanceBalance ?? 0) > 0 && (
            <div>
              <p className="text-xs font-semibold text-slate-400 dark:text-[#64916e] uppercase tracking-wider mb-1">Advance Balance</p>
              <p className="text-lg font-bold text-teal-600 dark:text-teal-400">
                Rs. {Math.round(customer.advanceBalance).toLocaleString()}
              </p>
            </div>
          )}
        </div>

        <div className="flex flex-col gap-6">
          
          {/* Calendar Area (FULL WIDTH) */}
          <div className="bg-white dark:bg-[#1a2e1f] rounded-2xl shadow-sm border border-slate-200 dark:border-[#2d4a35] overflow-hidden">
            <div className="p-4 border-b border-slate-200 dark:border-[#2d4a35] bg-slate-50 dark:bg-[#142119] flex items-center justify-between">
              <h3 className="font-bold text-slate-800 dark:text-[#e2f5e8] text-lg">Monthly Milk Ledger &mdash; {MONTH_NAMES[selectedMonth - 1]} {selectedYear}</h3>
            </div>
            <div className="grid grid-cols-7 border-b border-slate-200 dark:border-[#2d4a35] bg-slate-50 dark:bg-[#142119]">
              {WEEK_DAYS.map(d => (
                <div key={d} className="p-3 text-center text-xs font-bold text-slate-500 dark:text-[#8ba895] uppercase tracking-wider border-r border-slate-200 dark:border-[#2d4a35] last:border-0 truncate">
                  {d}
                </div>
              ))}
            </div>
            
            {loading ? (
              <div className="p-12 text-center text-slate-400 dark:text-[#64916e]">Loading calendar...</div>
            ) : (
              <div className="grid grid-cols-7 bg-slate-200 dark:bg-[#1e3124] gap-px">
                {calendarDays.map((day, idx) => {
                  if (!day) {
                    return <div key={`empty-${idx}`} className="bg-slate-50 dark:bg-[#142119] min-h-[120px]" />;
                  }

                  const dateStr = `${selectedYear}-${String(selectedMonth).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
                  const dayEntries = entriesByDate.get(dateStr) || [];
                  const dailyAmt = dayEntries.reduce((sum, e) => sum + e.amount, 0);
                  const hasMilk = dailyAmt > 0;
                  
                  const canAddForDate = dateStr <= todayStr && customer?.status !== 'inactive';
                  const isToday = 
                    currentDate.getDate() === day && 
                    currentDate.getMonth() + 1 === selectedMonth && 
                    currentDate.getFullYear() === selectedYear;

                  return (
                    <div 
                      key={`day-${day}`} 
                      onClick={() => {
                        if (hasMilk) {
                          setSelectedDateDetails({ date: dateStr, entries: dayEntries });
                        } else if (canAddForDate) {
                          openAddModal(dateStr);
                        }
                      }}
                      className={`bg-white dark:bg-[#1a2e1f] min-h-[120px] p-3 flex flex-col relative group ${hasMilk || canAddForDate ? 'cursor-pointer hover:bg-blue-50/50 dark:hover:bg-[#1e3124] transition-colors' : ''}`}
                    >
                      <div className="flex justify-between items-start mb-2">
                        <span className={`text-base font-bold w-8 h-8 flex items-center justify-center rounded-full ${hasMilk ? 'text-slate-700 dark:text-[#e2f5e8]' : 'text-slate-400 dark:text-[#64916e]'} ${isToday ? 'bg-blue-600 text-white shadow-sm' : ''}`}>
                          {day}
                        </span>
                        {isToday ? (
                          <span className="text-[10px] font-bold text-blue-600 uppercase tracking-wider mt-1.5 mr-1">Today</span>
                        ) : canAddForDate && !hasMilk ? (
                          <span className="opacity-0 group-hover:opacity-100 transition-opacity text-[10px] font-bold text-emerald-600 dark:text-emerald-400 flex items-center gap-0.5 mt-1.5 mr-1">
                            <Plus className="w-3 h-3" /> Add
                          </span>
                        ) : null}
                      </div>
                      
                      {hasMilk ? (
                        <div className="flex flex-col mt-auto">
                          <p className="text-lg font-bold text-emerald-600">Rs. {dailyAmt.toLocaleString()}</p>
                          {dayEntries.length > 1 && (
                            <span className="text-[10px] text-slate-400 dark:text-[#64916e] mt-0.5">{dayEntries.length} entries</span>
                          )}
                        </div>
                      ) : (
                        <p className="text-xl text-slate-300 dark:text-[#2d4a35] mt-auto font-medium">-</p>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
            
            {/* Compact Monthly Total Under Calendar */}
            {!loading && (
              <div className="border-t border-slate-200 dark:border-[#2d4a35] bg-slate-50 dark:bg-[#142119] p-4 flex items-center justify-end gap-8">
                <div className="text-right">
                  <p className="text-xs font-semibold text-slate-500 dark:text-[#8ba895] uppercase tracking-wider mb-0.5">Total Monthly Bill</p>
                  <p className="text-xl font-bold text-emerald-600">Rs. {calendarMonthlyTotal.toLocaleString()}</p>
                </div>
              </div>
            )}
          </div>

          {/* Bottom Section: Summary & Payments */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            
            {/* Monthly Summary */}
            <div className="bg-white dark:bg-[#1a2e1f] rounded-2xl shadow-sm border border-slate-200 dark:border-[#2d4a35] overflow-hidden flex flex-col">
              <div className="p-5 border-b border-slate-200 dark:border-[#2d4a35] bg-slate-50 dark:bg-[#142119] flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Info className="w-5 h-5 text-blue-500" />
                  <h3 className="font-bold text-slate-800 dark:text-[#e2f5e8] text-lg">Monthly Summary</h3>
                </div>
                {customer && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={async () => {
                        setActionBusy(true);
                        try {
                          const nextStatus = customer.status === 'inactive' ? 'active' : 'inactive';
                          await customerService.updateStatus(customer.id, nextStatus);
                          toast.success(nextStatus === 'inactive' ? 'Marked as Inactive' : 'Marked as Active');
                          await loadLedger();
                        } catch (err: any) {
                          toast.error(err?.message || 'Failed to update status');
                        } finally {
                          setActionBusy(false);
                        }
                      }}
                      className="flex items-center gap-1 px-2.5 py-1.5 bg-amber-50 hover:bg-amber-100 text-amber-700 border border-amber-200 rounded-lg text-xs font-semibold transition-colors disabled:opacity-50"
                      title={customer.status === 'inactive' ? 'Mark as Active' : 'Mark as Inactive'}
                    >
                      <Power className="w-3.5 h-3.5" />
                      {customer.status === 'inactive' ? 'Activate' : 'Inactive'}
                    </button>
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={async () => {
                        setActionBusy(true);
                        try {
                          const next = !customer.paymentReminder;
                          await customerService.updatePaymentReminder(customer.id, next);
                          toast.success(next ? 'Warning line marked' : 'Warning line cleared');
                          await loadLedger();
                        } catch (err: any) {
                          toast.error(err?.message || 'Failed to update warning');
                        } finally {
                          setActionBusy(false);
                        }
                      }}
                      className={`flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors disabled:opacity-50 ${
                        customer.paymentReminder
                          ? 'bg-amber-200 text-amber-900 border-amber-400 hover:bg-amber-300'
                          : 'bg-white text-amber-700 border-amber-200 hover:bg-amber-50'
                      }`}
                    >
                      <AlertTriangle className="w-3.5 h-3.5" />
                      {customer.paymentReminder ? 'Clear Warning' : 'Warning'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowCollectCashModal(true)}
                      className="flex items-center gap-1 px-2.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-semibold shadow-sm transition-colors"
                    >
                      <Wallet className="w-3.5 h-3.5" />
                      Collect Cash
                    </button>
                    <button
                      type="button"
                      onClick={() => setAdvanceModalOpen(true)}
                      className="flex items-center gap-1 px-2.5 py-1.5 bg-teal-600 hover:bg-teal-700 text-white rounded-lg text-xs font-semibold shadow-sm transition-colors"
                    >
                      <DollarSign className="w-3.5 h-3.5" />
                      Add Advance
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const prevBal = summary?.previousBalance ?? 0;
                        const currAmt = summary?.currentMonthAmount ?? 0;
                        const totalDue = summary?.totalPayable ?? (prevBal + currAmt);
                        const paidAmt = summary?.totalReceived ?? 0;
                        const remBal = Math.max(0, totalDue - paidAmt - (summary?.totalReturned ?? 0));
                        setActiveReceipt({
                          customerName: customer.name,
                          customerPhone: customer.phone || '',
                          customerType: 'Monthly',
                          date: new Date(),
                          paymentMethod: 'cash',
                          previousBalance: totalDue,
                          previousMonthBalance: prevBal,
                          currentMonthDue: currAmt,
                          paidAmount: paidAmt,
                          remainingBalance: remBal,
                        });
                      }}
                      className="flex items-center gap-1 px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs font-semibold transition-colors"
                      title="Print Slip"
                    >
                      <Printer className="w-3.5 h-3.5" />
                      Print Slip
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowEditCustomerModal(true)}
                      className="flex items-center gap-1 px-2.5 py-1.5 bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 rounded-lg text-xs font-semibold transition-colors"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      Edit
                    </button>
                  </div>
                )}
              </div>
              
              {loading || !summary ? (
                <div className="p-8 flex-1 flex items-center justify-center text-sm text-slate-400 dark:text-[#64916e]">Calculating...</div>
              ) : (
                <div className="p-6 grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-6">
                  
                  <div>
                    <p className="text-xs font-semibold text-slate-500 dark:text-[#8ba895] uppercase tracking-wider mb-1">Current Month Amount</p>
                    <p className="text-xl font-bold text-slate-800 dark:text-[#e2f5e8]">Rs. {summary.currentMonthAmount.toLocaleString()}</p>
                  </div>
                  <div>
                    <p className="text-xs font-semibold text-slate-500 dark:text-[#8ba895] uppercase tracking-wider mb-1">Previous Balance</p>
                    <p className="text-xl font-bold text-amber-600">Rs. {summary.previousBalance.toLocaleString()}</p>
                  </div>
                  <div className="sm:col-span-2 h-px bg-slate-100 dark:bg-[#111e14]" />
                  
                  <div>
                    <p className="text-xs font-semibold text-slate-500 dark:text-[#8ba895] uppercase tracking-wider mb-1">Total Payable</p>
                    <p className="text-xl font-bold text-rose-600">Rs. {summary.totalPayable.toLocaleString()}</p>
                  </div>
                  <div>
                    <p className="text-xs font-semibold text-slate-500 dark:text-[#8ba895] uppercase tracking-wider mb-1">Total Received</p>
                    <p className="text-xl font-bold text-emerald-600">Rs. {summary.totalReceived.toLocaleString()}</p>
                  </div>
                  <div>
                    <p className="text-xs font-semibold text-slate-500 dark:text-[#8ba895] uppercase tracking-wider mb-1">Total Returned</p>
                    <p className="text-xl font-bold text-violet-600">
                      {summary.totalReturned > 0 ? `- Rs. ${summary.totalReturned.toLocaleString()}` : 'Rs. 0'}
                    </p>
                  </div>
                  {(customer?.advanceBalance ?? 0) > 0 && (
                    <div>
                      <p className="text-xs font-semibold text-slate-500 dark:text-[#8ba895] uppercase tracking-wider mb-1">Available Advance</p>
                      <p className="text-xl font-bold text-teal-600 dark:text-teal-400">
                        Rs. {Math.round(customer.advanceBalance).toLocaleString()}
                      </p>
                    </div>
                  )}
                  
                  <div className="sm:col-span-2 mt-2 bg-slate-50 dark:bg-[#142119] border border-slate-200 dark:border-[#2d4a35] rounded-xl p-4 flex items-center justify-between">
                    <p className="text-sm font-bold text-slate-800 dark:text-[#e2f5e8] uppercase tracking-wider">Remaining Balance</p>
                    <p className="text-2xl font-black text-rose-600">Rs. {summary.remaining.toLocaleString()}</p>
                  </div>
                </div>
              )}
            </div>

            {/* Payment Summary & History */}
            <div className="bg-white dark:bg-[#1a2e1f] rounded-2xl shadow-sm border border-slate-200 dark:border-[#2d4a35] overflow-hidden flex flex-col">
              <div className="p-5 border-b border-slate-200 dark:border-[#2d4a35] bg-slate-50 dark:bg-[#142119] flex items-center justify-between">
                <h3 className="font-bold text-slate-800 dark:text-[#e2f5e8] text-lg">Payment Summary</h3>
              </div>
              
              {!loading && (
                <div className="grid grid-cols-3 border-b border-slate-100 dark:border-[#2d4a35] p-5 gap-4">
                  <div>
                    <p className="text-xs font-semibold text-slate-500 dark:text-[#8ba895] uppercase tracking-wider mb-1">Total Received</p>
                    <p className="text-lg font-bold text-emerald-600">Rs. {summary?.totalReceived.toLocaleString() || 0}</p>
                  </div>
                  <div>
                    <p className="text-xs font-semibold text-slate-500 dark:text-[#8ba895] uppercase tracking-wider mb-1">Payments</p>
                    <p className="text-lg font-bold text-slate-800 dark:text-[#e2f5e8]">{payments.length}</p>
                  </div>
                  <div>
                    <p className="text-xs font-semibold text-slate-500 dark:text-[#8ba895] uppercase tracking-wider mb-1">Last Payment</p>
                    <p className="text-sm font-bold text-slate-800 dark:text-[#e2f5e8] pt-0.5">
                      {payments.length > 0 ? new Date(payments[payments.length - 1].date).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' }) : '-'}
                    </p>
                  </div>
                </div>
              )}
              
              <div className="flex-1 overflow-auto bg-slate-50/50 dark:bg-[#142119]">
                {loading ? (
                  <div className="p-8 text-center text-sm text-slate-400 dark:text-[#64916e]">Loading payments...</div>
                ) : payments.length === 0 ? (
                  <div className="p-12 text-center text-sm text-slate-400 dark:text-[#64916e] font-medium">No payments this month</div>
                ) : (
                  <table className="w-full text-left">
                    <thead className="bg-slate-100 dark:bg-[#111e14] border-b border-slate-200 dark:border-[#2d4a35]">
                      <tr>
                        <th className="px-5 py-3 text-xs font-bold text-slate-500 dark:text-[#8ba895] uppercase tracking-wider">Date</th>
                        <th className="px-5 py-3 text-xs font-bold text-slate-500 dark:text-[#8ba895] uppercase tracking-wider">Method</th>
                        <th className="px-5 py-3 text-xs font-bold text-slate-500 dark:text-[#8ba895] uppercase tracking-wider">Reference</th>
                        <th className="px-5 py-3 text-xs font-bold text-slate-500 dark:text-[#8ba895] uppercase tracking-wider text-right">Amount</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-[#2d4a35] bg-white dark:bg-[#1a2e1f]">
                      {payments.map(p => (
                        <tr key={p.id} className="hover:bg-slate-50 dark:hover:bg-[#1e3124] transition-colors">
                          <td className="px-5 py-3.5 text-sm font-semibold text-slate-700 dark:text-[#e2f5e8]">{new Date(p.date).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}</td>
                          <td className="px-5 py-3.5 text-sm text-slate-600 dark:text-[#a7c4ae]">
                            {p.paymentMethod === 'advance' ? (
                              <span className="px-2 py-0.5 rounded-md bg-teal-50 dark:bg-teal-900/30 text-teal-700 dark:text-teal-400 text-xs font-bold">
                                Advance (Cut from Advance)
                              </span>
                            ) : (
                              p.paymentMethod
                            )}
                          </td>
                          <td className="px-5 py-3.5 text-sm text-slate-500 dark:text-[#8ba895] font-mono text-xs">{p.reference || '-'}</td>
                          <td className="px-5 py-3.5 text-sm font-bold text-emerald-600 text-right">Rs. {p.amount.toLocaleString()}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          </div>

          {/* Advance Payments & Deductions History */}
          {!loading && customer?.advanceTransactions && customer.advanceTransactions.length > 0 && (
            <div className="bg-white dark:bg-[#1a2e1f] rounded-2xl shadow-sm border border-teal-200 dark:border-[#2d4a35] overflow-hidden">
              <div className="p-5 border-b border-slate-200 dark:border-[#2d4a35] bg-slate-50 dark:bg-[#142119] flex items-center justify-between flex-wrap gap-2">
                <div className="flex items-center gap-2">
                  <Wallet className="w-5 h-5 text-teal-600 dark:text-teal-400" />
                  <h3 className="font-bold text-slate-800 dark:text-[#e2f5e8] text-lg">
                    Advance Payments &amp; Milk Deductions
                  </h3>
                </div>
                <div className="flex items-center gap-4 text-xs font-bold">
                  <span className="text-teal-700 dark:text-teal-400">
                    Total Advance: Rs. {Math.round(customer.advanceReceived ?? 0).toLocaleString()}
                  </span>
                  <span className="text-amber-600 dark:text-amber-400">
                    Used on Milk: Rs. {Math.round(customer.advanceUsed ?? 0).toLocaleString()}
                  </span>
                  <span className="px-2.5 py-1 rounded-lg bg-teal-100 dark:bg-teal-900/40 text-teal-800 dark:text-teal-300">
                    Remaining: Rs. {Math.round(customer.advanceBalance ?? 0).toLocaleString()}
                  </span>
                </div>
              </div>
              <div className="overflow-auto max-h-72">
                <table className="w-full text-left">
                  <thead className="bg-slate-100 dark:bg-[#111e14] border-b border-slate-200 dark:border-[#2d4a35]">
                    <tr>
                      <th className="px-5 py-3 text-xs font-bold text-slate-500 dark:text-[#8ba895] uppercase tracking-wider">Date</th>
                      <th className="px-5 py-3 text-xs font-bold text-slate-500 dark:text-[#8ba895] uppercase tracking-wider">Type</th>
                      <th className="px-5 py-3 text-xs font-bold text-slate-500 dark:text-[#8ba895] uppercase tracking-wider">Details</th>
                      <th className="px-5 py-3 text-xs font-bold text-slate-500 dark:text-[#8ba895] uppercase tracking-wider text-right">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-[#2d4a35] bg-white dark:bg-[#1a2e1f]">
                    {customer.advanceTransactions.map((adv: any) => {
                      const isIn = adv.transactionType === 'ADVANCE_IN';
                      return (
                        <tr key={adv.id} className="hover:bg-slate-50 dark:hover:bg-[#1e3124] transition-colors">
                          <td className="px-5 py-3 text-sm font-semibold text-slate-700 dark:text-[#e2f5e8]">{adv.date}</td>
                          <td className="px-5 py-3 text-xs font-bold">
                            <span className={`px-2 py-0.5 rounded-md ${
                              isIn
                                ? 'bg-teal-100 dark:bg-teal-900/40 text-teal-700 dark:text-teal-300'
                                : 'bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300'
                            }`}>
                              {isIn ? `Advance Received (${adv.method})` : 'Milk Cut from Advance'}
                            </span>
                          </td>
                          <td className="px-5 py-3 text-xs text-slate-600 dark:text-[#a7c4ae]">
                            {adv.notes || (adv.saleId ? `Bill #${adv.saleId}` : '—')}
                          </td>
                          <td className={`px-5 py-3 text-sm font-bold text-right ${
                            isIn ? 'text-teal-600 dark:text-teal-400' : 'text-amber-600 dark:text-amber-400'
                          }`}>
                            {isIn ? '+' : '−'} Rs. {Math.round(adv.amount).toLocaleString()}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Added, Edited & Deleted Entries Record (right under Advance Payments) */}
          <div className="bg-white dark:bg-[#1a2e1f] rounded-2xl shadow-sm border border-slate-200 dark:border-[#2d4a35] overflow-hidden">
            <div className="p-5 border-b border-slate-200 dark:border-[#2d4a35] bg-slate-50 dark:bg-[#142119] flex items-center gap-2">
              <History className="w-5 h-5 text-amber-500" />
              <h3 className="font-bold text-slate-800 dark:text-[#e2f5e8] text-lg">Added, Edited &amp; Deleted Entries</h3>
            </div>
            {entryAuditLog.length === 0 ? (
              <div className="p-6 text-sm text-slate-400 dark:text-[#64916e]">
                No added, edited, or deleted entries recorded yet.
              </div>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-[#2d4a35]">
                {entryAuditLog.map((log) => (
                  <div key={log.id} className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 text-sm">
                    <div className="flex items-center gap-3">
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                          log.action === 'DELETED'
                            ? 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300'
                            : (log.action as string) === 'ADDED'
                            ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300'
                            : 'bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300'
                        }`}
                      >
                        {log.action}
                      </span>
                      <div>
                        <p className="font-semibold text-slate-800 dark:text-[#e2f5e8]">
                          {log.date} · {log.product}
                        </p>
                        <p className="text-xs text-slate-500 dark:text-[#8ba895]">
                          {log.action === 'EDITED'
                            ? `Old: ${log.oldQty} kg @ Rs. ${log.oldRate} (Rs. ${log.oldAmount.toLocaleString()}) → New: ${log.newQty} kg @ Rs. ${log.newRate} (Rs. ${(log.newAmount ?? 0).toLocaleString()})`
                            : (log.action as string) === 'ADDED'
                            ? `Added: ${log.newQty ?? log.oldQty} kg @ Rs. ${log.newRate ?? log.oldRate} (Rs. ${(log.newAmount ?? log.oldAmount).toLocaleString()})`
                            : `Removed: ${log.oldQty} kg @ Rs. ${log.oldRate} (Rs. ${log.oldAmount.toLocaleString()})`}
                        </p>
                      </div>
                    </div>
                    <div className="text-right">
                      {(log.changedBy || log.changedByRole) && (
                        <p className="text-xs font-semibold text-slate-700 dark:text-[#e2f5e8]">
                          {log.changedBy || 'Unknown'}{' '}
                          <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-[#142119] text-[10px] font-bold uppercase text-slate-600 dark:text-[#8ba895]">
                            {log.changedByRole || 'USER'}
                          </span>
                        </p>
                      )}
                      <span className="text-xs text-slate-400 dark:text-[#64916e]">
                        {new Date(log.timestamp).toLocaleString()}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Returns & Refunds History */}
          {!loading && returns.length > 0 && (
            <div className="bg-white dark:bg-[#1a2e1f] rounded-2xl shadow-sm border border-slate-200 dark:border-[#2d4a35] overflow-hidden">
              <div className="p-5 border-b border-slate-200 dark:border-[#2d4a35] bg-slate-50 dark:bg-[#142119] flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Undo2 className="w-5 h-5 text-violet-500" />
                  <h3 className="font-bold text-slate-800 dark:text-[#e2f5e8] text-lg">
                    Returns &amp; Refunds &mdash; {MONTH_NAMES[selectedMonth - 1]} {selectedYear}
                  </h3>
                </div>
                <span className="text-sm font-bold text-violet-600">
                  Total: - Rs. {(summary?.totalReturned ?? 0).toLocaleString()}
                </span>
              </div>
              <div className="overflow-auto">
                <table className="w-full text-left">
                  <thead className="bg-slate-100 dark:bg-[#111e14] border-b border-slate-200 dark:border-[#2d4a35]">
                    <tr>
                      <th className="px-5 py-3 text-xs font-bold text-slate-500 dark:text-[#8ba895] uppercase tracking-wider">Date</th>
                      <th className="px-5 py-3 text-xs font-bold text-slate-500 dark:text-[#8ba895] uppercase tracking-wider">Bill #</th>
                      <th className="px-5 py-3 text-xs font-bold text-slate-500 dark:text-[#8ba895] uppercase tracking-wider">Type / Reason</th>
                      <th className="px-5 py-3 text-xs font-bold text-slate-500 dark:text-[#8ba895] uppercase tracking-wider text-right">Refund Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-[#2d4a35] bg-white dark:bg-[#1a2e1f]">
                    {returns.map((r) => (
                      <tr key={r.id} className="hover:bg-slate-50 dark:hover:bg-[#1e3124] transition-colors">
                        <td className="px-5 py-3.5 text-sm font-semibold text-slate-700 dark:text-[#e2f5e8]">
                          {new Date(r.date).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}
                        </td>
                        <td className="px-5 py-3.5 text-sm font-mono text-slate-600 dark:text-[#a7c4ae]">#{r.billNumber}</td>
                        <td className="px-5 py-3.5 text-sm text-slate-600 dark:text-[#a7c4ae]">
                          {[r.returnType, r.reason].filter(Boolean).join(' · ') || 'Return'}
                        </td>
                        <td className="px-5 py-3.5 text-sm font-bold text-violet-600 text-right">
                          - Rs. {r.amount.toLocaleString()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Date Details Modal */}
      {selectedDateDetails && (
        <div className="fixed inset-0 bg-slate-900/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#1a2e1f] rounded-2xl shadow-xl w-full max-w-md overflow-hidden flex flex-col">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-[#2d4a35] flex justify-between items-center bg-slate-50 dark:bg-[#142119]">
              <h3 className="font-bold text-slate-800 dark:text-[#e2f5e8] text-lg">
                {new Date(selectedDateDetails.date).toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}
              </h3>
            </div>
            <div className="p-5 flex-1 overflow-y-auto">
              <div className="space-y-4">
                {selectedDateDetails.entries.map((entry, i) => (
                  <div key={entry.id} className="p-4 rounded-xl border border-slate-200 dark:border-[#2d4a35] bg-slate-50 dark:bg-[#142119] relative">
                    <div className="absolute -top-2.5 left-4 bg-blue-100 text-blue-800 px-2 py-0.5 rounded text-[10px] font-bold tracking-wider">
                      ENTRY {i + 1}
                    </div>
                    <div className="flex justify-between items-center mt-2">
                      <div>
                        <p className="text-sm font-semibold text-slate-700 dark:text-[#e2f5e8]">{entry.product ? `${entry.product} · ` : ''}{entry.time}</p>
                        <p className="text-xs text-slate-500 dark:text-[#8ba895] mt-1">Rate: Rs. {entry.rate}/kg</p>
                      </div>
                      <div className="flex items-center gap-3">
                        <div className="text-right">
                          <p className="text-base font-bold text-slate-800 dark:text-[#e2f5e8]">{entry.quantity.toFixed(2)} kg</p>
                          <p className="text-sm font-bold text-emerald-600">Rs. {entry.amount.toLocaleString()}</p>
                        </div>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingEntryId(entry.id);
                              setEditQty(String(entry.quantity));
                              setEditRate(String(entry.rate));
                            }}
                            disabled={entrySaving}
                            className="p-1.5 rounded-lg text-slate-500 hover:text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-950/30 transition-colors"
                            title="Edit entry"
                          >
                            <Pencil className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteEntry(entry, selectedDateDetails.date)}
                            disabled={entrySaving}
                            className="p-1.5 rounded-lg text-slate-500 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30 transition-colors"
                            title="Delete entry"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    </div>
                    {editingEntryId === entry.id && (
                      <div className="mt-3 pt-3 border-t border-slate-200 dark:border-[#2d4a35] flex flex-wrap items-end gap-2">
                        <div>
                          <label className="block text-[10px] font-semibold text-slate-500 uppercase mb-1">Qty (kg)</label>
                          <input
                            type="number"
                            step="0.01"
                            value={editQty}
                            onChange={(e) => setEditQty(e.target.value)}
                            className="w-24 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#2d4a35] bg-white dark:bg-[#1a2e1f] text-sm font-semibold text-slate-800 dark:text-[#e2f5e8]"
                          />
                        </div>
                        <div>
                          <label className="block text-[10px] font-semibold text-slate-500 uppercase mb-1">Rate (Rs/kg)</label>
                          <input
                            type="number"
                            step="1"
                            value={editRate}
                            onChange={(e) => setEditRate(e.target.value)}
                            className="w-24 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#2d4a35] bg-white dark:bg-[#1a2e1f] text-sm font-semibold text-slate-800 dark:text-[#e2f5e8]"
                          />
                        </div>
                        <button
                          type="button"
                          onClick={() => handleSaveEditEntry(entry, selectedDateDetails.date)}
                          disabled={entrySaving}
                          className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-semibold disabled:opacity-50"
                        >
                          Save
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingEntryId(null)}
                          className="px-3 py-1.5 bg-slate-200 dark:bg-[#1e3124] text-slate-700 dark:text-[#e2f5e8] rounded-lg text-xs font-semibold"
                        >
                          Cancel
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
              
              <div className="mt-6 pt-4 border-t border-slate-200 dark:border-[#2d4a35] flex justify-between items-center">
                <span className="font-bold text-slate-800 dark:text-[#e2f5e8]">Daily Total</span>
                <div className="text-right">
                  <span className="font-bold text-slate-800 dark:text-[#e2f5e8] mr-3">{selectedDateDetails.entries.reduce((s, e) => s + e.quantity, 0).toFixed(2)} kg</span>
                  <span className="font-black text-rose-600">Rs. {selectedDateDetails.entries.reduce((s, e) => s + e.amount, 0).toLocaleString()}</span>
                </div>
              </div>
            </div>
            <div className="px-5 py-4 border-t border-slate-200 dark:border-[#2d4a35] bg-slate-50 dark:bg-[#142119] flex justify-between items-center gap-3">
              {selectedDateDetails.date <= todayStr && customer?.status !== 'inactive' ? (
                <button
                  type="button"
                  onClick={() => openAddModal(selectedDateDetails.date)}
                  className="flex items-center gap-1.5 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-sm font-semibold transition-colors"
                >
                  <Plus className="w-4 h-4" />
                  Add More for This Date
                </button>
              ) : <div />}
              <button 
                onClick={() => setSelectedDateDetails(null)}
                className="px-4 py-2 bg-slate-200 dark:bg-[#1e3124] hover:bg-slate-300 text-slate-700 dark:text-[#e2f5e8] rounded-xl text-sm font-semibold transition-colors"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add Missed Khata Entry Modal */}
      {addModalOpen && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#1a2e1f] rounded-2xl shadow-xl w-full max-w-md overflow-hidden border border-slate-200 dark:border-[#2d4a35]">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-[#2d4a35] flex justify-between items-center bg-slate-50 dark:bg-[#142119]">
              <div>
                <h3 className="font-bold text-slate-800 dark:text-[#e2f5e8] text-lg">Add Khata Entry</h3>
                <p className="text-xs text-slate-500 dark:text-[#8ba895]">{customer?.name}</p>
              </div>
              <button
                type="button"
                onClick={() => setAddModalOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-[#e2f5e8]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleAddEntry} className="p-5 space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-600 dark:text-[#a7c4ae] uppercase tracking-wider mb-1.5">
                  Date
                </label>
                <input
                  type="date"
                  value={addDate}
                  max={todayStr}
                  onChange={(e) => setAddDate(e.target.value)}
                  required
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-[#2d4a35] bg-white dark:bg-[#142119] text-slate-800 dark:text-[#e2f5e8] text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-600 dark:text-[#a7c4ae] uppercase tracking-wider mb-1.5">
                  Item
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {(['milk', 'yogurt'] as const).map((item) => (
                    <button
                      key={item}
                      type="button"
                      onClick={() => handleItemChange(item)}
                      className={`py-2.5 rounded-xl text-sm font-bold border transition-colors ${
                        addItemName === item
                          ? 'bg-emerald-600 text-white border-emerald-600'
                          : 'bg-slate-50 dark:bg-[#142119] text-slate-700 dark:text-[#a7c4ae] border-slate-200 dark:border-[#2d4a35]'
                      }`}
                    >
                      {item === 'milk' ? 'Milk' : 'Yogurt'}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-600 dark:text-[#a7c4ae] uppercase tracking-wider mb-1.5">
                    Quantity (kg)
                  </label>
                  <input
                    type="number"
                    step="0.001"
                    min="0.001"
                    placeholder="e.g. 2"
                    value={addQuantity}
                    onChange={(e) => setAddQuantity(e.target.value)}
                    required
                    autoFocus
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-[#2d4a35] bg-white dark:bg-[#142119] text-slate-800 dark:text-[#e2f5e8] text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-600 dark:text-[#a7c4ae] uppercase tracking-wider mb-1.5">
                    Rate (Rs./kg)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    placeholder="e.g. 220"
                    value={addRate}
                    onChange={(e) => setAddRate(e.target.value)}
                    required
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-[#2d4a35] bg-white dark:bg-[#142119] text-slate-800 dark:text-[#e2f5e8] text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
              </div>

              <div className="bg-slate-50 dark:bg-[#142119] border border-slate-200 dark:border-[#2d4a35] rounded-xl p-3.5 flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-[#8ba895]">
                  Total Amount
                </span>
                <span className="text-lg font-black text-emerald-600">
                  Rs. {(Math.round((Number(addQuantity) || 0) * (Number(addRate) || 0) * 100) / 100).toLocaleString()}
                </span>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setAddModalOpen(false)}
                  className="px-4 py-2 bg-slate-200 dark:bg-[#1e3124] hover:bg-slate-300 text-slate-700 dark:text-[#e2f5e8] rounded-xl text-sm font-semibold transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={addSaving}
                  className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-xl text-sm font-semibold transition-colors"
                >
                  {addSaving ? 'Saving…' : 'Save Entry'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {advanceModalOpen && customer && (
        <AdvancePaymentModal
          mode="customer"
          partyId={customer.id}
          partyName={customer.name}
          outstandingDues={customer.balance ?? 0}
          currentAdvance={customer.advanceBalance ?? 0}
          onClose={() => setAdvanceModalOpen(false)}
          onSaved={() => { void loadLedger(); }}
        />
      )}

      {showCollectCashModal && customer && (
        <KhataCashCollectModal
          customer={{
            ...customer,
            remainingBalance:
              (summary as any)?.remainingBalance ??
              (summary ? Math.max(0, summary.totalPayable - summary.totalReceived - summary.totalReturned) : customer.remainingBalance ?? 0),
          }}
          onClose={() => setShowCollectCashModal(false)}
          onCollected={() => { void loadLedger(); }}
        />
      )}

      {showEditCustomerModal && customer && (
        <KhataCustomerFormModal
          customer={customer}
          onClose={() => setShowEditCustomerModal(false)}
          onSaved={() => { void loadLedger(); }}
        />
      )}

      {activeReceipt && (
        <KhataReceiptModal
          receipt={activeReceipt}
          posConfig={null}
          onClose={() => setActiveReceipt(null)}
        />
      )}
    </div>
  );
};
