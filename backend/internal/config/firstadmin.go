package config

import (
	"fmt"
	"strings"
)

// FirstAdmin is the administrator an install without a terminal creates at start (task 30.23):
// FINUANCE_ADMIN_EMAIL with its password in FINUANCE_ADMIN_PASSWORD_FILE (a mounted secret,
// preferred) or FINUANCE_ADMIN_PASSWORD. The api creates the account only while the instance has
// no administrator at all, so the variables can stay set; once one exists they do nothing.
type FirstAdmin struct {
	Email string
	// Exactly one of the two is set.
	password     string
	passwordFile string
}

const (
	adminEmailVar        = "FINUANCE_ADMIN_EMAIL"
	adminPasswordVar     = "FINUANCE_ADMIN_PASSWORD"      //nolint:gosec // a variable's name, not a credential
	adminPasswordFileVar = "FINUANCE_ADMIN_PASSWORD_FILE" //nolint:gosec // a variable's name, not a credential
	// maxPasswordFile bounds the read; a password is at most auth.MaxPasswordBytes long.
	maxPasswordFile = 4 << 10
)

// firstAdmin checks that the three variables go together: an email and exactly one password.
// The password variable is taken as written (no trimming): spaces can be part of a password.
func (p *parser) firstAdmin() *FirstAdmin {
	email, hasEmail := p.raw(adminEmailVar)
	pw, _ := p.lookup(adminPasswordVar)
	file, hasFile := p.raw(adminPasswordFileVar)
	hasPW := pw != ""
	switch {
	case !hasEmail:
		if hasPW {
			p.fail(adminPasswordVar, "is only used with "+adminEmailVar)
		}
		if hasFile {
			p.fail(adminPasswordFileVar, "is only used with "+adminEmailVar)
		}
		return nil
	case hasPW && hasFile:
		p.fail(adminPasswordVar, "set either it or "+adminPasswordFileVar+", not both")
		return nil
	case !hasPW && !hasFile:
		p.fail(adminEmailVar, "needs "+adminPasswordFileVar+" or "+adminPasswordVar)
		return nil
	}
	return &FirstAdmin{Email: email, password: pw, passwordFile: file}
}

// Password is the first administrator's password. A file is read only now, when the instance has
// no administrator yet, so a secret taken away later doesn't stop a start; one line ending at its
// end is dropped (most tools write one), and a file of more than one line is an error rather than
// a guess.
func (f *FirstAdmin) Password() (string, error) {
	if f.passwordFile == "" {
		return f.password, nil
	}
	b, err := readLimitedFile(f.passwordFile, maxPasswordFile, "first administrator's password file")
	if err != nil {
		return "", fmt.Errorf("%s: %w", adminPasswordFileVar, err)
	}
	pw := strings.TrimSuffix(strings.TrimSuffix(string(b), "\n"), "\r")
	if strings.ContainsAny(pw, "\r\n") {
		return "", fmt.Errorf("%s: the file must hold the password on one line", adminPasswordFileVar)
	}
	if pw == "" {
		return "", fmt.Errorf("%s: the file is empty", adminPasswordFileVar)
	}
	return pw, nil
}
