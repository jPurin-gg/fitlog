-- Older databases can contain multiple accounts with the same nickname.
-- The username index is managed separately in 00004_users_nickname_lookup.sql.
ALTER TABLE workout_sets ADD COLUMN IF NOT EXISTS idempotency_key TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS workout_sets_workout_idempotency_unique
    ON workout_sets (workout_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL;
