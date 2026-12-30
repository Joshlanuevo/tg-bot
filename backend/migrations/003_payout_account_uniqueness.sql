-- MySQL treats NULLs as distinct in a UNIQUE index, so the index on
-- (user_id, channel, account_number, deleted_at) allowed any number of ACTIVE
-- rows for the same number, since deleted_at is NULL on all of them. The
-- application's pre-check papered over it but could still lose a race.
--
-- Replace deleted_at in the key with a generated column that never holds NULL:
-- active rows all collapse to the epoch and collide as they should, while a
-- soft-deleted row keeps its own timestamp and frees the number for re-adding.

ALTER TABLE payout_accounts
  MODIFY COLUMN deleted_at DATETIME(3) NULL;

ALTER TABLE payout_accounts
  ADD COLUMN deleted_key DATETIME(3)
    GENERATED ALWAYS AS (COALESCE(deleted_at, '1970-01-01 00:00:00.000')) STORED;

ALTER TABLE payout_accounts
  DROP INDEX uq_payout_account;

ALTER TABLE payout_accounts
  ADD UNIQUE KEY uq_payout_account_active (user_id, channel, account_number, deleted_key);
