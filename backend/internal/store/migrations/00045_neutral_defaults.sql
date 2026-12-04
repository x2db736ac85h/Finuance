-- Phase 30 (30.13): the schema's defaults belong to no country (the maintainer, 2026-12-04). An
-- account's currency defaults to EUR, the built-in main currency (ADR 0054), and a digest's time zone
-- to UTC, the assistant's fallback. The app sets both on every insert (an account takes the
-- person's main currency, a digest the browser's zone), so only the schema's word changes: rows
-- keep their values, and a digest set up in Warsaw stays in Warsaw.

-- +goose Up
ALTER TABLE accounts ALTER COLUMN currency SET DEFAULT 'EUR';
ALTER TABLE assistant_settings ALTER COLUMN digest_time_zone SET DEFAULT 'UTC';

-- +goose Down
ALTER TABLE accounts ALTER COLUMN currency SET DEFAULT 'PLN';
ALTER TABLE assistant_settings ALTER COLUMN digest_time_zone SET DEFAULT 'Europe/Warsaw';
