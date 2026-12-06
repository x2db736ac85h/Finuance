package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// What a platform without a terminal or a migration step needs (task 30.23): its port, migrations
// at start, the first administrator from the environment.

func TestPort(t *testing.T) {
	for _, tc := range []struct {
		name string
		env  map[string]string
		want string
		bad  string // the variable reported, if any
	}{
		{"neither", map[string]string{}, ":8080", ""},
		{"a platform's port", map[string]string{"PORT": "8081"}, ":8081", ""},
		{"written oddly", map[string]string{"PORT": " 08082 "}, ":8082", ""},
		{"FINUANCE_HTTP_ADDR wins", map[string]string{"PORT": "8081", "FINUANCE_HTTP_ADDR": "127.0.0.1:9000"}, "127.0.0.1:9000", ""},
		{"not a number", map[string]string{"PORT": "http"}, "", "PORT"},
		{"zero", map[string]string{"PORT": "0"}, "", "PORT"},
		{"too large", map[string]string{"PORT": "70000"}, "", "PORT"},
		// a bad FINUANCE_HTTP_ADDR is its own error, not hidden by a good PORT
		{"bad address, good port", map[string]string{"PORT": "8081", "FINUANCE_HTTP_ADDR": "8080"}, "", "FINUANCE_HTTP_ADDR"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c, err := Load(env(tc.env), ForHealthcheck)
			if tc.bad != "" {
				if got := vars(err); len(got) != 1 || got[0] != tc.bad {
					t.Fatalf("reported %v, want %s; error: %v", got, tc.bad, err)
				}
				return
			}
			if err != nil || c.HTTPAddr != tc.want {
				t.Fatalf("HTTPAddr %q, %v; want %q", c.HTTPAddr, err, tc.want)
			}
		})
	}
}

func TestMigrateOnStart(t *testing.T) {
	base := map[string]string{"FINUANCE_PUBLIC_ORIGIN": "http://localhost:8000", "FINUANCE_DATABASE_URL": "postgres://app@db/finuance"}
	c, err := Load(env(base), ForServe)
	if err != nil || c.MigrateOnStart {
		t.Fatalf("off unless asked: %v, %v", c.MigrateOnStart, err)
	}
	base["FINUANCE_MIGRATE_ON_START"] = "true"
	if got := vars(func() error { _, err := Load(env(base), ForServe); return err }()); len(got) != 1 || got[0] != "FINUANCE_MIGRATE_DATABASE_URL" {
		t.Errorf("without the owner's URL: reported %v", got)
	}
	base["FINUANCE_MIGRATE_DATABASE_URL"] = "postgres://owner@db/finuance"
	if c, err := Load(env(base), ForServe); err != nil || !c.MigrateOnStart {
		t.Errorf("with it: %v, %v", c.MigrateOnStart, err)
	}
}

func TestFirstAdminVariables(t *testing.T) {
	file := filepath.Join(t.TempDir(), "admin-password")
	for _, tc := range []struct {
		name string
		env  map[string]string
		bad  string // the variable reported
	}{
		{"none", map[string]string{}, ""},
		{"email and password", map[string]string{"FINUANCE_ADMIN_EMAIL": "a@example.test", "FINUANCE_ADMIN_PASSWORD": "x"}, ""},
		{"email and file", map[string]string{"FINUANCE_ADMIN_EMAIL": "a@example.test", "FINUANCE_ADMIN_PASSWORD_FILE": file}, ""},
		{"email alone", map[string]string{"FINUANCE_ADMIN_EMAIL": "a@example.test"}, "FINUANCE_ADMIN_EMAIL"},
		{"both passwords", map[string]string{"FINUANCE_ADMIN_EMAIL": "a@example.test", "FINUANCE_ADMIN_PASSWORD": "x",
			"FINUANCE_ADMIN_PASSWORD_FILE": file}, "FINUANCE_ADMIN_PASSWORD"},
		{"a password without an email", map[string]string{"FINUANCE_ADMIN_PASSWORD": "x"}, "FINUANCE_ADMIN_PASSWORD"},
		{"a file without an email", map[string]string{"FINUANCE_ADMIN_PASSWORD_FILE": file}, "FINUANCE_ADMIN_PASSWORD_FILE"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c, err := Load(env(tc.env), ForHealthcheck)
			if tc.bad != "" {
				if got := vars(err); len(got) != 1 || got[0] != tc.bad {
					t.Fatalf("reported %v, want %s; error: %v", got, tc.bad, err)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if _, set := tc.env["FINUANCE_ADMIN_EMAIL"]; set != (c.FirstAdmin != nil) {
				t.Fatalf("FirstAdmin %+v", c.FirstAdmin)
			}
		})
	}
}

func TestFirstAdminPassword(t *testing.T) {
	load := func(kv map[string]string) *FirstAdmin {
		t.Helper()
		kv["FINUANCE_ADMIN_EMAIL"] = "a@example.test"
		c, err := Load(env(kv), ForHealthcheck)
		if err != nil {
			t.Fatal(err)
		}
		return c.FirstAdmin
	}
	// the variable is taken as written: spaces can be part of a password
	if pw, err := load(map[string]string{"FINUANCE_ADMIN_PASSWORD": "  spaced out pass  "}).Password(); err != nil || pw != "  spaced out pass  " {
		t.Errorf("from the variable: %q, %v", pw, err)
	}

	dir := t.TempDir()
	write := func(body string) string {
		p := filepath.Join(dir, "pw")
		if err := os.WriteFile(p, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
		return p
	}
	for _, tc := range []struct{ body, want, err string }{
		{"a long enough password", "a long enough password", ""},
		{"a long enough password\n", "a long enough password", ""}, // echo and most tools end the line
		{"a long enough password\r\n", "a long enough password", ""},
		{" with spaces \n", " with spaces ", ""},
		{"two\nlines\n", "", "on one line"},
		{"\n", "", "is empty"},
		{"", "", "is empty"},
	} {
		fa := load(map[string]string{"FINUANCE_ADMIN_PASSWORD_FILE": write(tc.body)})
		pw, err := fa.Password()
		if tc.err != "" {
			if err == nil || !strings.Contains(err.Error(), tc.err) || !strings.Contains(err.Error(), "FINUANCE_ADMIN_PASSWORD_FILE") {
				t.Errorf("%q: %q, %v; want an error with %q", tc.body, pw, err, tc.err)
			}
			continue
		}
		if err != nil || pw != tc.want {
			t.Errorf("%q: %q, %v; want %q", tc.body, pw, err, tc.want)
		}
	}

	// the file is read when the password is needed, not when the configuration loads: a secret
	// taken away once the administrator exists doesn't stop a start
	fa := load(map[string]string{"FINUANCE_ADMIN_PASSWORD_FILE": filepath.Join(dir, "gone")})
	if _, err := fa.Password(); err == nil || !strings.Contains(err.Error(), "FINUANCE_ADMIN_PASSWORD_FILE") {
		t.Errorf("a missing file, when needed: %v", err)
	}
}
