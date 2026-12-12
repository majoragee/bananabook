import { describe, expect, it } from 'vitest';

import { balanceAdjustmentAmount, isScheduled, signedAmount } from './utils';

describe('balanceAdjustmentAmount', () => {
  it('is positive when the new balance is higher', () => {
    expect(balanceAdjustmentAmount(100, 150)).toBe(50);
  });

  it('is negative when the new balance is lower', () => {
    expect(balanceAdjustmentAmount(100, 60)).toBe(-40);
  });

  it('rounds to cents so float noise does not leak into the stored amount', () => {
    expect(balanceAdjustmentAmount(0.3, 0.1)).toBe(-0.2);
  });
});

describe('signedAmount', () => {
  it('adds deposits', () => {
    expect(signedAmount('deposit', 25)).toBe(25);
  });

  it('subtracts expenses', () => {
    expect(signedAmount('expense', 25)).toBe(-25);
  });

  it('keeps the sign an adjustment was stored with', () => {
    expect(signedAmount('adjustment', 25)).toBe(25);
    expect(signedAmount('adjustment', -25)).toBe(-25);
  });
});

describe('isScheduled', () => {
  it('is true when the item references a recurring transaction', () => {
    expect(isScheduled({ recurringTransactionId: 3 })).toBe(true);
  });

  it('is false when the recurring reference is null', () => {
    expect(isScheduled({ recurringTransactionId: null })).toBe(false);
  });

  it('is false when there is no recurring reference', () => {
    expect(isScheduled({})).toBe(false);
  });
});
