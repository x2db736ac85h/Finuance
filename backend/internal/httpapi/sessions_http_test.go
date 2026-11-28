package httpapi

import (
	"testing"
)

// TestRevokeOtherSessionsHTTP: "sign out all other browsers" (Phase 28) ends every other session of
// the user and keeps the one that asks, leaves access tokens and other users alone, writes one
// activity event with the count, and can't be called with an access token.
func TestRevokeOtherSessionsHTTP(t *testing.T) {
	e := newTestEnv(t, nil, false)
	email := testEmail(t)
	b := signedIn(t, e, email)
	b.header["User-Agent"] = "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0"
	stranger := signedIn(t, e, "other-"+email)

	// nobody else is signed in yet: nothing to end, and still an answer
	r := b.do("POST", "/me/sessions/revoke-others", nil)
	expect(t, r, 200, "")
	if num(r.body["revoked"]) != 0 {
		t.Fatalf("revoked = %v, want 0", r.body["revoked"])
	}

	laptop, phone := e.browser(), e.browser()
	for _, o := range []*browser{laptop, phone} {
		expect(t, o.do("POST", "/auth/login", map[string]any{"email": email, "password": password}), 200, "")
	}
	secret, _ := b.token(t, "cli", "read", 7)
	if n := len(b.do("GET", "/me/sessions", nil).body2(t)); n != 3 {
		t.Fatalf("sessions before = %d, want 3", n)
	}

	r = b.do("POST", "/me/sessions/revoke-others", nil)
	expect(t, r, 200, "")
	if num(r.body["revoked"]) != 2 {
		t.Fatalf("revoked = %v, want 2", r.body["revoked"])
	}
	expect(t, laptop.do("GET", "/me", nil), 401, "unauthenticated")
	expect(t, phone.do("GET", "/me", nil), 401, "unauthenticated")
	left := b.do("GET", "/me/sessions", nil).body2(t)
	if len(left) != 1 || left[0]["current"] != true {
		t.Fatalf("sessions after = %v, want this one alone", left)
	}
	// an access token is not a session, and another user's session is not this user's
	expect(t, e.script(secret).do("GET", "/accounts", nil), 200, "")
	expect(t, stranger.do("GET", "/me", nil), 200, "")

	evs := activity(t, b)
	var events []map[string]any
	for _, ev := range evs {
		if ev["action"] == "auth.sessions_revoked" {
			events = append(events, ev)
		}
	}
	if len(events) != 2 {
		t.Fatalf("auth.sessions_revoked events = %d, want 2 (one per request)", len(events))
	}
	if newest := events[0]; num(obj(t, newest, "meta")["sessions"]) != 2 || newest["browser"] != "Firefox on Linux" {
		t.Errorf("the event = %v", newest)
	}
	for _, ev := range activity(t, stranger) {
		if ev["action"] == "auth.sessions_revoked" {
			t.Errorf("the other user's log has %v", ev)
		}
	}

	// closed to access tokens, like every session route
	write, _ := b.token(t, "cli write", "write", 7)
	if r := e.script(write).do("POST", "/me/sessions/revoke-others", nil); r.code != 403 {
		t.Errorf("with an access token = %d %s, want 403", r.code, r.raw)
	}
	// and to nobody at all
	expect(t, e.browser().do("POST", "/me/sessions/revoke-others", nil), 401, "unauthenticated")
}
