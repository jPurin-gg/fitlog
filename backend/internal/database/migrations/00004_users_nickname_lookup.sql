-- Some installations already applied the original 00002 with a unique index.
CREATE INDEX IF NOT EXISTS users_username_id_idx ON users (username, id);
DROP INDEX IF EXISTS users_username_unique;
