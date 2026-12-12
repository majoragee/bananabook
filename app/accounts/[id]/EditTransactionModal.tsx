'use client';

import { useEffect, useState } from 'react';
import { formatDate } from '@/lib/utils';

export type EditValues = { description: string; date: string; amount: number };

type Action = { label: string; onSubmit: (v: EditValues) => void | Promise<void> };

export default function EditTransactionModal({
  title,
  initial,
  scheduled,
  primary,
  secondary,
  onDelete,
  onClose,
}: {
  title: string;
  initial: EditValues;
  scheduled: boolean;
  primary: Action;
  secondary?: Action;
  onDelete?: () => void;
  onClose: () => void;
}) {
  const [description, setDescription] = useState(initial.description);
  const [date, setDate] = useState(initial.date);
  const [amount, setAmount] = useState(String(initial.amount));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  async function submit(action: Action) {
    if (busy) return;
    const parsed = parseFloat(amount);
    if (Number.isNaN(parsed)) {
      setError('Enter a valid amount.');
      return;
    }
    if (!scheduled && description.trim() === '') {
      setError('Enter a description.');
      return;
    }
    if (!scheduled && date === '') {
      setError('Please enter a date.');
      return;
    }
    setError(null);
    setBusy(true);
    try {
      await action.onSubmit({ description, date, amount: parsed });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="scrim flex items-center justify-center z-50 p-4" onClick={onClose}>
      <div
        className="card raised max-w-md w-full p-6"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className="text-xl font-bold text-ink mb-4">{title}</h3>

        <div className="space-y-4">
          {scheduled ? (
            <div className="p-4 bg-surface-2 rounded-md">
              <div className="text-sm text-ink-soft font-medium mb-1">{initial.description}</div>
              <div className="text-xs text-ink-mute">{formatDate(initial.date)}</div>
              <p className="text-xs text-ink-mute mt-2">The date is set by the schedule.</p>
            </div>
          ) : (
            <>
              <div>
                <label className="label">Description</label>
                <input
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  required
                  className="field"
                />
              </div>
              <div>
                <label className="label">Date</label>
                <input
                  type="date"
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  required
                  className="field"
                />
              </div>
            </>
          )}

          <div>
            <label className="label">Amount</label>
            <input
              type="number"
              step="0.01"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') submit(primary);
              }}
              className="num field text-lg font-semibold"
              autoFocus
            />
            {error && (
              <p className="text-neg text-xs mt-1" role="alert">
                {error}
              </p>
            )}
          </div>

          <button onClick={() => submit(primary)} disabled={busy} className="btn btn-primary w-full">
            {primary.label}
          </button>
          {secondary && (
            <button onClick={() => submit(secondary)} disabled={busy} className="btn btn-ghost w-full">
              {secondary.label}
            </button>
          )}
          {onDelete && (
            <button onClick={onDelete} className="btn-danger-quiet w-full">
              Delete
            </button>
          )}
          <button onClick={onClose} className="btn btn-ghost w-full">
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
