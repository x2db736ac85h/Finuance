-- Phase 30 (30.6, ADR 0054): no total crosses currencies, so an amount a person sets says which
-- currency it is in.
--
-- 1. groups.budget_currency: a group's budget was "in the currency most of its transactions have",
--    worked out each time, so a group that got more rows in another currency changed the meaning of
--    its budget. It is written down now. An existing budget takes the currency it was shown in:
--    the one most of the group's transactions have, and for a group without transactions the
--    person's main currency in force (their choice; else the currency most of their accounts in use
--    have, the older account's of two as common; else the instance's default; else EUR: the rule of
--    internal/currency, in SQL because this runs once).
--
-- 2. A reduce goal ("20 % less on groceries") has no amount of its own, so its currency never
--    mattered and could be one no account has (PLN was the default of a goal made without one). It
--    now says which accounts' spending is counted: one that no account of the person has would
--    count nothing, so it takes the person's main currency in force.

-- +goose Up
-- the force on row-level security binds the migrating role too (00003_rls.sql)
ALTER TABLE groups NO FORCE ROW LEVEL SECURITY;
ALTER TABLE goals NO FORCE ROW LEVEL SECURITY;
ALTER TABLE transactions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE accounts NO FORCE ROW LEVEL SECURITY;

-- +goose StatementBegin
CREATE FUNCTION pg_temp.main_currency_of(uid uuid) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT coalesce(
    (SELECT nullif(u.main_currency, '') FROM users u WHERE u.id = uid),
    (SELECT a.currency::text FROM accounts a WHERE a.user_id = uid AND a.archived_at IS NULL
      GROUP BY a.currency ORDER BY count(*) DESC, min(a.created_at), a.currency LIMIT 1),
    (SELECT s.doc #>> '{defaults,currency}' FROM instance_settings s WHERE s.id = 1 AND s.doc #>> '{defaults,currency}' ~ '^[A-Z]{3}$'),
    'EUR')
$$;
-- +goose StatementEnd

ALTER TABLE groups ADD COLUMN budget_currency char(3);
UPDATE groups g
   SET budget_currency = coalesce(
         (SELECT t.currency FROM transactions t WHERE t.group_id = g.id AND t.user_id = g.user_id
           GROUP BY t.currency ORDER BY count(*) DESC, t.currency LIMIT 1),
         pg_temp.main_currency_of(g.user_id))
 WHERE g.budget_minor IS NOT NULL;
ALTER TABLE groups
  ADD CONSTRAINT groups_budget_currency_code CHECK (budget_currency ~ '^[A-Z]{3}$'),
  ADD CONSTRAINT groups_budget_has_currency CHECK ((budget_minor IS NULL) = (budget_currency IS NULL));

UPDATE goals g
   SET currency = pg_temp.main_currency_of(g.user_id)
 WHERE g.kind = 'reduce'
   AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.user_id = g.user_id AND a.currency = g.currency);

DROP FUNCTION pg_temp.main_currency_of(uuid);
ALTER TABLE groups FORCE ROW LEVEL SECURITY;
ALTER TABLE goals FORCE ROW LEVEL SECURITY;
ALTER TABLE transactions FORCE ROW LEVEL SECURITY;
ALTER TABLE accounts FORCE ROW LEVEL SECURITY;

-- +goose Down
ALTER TABLE groups DROP CONSTRAINT groups_budget_has_currency, DROP CONSTRAINT groups_budget_currency_code;
ALTER TABLE groups DROP COLUMN budget_currency;
