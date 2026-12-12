import 'reflect-metadata';
import fs from 'fs';
import path from 'path';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { AppDataSource, initializeDatabase } from '../data-source';
import { Account } from '../entities/Account';
import { RecurringTransaction } from '../entities/RecurringTransaction';
import { Transaction } from '../entities/Transaction';
import transactionRoutes from './transactions';

const app = express();
app.use(express.json());
app.use('/api/transactions', transactionRoutes);

async function makeAccount(startingBalance = 1000) {
  const repo = AppDataSource.getRepository(Account);
  return repo.save(
    repo.create({
      name: 'Bills Account',
      startingBalance,
      currentBalance: startingBalance,
      startDate: '2026-01-01',
    })
  );
}

async function makeRecurring(
  accountId: number,
  overrides: Partial<RecurringTransaction> = {}
) {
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
      ...overrides,
    })
  );
}

async function makeTransaction(
  accountId: number,
  overrides: Partial<Transaction> = {}
) {
  const repo = AppDataSource.getRepository(Transaction);
  return repo.save(
    repo.create({
      accountId,
      description: 'Groceries',
      amount: 50,
      type: 'expense',
      date: '2026-01-05',
      reconciled: true,
      reconciledDate: '2026-01-05',
      recurringTransactionId: null,
      ...overrides,
    })
  );
}

async function balanceOf(accountId: number) {
  const account = await AppDataSource.getRepository(Account).findOneByOrFail({
    id: accountId,
  });
  return Number(account.currentBalance);
}

const rowsFor = (accountId: number) =>
  AppDataSource.getRepository(Transaction).find({ where: { accountId } });

beforeAll(async () => {
  await initializeDatabase();
});

afterAll(async () => {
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

describe('PUT /api/transactions/:id', () => {
  it('reconciled amount edit recomputes the balance', async () => {
    const account = await makeAccount(1000);
    const row = await makeTransaction(account.id, { amount: 50 });

    const res = await request(app)
      .put(`/api/transactions/${row.id}`)
      .send({ amount: 80 });
    expect(res.status).toBe(200);
    expect(await balanceOf(account.id)).toBe(920);

    await AppDataSource.getRepository(Transaction).clear();
    const adj = await makeTransaction(account.id, {
      type: 'adjustment',
      amount: 30,
      description: 'Adjust',
    });
    const res2 = await request(app)
      .put(`/api/transactions/${adj.id}`)
      .send({ amount: -30 });
    expect(res2.status).toBe(200);
    expect(await balanceOf(account.id)).toBe(970);
  });

  it('unreconcile and re-reconcile move the balance and reconciledDate', async () => {
    const account = await makeAccount(1000);
    const row = await makeTransaction(account.id, { amount: 50 });

    const un = await request(app)
      .put(`/api/transactions/${row.id}`)
      .send({ reconciled: false });
    expect(un.status).toBe(200);
    expect(await balanceOf(account.id)).toBe(1000);
    expect(un.body.reconciledDate).toBeNull();

    const re = await request(app)
      .put(`/api/transactions/${row.id}`)
      .send({ reconciled: true });
    expect(re.status).toBe(200);
    expect(await balanceOf(account.id)).toBe(950);
    expect(re.body.reconciledDate).toBe(row.date);
  });

  it('edits description and date on a one-off', async () => {
    const account = await makeAccount();
    const row = await makeTransaction(account.id);

    const res = await request(app)
      .put(`/api/transactions/${row.id}`)
      .send({ description: 'Market', date: '2026-01-07' });
    expect(res.status).toBe(200);

    const saved = await AppDataSource.getRepository(Transaction).findOneByOrFail({
      id: row.id,
    });
    expect(saved.description).toBe('Market');
    expect(saved.date).toBe('2026-01-07');
  });

  it('rejects an empty or malformed date', async () => {
    const account = await makeAccount();
    const row = await makeTransaction(account.id);

    for (const date of ['', '2026-1-5']) {
      const res = await request(app)
        .put(`/api/transactions/${row.id}`)
        .send({ date });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('Date must be YYYY-MM-DD');
    }
    const saved = await AppDataSource.getRepository(Transaction).findOneByOrFail({
      id: row.id,
    });
    expect(saved.date).toBe(row.date);
  });

  it('rejects a blank description', async () => {
    const account = await makeAccount();
    const row = await makeTransaction(account.id);

    const res = await request(app)
      .put(`/api/transactions/${row.id}`)
      .send({ description: '   ' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Description is required');
    const saved = await AppDataSource.getRepository(Transaction).findOneByOrFail({
      id: row.id,
    });
    expect(saved.description).toBe(row.description);
  });

  it('editing a pending row leaves the balance untouched', async () => {
    const account = await makeAccount(1000);
    const row = await makeTransaction(account.id, {
      amount: 50,
      reconciled: false,
      reconciledDate: null,
    });

    const res = await request(app)
      .put(`/api/transactions/${row.id}`)
      .send({ amount: 80, description: 'Edited' });
    expect(res.status).toBe(200);
    expect(await balanceOf(account.id)).toBe(1000);
  });

  it('deleting a reconciled row recomputes the balance', async () => {
    const account = await makeAccount(1000);
    const row = await makeTransaction(account.id, { amount: 50 });
    await request(app).put(`/api/transactions/${row.id}`).send({ amount: 50 });
    expect(await balanceOf(account.id)).toBe(950);

    const res = await request(app).delete(`/api/transactions/${row.id}`);
    expect(res.status).toBe(204);
    expect(await balanceOf(account.id)).toBe(1000);
  });

  it('rejects changing type on a one-off', async () => {
    const account = await makeAccount();
    const row = await makeTransaction(account.id);

    const res = await request(app)
      .put(`/api/transactions/${row.id}`)
      .send({ type: 'deposit' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBeTruthy();

    const saved = await AppDataSource.getRepository(Transaction).findOneByOrFail({
      id: row.id,
    });
    expect(saved.type).toBe('expense');
  });

  it('rejects changing description, date, or type on a scheduled row', async () => {
    const account = await makeAccount();
    const rec = await makeRecurring(account.id);
    const row = await makeTransaction(account.id, {
      description: 'Rent',
      recurringTransactionId: rec.id,
      reconciled: false,
      reconciledDate: null,
    });

    for (const body of [
      { description: 'Other' },
      { date: '2026-01-06' },
      { type: 'deposit' },
    ]) {
      const res = await request(app).put(`/api/transactions/${row.id}`).send(body);
      expect(res.status).toBe(400);
    }
  });

  it('accepts unchanged description and date on a scheduled row', async () => {
    const account = await makeAccount();
    const rec = await makeRecurring(account.id);
    const row = await makeTransaction(account.id, {
      description: 'Rent',
      recurringTransactionId: rec.id,
      reconciled: false,
      reconciledDate: null,
    });

    const res = await request(app)
      .put(`/api/transactions/${row.id}`)
      .send({ description: 'Rent', date: row.date, type: 'expense', amount: 120 });
    expect(res.status).toBe(200);
    expect(Number(res.body.amount)).toBe(120);
  });

  it('rejects changing recurringTransactionId', async () => {
    const account = await makeAccount();
    const rec = await makeRecurring(account.id);
    const row = await makeTransaction(account.id);

    const res = await request(app)
      .put(`/api/transactions/${row.id}`)
      .send({ recurringTransactionId: rec.id });
    expect(res.status).toBe(400);
  });
});

describe('POST /api/transactions', () => {
  it('creates a pending one-off without touching the balance', async () => {
    const account = await makeAccount(1000);

    const res = await request(app).post('/api/transactions').send({
      accountId: account.id,
      description: 'Gift',
      amount: 40,
      type: 'expense',
      date: '2026-01-10',
      reconciled: false,
    });
    expect(res.status).toBe(201);
    expect(res.body.reconciled).toBe(false);
    expect(await balanceOf(account.id)).toBe(1000);
  });

  it('rejects a schedule link', async () => {
    const account = await makeAccount();
    const rec = await makeRecurring(account.id);

    const res = await request(app).post('/api/transactions').send({
      accountId: account.id,
      description: 'Rent',
      amount: 100,
      type: 'expense',
      date: '2026-01-10',
      recurringTransactionId: rec.id,
    });
    expect(res.status).toBe(400);
    expect(await rowsFor(account.id)).toHaveLength(0);
  });
});

describe('POST /api/transactions/reconcile', () => {
  it('updates an existing pending row instead of inserting', async () => {
    const account = await makeAccount(1000);
    const rec = await makeRecurring(account.id, { amount: 140 });
    await makeTransaction(account.id, {
      description: 'Rent',
      amount: 140,
      recurringTransactionId: rec.id,
      date: '2026-01-05',
      reconciled: false,
      reconciledDate: null,
    });

    const res = await request(app)
      .post('/api/transactions/reconcile')
      .send({ recurringTransactionId: rec.id, date: '2026-01-05', amount: 150 });
    expect(res.status).toBe(200);

    const rows = await rowsFor(account.id);
    expect(rows).toHaveLength(1);
    expect(rows[0].reconciled).toBe(true);
    expect(Number(rows[0].amount)).toBe(150);
    expect(rows[0].reconciledDate).toBe('2026-01-05');
    expect(await balanceOf(account.id)).toBe(850);
  });

  it('updates an already-reconciled row in place', async () => {
    const account = await makeAccount(1000);
    const rec = await makeRecurring(account.id, { amount: 100 });
    const body = { recurringTransactionId: rec.id, date: '2026-01-05' };

    const first = await request(app).post('/api/transactions/reconcile').send(body);
    expect(first.status).toBe(201);
    const second = await request(app)
      .post('/api/transactions/reconcile')
      .send({ ...body, amount: 110 });
    expect(second.status).toBe(200);

    const rows = await rowsFor(account.id);
    expect(rows).toHaveLength(1);
    expect(Number(rows[0].amount)).toBe(110);
    expect(await balanceOf(account.id)).toBe(890);
  });
});

describe('POST /api/transactions/override', () => {
  it('creates then updates a single pending row', async () => {
    const account = await makeAccount(1000);
    const rec = await makeRecurring(account.id, { description: 'Rent' });
    const body = { recurringTransactionId: rec.id, date: '2026-02-01' };

    const first = await request(app)
      .post('/api/transactions/override')
      .send({ ...body, amount: 140 });
    expect(first.status).toBe(201);
    expect(Number(first.body.amount)).toBe(140);

    const second = await request(app)
      .post('/api/transactions/override')
      .send({ ...body, amount: 145 });
    expect(second.status).toBe(200);

    const rows = await rowsFor(account.id);
    expect(rows).toHaveLength(1);
    expect(Number(rows[0].amount)).toBe(145);
    expect(rows[0].reconciled).toBe(false);
    expect(rows[0].description).toBe('Rent');
    expect(rows[0].type).toBe('expense');
    expect(await balanceOf(account.id)).toBe(1000);
  });

  it('409s when the date is already reconciled', async () => {
    const account = await makeAccount(1000);
    const rec = await makeRecurring(account.id);
    const body = { recurringTransactionId: rec.id, date: '2026-02-01' };
    await request(app).post('/api/transactions/reconcile').send(body);

    const res = await request(app)
      .post('/api/transactions/override')
      .send({ ...body, amount: 140 });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('That date is already reconciled');
  });

  it('404s for a missing schedule', async () => {
    const res = await request(app)
      .post('/api/transactions/override')
      .send({ recurringTransactionId: 99999, date: '2026-02-01', amount: 10 });
    expect(res.status).toBe(404);
  });
});
