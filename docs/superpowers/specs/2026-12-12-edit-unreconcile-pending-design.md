# Edit, unreconcile, and pending transactions

## Why

Today a transaction is either a projection line or a reconciled history entry, and the only
way to undo a mistake in history is Delete.

- If something is reconciled before it actually posts to the bank, the user wants to move it
  back to the projection and keep tracking it rather than lose it.
- If something is reconciled correctly but with the wrong amount, the user wants to fix the
  amount in place. Today that takes a balance adjustment, or unreconcile → fix → reconcile.
- The user wants to enter future one-off items (not on any schedule) ahead of time as
  pending, and see them in the projection.
- Once one-offs and scheduled items mix in the projection and history, the user wants to
  see at a glance which is which.
- The Adjust dialog on the projection shows an "Also update future occurrences" checkbox
  above "Save estimate only", implying an unchecked box saves an amount for just this
  occurrence. It does not: Save estimate only always rewrites the schedule's amount
  (`app/accounts/[id]/page.tsx`, `handleUpdateAmountOnly`). This is a bug to fix.

## Goals

1. **Edit** a transaction from history: the amount on anything, and the description and
   date as well on one-offs. If the transaction is reconciled, the account's current
   balance follows the edit.
2. **Unreconcile** a transaction from history. It goes back to the projection as pending,
   keeping its amount (including any custom amount on a scheduled occurrence).
3. **Pending one-offs**: record a one-off for any date without reconciling it. It appears in
   the projection and can be reconciled with ✓ or Adjust like a scheduled item.
4. **Per-occurrence amounts** for scheduled items: Adjust → Save estimate only with the box
   unchecked sets this occurrence's amount only.
5. **Labels**: on the projection and in history, every item shows whether it comes from a
   schedule or is a one-off.

## Non-goals

- Changing the date of a scheduled occurrence. The date is what ties an entry to its
  schedule; moving it would make the projection show the original date as unpaid again.
- Changing the type (deposit / expense / adjustment) of an existing transaction.
- Changing the description of a scheduled occurrence (it comes from the schedule).
- Any change to the transactions table's schema. (Schedules gain one nullable column; see
  Deleting a schedule. The app syncs the schema at startup, so no migration script.)
- Fixing old downward balance adjustments saved with the wrong sign (user declined).

## Anti-goals

- A scheduled date must never show twice in the projection (once pending or reconciled,
  once generated at the estimate). Duplicates corrupt the running balance.
- Unreconciling must never silently drop a custom amount.
- Editing a reconciled amount must never leave `currentBalance` stale.

## Approaches considered

1. **Reuse the transactions table and its `reconciled` flag (chosen).** A pending item is a
   `Transaction` with `reconciled = false`. One-off vs scheduled is whether
   `recurringTransactionId` is set. Unreconcile flips the flag; ✓ flips it back. No schema
   change.
2. **A separate planned-transactions table.** Reconcile/unreconcile would move rows between
   tables. More code and more places to drift; nothing gained.
3. **One-offs as "once" schedules.** Puts one-offs on the Recurring tab and blurs exactly the
   schedule/one-off distinction the user asked to see.

The user picked 1. They also asked, and agreed, that unreconciling a scheduled occurrence
should flip the flag rather than delete the entry, so a custom amount survives.

## Design

### Model (no schema change)

| `recurringTransactionId` | `reconciled` | Meaning |
|---|---|---|
| null | true | Reconciled one-off (today's "Record a Transaction" and balance adjustments) |
| null | false | **New:** pending one-off |
| set | true | Reconciled scheduled occurrence (today's ✓ / Confirm) |
| set | false | **New:** pending scheduled occurrence: an override of the estimate for that date, or an unreconciled occurrence |

Invariant: at most one transaction per (`recurringTransactionId`, `date`). Server routes
that create a linked transaction must update the existing one for that pair instead of
inserting a second.

### Balances

- `currentBalance` counts reconciled transactions only (unchanged).
- `updateAccountBalance` must run whenever a change touches a reconciled transaction or
  flips the flag: reconciled amount edits, reconcile, unreconcile, and deleting a reconciled
  transaction. Today `PUT /transactions/:id` only recomputes when the flag flips, so an
  amount edit leaves the balance stale. Fix that.
- The projection's running balance counts everything: reconciled, pending, and generated.

### Projection (`server/routes/projections.ts`)

- Load **all** transactions for the account, not just reconciled ones.
- Emit every transaction as an entry with `isReconciled` taken from its flag, plus
  `transactionId` and `recurringTransactionId`.
- When generating occurrences for a schedule, skip any date covered by a linked transaction,
  pending or reconciled.
- A pending linked entry whose date is no longer on its schedule (e.g. the schedule was
  edited afterwards) is still emitted as a pending item. Do not drop or delete it.

### Server routes (`server/routes/transactions.ts`)

- `POST /transactions` already accepts `reconciled`. It must allow `false` for one-offs.
- `PUT /transactions/:id`:
  - For a scheduled occurrence, only `amount` and `reconciled` may change. Reject
    `description`, `date`, and `type` changes with 400.
  - For a one-off, `amount`, `description`, `date`, and `reconciled` may change. `type`
    stays as it was.
  - Recompute the balance whenever the transaction is reconciled before or after the change.
  - Keep `reconciledDate` in step: set it when reconciling, clear it when unreconciling.
- `POST /transactions/reconcile` (✓ / Confirm on a generated occurrence): if a pending linked
  transaction exists for (`recurringTransactionId`, `date`), reconcile it at the given amount
  rather than inserting a new row.
- **New**, for Save estimate only with the box unchecked: create or update a pending linked
  transaction for (`recurringTransactionId`, `date`) with the given amount. The builder picks
  the shape (a new endpoint, or a flag on an existing one).
- Save estimate only with the box checked: update the schedule's amount as today. If a
  pending override exists for this date, set its amount too, so the number the user just
  entered is what shows.

### UI (`app/accounts/[id]/page.tsx`, `lib/api.ts`)

**Labels.** Each projection row and history card shows a small tag: **Scheduled** when
`recurringTransactionId` is set, otherwise **One-off**. Balance adjustments are one-offs; the
existing type text already says "adjustment".

**Which tab shows what (user's rule).** The History tab shows reconciled transactions only.
The Projection tab shows unreconciled items only: generated occurrences, pending scheduled
occurrences, and pending one-offs. This applies to scheduled items and one-offs alike.
Everything about a pending item is therefore done from the Projection tab.

**Adding a one-off.** Both tabs have an add form with a **Reconciled** checkbox (that exact
label). On the History tab ("Record a Transaction", exists today) it defaults to checked; on
the Projection tab (new "Add a one-off" button, same fields) it defaults to unchecked. The
user can flip it either way. The submit toast says whether it was recorded or added to the
projection.

**Projection tab.** It already lists only `!isReconciled` entries and shows ✓ / Adjust on
scheduled ones.
- Pending one-offs and pending scheduled occurrences get ✓ and Adjust too.
- ✓ on an entry with a `transactionId` reconciles that transaction (PUT `reconciled: true`).
  ✓ on a generated entry uses `/reconcile` as today.
- Adjust on a **scheduled** entry (generated or pending) opens the existing dialog:
  - **Confirm**: reconcile at the entered amount; update the schedule if the box is checked
    (as today).
  - **Save estimate only**: box unchecked → this occurrence only (new route). Box checked →
    the schedule, as above.
- On a pending scheduled occurrence (one with its own amount), the dialog also offers
  **Reset to estimate**, which deletes that override so the date goes back to the schedule's
  estimate. (Designer's call: the projection is now the only place pending items appear,
  so it needs a way to remove an override.)
- Adjust on a **pending one-off** opens an edit dialog: description, date, and amount, with
  **Confirm** (save and reconcile), **Save** (stay pending), and **Delete** (with the
  existing confirm prompt). No "future occurrences" checkbox. (Designer's call: this is
  where pending one-offs are edited and deleted, since History no longer lists them.)
- Past-due styling applies to pending items exactly as it does to generated ones today.

**History tab.**
- Lists reconciled transactions only. It fetches all transactions today, so filter to
  `reconciled: true` (the API already supports the query parameter).
- Each card has **Edit**, **Unreconcile**, and **Delete**.
- **Edit** opens a dialog: amount always; description and date only for one-offs. For a
  scheduled item, show the schedule's name and date read-only with a line saying the date
  is set by the schedule.
- **Unreconcile** needs no confirmation (it is undoable with Reconcile). A toast says it
  moved back to the projection.

## Testing

Server tests (vitest + supertest, as in `server/routes/projections.test.ts`):

- Projection: a pending one-off appears unreconciled and counts in the running balance; a
  pending linked transaction replaces the generated occurrence for its date (no duplicate);
  an orphaned pending linked transaction still appears.
- `PUT`: a reconciled amount edit updates `currentBalance`; unreconcile and re-reconcile
  update it; date/description edits on a scheduled occurrence are rejected.
- `/reconcile` over an existing pending override reconciles that row (row count unchanged).
- The occurrence-override route creates and then updates a single row.

Client helpers that hold real logic (e.g. which actions/fields apply to a transaction) go in
`lib/` with tests, as `lib/utils.test.ts` does.

## Calls made after review (designer's calls, not the user's)

- **Override on a reconciled date:** the occurrence-only override route returns 409 if the
  (`recurringTransactionId`, `date`) pair is already reconciled. `/reconcile` on an
  already-reconciled pair updates that row in place rather than inserting.
- **Projection range:** pending items dated after the projection's end date are left out,
  like generated occurrences.
- **`reconciledDate`:** keeps today's convention (the transaction's date, not the day the
  user clicked).
- **PUT validation:** reject `description` / `date` / `type` only when the value differs
  from what's stored, so a client echoing the whole object still works. `recurringTransactionId`
  can no longer be changed through PUT.
- **Schedule edits after an override exists:** a schedule PUT copies `description` and
  `type` changes onto that schedule's **pending** linked rows (not reconciled ones, not
  amounts). Otherwise switching a schedule from expense to deposit would leave old
  overrides counting the wrong way.
- **"Also update future occurrences" and overrides on other dates:** overrides on other
  dates keep their own amounts (never silently drop a custom amount). Change the checkbox
  hint from "Use this amount for all future projected transactions" to say it updates the
  schedule's estimate, and that dates with their own amount keep it.

## Left to the builder

- Endpoint shape for the occurrence-only override.
- Exact tag styling, within the existing design tokens (`text-pos`, `text-neg`, `badge`-like
  classes in `app/globals.css` if present).
- Whether Edit and Unreconcile live as buttons on the card or in a small menu; match the
  existing Delete button's quiet style.

## Deleting a schedule

User's rule: deleting a schedule must never delete anything in the transactions table,
reconciled or custom-amount pending.

Today, a schedule with any linked transaction cannot be deleted at all: SQLite foreign keys
are on and the relation has no `onDelete`, so the delete fails with `FOREIGN KEY constraint
failed` (verified on a scratch database). Pending overrides would make this more common.

**Decision (user's):** delete for real when nothing references the schedule; otherwise hide it.

- `DELETE /recurring-transactions/:id` checks for linked transactions (pending or
  reconciled). None: delete the row as today. Any: soft-delete it instead. Either way the
  response is the same 204, and the UI behaves the same.
- Soft delete: add a nullable `deletedAt` column to `RecurringTransaction` (TypeORM
  `@DeleteDateColumn` and `softDelete()` are the natural fit). No transaction row is
  modified in either path.
- A hidden schedule:
  - is left out of `GET /recurring-transactions` (the Recurring tab) and generates no
    projection occurrences;
  - returns 404 to `GET`/`PUT`/`DELETE` by id, and to `/reconcile` and the override route;
  - still has its pending overrides shown in the projection, labeled Scheduled. ✓ and Adjust →
    Confirm reconcile them via `PUT /transactions/:id`; Reset to estimate deletes them (no
    estimate comes back, since the schedule is gone).
- Watch out: TypeORM leaves soft-deleted rows out of `relations` loads by default. Anywhere a
  transaction's schedule is loaded for display (e.g. `GET /transactions` loads
  `recurringTransaction`), the Scheduled label must come from `recurringTransactionId`
  being set, not from the related row being present, or use `withDeleted`.
- Pausing a schedule (`active: false`) is unchanged and separate from deleting.
