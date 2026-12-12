export function formatCurrency(amount: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
  }).format(amount);
}

export function formatDate(date: string): string {
  // Parse YYYY-MM-DD as a local date (not UTC) to avoid timezone shifts
  const [year, month, day] = date.split('-').map(Number);
  const localDate = new Date(year, month - 1, day);
  return localDate.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

export function getTodayString(): string {
  const today = new Date();
  const year = today.getFullYear();
  const month = String(today.getMonth() + 1).padStart(2, '0');
  const day = String(today.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function addMonths(date: Date, months: number): Date {
  const result = new Date(date);
  result.setMonth(result.getMonth() + months);
  return result;
}

/**
 * The amount to store on an adjustment transaction that moves `current` to `target`.
 * Adjustments are signed: the server adds them to the balance as-is.
 */
export function balanceAdjustmentAmount(current: number, target: number): number {
  return Math.round((target - current) * 100) / 100;
}

/** How a transaction changes the balance: deposits add, expenses subtract, adjustments carry their own sign. */
export function signedAmount(
  type: 'deposit' | 'expense' | 'adjustment',
  amount: number
): number {
  return type === 'expense' ? -Number(amount) : Number(amount);
}

/** True when a projection row or transaction is generated from a recurring schedule. */
export function isScheduled(item: { recurringTransactionId?: number | null }): boolean {
  return item.recurringTransactionId != null;
}
