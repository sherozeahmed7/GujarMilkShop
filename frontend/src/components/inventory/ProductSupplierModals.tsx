import React, { useMemo, useState } from 'react';
import { X, Wallet, BookOpen, ArrowUpRight, ArrowDownLeft } from 'lucide-react';
import { Product, StockIn } from '../../types/inventory';

export interface ProductSupplierPayment {
  id: string;
  productId: string;
  supplierName: string;
  amount: number;
  method: 'cash' | 'online';
  date: string;
  note: string;
  createdAt: string;
}

const STORAGE_PREFIX = 'inventory_product_supplier_payments_';

export function loadProductSupplierPayments(productId: string): ProductSupplierPayment[] {
  try {
    const raw = localStorage.getItem(`${STORAGE_PREFIX}${productId}`);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function saveProductSupplierPayment(payment: ProductSupplierPayment): void {
  const existing = loadProductSupplierPayments(payment.productId);
  const next = [payment, ...existing];
  localStorage.setItem(`${STORAGE_PREFIX}${payment.productId}`, JSON.stringify(next));
}

export function getTotalProductSupplierPayments(fromDate?: string, toDate?: string): number {
  let total = 0;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || !key.startsWith(STORAGE_PREFIX)) continue;
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const list = JSON.parse(raw) as ProductSupplierPayment[];
      for (const p of list) {
        if (fromDate && p.date < fromDate) continue;
        if (toDate && p.date > toDate) continue;
        total += Number(p.amount || 0);
      }
    }
  } catch {
    // ignore storage errors
  }
  return Math.round(total * 100) / 100;
}

interface PayModalProps {
  product: Product;
  onClose: () => void;
  onSaved: () => void;
}

export const ProductPaySupplierModal: React.FC<PayModalProps> = ({ product, onClose, onSaved }) => {
  const defaultAmount = product.stock > 0 && product.cost > 0 ? String(Math.round(product.stock * product.cost)) : '';
  const [supplierName, setSupplierName] = useState('');
  const [amount, setAmount] = useState(defaultAmount);
  const [method, setMethod] = useState<'cash' | 'online'>('cash');
  const [date, setDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [note, setNote] = useState('');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const numAmount = Number(amount);
    if (!Number.isFinite(numAmount) || numAmount <= 0) return;

    saveProductSupplierPayment({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      productId: product.id,
      supplierName: supplierName.trim() || 'Supplier',
      amount: Math.round(numAmount * 100) / 100,
      method,
      date,
      note: note.trim(),
      createdAt: new Date().toISOString(),
    });
    onSaved();
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-white dark:bg-[#1a2e1f] rounded-2xl shadow-xl border border-slate-200 dark:border-[#2d4a35] w-full max-w-md overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-[#2d4a35] bg-slate-50 dark:bg-[#142119] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Wallet className="w-5 h-5 text-emerald-600" />
            <h3 className="font-bold text-slate-800 dark:text-[#e2f5e8]">Pay Supplier — {product.name}</h3>
          </div>
          <button onClick={onClose} className="p-1 text-slate-400 hover:text-slate-600">
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          <div className="p-3 rounded-xl bg-slate-50 dark:bg-[#142119] border border-slate-200 dark:border-[#2d4a35] text-xs text-slate-600 dark:text-[#a7c4ae] flex justify-between">
            <span>Stock: <strong>{product.stock} {product.unit}</strong></span>
            <span>Cost: <strong>Rs. {product.cost.toLocaleString()}/{product.unit}</strong></span>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-600 dark:text-[#8ba895] mb-1">Supplier Name</label>
            <input
              type="text"
              value={supplierName}
              onChange={(e) => setSupplierName(e.target.value)}
              placeholder="e.g. Honey Supplier"
              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-[#2d4a35] bg-white dark:bg-[#142119] text-sm text-slate-800 dark:text-[#e2f5e8]"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-[#8ba895] mb-1">Amount Paid (Rs.)</label>
              <input
                type="number"
                required
                min="1"
                step="0.01"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-[#2d4a35] bg-white dark:bg-[#142119] text-sm font-bold text-slate-800 dark:text-[#e2f5e8]"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-[#8ba895] mb-1">Date</label>
              <input
                type="date"
                required
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-[#2d4a35] bg-white dark:bg-[#142119] text-sm text-slate-800 dark:text-[#e2f5e8]"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-600 dark:text-[#8ba895] mb-1">Payment Method</label>
            <div className="grid grid-cols-2 gap-2">
              {(['cash', 'online'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMethod(m)}
                  className={`py-2 rounded-xl text-xs font-bold uppercase border transition-colors ${
                    method === m
                      ? 'bg-emerald-600 text-white border-emerald-600'
                      : 'bg-white dark:bg-[#142119] text-slate-600 dark:text-[#a7c4ae] border-slate-200 dark:border-[#2d4a35]'
                  }`}
                >
                  {m}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-600 dark:text-[#8ba895] mb-1">Note (Optional)</label>
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="e.g. 10 kg honey payment"
              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-[#2d4a35] bg-white dark:bg-[#142119] text-sm text-slate-800 dark:text-[#e2f5e8]"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-[#142119] text-slate-600 dark:text-[#a7c4ae] text-sm font-semibold"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold"
            >
              Record Cash Out
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

interface LedgerModalProps {
  product: Product;
  stockInRecords: StockIn[];
  onClose: () => void;
  onPayClick: () => void;
}

export const ProductSupplierLedgerModal: React.FC<LedgerModalProps> = ({
  product,
  stockInRecords,
  onClose,
  onPayClick,
}) => {
  const payments = useMemo(() => loadProductSupplierPayments(product.id), [product.id]);

  const productStockIns = useMemo(
    () => stockInRecords.filter((r) => r.productId === product.id),
    [stockInRecords, product.id]
  );

  const totalStockInCost = useMemo(() => {
    if (productStockIns.length > 0) {
      return productStockIns.reduce((sum, r) => sum + (r.totalCost || r.quantity * (r.unitCost || product.cost)), 0);
    }
    return Math.round(product.stock * product.cost * 100) / 100;
  }, [productStockIns, product.stock, product.cost]);

  const totalPaid = useMemo(
    () => payments.reduce((sum, p) => sum + p.amount, 0),
    [payments]
  );

  const remainingPayable = Math.round((totalStockInCost - totalPaid) * 100) / 100;

  const entries = useMemo(() => {
    const stockRows = productStockIns.map((r) => ({
      id: `in-${r.id}`,
      type: 'STOCK_IN' as const,
      date: r.date,
      title: r.supplier || 'Stock In',
      subtitle: `${r.quantity} ${product.unit} @ Rs. ${(r.unitCost || product.cost).toLocaleString()}/${product.unit}`,
      amount: r.totalCost || r.quantity * (r.unitCost || product.cost),
    }));
    const payRows = payments.map((p) => ({
      id: `pay-${p.id}`,
      type: 'CASH_OUT' as const,
      date: p.date,
      title: `${p.supplierName} (${p.method.toUpperCase()})`,
      subtitle: p.note || 'Cash paid to supplier',
      amount: p.amount,
    }));
    return [...stockRows, ...payRows].sort((a, b) => b.date.localeCompare(a.date));
  }, [productStockIns, payments, product.cost]);

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-white dark:bg-[#1a2e1f] rounded-2xl shadow-xl border border-slate-200 dark:border-[#2d4a35] w-full max-w-2xl max-h-[85vh] flex flex-col overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-[#2d4a35] bg-slate-50 dark:bg-[#142119] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <BookOpen className="w-5 h-5 text-indigo-600" />
            <div>
              <h3 className="font-bold text-slate-800 dark:text-[#e2f5e8]">{product.name} — Supplier Ledger</h3>
              <p className="text-xs text-slate-500 dark:text-[#8ba895]">Stock In & Cash Going Out</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onPayClick}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-semibold"
            >
              <Wallet className="w-3.5 h-3.5" />
              Pay Supplier
            </button>
            <button onClick={onClose} className="p-1 text-slate-400 hover:text-slate-600">
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-3 p-4 border-b border-slate-200 dark:border-[#2d4a35] bg-slate-50/50 dark:bg-[#142119]/40">
          <div className="p-3 rounded-xl bg-white dark:bg-[#1a2e1f] border border-slate-200 dark:border-[#2d4a35]">
            <p className="text-[11px] font-semibold text-slate-500 uppercase">Total Stock In</p>
            <p className="text-lg font-bold text-slate-800 dark:text-[#e2f5e8]">Rs. {totalStockInCost.toLocaleString()}</p>
          </div>
          <div className="p-3 rounded-xl bg-white dark:bg-[#1a2e1f] border border-slate-200 dark:border-[#2d4a35]">
            <p className="text-[11px] font-semibold text-slate-500 uppercase">Cash Paid Out</p>
            <p className="text-lg font-bold text-emerald-600">Rs. {totalPaid.toLocaleString()}</p>
          </div>
          <div className="p-3 rounded-xl bg-white dark:bg-[#1a2e1f] border border-slate-200 dark:border-[#2d4a35]">
            <p className="text-[11px] font-semibold text-slate-500 uppercase">Remaining Payable</p>
            <p className={`text-lg font-bold ${remainingPayable > 0 ? 'text-rose-600' : 'text-emerald-600'}`}>
              Rs. {remainingPayable.toLocaleString()}
            </p>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-[#2d4a35]">
          {entries.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-400 dark:text-[#64916e]">
              No stock-in or supplier payment records yet for this product.
            </div>
          ) : (
            entries.map((item) => (
              <div key={item.id} className="px-5 py-3.5 flex items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div
                    className={`p-2 rounded-lg ${
                      item.type === 'CASH_OUT'
                        ? 'bg-emerald-50 text-emerald-600 dark:bg-emerald-950/40 dark:text-emerald-400'
                        : 'bg-amber-50 text-amber-600 dark:bg-amber-950/40 dark:text-amber-400'
                    }`}
                  >
                    {item.type === 'CASH_OUT' ? <ArrowUpRight className="w-4 h-4" /> : <ArrowDownLeft className="w-4 h-4" />}
                  </div>
                  <div>
                    <p className="text-sm font-semibold text-slate-800 dark:text-[#e2f5e8]">{item.title}</p>
                    <p className="text-xs text-slate-500 dark:text-[#8ba895]">{item.date} · {item.subtitle}</p>
                  </div>
                </div>
                <div className="text-right">
                  <span
                    className={`text-sm font-bold ${
                      item.type === 'CASH_OUT' ? 'text-emerald-600' : 'text-rose-600'
                    }`}
                  >
                    {item.type === 'CASH_OUT' ? '−' : '+'} Rs. {item.amount.toLocaleString()}
                  </span>
                  <p className="text-[10px] font-semibold uppercase text-slate-400">
                    {item.type === 'CASH_OUT' ? 'Cash Out' : 'Stock In'}
                  </p>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
