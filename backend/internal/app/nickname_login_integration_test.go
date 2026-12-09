//go:build integration

package app_test

import (
	"context"
	"testing"
	"time"

	"github.com/jPurin-gg/myfitlog-backend/internal/auth"
	authpostgres "github.com/jPurin-gg/myfitlog-backend/internal/auth/postgres"
	"github.com/jPurin-gg/myfitlog-backend/internal/database"
)

func TestNicknameMigrationPreservesLegacyAccountsAndRemovesUniqueIndex(t *testing.T) {
	for _, tracked := range []bool{false, true} {
		name := "legacy_duplicates"
		if tracked {
			name = "unique_index_already_applied"
		}
		t.Run(name, func(t *testing.T) {
			db := newIntegrationDatabase(t)
			ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
			defer cancel()
			if _, err := db.ExecContext(ctx, migrationSQL(t, "00001_baseline.sql")); err != nil {
				t.Fatal(err)
			}
			if tracked {
				if _, err := db.ExecContext(ctx, migrationSQL(t, "00002_auth_and_idempotency.sql")); err != nil {
					t.Fatal(err)
				}
				if _, err := db.ExecContext(ctx, `
					CREATE UNIQUE INDEX users_username_unique ON users (username);
					CREATE TABLE schema_migrations (
						version TEXT PRIMARY KEY,
						applied_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
					);
					INSERT INTO schema_migrations (version) VALUES ('00002_auth_and_idempotency.sql');
				`); err != nil {
					t.Fatal(err)
				}
			}

			const nickname = "shared-nickname"
			passwords := []string{"first-account-test", "second-account-test"}
			var ids []int
			for _, password := range passwords {
				hash, err := auth.HashPassword(password)
				if err != nil {
					t.Fatal(err)
				}
				var id int
				if err := db.QueryRowContext(ctx, `INSERT INTO users (username, password_hash) VALUES ($1, $2) RETURNING id`, nickname, hash).Scan(&id); err != nil {
					t.Fatal(err)
				}
				if _, err := db.ExecContext(ctx, `INSERT INTO workouts (user_id) VALUES ($1)`, id); err != nil {
					t.Fatal(err)
				}
				ids = append(ids, id)
				if tracked {
					// The installed unique index still prevents duplicates before migration.
					break
				}
			}

			if err := database.Migrate(ctx, db); err != nil {
				t.Fatalf("upgrade database: %v", err)
			}
			service := auth.NewService(authpostgres.New(db)).WithPasswordHashIterations(1)
			for i, id := range ids {
				user, created, err := service.Login(ctx, nickname, passwords[i])
				if err != nil || created || user.ID != id {
					t.Fatalf("existing login = %#v, %t, %v; want original ID %d", user, created, err, id)
				}
				var workouts int
				if err := db.QueryRowContext(ctx, `SELECT COUNT(*) FROM workouts WHERE user_id = $1`, id).Scan(&workouts); err != nil || workouts != 1 {
					t.Fatalf("workouts for original user = %d, %v; want 1", workouts, err)
				}
			}

			type loginResult struct {
				id      int
				created bool
				err     error
			}
			results := make(chan loginResult, 2)
			for range 2 {
				go func() {
					user, created, err := service.Login(ctx, nickname, "new-account-test")
					results <- loginResult{user.ID, created, err}
				}()
			}
			first, second := <-results, <-results
			if first.err != nil || second.err != nil || first.id == 0 || first.id != second.id || first.created == second.created {
				t.Fatalf("concurrent logins = %+v, %+v; want one new account", first, second)
			}
		})
	}
}
