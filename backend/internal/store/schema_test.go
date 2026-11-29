package store_test

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"

	"github.com/x2db736ac85h/finuance/backend/testutil"
)

// notTenantTables have a user_id column but are deliberately outside RLS (PLAN §5.3): sessions are
// resolved before the user is known, and so are friend codes (looked up by their hash, ADR 0027)
// and personal access tokens (ADR 0036), and so is everything the second step of signing in reads
// before a session exists (ADR 0040): the factor, its recovery codes and the pending challenge.
var notTenantTables = []string{"access_tokens", "friend_codes", "login_challenges", "recovery_codes", "sessions", "user_second_factors"}

// ownPolicies are tables whose policies differ from the single "<table>_tenant" policy: the audit
// log has one per command, so it can be read and appended to but never updated, and only expired
// rows can be deleted (migration 00010, TestAuditLogIsAppendOnly).
var ownPolicies = map[string][]string{
	"audit_log": {"audit_log_expire", "audit_log_read", "audit_log_write"},
	// a picture is read by friends and fellow members, written by its owner only (migration 00040)
	"user_pictures": {"user_pictures_add", "user_pictures_change", "user_pictures_read", "user_pictures_remove"},
	"shared_group_members": {"shared_group_members_change", "shared_group_members_invite", "shared_group_members_read",
		"shared_group_members_withdraw"},
}

// notForced have RLS enabled but not forced, with the reason: shared_group_members is read by the
// SECURITY DEFINER membership function, which FORCE RLS would blind (migration 00014, ADR 0028).
// The app role is still bound by its policies.
var notForced = map[string]string{"shared_group_members": "read by shared_member_role()"}

// TestEveryUserTableHasForcedRLS reads the catalog instead of a hand-kept list, so a table added in a
// later migration fails here until it gets its policy.
func TestEveryUserTableHasForcedRLS(t *testing.T) {
	tdb := testutil.Require(t, testDB)
	ctx := context.Background()
	rows, err := tdb.Owner.Query(ctx, `
		SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity,
		       coalesce((SELECT array_agg(p.polname::text ORDER BY p.polname) FROM pg_policy p WHERE p.polrelid = c.oid), '{}')
		FROM pg_class c
		JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
		WHERE c.relkind = 'r'
		  AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'user_id' AND NOT a.attisdropped)
		ORDER BY 1`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var tenant []string
	for rows.Next() {
		var (
			name            string
			enabled, forced bool
			policies        []string
		)
		if err := rows.Scan(&name, &enabled, &forced, &policies); err != nil {
			t.Fatal(err)
		}
		if slices.Contains(notTenantTables, name) {
			if enabled {
				t.Errorf("%s: RLS enabled, but it must stay outside RLS", name)
			}
			continue
		}
		tenant = append(tenant, name)
		if _, ok := notForced[name]; ok {
			if !enabled || forced {
				t.Errorf("%s: row level security enabled=%v forced=%v, want enabled and not forced", name, enabled, forced)
			}
		} else if !enabled || !forced {
			t.Errorf("%s: row level security enabled=%v forced=%v, want both", name, enabled, forced)
		}
		want := []string{name + "_tenant"}
		if own, ok := ownPolicies[name]; ok {
			want = own
		}
		if !slices.Equal(policies, want) {
			t.Errorf("%s: policies %v, want %v", name, policies, want)
		}
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	want := []string{"accounts", "ai_change_items", "ai_changes", "assistant_attachments", "assistant_chats", "assistant_memories", "assistant_messages", "assistant_settings", "assistant_usage", "audit_log", "budgets", "categories", "category_aliases", "category_archive_items", "dedupe_overrides", "goals", "groups", "import_files", "import_profiles",
		"import_rows", "imports", "investment_positions", "investment_profile", "legacy_import_files", "legacy_imports", "merge_dismissals", "notifications", "rules", "shared_expense_links", "shared_group_members", "transactions", "tx_annotations", "user_pictures", "user_preferences"}
	if !slices.Equal(tenant, want) {
		t.Errorf("tenant tables = %v, want %v", tenant, want)
	}
}

// TestUsersTableOutsideRLS documents that users has no user_id and no RLS (only auth touches it).
func TestUsersTableOutsideRLS(t *testing.T) {
	tdb := testutil.Require(t, testDB)
	var enabled bool
	if err := tdb.Owner.QueryRow(context.Background(), `SELECT relrowsecurity FROM pg_class WHERE oid = 'users'::regclass`).Scan(&enabled); err != nil || enabled {
		t.Errorf("users relrowsecurity = %v, %v", enabled, err)
	}
}

// unindexedForeignKeys may lack an index on their columns: the referenced rows are deleted one at
// a time (a user, a category, a group, an import), so the check PostgreSQL runs on delete costs at
// most one scan. A foreign key whose referenced rows are deleted in bulk needs an index:
// transactions.transfer_peer_id without one made deleting a 917-row import take ~27 s
// (migration 00005).
var unindexedForeignKeys = []string{
	"budgets_category_id_fkey",
	"dedupe_overrides_preferred_import_id_fkey",
	"dedupe_overrides_user_id_fkey",
	"import_files_user_id_fkey",
	"transactions_category_id_fkey",
	"transactions_group_id_fkey",
	"tx_annotations_category_id_fkey",
	"tx_annotations_group_id_fkey",
	"tx_annotations_user_id_fkey",
}

// TestEveryForeignKeyIsIndexed reads the catalog: a new foreign key fails here until it has an index
// that starts with its columns, or a reason in unindexedForeignKeys.
func TestEveryForeignKeyIsIndexed(t *testing.T) {
	tdb := testutil.Require(t, testDB)
	rows, err := tdb.Owner.Query(context.Background(), `
		SELECT c.conname
		FROM pg_constraint c
		WHERE c.contype = 'f' AND c.connamespace = 'public'::regnamespace
		  AND NOT EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = c.conrelid
		    AND (i.indkey::int2[])[0:array_length(c.conkey, 1) - 1] @> c.conkey
		    AND (i.indkey::int2[])[0:array_length(c.conkey, 1) - 1] <@ c.conkey)
		ORDER BY 1`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var missing []string
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			t.Fatal(err)
		}
		missing = append(missing, name)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(missing, unindexedForeignKeys) {
		t.Errorf("foreign keys without an index:\n got  %v\n want %v", missing, unindexedForeignKeys)
	}
}

// outsideRLS are the tables of the public schema without row-level security, each with the reason.
// Every other table must have it enabled and forced (or be in notForced). The first test above
// only sees tables with a user_id column, so a table scoped another way (by membership, like the
// shared ones) would pass it without any policy at all (DB-3).
var outsideRLS = map[string]string{
	"users":                         "accounts; read before a user's scope exists (sign-in), written by auth and admin only (TestAuthTablesAreWrittenByTheirOwnersOnly)",
	"sessions":                      "resolved before the user is known",
	"access_tokens":                 "resolved before the user is known (ADR 0036)",
	"friend_codes":                  "looked up by the hash of a secret (ADR 0027)",
	"user_second_factors":           "read at sign-in, before a session exists (ADR 0040)",
	"recovery_codes":                "read at sign-in, before a session exists (ADR 0040)",
	"login_challenges":              "the state between the password and the code (ADR 0040)",
	"instance_settings":             "one row for the whole instance (ADR 0025)",
	"themes":                        "the instance's colour themes, the same for everyone (ADR 0026)",
	"advice_articles":               "the instance's advice library, written by administrators (ADR 0034)",
	"assistant_connections":         "the instance's model servers, with sealed keys, managed by administrators (ADR 0035)",
	"assistant_connection_controls": "the instance's switches per model server (ADR 0035)",
	"assistant_connection_usage":    "tokens and runs per model server and day, across all users, for its budget (ADR 0045)",
	"instance_usage_days":           "the instance's counts per day, across all users, for Administration → Usage (ADR 0025)",
	"assistant_model_settings":      "the instance's tuning per model (ADR 0035)",
	"goose_db_version":              "the migration tool's own table",
}

// TestEveryTableHasRLSOrAReason reads every table of the public schema from the catalog.
func TestEveryTableHasRLSOrAReason(t *testing.T) {
	tdb := testutil.Require(t, testDB)
	rows, err := tdb.Owner.Query(context.Background(), `
		SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity,
		       (SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid)
		FROM pg_class c
		JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
		WHERE c.relkind IN ('r', 'p')
		ORDER BY 1`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	seen := map[string]bool{}
	for rows.Next() {
		var (
			name            string
			enabled, forced bool
			policies        int
		)
		if err := rows.Scan(&name, &enabled, &forced, &policies); err != nil {
			t.Fatal(err)
		}
		seen[name] = true
		_, listed := outsideRLS[name]
		switch {
		case strings.HasPrefix(name, "river_"): // the job queue's tables: ids and arguments, never read through a user's scope
			if enabled {
				t.Errorf("%s: row-level security on a job queue table", name)
			}
		case listed:
			if enabled {
				t.Errorf("%s is listed as outside row-level security, but has it enabled: take it off the list", name)
			}
		case !enabled || policies == 0:
			t.Errorf("%s: row-level security enabled=%v with %d policies; a table has it, or is in outsideRLS with a reason", name, enabled, policies)
		case !forced && notForced[name] == "":
			t.Errorf("%s: row-level security is not forced, and notForced gives no reason", name)
		}
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	for name := range outsideRLS {
		if !seen[name] {
			t.Errorf("%s is listed in outsideRLS but is not a table any more", name)
		}
	}
	// the shared tables are scoped by membership and have no user_id: named here so the test
	// can't pass by not seeing them
	for _, name := range []string{"shared_groups", "shared_expenses", "shared_expense_splits", "shared_settlements", "friendships"} {
		if !seen[name] {
			t.Errorf("%s was not checked", name)
		}
	}
}

// TestAppRoleMakesNoTemporaryTables: the application's role has no right it doesn't use; a
// temporary table is refused (DB-7; deploy/db/bootstrap.sql). The owner role owns the database
// and keeps every right on it; it runs migrations only.
func TestAppRoleMakesNoTemporaryTables(t *testing.T) {
	tdb := testutil.Require(t, testDB)
	_, err := tdb.App.Exec(context.Background(), `CREATE TEMPORARY TABLE not_allowed (v int)`)
	var pg *pgconn.PgError
	if !errors.As(err, &pg) || pg.Code != "42501" {
		t.Errorf("the app role made a temporary table: %v", err)
	}
}
