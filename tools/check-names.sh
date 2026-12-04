#!/usr/bin/env bash
# Fails when a real business, bank, payment system or place that the project once used as example
# data comes back: sample data belongs to no real business or city (the maintainer, 2026-12-04;
# task 30.13). Invented names are used instead (Corner Market, Sikorka, Żurawik, Nadrzecze …).
#
# The words are Polish shops, banks and towns, BLIK, and the few other brands the tests had. The
# time zone Europe/Warsaw and the frozen fixtures' file names (pekao-like.csv and the like) are not
# names in this sense. Where a real name has to stay (the frozen fixtures and the oracle, the
# Polish eval questions, history, tests that search the frozen demo year), tools/check-names.allow
# lists the path, and for a single line the text that line must contain, each with its reason.
#
# Usage: tools/check-names.sh            # scan the repository's text files (tracked and untracked)
#        tools/check-names.sh FILE...    # scan only the given files (the allowlist still applies)
set -euo pipefail

root="$(git rev-parse --show-toplevel)"
here="$PWD"
cd "$root"
allow="${CHECK_NAMES_ALLOW:-$root/tools/check-names.allow}"
[ -r "$allow" ] || { echo "check-names: can't read $allow" >&2; exit 1; }

files=()
if [ "$#" -gt 0 ]; then
  for f in "$@"; do
    case "$f" in /*) ;; *) f="$here/$f" ;; esac
    [ -f "$f" ] && [ -r "$f" ] || { echo "check-names: can't read $f" >&2; exit 1; }
    files+=("$f")
  done
else
  # text files only (git's own test: no NUL byte), tracked and untracked but not ignored
  while IFS= read -r -d '' f; do
    [ -f "$f" ] && files+=("$f")
  done < <(git grep -z -I -l --untracked -e '' -- . ':!testdata/private')
fi

# perl (not grep -P) like check-private.sh, so BSD tools do. Bytes, not characters: a file in
# Windows-1250 is still read, and the Polish letters are spelled out in both cases.
printf '%s\0' "${files[@]}" | ALLOW="$allow" perl -0 -e '
  my (@prefix, @line);
  open(my $a, "<", $ENV{ALLOW}) or die "check-names: $ENV{ALLOW}: $!\n";
  { local $/ = "\n"; while (<$a>) {
    chomp; s/\r$//; next if /^\s*(?:#|$)/;
    my ($path, $text) = /^(\S+)(?:\s+(.+?))?\s*$/;
    if (defined $text) { push @line, [$path, qr/\Q$text\E/i] } else { push @prefix, $path }
  } }
  close $a;
  sub under { my ($f, $p) = @_; return $p =~ m{/$} ? $f =~ m{(?:^|/)\Q$p\E} : $f =~ m{(?:^|/)\Q$p\E$} }
  my $names = qr{
      (?:\x{c5}\x{bc}|\x{c5}\x{bb}|z)abk                       # Żabka
    | biedronk | (?<![a-z])lidl(?![a-z]) | (?<![a-z])orlen(?![a-z]) | stokrotk
    | (?<![a-z])(?:pekao|pko|mbank|blik|pzu|helios)(?![a-z]) | kiosk\s+ruch | netflix | spotify
    | warszaw | (?<![a-z])warsaw(?![a-z])
    | krak(?:\x{c3}\x{b3}|\x{c3}\x{93}|o)w                     # Kraków
    | gda(?:\x{c5}\x{84}|\x{c5}\x{83}|n)sk                     # Gdańsk
    | wroc(?:\x{c5}\x{82}|\x{c5}\x{81}|l)aw                    # Wrocław
    | (?<![a-z])pozna(?:\x{c5}\x{84}|\x{c5}\x{83}|n(?![a-z]))  # Poznań
    | (?<![a-z])(?:\x{c5}\x{81}|\x{c5}\x{82})(?:\x{c3}\x{b3}|\x{c3}\x{93})d(?:\x{c5}\x{ba}|\x{c5}\x{b9})  # Łódź
    | (?<![a-z])lodz(?![a-z]) | (?<![a-z])toru(?:\x{c5}\x{84}|\x{c5}\x{83}|n(?![a-z]))  # Toruń
    | zakopane | (?<![a-z])mazury | bieszczad
  }xi;
  # every name has one of these pieces: a cheap first test before the full pattern
  my $quick = qr{abk|biedronk|lidl|orlen|stokrotk|pekao|pko|mbank|blik|pzu|helios|ruch|netflix|spotify
    |warsz|warsaw|krak|gda|wroc|pozna|d\x{c5}|lodz|toru|zakopane|mazury|bieszczad}xi;
  my $bad = 0; my $n = 0;
  FILE: for my $f (split /\0/, do { local $/; <STDIN> }) {
    next if $f eq "";
    for my $p (@prefix) { next FILE if under($f, $p) }
    my @mine = map { $_->[1] } grep { under($f, $_->[0]) } @line;
    open(my $fh, "<", $f) or do { print STDERR "check-names: $f: $!\n"; $bad = 1; next };
    $n++;
    local $/ = "\n";
    while (my $l = <$fh>) {
      next unless $l =~ $quick;
      (my $s = $l) =~ s{Europe/Warsaw|(?:pekao|mbank|pko-bp)-like|europe-central2 \x{e2}\x{80}\x{94} Warsaw}{}gi;
      next unless $s =~ $names;
      my $word = $&;
      next if grep { $l =~ $_ } @mine;
      print STDERR "check-names: a real name ($word) in $f:$.\n";
      $bad = 1;
    }
    close $fh;
  }
  print "check-names: ok ($n files scanned)\n" unless $bad;
  exit $bad;
' || {
  echo "check-names: FAILED. Use an invented name (Corner Market, Sikorka, Żurawik, Nadrzecze …); data that must stay real goes in tools/check-names.allow with its reason." >&2
  exit 1
}
