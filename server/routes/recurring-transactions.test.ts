import 'reflect-metadata';
import fs from 'fs';
import path from 'path';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AppDataSource, initializeDatabase } from '../data-source';
import { Account } from '../entities/Account';
import { RecurringTransaction } from '../entities/RecurringTransaction';
import { Transaction } from '../entities/Transaction';
import recurringRoutes from './recurring-transactions';
import transactionRoutes from './transactions';
import projectionRoutes from './projections';

const TODAY = new Date(2026, 0, 15); // 2026-01-15, local time

const app = express();
app.use(express.json());
app.use('/api/recurring-transactions', recurringRoutes);
app.use('/api/transactions', transactionRoutes);
app.use('/api/projections', projectionRoutes);

async function makeAccount() {
  const repo = AppDataSource.getRepository(Account);
  return repo.save(
    repo.create({
      name: 'Bills Account',
      startingBalance: 1000,
      currentBalance: 1000,
      startDate: '2026-01-01',
    })
  );
}

async function makeRecurring(accountId: number) {
  const repo = AppDataSource.getRepository(RecurringTransaction);
  return repo.save(
    repo.create({
      description: 'Rent',
      amount: 100,
      type: 'expense',
      frequency: 'monthly',
      startDate: '2026-01-01',
      endDate: null,
      active: true,
      accountId,
    })
  );
}

async function makeTransaction(
  accountId: number,
  recurringTransactionId: number | null,
  overrides: Partial<Transaction> = {}
) {
  const repo = AppDataSource.getRepository(Transaction);
  return repo.save(
    repo.create({
      accountId,
      description: 'Rent',
      amount: 100,
      type: 'expense',
      date: '2026-01-01',
      reconciled: true,
      reconciledDate: '2026-01-01',
      recurringTransactionId,
      ...overrides,
    })
  );
}

const allTransactions = () =>
  AppDataSource.getRepository(Transaction).find({ order: { id: 'ASC' } });

beforeAll(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(TODAY);
  await initializeDatabase();
});

afterAll(async () => {
  vi.useRealTimers();
  if (AppDataSource.isInitialized) await AppDataSource.destroy();
  const dir = process.env.DATA_DIR;
  if (dir && fs.existsSync(path.join(dir, 'bananabook.db'))) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

beforeEach(async () => {
  await AppDataSource.getRepository(Transaction).clear();
  await AppDataSource.getRepository(RecurringTransaction).clear();
  await AppDataSource.getRepository(Account).clear();
});

describe('DELETE /api/recurring-transactions/:id', () => {
  it('deletes a schedule with no transactions for real', async () => {
    const account = await makeAccount();
    const schedule = await makeRecurring(account.id);

    const res = await request(app).delete(`/api/recurring-transactions/${schedule.id}`);
    expect(res.status).toBe(204);

    const rows = await AppDataSource.getRepository(RecurringTransaction).find({
      withDeleted: true,
    });
    expect(rows.find((r) => r.id === schedule.id)).toBeUndefined();
  });

  it('hides a schedule that transactions reference and leaves them untouched', async () => {
    const account = await makeAccount();
    const schedule = await makeRecurring(account.id);
    await makeTransaction(account.id, schedule.id);
    await makeTransaction(account.id, schedule.id, {
      date: '2026-02-01',
      reconciled: false,
      reconciledDate: null,
    });
    const before = JSON.parse(JSON.stringify(await allTransactions()));

    const res = await request(app).delete(`/api/recurring-transactions/${schedule.id}`);
    expect(res.status).toBe(204);

    const list = await request(app).get(
      `/api/recurring-transactions?accountId=${account.id}`
    );
    expect(list.status).toBe(200);
    expect(list.body).toEqual([]);
    expect((await request(app).get(`/api/recurring-transactions/${schedule.id}`)).status).toBe(404);
    expect(
      (await request(app).put(`/api/recurring-transactions/${schedule.id}`).send({ amount: 1 }))
        .status
    ).toBe(404);
    expect((await request(app).delete(`/api/recurring-transactions/${schedule.id}`)).status).toBe(404);

    const hidden = await AppDataSource.getRepository(RecurringTransaction).findOne({
      where: { id: schedule.id },
      withDeleted: true,
    });
    expect(hidden?.deletedAt).toBeTruthy();

    const after = JSON.parse(JSON.stringify(await allTransactions()));
    expect(after).toEqual(before);
  });

  it('keeps showing pending rows of a hidden schedule in the projection, with no new estimates', async () => {
    const account = await makeAccount();
    const schedule = await makeRecurring(account.id);
    await makeTransaction(account.id, schedule.id);
    const pending = await makeTransaction(account.id, schedule.id, {
      date: '2026-02-01',
      reconciled: false,
      reconciledDate: null,
    });

    await request(app).delete(`/api/recurring-transactions/${schedule.id}`).expect(204);

    const res = await request(app).get(`/api/projections/${account.id}?months=6`);
    expect(res.status).toBe(200);
    const entries = res.body.projection as Array<{
      transactionId?: number;
      recurringTransactionId?: number;
    }>;
    expect(entries.some((e) => e.transactionId === pending.id)).toBe(true);
    const generated = entries.filter(
      (e) => e.transactionId === undefined && e.recurringTransactionId === schedule.id
    );
    expect(generated).toEqual([]);
  });

  it('404s override and reconcile for a hidden schedule', async () => {
    const account = await makeAccount();
    const schedule = await makeRecurring(account.id);
    await makeTransaction(account.id, schedule.id);
    await request(app).delete(`/api/recurring-transactions/${schedule.id}`).expect(204);

    const override = await request(app)
      .post('/api/transactions/override')
      .send({ recurringTransactionId: schedule.id, date: '2026-03-01', amount: 120 });
    expect(override.status).toBe(404);

    const reconcile = await request(app)
      .post('/api/transactions/reconcile')
      .send({ recurringTransactionId: schedule.id, date: '2026-03-01' });
    expect(reconcile.status).toBe(404);
  });
});

describe('PUT /api/recurring-transactions/:id', () => {
  it('copies description and type edits to pending rows only', async () => {
    const account = await makeAccount();
    const schedule = await makeRecurring(account.id);
    const reconciled = await makeTransaction(account.id, schedule.id);
    const pending = await makeTransaction(account.id, schedule.id, {
      date: '2026-02-01',
      amount: 77,
      reconciled: false,
      reconciledDate: null,
    });

    const res = await request(app)
      .put(`/api/recurring-transactions/${schedule.id}`)
      .send({ description: 'Power', type: 'deposit' });
    expect(res.status).toBe(200);

    const repo = AppDataSource.getRepository(Transaction);
    const p = await repo.findOneByOrFail({ id: pending.id });
    expect(p.description).toBe('Power');
    expect(p.type).toBe('deposit');
    expect(Number(p.amount)).toBe(77);
    const r = await repo.findOneByOrFail({ id: reconciled.id });
    expect(r.description).toBe('Rent');
    expect(r.type).toBe('expense');
    expect(Number(r.amount)).toBe(100);
  });
});
