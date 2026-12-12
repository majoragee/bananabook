import { isScheduled } from '@/lib/utils';

export default function OriginTag({ recurringTransactionId }: { recurringTransactionId?: number | null }) {
  return (
    <span className="badge badge-mute">
      {isScheduled({ recurringTransactionId }) ? 'Scheduled' : 'One-off'}
    </span>
  );
}
