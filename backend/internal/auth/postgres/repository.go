package postgres

import (
	"context"
	"database/sql"
	"errors"

	"github.com/jPurin-gg/myfitlog-backend/internal/auth"
)

type Repository struct {
	db *sql.DB
}

func New(db *sql.DB) *Repository { return &Repository{db: db} }

func (r *Repository) WithNicknameLock(ctx context.Context, nickname string, login func(auth.LoginAccounts) error) error {
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	// Keep concurrent login attempts from claiming the same legacy account
	// or creating indistinguishable accounts with the same credentials.
	if _, err := tx.ExecContext(ctx, `SELECT pg_advisory_xact_lock(hashtext('fitlog:login'), hashtext($1))`, nickname); err != nil {
		return err
	}
	if err := login(loginAccounts{tx: tx}); err != nil {
		return err
	}
	return tx.Commit()
}

type loginAccounts struct {
	tx *sql.Tx
}

func (a loginAccounts) ListByNickname(ctx context.Context, nickname string) ([]auth.StoredUser, error) {
	rows, err := a.tx.QueryContext(ctx, `
		SELECT id, username, COALESCE(password_hash, '')
		FROM users
		WHERE username = $1
		ORDER BY id
	`, nickname)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var users []auth.StoredUser
	for rows.Next() {
		var user auth.StoredUser
		if err := rows.Scan(&user.ID, &user.Nickname, &user.PasswordHash); err != nil {
			return nil, err
		}
		users = append(users, user)
	}
	return users, rows.Err()
}

func (r *Repository) FindByID(ctx context.Context, userID int) (auth.User, error) {
	var user auth.User
	err := r.db.QueryRowContext(ctx, `SELECT id, username FROM users WHERE id = $1`, userID).Scan(&user.ID, &user.Nickname)
	if errors.Is(err, sql.ErrNoRows) {
		return auth.User{}, auth.ErrUserNotFound
	}
	return user, err
}

func (a loginAccounts) Create(ctx context.Context, nickname, passwordHash string) (auth.User, error) {
	var user auth.User
	err := a.tx.QueryRowContext(ctx, `
		INSERT INTO users (username, password_hash)
		VALUES ($1, $2)
		RETURNING id, username
	`, nickname, passwordHash).Scan(&user.ID, &user.Nickname)
	return user, err
}

func (a loginAccounts) SetPasswordHash(ctx context.Context, userID int, passwordHash string) error {
	result, err := a.tx.ExecContext(ctx, `UPDATE users SET password_hash = $1 WHERE id = $2`, passwordHash, userID)
	if err != nil {
		return err
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if affected == 0 {
		return auth.ErrUserNotFound
	}
	return nil
}
