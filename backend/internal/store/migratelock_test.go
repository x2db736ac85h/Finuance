package store_test

import (
	"context"
	"net"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/x2db736ac85h/finuance/backend/internal/store"
	"github.com/x2db736ac85h/finuance/backend/testutil"
)

// TestMigrateUpTogether: api replicas migrating at start (FINUANCE_MIGRATE_ON_START, task 30.23)
// can reach an empty database at the same moment, each through its own pool. They take turns:
// every one succeeds and the schema ends up whole, once.
func TestMigrateUpTogether(t *testing.T) {
	fresh := testutil.Require(t, testDB).Fresh(t, false)
	ctx := context.Background()
	const n = 4
	var wg sync.WaitGroup
	applied := make(chan int, n)
	for i := range n {
		wg.Add(1)
		go func() {
			defer wg.Done()
			pool, err := pgxpool.New(ctx, fresh.OwnerDSN)
			if err != nil {
				t.Error(err)
				return
			}
			defer pool.Close()
			mig, err := store.NewMigrator(pool)
			if err != nil {
				t.Error(err)
				return
			}
			defer func() { _ = mig.Close() }()
			res, err := mig.Up(ctx)
			if err != nil {
				t.Errorf("replica %d: %v", i, err)
			}
			applied <- len(res)
		}()
	}
	wg.Wait()
	close(applied)
	total := 0
	for a := range applied {
		total += a
	}
	if want := int(store.ExpectedVersion()); total != want {
		t.Errorf("%d migrations applied between the replicas, want each of the %d once", total, want)
	}
	if err := store.New(fresh.App).MigrationsCurrent(ctx); err != nil {
		t.Errorf("the schema afterwards: %v", err)
	}
}

// TestOpenOwnerWaits: the owner's pool, opened by the migration job and by an api migrating at
// start, waits for a database that doesn't answer yet instead of failing at the first refusal (the
// migration job's first attempt failed on every rollout before).
func TestOpenOwnerWaits(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := ln.Addr().String()
	_ = ln.Close() // nothing listens there now: every connection is refused
	defer func(w time.Duration) { store.FirstConnectWait = w }(store.FirstConnectWait)
	store.FirstConnectWait = 1200 * time.Millisecond

	start := time.Now()
	_, err = store.OpenOwner(context.Background(), "postgres://finuance_owner:x@"+addr+"/finuance?sslmode=disable&connect_timeout=1")
	took := time.Since(start)
	if err == nil || !strings.Contains(err.Error(), "connect as owner") {
		t.Fatalf("err %v, want a failure to connect as owner", err)
	}
	if took < 700*time.Millisecond { // 250 ms, then 500 ms between the attempts
		t.Errorf("gave up after %v: it didn't wait for the database", took)
	}

	// a malformed address says which variable, and never echoes it (it holds the password)
	_, err = store.OpenOwner(context.Background(), "postgres://finuance_owner:secret-pw@[bad")
	if err == nil || !strings.Contains(err.Error(), "FINUANCE_MIGRATE_DATABASE_URL") || strings.Contains(err.Error(), "secret-pw") {
		t.Errorf("a malformed URL: %v", err)
	}
}
