import { Router } from 'express';
import { AppDataSource } from '../data-source';
import { RecurringTransaction } from '../entities/RecurringTransaction';
import { Transaction } from '../entities/Transaction';

const router = Router();

// Get all recurring transactions (optionally filtered by account)
router.get('/', async (req, res) => {
  try {
    const repository = AppDataSource.getRepository(RecurringTransaction);
    const { accountId } = req.query;

    const where = accountId ? { accountId: parseInt(accountId as string) } : {};

    const transactions = await repository.find({
      where,
      relations: ['account'],
      order: { createdAt: 'DESC' },
    });

    res.json(transactions);
  } catch (error) {
    console.error('Error fetching recurring transactions:', error);
    res.status(500).json({ error: 'Failed to fetch recurring transactions' });
  }
});

// Get recurring transaction by ID
router.get('/:id', async (req, res) => {
  try {
    const repository = AppDataSource.getRepository(RecurringTransaction);
    const transaction = await repository.findOne({
      where: { id: parseInt(req.params.id) },
      relations: ['account'],
    });

    if (!transaction) {
      return res.status(404).json({ error: 'Recurring transaction not found' });
    }

    res.json(transaction);
  } catch (error) {
    console.error('Error fetching recurring transaction:', error);
    res.status(500).json({ error: 'Failed to fetch recurring transaction' });
  }
});

// Create recurring transaction
router.post('/', async (req, res) => {
  try {
    const repository = AppDataSource.getRepository(RecurringTransaction);
    const {
      accountId,
      description,
      amount,
      type,
      frequency,
      startDate,
      endDate,
      active,
    } = req.body;

    if (
      !accountId ||
      !description ||
      amount === undefined ||
      !type ||
      !frequency ||
      !startDate
    ) {
      return res.status(400).json({ error: 'Missing required fields' });
    }

    const transaction = repository.create({
      accountId,
      description,
      amount,
      type,
      frequency,
      startDate,
      endDate: endDate || null,
      active: active !== undefined ? active : true,
    });

    await repository.save(transaction);
    res.status(201).json(transaction);
  } catch (error) {
    console.error('Error creating recurring transaction:', error);
    res.status(500).json({ error: 'Failed to create recurring transaction' });
  }
});

// Update recurring transaction
router.put('/:id', async (req, res) => {
  try {
    const repository = AppDataSource.getRepository(RecurringTransaction);
    const transaction = await repository.findOne({
      where: { id: parseInt(req.params.id) },
    });

    if (!transaction) {
      return res.status(404).json({ error: 'Recurring transaction not found' });
    }

    const {
      description,
      amount,
      type,
      frequency,
      startDate,
      endDate,
      active,
    } = req.body;

    if (description !== undefined) transaction.description = description;
    if (amount !== undefined) transaction.amount = amount;
    if (type !== undefined) transaction.type = type;
    if (frequency !== undefined) transaction.frequency = frequency;
    if (startDate !== undefined) transaction.startDate = startDate;
    if (endDate !== undefined) transaction.endDate = endDate;
    if (active !== undefined) transaction.active = active;

    await repository.save(transaction);

    // Pending rows follow the schedule's label and type; reconciled rows are history.
    const propagated: { description?: string; type?: RecurringTransaction['type'] } = {};
    if (description !== undefined) propagated.description = description;
    if (type !== undefined) propagated.type = type;
    if (Object.keys(propagated).length > 0) {
      await AppDataSource.getRepository(Transaction).update(
        { recurringTransactionId: transaction.id, reconciled: false },
        propagated
      );
    }
    res.json(transaction);
  } catch (error) {
    console.error('Error updating recurring transaction:', error);
    res.status(500).json({ error: 'Failed to update recurring transaction' });
  }
});

// Delete recurring transaction
router.delete('/:id', async (req, res) => {
  try {
    const repository = AppDataSource.getRepository(RecurringTransaction);
    const id = parseInt(req.params.id);
    const schedule = await repository.findOne({ where: { id } });

    if (!schedule) {
      return res.status(404).json({ error: 'Recurring transaction not found' });
    }

    // Transactions are never deleted or changed by removing a schedule: if any
    // reference it, hide it (soft delete); otherwise remove it for real.
    const referenced = await AppDataSource.getRepository(Transaction).count({
      where: { recurringTransactionId: id },
    });
    if (referenced === 0) {
      await repository.delete(id);
    } else {
      await repository.softDelete(id);
    }

    res.status(204).send();
  } catch (error) {
    console.error('Error deleting recurring transaction:', error);
    res.status(500).json({ error: 'Failed to delete recurring transaction' });
  }
});

export default router;
