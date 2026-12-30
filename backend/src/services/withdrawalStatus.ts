export const WITHDRAWAL_STATUSES = [
  'pending_review',
  'approved',
  'rejected',
  'processing',
  'completed',
  'failed',
  'cancelled',
  'reversed',
] as const;

export type WithdrawalStatus = (typeof WITHDRAWAL_STATUSES)[number];

/**
 * Allowed transitions. Anything not listed here is rejected, so a late or
 * duplicated provider callback cannot move a settled withdrawal backwards.
 */
const TRANSITIONS: Record<WithdrawalStatus, readonly WithdrawalStatus[]> = {
  pending_review: ['approved', 'rejected', 'cancelled'],
  approved: ['processing', 'cancelled', 'failed'],
  rejected: [],
  processing: ['completed', 'failed'],
  completed: ['reversed'],
  failed: ['approved'], // operator may retry
  cancelled: [],
  reversed: [],
};

/** Statuses where the money is still held and not yet settled. */
export const HOLDING_STATUSES: readonly WithdrawalStatus[] = [
  'pending_review',
  'approved',
  'processing',
];

export function canTransition(from: WithdrawalStatus, to: WithdrawalStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export class InvalidTransitionError extends Error {
  constructor(from: WithdrawalStatus, to: WithdrawalStatus) {
    super(`Cannot move a withdrawal from ${from} to ${to}`);
    this.name = 'InvalidTransitionError';
  }
}
