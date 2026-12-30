-- =====================================================================
-- Withdrawals: user requests a payout of their own balance to GCash.
--
-- Money rules enforced by this schema:
--   * All amounts are PHP centavos stored as BIGINT. Never a float.
--   * ledger_entries is append-only and is the source of truth.
--     wallets holds a cached projection, updated in the same transaction.
--   * Funds are HELD at request time, so a second request cannot spend
--     the same money, and are only settled when the provider confirms.
-- =====================================================================

-- Where a payout is sent. A user may save several, one marked default.
CREATE TABLE payout_accounts (
  id             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id        BIGINT UNSIGNED NOT NULL,
  channel        ENUM('GCASH') NOT NULL DEFAULT 'GCASH',
  account_number VARCHAR(32)  NOT NULL,
  account_name   VARCHAR(128) NOT NULL,
  is_default     TINYINT(1)   NOT NULL DEFAULT 0,
  verified_at    DATETIME     NULL,
  created_at     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  deleted_at     DATETIME     NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_payout_account (user_id, channel, account_number, deleted_at),
  KEY idx_payout_user (user_id),
  CONSTRAINT fk_payout_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One wallet per user. available + held must always equal the ledger sum.
CREATE TABLE wallets (
  id                 BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id            BIGINT UNSIGNED NOT NULL,
  currency           CHAR(3)         NOT NULL DEFAULT 'PHP',
  available_centavos BIGINT          NOT NULL DEFAULT 0,
  held_centavos      BIGINT          NOT NULL DEFAULT 0,
  version            BIGINT UNSIGNED NOT NULL DEFAULT 0,
  created_at         DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at         DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_wallet_user_currency (user_id, currency),
  CONSTRAINT fk_wallet_user  FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT ck_wallet_avail CHECK (available_centavos >= 0),
  CONSTRAINT ck_wallet_held  CHECK (held_centavos >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE withdrawals (
  id                  BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  reference           CHAR(36)        NOT NULL,
  user_id             BIGINT UNSIGNED NOT NULL,
  wallet_id           BIGINT UNSIGNED NOT NULL,
  payout_account_id   BIGINT UNSIGNED NOT NULL,

  amount_centavos     BIGINT          NOT NULL,
  fee_centavos        BIGINT          NOT NULL DEFAULT 0,
  net_centavos        BIGINT          NOT NULL,

  status ENUM(
    'pending_review',
    'approved',
    'rejected',
    'processing',
    'completed',
    'failed',
    'cancelled',
    'reversed'
  ) NOT NULL DEFAULT 'pending_review',

  -- Snapshot of the destination, so history survives account edits.
  dest_channel        ENUM('GCASH')   NOT NULL DEFAULT 'GCASH',
  dest_account_number VARCHAR(32)     NOT NULL,
  dest_account_name   VARCHAR(128)    NOT NULL,

  provider            VARCHAR(32)     NULL,
  provider_reference  VARCHAR(128)    NULL,
  idempotency_key     CHAR(64)        NOT NULL,

  reviewed_by         BIGINT UNSIGNED NULL,
  reviewed_at         DATETIME        NULL,
  review_note         VARCHAR(512)    NULL,

  failure_code        VARCHAR(64)     NULL,
  failure_message     VARCHAR(512)    NULL,

  requested_at        DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at        DATETIME        NULL,
  updated_at          DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  PRIMARY KEY (id),
  UNIQUE KEY uq_withdrawal_reference  (reference),
  UNIQUE KEY uq_withdrawal_idem       (idempotency_key),
  UNIQUE KEY uq_withdrawal_provider   (provider, provider_reference),
  KEY idx_withdrawal_user_status      (user_id, status),
  KEY idx_withdrawal_status_requested (status, requested_at),
  CONSTRAINT fk_wd_user    FOREIGN KEY (user_id)           REFERENCES users (id),
  CONSTRAINT fk_wd_wallet  FOREIGN KEY (wallet_id)         REFERENCES wallets (id),
  CONSTRAINT fk_wd_payout  FOREIGN KEY (payout_account_id) REFERENCES payout_accounts (id),
  CONSTRAINT fk_wd_review  FOREIGN KEY (reviewed_by)       REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT ck_wd_amount  CHECK (amount_centavos > 0),
  CONSTRAINT ck_wd_fee     CHECK (fee_centavos >= 0),
  CONSTRAINT ck_wd_net     CHECK (net_centavos > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Append-only journal. Never UPDATE or DELETE a row here.
CREATE TABLE ledger_entries (
  id                   BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  wallet_id            BIGINT UNSIGNED NOT NULL,
  withdrawal_id        BIGINT UNSIGNED NULL,
  entry_type ENUM(
    'credit',         -- money in (deposit, adjustment, reversal)
    'hold',           -- available -> held, at withdrawal request
    'hold_release',   -- held -> available, on reject/fail/cancel
    'settle',         -- held -> gone, payout confirmed by provider
    'fee',
    'adjustment'
  ) NOT NULL,
  -- Signed: positive adds to the wallet total, negative removes from it.
  amount_centavos      BIGINT          NOT NULL,
  available_after      BIGINT          NOT NULL,
  held_after           BIGINT          NOT NULL,
  description          VARCHAR(255)    NULL,
  created_by           BIGINT UNSIGNED NULL,
  created_at           DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_ledger_wallet_created (wallet_id, created_at),
  KEY idx_ledger_withdrawal     (withdrawal_id),
  CONSTRAINT fk_ledger_wallet     FOREIGN KEY (wallet_id)     REFERENCES wallets (id),
  CONSTRAINT fk_ledger_withdrawal FOREIGN KEY (withdrawal_id) REFERENCES withdrawals (id),
  CONSTRAINT fk_ledger_actor      FOREIGN KEY (created_by)    REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Every status transition, for dispute handling and audit.
CREATE TABLE withdrawal_events (
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  withdrawal_id BIGINT UNSIGNED NOT NULL,
  from_status   VARCHAR(32)     NULL,
  to_status     VARCHAR(32)     NOT NULL,
  actor_id      BIGINT UNSIGNED NULL,
  source        ENUM('user','admin','provider','system') NOT NULL,
  note          VARCHAR(512)    NULL,
  payload       JSON            NULL,
  created_at    DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_wd_events (withdrawal_id, created_at),
  CONSTRAINT fk_wde_withdrawal FOREIGN KEY (withdrawal_id) REFERENCES withdrawals (id) ON DELETE CASCADE,
  CONSTRAINT fk_wde_actor      FOREIGN KEY (actor_id)      REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Raw provider callbacks, stored before processing so nothing is lost
-- and a replayed webhook can be recognised.
CREATE TABLE provider_webhooks (
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  provider      VARCHAR(32)  NOT NULL,
  event_type    VARCHAR(64)  NULL,
  external_id   VARCHAR(128) NULL,
  signature_ok  TINYINT(1)   NOT NULL DEFAULT 0,
  processed_at  DATETIME     NULL,
  payload       JSON         NOT NULL,
  received_at   DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_webhook_event (provider, external_id, event_type),
  KEY idx_webhook_unprocessed (processed_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Operational limits, editable without a deploy.
CREATE TABLE withdrawal_limits (
  id                     SMALLINT UNSIGNED NOT NULL AUTO_INCREMENT,
  channel                ENUM('GCASH') NOT NULL,
  role_slug              VARCHAR(32)   NOT NULL DEFAULT 'user',
  min_centavos           BIGINT        NOT NULL,
  max_centavos           BIGINT        NOT NULL,
  daily_max_centavos     BIGINT        NOT NULL,
  monthly_max_centavos   BIGINT        NOT NULL,
  daily_max_count        INT           NOT NULL,
  auto_approve_below     BIGINT        NOT NULL DEFAULT 0,
  updated_at             DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_limit_channel_role (channel, role_slug)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Starting values mirror the GCash bounds already in production at POTB
-- (min PHP 50, max PHP 50,000). auto_approve_below = 0 means every
-- withdrawal is reviewed by a human until the team chooses otherwise.
INSERT INTO withdrawal_limits
  (channel, role_slug, min_centavos, max_centavos, daily_max_centavos, monthly_max_centavos, daily_max_count, auto_approve_below)
VALUES
  ('GCASH', 'user', 5000, 5000000, 5000000, 50000000, 5, 0);

INSERT INTO permissions (slug, description) VALUES
  ('withdrawal.read',    'View withdrawal requests'),
  ('withdrawal.review',  'Approve or reject withdrawal requests'),
  ('withdrawal.retry',   'Retry a failed payout'),
  ('wallet.adjust',      'Credit or debit a user wallet manually');

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p
WHERE r.slug = 'admin' AND p.slug IN
  ('withdrawal.read','withdrawal.review','withdrawal.retry','wallet.adjust');

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p
WHERE r.slug = 'moderator' AND p.slug IN ('withdrawal.read','withdrawal.review');
