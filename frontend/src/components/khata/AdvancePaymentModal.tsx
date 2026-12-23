import React, { useState } from 'react';
import { X, Wallet } from 'lucide-react';
import toast from 'react-hot-toast';
import { customerService } from '../../services/customer.service';
import { supplierService } from '../../services/supplier.service';

interface AdvancePaymentModalProps {
  mode: 'customer' | 'supplier';
  partyId: number | string;
  partyName: string;
  outstandingDues?: number;
  currentAdvance?: number;
  onClose: () => void;
  onSaved: () => void;
}

export const AdvancePaymentModal: React.FC<AdvancePaymentModalProps> = ({
  mode,
  partyId,
  partyName,
  outstandingDues = 0,
  currentAdvance = 0,
  onClose,
  onSaved,
}) => {
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<'cash' | 'online'>('cash');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);

  const isCustomerWithDues = mode === 'customer' && outstandingDues > 0;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving || isCustomerWithDues) return;

    const amt = Number(amount);
    if (!amt || amt <= 0 || Number.isNaN(amt)) {
      toast.error('Please enter a valid advance amount greater than 0.');
      return;
    }

    setSaving(true);
    try {
      if (mode === 'customer') {
        await customerService.receiveAdvance(Number(partyId), method, amt, notes.trim() || undefined);
        toast.success(`Advance of Rs. ${amt.toLocaleString()} received from ${partyName}`);
      } else {
        await supplierService.giveAdvance(String(partyId), {
          amount: amt,
          method,
          notes: notes.trim() || undefined,
        });
        toast.success(`Advance of Rs. ${amt.toLocaleString()} given to ${partyName}`);
      }
      onSaved();
      onClose();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to save advance payment');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs z-50 flex items-center justify-center p-4">
      <div className="bg-white dark:bg-[#1a2e1f] rounded-2xl shadow-xl w-full max-w-md overflow-hidden border border-slate-200 dark:border-[#2d4a35]">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-[#2d4a35] flex justify-between items-center bg-slate-50 dark:bg-[#142119]">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-full bg-teal-100 dark:bg-teal-900/40 text-teal-700 dark:text-teal-400 flex items-center justify-center">
              <Wallet className="w-4 h-4" />
            </div>
            <div>
              <h3 className="font-bold text-slate-800 dark:text-[#e2f5e8] text-base">
                {mode === 'customer' ? 'Receive Customer Advance' : 'Give Supplier Advance'}
              </h3>
              <p className="text-xs text-slate-500 dark:text-[#8ba895]">{partyName}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-[#e2f5e8]"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          {currentAdvance > 0 && (
            <div className="rounded-xl bg-teal-50 dark:bg-teal-950/30 border border-teal-200 dark:border-teal-800/40 p-3 flex justify-between items-center text-xs">
              <span className="font-semibold text-teal-800 dark:text-teal-300">Current Advance Balance:</span>
              <span className="font-extrabold text-teal-700 dark:text-teal-400">
                Rs. {Math.round(currentAdvance).toLocaleString()}
              </span>
            </div>
          )}

          {isCustomerWithDues ? (
            <div className="rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800/40 p-4 text-sm text-rose-700 dark:text-rose-300">
              <p className="font-bold mb-1">Previous Dues Pending</p>
              <p className="text-xs">
                This customer still has Rs. {Math.round(outstandingDues).toLocaleString()} in unpaid dues. Please clear all previous dues first before adding an advance payment.
              </p>
            </div>
          ) : (
            <>
              <div>
                <label className="block text-xs font-bold text-slate-600 dark:text-[#a7c4ae] uppercase tracking-wider mb-1.5">
                  Advance Amount (Rs.)
                </label>
                <input
                  type="number"
                  step="1"
                  min="1"
                  placeholder="e.g. 5000"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  required
                  autoFocus
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-[#2d4a35] bg-white dark:bg-[#142119] text-slate-800 dark:text-[#e2f5e8] text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-teal-500"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-600 dark:text-[#a7c4ae] uppercase tracking-wider mb-1.5">
                  Payment Method
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {(['cash', 'online'] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setMethod(m)}
                      className={`py-2.5 rounded-xl text-sm font-bold border capitalize transition-colors ${
                        method === m
                          ? 'bg-teal-600 text-white border-teal-600'
                          : 'bg-slate-50 dark:bg-[#142119] text-slate-700 dark:text-[#a7c4ae] border-slate-200 dark:border-[#2d4a35]'
                      }`}
                    >
                      {m}
                    </button>
                  ))}
                </div>
                <p className="text-[11px] text-slate-400 dark:text-[#64916e] mt-1.5">
                  {method === 'cash'
                    ? mode === 'customer'
                      ? 'Cash will be added to the active shift drawer for cashier day-end closing.'
                      : 'Cash will be deducted from the active shift drawer.'
                    : 'Recorded as an online transfer.'}
                </p>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-600 dark:text-[#a7c4ae] uppercase tracking-wider mb-1.5">
                  Notes (optional)
                </label>
                <input
                  type="text"
                  placeholder={mode === 'customer' ? 'e.g. Monthly milk advance' : 'e.g. Milk supply advance'}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-[#2d4a35] bg-white dark:bg-[#142119] text-slate-800 dark:text-[#e2f5e8] text-sm focus:outline-none focus:ring-2 focus:ring-teal-500"
                />
              </div>
            </>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 bg-slate-200 dark:bg-[#1e3124] hover:bg-slate-300 text-slate-700 dark:text-[#e2f5e8] rounded-xl text-sm font-semibold transition-colors"
            >
              Close
            </button>
            {!isCustomerWithDues && (
              <button
                type="submit"
                disabled={saving}
                className="px-5 py-2 bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white rounded-xl text-sm font-semibold transition-colors"
              >
                {saving ? 'Saving…' : mode === 'customer' ? 'Receive Advance' : 'Give Advance'}
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
};
