'use client';

import { useState } from 'react';
import { getTodayString } from '@/lib/utils';

export type OneOffValues = {
  description: string;
  amount: number;
  type: 'deposit' | 'expense' | 'adjustment';
  date: string;
  reconciled: boolean;
};

export default function OneOffForm({
  defaultReconciled,
  onSubmit,
}: {
  defaultReconciled: boolean;
  onSubmit: (values: OneOffValues) => Promise<void>;
}) {
  const emptyForm = () => ({
    description: '',
    amount: '',
    type: 'expense' as OneOffValues['type'],
    date: getTodayString(),
    reconciled: defaultReconciled,
  });
  const [form, setForm] = useState(emptyForm);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    try {
      await onSubmit({
        description: form.description,
        amount: parseFloat(form.amount),
        type: form.type,
        date: form.date,
        reconciled: form.reconciled,
      });
      setForm(emptyForm());
    } catch {
      // The caller reports the failure; keep the entered values so nothing is lost.
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div>
        <label className="label">Description</label>
        <input
          type="text"
          required
          value={form.description}
          onChange={(e) => setForm({ ...form, description: e.target.value })}
          className="field"
          placeholder="e.g., Emergency Car Repair"
        />
      </div>
      <div className="grid grid-cols-2 gap-4">
        <div>
          <label className="label">Amount</label>
          <input
            type="number"
            step="0.01"
            required
            value={form.amount}
            onChange={(e) => setForm({ ...form, amount: e.target.value })}
            className="num field"
            placeholder="0.00"
          />
        </div>
        <div>
          <label className="label">Type</label>
          <select
            value={form.type}
            onChange={(e) => setForm({ ...form, type: e.target.value as OneOffValues['type'] })}
            className="field"
          >
            <option value="expense">Expense</option>
            <option value="deposit">Deposit</option>
            <option value="adjustment">Balance Adjustment</option>
          </select>
        </div>
      </div>
      <div>
        <label className="label">Date</label>
        <input
          type="date"
          required
          value={form.date}
          onChange={(e) => setForm({ ...form, date: e.target.value })}
          className="field"
        />
      </div>
      <label className="flex items-center space-x-3 cursor-pointer">
        <input
          type="checkbox"
          checked={form.reconciled}
          onChange={(e) => setForm({ ...form, reconciled: e.target.checked })}
          className="h-5 w-5 accent-accent border-line-strong rounded cursor-pointer"
        />
        <span className="text-sm font-semibold text-ink">Reconciled</span>
      </label>
      <button type="submit" className="btn btn-primary w-full">
        Add Transaction
      </button>
    </form>
  );
}
