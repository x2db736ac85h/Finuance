package auth_test

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"testing"
	"time"

	"github.com/x2db736ac85h/finuance/backend/internal/auth"
	"github.com/x2db736ac85h/finuance/backend/internal/platform"
	"github.com/x2db736ac85h/finuance/backend/internal/store"
	"github.com/x2db736ac85h/finuance/backend/testutil"
)

// freshService is a sign-up service on a database of its own, with no account in it yet: what a
// first start sees.
func freshService(t *testing.T) (*auth.Service, *testutil.DB) {
	t.Helper()
	fresh := testutil.Require(t, testDB).Fresh(t, true)
	clk := &fakeClock{t: time.Date(2026, 12, 6, 9, 0, 0, 0, time.UTC)}
	return auth.New(store.New(fresh.App), clk, auth.Config{Params: cheap, SessionTTL: time.Hour, SessionIdleTTL: time.Hour}), fresh
}

func countAdmins(t *testing.T, fresh *testutil.DB) int {
	t.Helper()
	var n int
	if err := fresh.Owner.QueryRow(context.Background(), "SELECT count(*) FROM users WHERE is_admin").Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

// TestCreateFirstAdmin: the administrator from the environment (task 30.23) is created while the
// instance has none and never again: a later start with other values adds, promotes or resets
// nobody, and the password given still signs in.
func TestCreateFirstAdmin(t *testing.T) {
	s, fresh := freshService(t)
	ctx := context.Background()

	if has, err := s.HasAdministrator(ctx); err != nil || has {
		t.Fatalf("a new instance: has an administrator %v, %v", has, err)
	}
	var ve *platform.ValidationError
	if _, _, err := s.CreateFirstAdmin(ctx, "first@example.test", "short"); !errors.As(err, &ve) {
		t.Fatalf("a short password: %v, want a validation error", err)
	}
	u, created, err := s.CreateFirstAdmin(ctx, "first@example.test", pw)
	if err != nil || !created || !u.IsAdmin || u.MustChangePassword {
		t.Fatalf("first start: %+v created %v, %v", u, created, err)
	}
	if has, err := s.HasAdministrator(ctx); err != nil || !has {
		t.Fatalf("after: has an administrator %v, %v", has, err)
	}

	// the next start, with the same values or others: nothing happens
	for _, in := range [][2]string{{"first@example.test", "another long password"}, {"second@example.test", pw}} {
		if _, created, err := s.CreateFirstAdmin(ctx, in[0], in[1]); err != nil || created {
			t.Errorf("a later start with %s: created %v, %v", in[0], created, err)
		}
	}
	if n := countAdmins(t, fresh); n != 1 {
		t.Errorf("%d administrators, want 1", n)
	}
	if _, _, err := s.Login(ctx, "first@example.test", pw, "", client); err != nil {
		t.Errorf("the first password no longer signs in: %v", err)
	}

	// a disabled administrator is still one: the variables don't make a second
	if _, err := fresh.Owner.Exec(ctx, "UPDATE users SET disabled_at = now() WHERE is_admin"); err != nil {
		t.Fatal(err)
	}
	if _, created, err := s.CreateFirstAdmin(ctx, "second@example.test", pw); err != nil || created {
		t.Errorf("with the administrator disabled: created %v, %v", created, err)
	}
}

// TestCreateFirstAdminNeverPromotes: with sign-up open, anyone could have taken the address
// first, so an account that holds it is an error, not an administrator.
func TestCreateFirstAdminNeverPromotes(t *testing.T) {
	s, fresh := freshService(t)
	ctx := context.Background()
	if _, err := s.CreateUser(ctx, auth.SignupInput{Email: "taken@example.test", Password: pw}); err != nil {
		t.Fatal(err)
	}
	_, created, err := s.CreateFirstAdmin(ctx, "TAKEN@example.test", "someone else's password")
	if !errors.Is(err, auth.ErrNotAdministrator) || !errors.Is(err, platform.ErrConflict) || created {
		t.Fatalf("created %v, %v; want ErrNotAdministrator", created, err)
	}
	if n := countAdmins(t, fresh); n != 0 {
		t.Errorf("%d administrators, want 0", n)
	}
	if _, _, err := s.Login(ctx, "taken@example.test", pw, "", client); err != nil {
		t.Errorf("the account's own password no longer signs in: %v", err)
	}
}

// TestCreateFirstAdminTogether: replicas starting at the same moment, each with its own idea of
// the address, make exactly one administrator between them.
func TestCreateFirstAdminTogether(t *testing.T) {
	s, fresh := freshService(t)
	const n = 6
	var wg sync.WaitGroup
	made := make(chan bool, n)
	for i := range n {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, created, err := s.CreateFirstAdmin(context.Background(), fmt.Sprintf("replica%d@example.test", i), pw)
			if err != nil {
				t.Errorf("replica %d: %v", i, err)
			}
			made <- created
		}()
	}
	wg.Wait()
	close(made)
	created := 0
	for c := range made {
		if c {
			created++
		}
	}
	if created != 1 || countAdmins(t, fresh) != 1 {
		t.Errorf("%d said they created one, %d administrators; want 1 and 1", created, countAdmins(t, fresh))
	}
}
