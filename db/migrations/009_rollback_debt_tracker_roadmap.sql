-- Run only after the roadmap migration 008_debt_tracker_roadmap.sql.
-- Child and dependent tables should be removed before the parent ledger table.

DROP TABLE IF EXISTS transaction_audit;
DROP TABLE IF EXISTS device_tokens;
DROP TABLE IF EXISTS sync_operations;
DROP TABLE IF EXISTS backup_snapshots;
DROP TABLE IF EXISTS shared_ledger_members;
DROP TABLE IF EXISTS shared_ledgers;
DROP TABLE IF EXISTS reminder_schedules;
DROP TABLE IF EXISTS installments;
DROP TABLE IF EXISTS payment_transactions;

ALTER TABLE owed
    DROP COLUMN IF EXISTS category,
    DROP COLUMN IF EXISTS paid_amount,
    DROP COLUMN IF EXISTS status,
    DROP COLUMN IF EXISTS receipt_url,
    DROP COLUMN IF EXISTS interest_rate,
    DROP COLUMN IF EXISTS interest_type,
    DROP COLUMN IF EXISTS penalty_amount,
    DROP COLUMN IF EXISTS account_name;

ALTER TABLE loaned
    DROP COLUMN IF EXISTS category,
    DROP COLUMN IF EXISTS paid_amount,
    DROP COLUMN IF EXISTS status,
    DROP COLUMN IF EXISTS receipt_url,
    DROP COLUMN IF EXISTS interest_rate,
    DROP COLUMN IF EXISTS interest_type,
    DROP COLUMN IF EXISTS penalty_amount,
    DROP COLUMN IF EXISTS account_name;
