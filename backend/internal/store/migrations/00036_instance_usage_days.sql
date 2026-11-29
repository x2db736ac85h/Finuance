-- Phase 28 (28.9, ADR 0025 addendum): the instance's counts, one row per UTC day, so that
-- Administration → Usage can draw how they changed. Counts only, nothing of any user: an instance
-- table like assistant_connection_usage, outside row-level security.
--   accounts, synthetic, transactions, imports, stored_bytes   the totals at the end of the day
--   active_7d, active_30d                                      accounts that signed in during the 7
--                                                              and 30 days ending that day
--   runs, tokens                                               the assistant's runs and tokens of
--                                                              that day
--   estimated                                                  true for the days before the first
--                                                              recorded one: worked out from what
--                                                              still existed then (rows deleted
--                                                              since are not in them)
-- A job writes today's row every hour; the first run fills the past year as estimates.

-- +goose Up
CREATE TABLE instance_usage_days (
  day           date PRIMARY KEY,
  accounts      bigint NOT NULL CHECK (accounts >= 0),
  synthetic     bigint NOT NULL CHECK (synthetic >= 0),
  active_7d     bigint NOT NULL CHECK (active_7d >= 0),
  active_30d    bigint NOT NULL CHECK (active_30d >= 0),
  transactions  bigint NOT NULL CHECK (transactions >= 0),
  imports       bigint NOT NULL CHECK (imports >= 0),
  stored_bytes  bigint NOT NULL CHECK (stored_bytes >= 0),
  runs          bigint NOT NULL CHECK (runs >= 0),
  tokens        bigint NOT NULL CHECK (tokens >= 0),
  estimated     boolean NOT NULL DEFAULT false,
  recorded_at   timestamptz NOT NULL DEFAULT now()
);

-- +goose Down
DROP TABLE instance_usage_days;
