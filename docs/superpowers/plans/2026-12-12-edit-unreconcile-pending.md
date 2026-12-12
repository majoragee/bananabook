# Edit, Unreconcile, and Pending Transactions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the user edit and unreconcile history items, keep pending one-offs and per-date scheduled amounts in the projection, label items Scheduled / One-off, and make schedule deletes never touch transactions.

**Architecture:** A pending item is a `Transaction` with `reconciled = false`; Scheduled vs One-off is whether `recurringTransactionId` is set. The projection emits every transaction and only generates estimates for schedule dates no transaction covers. Schedules gain a soft-delete column used only when transactions reference them.

**Tech Stack:** Express 5 + TypeORM (better-sqlite3, `synchronize: true`), Next.js App Router client, vitest + supertest for server tests.

**Spec:** `docs/superpowers/specs/2026-12-12-edit-unreconcile-pending-design.md`

## Global Constraints

- No schema change to the transactions table. The only schema change is a nullable `deletedAt` on `RecurringTransaction`.
- Invariant: at most one transaction per (`recurringTransactionId`, `date`).
- `currentBalance` counts reconciled transactions only; recompute it whenever a change touches a reconciled row or flips the flag.
- History tab shows reconciled transactions only. Projection tab shows unreconciled items only.
- The add-form checkbox label is exactly **Reconciled**. Default checked on History, unchecked on Projection.
- Tag text is exactly **Scheduled** or **One-off**.
- Deleting a schedule never deletes or modifies a transaction row.
- Adjustment amounts are signed (see `signedAmount` / `balanceAdjustmentAmount` in `lib/utils.ts`).
- Commits: no Claude attribution lines.

## Review Focus

1. **Unreconciling a scheduled item, then reconciling the regenerated row with ✓**: must flip the same row, never insert a second (pinned in Task 2: `/reconcile updates an existing pending row`).
2. **Editing the amount of a reconciled balance adjustment to a negative number**: balance must move down (pinned in Task 2: `reconciled amount edit recomputes the balance`, adjustment case).
3. **A pending one-off dated beyond the selected projection range**: left out, and comes back when the range widens (pinned in Task 1).
4. **Deleting a schedule after unreconciling one of its occurrences**: the pending row survives and still shows in the projection (pinned in Task 3).
5. **A client sending the whole transaction back on PUT (unchanged description/date)** for a scheduled row: must succeed (pinned in Task 2).

---

## File Structure

| File | Responsibility |
|---|---|
| `server/routes/projections.ts` (modify) | Emit all transactions; skip schedule dates any linked row covers; drop pending rows past the horizon |
| `server/routes/transactions.ts` (modify) | PUT edit rules + balance recompute; POST rejects links; `/reconcile` upsert; new `/override` |
| `server/routes/recurring-transactions.ts` (modify) | Delete-or-hide; copy description/type to pending rows on PUT |
| `server/entities/RecurringTransaction.ts` (modify) | `@DeleteDateColumn() deletedAt` |
| `server/routes/transactions.test.ts` (create) | Route tests for transactions |
| `server/routes/recurring-transactions.test.ts` (create) | Route tests for schedules |
| `server/routes/projections.test.ts` (modify) | Pending-entry tests; replace "ignores unreconciled transactions" |
| `lib/api.ts` (modify) | `overrideOccurrence()` |
| `lib/utils.ts`, `lib/utils.test.ts` (modify) | `isScheduled()` |
| `app/accounts/[id]/OriginTag.tsx` (create) | Scheduled / One-off badge |
| `app/accounts/[id]/OneOffForm.tsx` (create) | Add-a-one-off form with Reconciled checkbox; used on both tabs |
| `app/accounts/[id]/EditTransactionModal.tsx` (create) | Edit dialog: History Edit and pending one-off Adjust |
| `app/accounts/[id]/page.tsx` (modify) | Wire the above into History and Projection tabs; fix Adjust dialog |

---

### Task 1: Projection includes pending transactions

**Files:**
- Modify: `server/routes/projections.ts` (`calculateProjection`, `generateRecurringEntries`)
- Test: `server/routes/projections.test.ts`

**Interfaces:**
- Produces: projection entries for every transaction with `isReconciled` = its flag, `transactionId`, and `recurringTransactionId` (when linked). Unchanged response shape.

- [ ] **Step 1: Write the failing tests**

In the `the reconcile loop` describe, delete `ignores unreconciled transactions` and add (use a local `saveTxn(overrides)` helper that `repo.save(repo.create({...defaults, ...overrides}))`s, defaults: `description: 'Pending'`, `amount: 50`, `type: 'expense'`, `date: '2026-01-05'`, `reconciled: false`, `reconciledDate: null`, `recurringTransactionId: null`):

```ts
it('includes a pending one-off and counts it in the running balance', async () => {
  const account = await makeAccount(1000);
  await saveTxn({ accountId: account.id });
  const entries = await project(account.id, 2);
  expect(entries).toHaveLength(1);
  expect(entries[0].isReconciled).toBe(false);
  expect(entries[0].balance).toBeCloseTo(950, 2);
});

it('uses a pending linked row instead of the estimate for its date', async () => {
  const account = await makeAccount(1000);
  const r = await makeRecurring(account.id, { description: 'Electric', amount: 180, startDate: '2026-01-05' });
  await saveTxn({ accountId: account.id, description: 'Electric', amount: 140, recurringTransactionId: r.id });
  const jan5 = (await project(account.id, 2)).filter((e) => e.date === '2026-01-05');
  expect(jan5).toHaveLength(1);
  expect(jan5[0].isReconciled).toBe(false);
  expect(jan5[0].amount).toBeCloseTo(140, 2);
});

it('keeps a pending linked row whose date is no longer on the schedule', async () => {
  const account = await makeAccount(1000);
  const r = await makeRecurring(account.id, { description: 'Electric', startDate: '2026-01-05' });
  await saveTxn({ accountId: account.id, description: 'Electric', date: '2026-01-07', recurringTransactionId: r.id });
  expect(datesFor(await project(account.id, 1), 'Electric')).toContain('2026-01-07');
});

it('leaves out pending rows past the horizon until the range covers them', async () => {
  const account = await makeAccount(1000);
  await saveTxn({ accountId: account.id, date: '2026-06-01' });
  expect(await project(account.id, 1)).toEqual([]);
  expect(datesFor(await project(account.id, 12), 'Pending')).toEqual(['2026-06-01']);
});
```

Also extend the `project()` return type with `transactionId?: number; recurringTransactionId?: number`.

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run server/routes/projections.test.ts`
Expected: the four new tests FAIL (pending rows absent / estimate duplicated).

- [ ] **Step 3: Implement**

In `calculateProjection`: load all transactions for the account (drop `reconciled: true` from the `where`). Emit reconciled rows as today; emit pending rows only if `parseDate(t.date) <= endDate`. Set `isReconciled: t.reconciled`. Pass all transactions to `generateRecurringEntries`, which skips any date covered by a linked transaction regardless of flag (rename its `reconciledTransactions` param / `reconciledDates` set to `linkedTransactions` / `coveredDates`).

- [ ] **Step 4: Run all server tests**

Run: `npm test`
Expected: all PASS.

- [ ] **Step 5: Commit**

```bash
git add server/routes/projections.ts server/routes/projections.test.ts
git commit -m "Show pending transactions in the projection"
```

---

### Task 2: Transaction routes — edit, unreconcile, reconcile upsert, override

**Files:**
- Modify: `server/routes/transactions.ts`
- Create: `server/routes/transactions.test.ts`

**Interfaces:**
- Produces:
  - `PUT /api/transactions/:id` body `{ amount?, description?, date?, type?, reconciled?, recurringTransactionId? }` → 200 transaction | 400 `{ error }` | 404.
  - `POST /api/transactions` → 400 if `recurringTransactionId` is non-null.
  - `POST /api/transactions/reconcile` body unchanged `{ recurringTransactionId, date, amount?, updateRecurringAmount? }` → 201 when inserting, 200 when it updated an existing row for the pair.
  - **New** `POST /api/transactions/override` body `{ recurringTransactionId: number, date: string, amount: number }` → 201 created | 200 updated | 404 schedule missing or hidden | 409 `{ error }` if the pair is already reconciled. Creates a pending row with the schedule's `description` and `type`.

- [ ] **Step 1: Write the failing tests**

Create `server/routes/transactions.test.ts` with the same DB lifecycle as `projections.test.ts` (`initializeDatabase` in `beforeAll`, clear Transaction → RecurringTransaction → Account in `beforeEach`, remove `DATA_DIR` in `afterAll`; no fake timers needed). Mount `transactionRoutes` at `/api/transactions`. Helpers: `makeAccount(startingBalance)`, `makeRecurring(accountId, overrides)`, `balanceOf(accountId)` (reads `currentBalance` from the repo as a number), `rowsFor(accountId)`.

Tests (names and assertions are the contract):

```ts
describe('PUT /api/transactions/:id', () => {
  it('reconciled amount edit recomputes the balance', ...)
  // one-off reconciled expense 50 on account 1000 → PUT amount 80 → balance 920
  // reconciled adjustment +30 → PUT amount -30 → balance 970 (account 1000, only row)
  it('unreconcile and re-reconcile move the balance and reconciledDate', ...)
  // reconciled expense 50 → PUT {reconciled:false} → balance 1000, reconciledDate null
  // → PUT {reconciled:true} → balance 950, reconciledDate === row.date
  it('edits description and date on a one-off', ...)  // 200, values saved
  it('rejects changing type on a one-off', ...)        // 400, row unchanged
  it('rejects changing description, date, or type on a scheduled row', ...) // each 400
  it('accepts unchanged description and date on a scheduled row', ...)      // PUT with same values + new amount → 200
  it('rejects changing recurringTransactionId', ...)   // 400
});

describe('POST /api/transactions', () => {
  it('creates a pending one-off without touching the balance', ...) // reconciled:false → 201, balance unchanged
  it('rejects a schedule link', ...)                                 // recurringTransactionId set → 400
});

describe('POST /api/transactions/reconcile', () => {
  it('updates an existing pending row instead of inserting', ...)
  // pending linked row 140 on 2026-01-05 → reconcile {amount:150} → 200, one row, reconciled, amount 150, balance 850
  it('updates an already-reconciled row in place', ...)              // second reconcile of same pair → still one row
});

describe('POST /api/transactions/override', () => {
  it('creates then updates a single pending row', ...)
  // first call 201 amount 140, second 200 amount 145; one row; reconciled false; description/type from schedule
  it('409s when the date is already reconciled', ...)
  it('404s for a missing schedule', ...)
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run server/routes/transactions.test.ts`
Expected: FAIL (no 400s, no upsert, `/override` 404).

- [ ] **Step 3: Implement**

- `PUT`: reject `recurringTransactionId` that differs from stored. Scheduled row (`recurringTransactionId != null`): 400 if `description`, `date`, or `type` is present and differs. One-off: 400 if `type` differs. Apply `amount`, `description`, `date`, `reconciled`; then `reconciledDate = reconciled ? date : null` using the row's final date. Recompute the balance if the row was reconciled before **or** after.
- `POST /`: 400 `'Use /reconcile or /override for scheduled items'` when `recurringTransactionId` is non-null.
- `/reconcile`: find the row for (`recurringTransactionId`, `date`); if found, set amount (when given), `reconciled = true`, `reconciledDate = date`, save, 200; else insert as today, 201. `updateRecurringAmount` behaviour unchanged.
- `/override`: place it next to `/reconcile`. Look up the schedule with a plain `findOne` (once Task 3 adds the soft-delete column, TypeORM excludes hidden schedules automatically, giving the 404). Existing reconciled row → 409 `'That date is already reconciled'`. Existing pending row → update amount, 200. Else create pending row, 201. No balance recompute.

- [ ] **Step 4: Run all server tests**

Run: `npm test`
Expected: all PASS.

- [ ] **Step 5: Commit**

```bash
git add server/routes/transactions.ts server/routes/transactions.test.ts
git commit -m "Edit, unreconcile, and per-date overrides for transactions"
```

---

### Task 3: Schedules — delete or hide, copy edits to pending rows

**Files:**
- Modify: `server/entities/RecurringTransaction.ts`, `server/routes/recurring-transactions.ts`
- Create: `server/routes/recurring-transactions.test.ts`

**Interfaces:**
- Consumes: Task 2's `/override` and `/reconcile` (their schedule lookups must now 404 for hidden schedules — verify, don't re-implement).
- Produces: `RecurringTransaction.deletedAt: Date | null` (`@DeleteDateColumn({ nullable: true })`). `DELETE /api/recurring-transactions/:id` → 204 either way; hidden schedules are absent from `GET /`, 404 on `GET/PUT/DELETE /:id`.

- [ ] **Step 1: Write the failing tests**

Same lifecycle as Task 2. Mount recurring, transaction, and projection routers.

```ts
it('deletes a schedule with no transactions for real', ...)
// DELETE → 204; repo.find({ withDeleted: true }) has no row for it
it('hides a schedule that transactions reference and leaves them untouched', ...)
// reconciled linked row + pending linked row → DELETE → 204
// GET /api/recurring-transactions?accountId= excludes it; GET /:id → 404
// both transaction rows still exist with identical fields (compare before/after, ignoring nothing)
it('keeps showing pending rows of a hidden schedule in the projection, with no new estimates', ...)
// after hide: projection has the pending row; no generated entries for that schedule
it('404s override and reconcile for a hidden schedule', ...)
it('copies description and type edits to pending rows only', ...)
// PUT schedule {description:'Power', type:'deposit'} → pending row updated; reconciled row unchanged; amounts unchanged
```

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run server/routes/recurring-transactions.test.ts`
Expected: FAIL (delete fails with FOREIGN KEY constraint / 500; no propagation).

- [ ] **Step 3: Implement**

Add the column. `DELETE`: 404 if not found; count `Transaction` rows with this `recurringTransactionId`; zero → `delete`, else `softDelete`; 204. `PUT`: after saving, if `description` or `type` changed, `update` Transactions where `{ recurringTransactionId: id, reconciled: false }` with the new values.

- [ ] **Step 4: Run all server tests**

Run: `npm test`
Expected: all PASS.

- [ ] **Step 5: Commit**

```bash
git add server/entities/RecurringTransaction.ts server/routes/recurring-transactions.ts server/routes/recurring-transactions.test.ts
git commit -m "Hide schedules that transactions reference instead of failing to delete"
```

---

### Task 4: Client helpers

**Files:**
- Modify: `lib/api.ts`, `lib/utils.ts`, `lib/utils.test.ts`

**Interfaces:**
- Produces:
  - `overrideOccurrence(data: { recurringTransactionId: number; date: string; amount: number }): Promise<Transaction>` in `lib/api.ts` (POST `/transactions/override`, throws on `!ok`).
  - `isScheduled(item: { recurringTransactionId?: number | null }): boolean` in `lib/utils.ts`.

- [ ] **Step 1: Write the failing test** — in `lib/utils.test.ts`: `isScheduled({ recurringTransactionId: 3 })` is `true`; `{ recurringTransactionId: null }` and `{}` are `false`.
- [ ] **Step 2: Run** `npx vitest run lib` — Expected: FAIL (not exported).
- [ ] **Step 3: Implement both functions.**
- [ ] **Step 4: Run** `npm test && npx tsc --noEmit -p tsconfig.json` — Expected: PASS, no type errors.
- [ ] **Step 5: Commit** `git add lib && git commit -m "Add override API call and isScheduled helper"`

---

### Task 5: Shared UI pieces

**Files:**
- Create: `app/accounts/[id]/OriginTag.tsx`, `app/accounts/[id]/OneOffForm.tsx`, `app/accounts/[id]/EditTransactionModal.tsx`

**Interfaces:**
- Consumes: `isScheduled` (Task 4).
- Produces:

```ts
// OriginTag.tsx
export default function OriginTag(props: { recurringTransactionId?: number | null }): JSX.Element
// renders <span className="badge badge-mute">Scheduled</span> or "One-off"

// OneOffForm.tsx
export type OneOffValues = {
  description: string; amount: number; type: 'deposit' | 'expense' | 'adjustment';
  date: string; reconciled: boolean;
};
export default function OneOffForm(props: {
  defaultReconciled: boolean;
  onSubmit: (values: OneOffValues) => Promise<void>; // resets the form after it resolves
}): JSX.Element

// EditTransactionModal.tsx
export type EditValues = { description: string; date: string; amount: number };
export default function EditTransactionModal(props: {
  title: string;
  initial: EditValues;
  scheduled: boolean;            // true → description and date read-only
  primary: { label: string; onSubmit: (v: EditValues) => void };
  secondary?: { label: string; onSubmit: (v: EditValues) => void };
  onDelete?: () => void;
  onClose: () => void;
}): JSX.Element
```

- [ ] **Step 1: Build `OneOffForm`** by moving the existing Record a Transaction form markup out of `page.tsx` (fields, classes, placeholder unchanged) and adding a checkbox labeled exactly `Reconciled`, initial value `defaultReconciled`, styled like the Adjust dialog's checkbox. Submit button label: `Add Transaction` (unchanged).
- [ ] **Step 2: Build `EditTransactionModal`** in the same visual pattern as the existing Adjust dialog (`card raised max-w-md`, scrim click and Escape close it, `role="dialog"`, `aria-modal`). When `scheduled`, show description and date as text plus the line `The date is set by the schedule.` Amount input uses `type="number" step="0.01"` and rejects NaN with an inline message. `onDelete` renders a `btn-danger-quiet` Delete button.
- [ ] **Step 3: Build `OriginTag`.**
- [ ] **Step 4: Verify** `npx tsc --noEmit -p tsconfig.json && npx eslint "app/accounts/[id]"` — Expected: no errors (the existing `react-hooks/exhaustive-deps` warning in `page.tsx` is pre-existing).
- [ ] **Step 5: Commit** `git add "app/accounts/[id]" && git commit -m "Add origin tag, one-off form, and edit dialog components"`

---

### Task 6: History tab

**Files:**
- Modify: `app/accounts/[id]/page.tsx` (`loadData`, `handleCreateTransaction`, transactions tab, delete-confirm copy)

**Interfaces:**
- Consumes: `OneOffForm`, `EditTransactionModal`, `OriginTag` (Task 5); `updateTransaction`, `createTransaction`.

- [ ] **Step 1: Wire it**
  - `loadData` fetches `getTransactions(accountId, true)`.
  - Replace the inline form with `<OneOffForm defaultReconciled />`. `handleCreateTransaction(values)` passes `values.reconciled` through; toast `Transaction recorded.` when reconciled, `Added to the projection.` otherwise. Shared by Task 7.
  - Each card: `<OriginTag>` beside the title; buttons **Edit**, **Unreconcile**, **Delete** in the existing quiet style.
  - Edit → `EditTransactionModal` with `title="Edit transaction"`, `scheduled={isScheduled(txn)}`, `primary={{ label: 'Save', ... }}` → `updateTransaction(id, { amount })` plus `description`, `date` for one-offs. Toast `Transaction updated.`
  - Unreconcile → `updateTransaction(id, { reconciled: false })`, toast `Moved back to the projection.` No confirm.
  - Delete-confirm copy for `kind === 'recurring'`: append ` Transactions already recorded from it are kept.`
- [ ] **Step 2: Verify types and lint** — same command as Task 5.
- [ ] **Step 3: Verify in the app** — run the app against a scratch `DATA_DIR` (the `run` skill covers launching). Record a reconciled one-off; Edit its amount and see the header balance change; Unreconcile it and see it leave History and appear in Projection tagged One-off.
- [ ] **Step 4: Commit** `git commit -am "History tab: edit, unreconcile, origin tags, reconciled-only list"`

---

### Task 7: Projection tab

**Files:**
- Modify: `app/accounts/[id]/page.tsx` (projection table, reconcile modal and its handlers)

**Interfaces:**
- Consumes: Tasks 4–6. Rule used throughout: **an entry with `transactionId` is operated on via `PUT /transactions/:id`; an entry without one is a generated estimate and uses `/reconcile` or `/override`.** This also covers rows of hidden schedules.

- [ ] **Step 1: Wire it**
  - Header row gets an **Add a one-off** button toggling `<OneOffForm defaultReconciled={false} />` (same submit handler as Task 6).
  - Description cell shows `<OriginTag>`. ✓ and Adjust render for every row (drop the `entry.recurringTransactionId &&` guard); row clicks open the same dialog Adjust does.
  - ✓: `transactionId` → `updateTransaction(id, { reconciled: true })`; else `reconcileTransaction` as today.
  - Adjust on a one-off (`!isScheduled(entry)`) → `EditTransactionModal` with `title="Adjust one-off"`, `primary` **Confirm** (PUT `{ amount, description, date, reconciled: true }`), `secondary` **Save** (same without `reconciled`), `onDelete` → existing delete confirm.
  - Adjust on a scheduled entry → existing dialog, with:
    - **Confirm**: `transactionId` → PUT `{ amount, reconciled: true }` (and `updateRecurringTransaction` when the box is checked); else `reconcileTransaction` as today.
    - **Save estimate only**: box unchecked → `transactionId` ? PUT `{ amount }` : `overrideOccurrence({ recurringTransactionId, date, amount })`; toast `Saved for this date.` Box checked → `updateRecurringTransaction(id, { amount })`, plus PUT `{ amount }` when `transactionId`; toast `Estimate updated.`
    - Checkbox hint text becomes exactly: `Updates the schedule's estimate. Dates with their own amount keep it.`
    - Hide the checkbox when the schedule is hidden (`!recurring.some(r => r.id === entry.recurringTransactionId)`).
    - **Reset to estimate** button (only when `transactionId`): `deleteTransaction(transactionId)`, toast `Reset to the estimate.`, no confirm.
    - Override 409 → toast `That date is already reconciled — edit it from History.`
- [ ] **Step 2: Verify types and lint** — same command as Task 5.
- [ ] **Step 3: Verify in the app** (scratch `DATA_DIR`), each of: Add a one-off dated next month → appears pending, ✓ moves it to History. Adjust a scheduled date → Save estimate only unchecked → only that date changes; checked → all estimates change, the overridden date keeps its own. Reset to estimate restores it. Unreconcile a scheduled item from History → it returns at its custom amount; ✓ → History shows one row, not two. Delete that schedule → its pending date stays in the projection, History rows unchanged.
- [ ] **Step 4: Run** `npm test` — Expected: all PASS.
- [ ] **Step 5: Commit** `git commit -am "Projection tab: pending one-offs, per-date amounts, reset to estimate"`
