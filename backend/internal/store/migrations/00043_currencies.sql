-- Phase 30 (30.4, ADR 0054): one list of currencies, with ISO 4217's decimals.
--
-- 1. Amounts in a currency without decimals. Until now every currency was stored with two decimals,
--    so a row in JPY or KRW (neither could be an account's currency; such a row came from a file with
--    a currency column, and its preview warned of an unknown currency) holds a hundred times its
--    amount: ¥1,234 as 123400. The list now has both with no decimals, so those rows are brought
--    to whole units. Rounding is half away from zero, as the importer rounds ("1234.5" → 1235).
--    A row's fingerprint is built from the amount as text ("1234.00") and is left as it is: it only
--    has to be unequal to other rows' in its account, which it still is.
--
-- 2. A currency column holds an ISO 4217 code: three capital letters. Which codes Finuance knows is
--    one table in the server (internal/money); the database checks the form only, so that the list
--    exists once. Checked on what a person sets (an account's, a goal's, a shared group's currency);
--    the currency of a transaction comes from its file and is settled with the account in 30.5.
--
-- 3. users.main_currency: the currency a person's "All accounts" opens in, and the one a new
--    account of theirs takes. '' follows what they have (the currency most of their accounts use)
--    and then the instance's default.
--
-- Rows in a currency that is not their account's are counted in the migration's log (numbers only);
-- nothing about them changes here.

-- +goose Up
-- the force on row-level security binds the migrating role too (00003_rls.sql)
ALTER TABLE accounts NO FORCE ROW LEVEL SECURITY;
ALTER TABLE transactions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE import_rows NO FORCE ROW LEVEL SECURITY;
UPDATE transactions
   SET amount_minor = round(amount_minor / 100.0),
       balance_after_minor = round(balance_after_minor / 100.0)
 WHERE currency IN ('JPY', 'KRW');
UPDATE import_rows
   SET amount_minor = round(amount_minor / 100.0),
       balance_after_minor = round(balance_after_minor / 100.0)
 WHERE currency IN ('JPY', 'KRW');

-- +goose StatementBegin
DO $$
DECLARE
  foreign_rows bigint;
  accounts_with bigint;
BEGIN
  SELECT count(*), count(DISTINCT t.account_id) INTO foreign_rows, accounts_with
    FROM transactions t JOIN accounts a ON a.id = t.account_id
   WHERE t.currency <> a.currency;
  RAISE NOTICE 'currencies: % transactions in % accounts are in a currency other than their account''s',
    foreign_rows, accounts_with;
END
$$;
-- +goose StatementEnd
ALTER TABLE accounts FORCE ROW LEVEL SECURITY;
ALTER TABLE transactions FORCE ROW LEVEL SECURITY;
ALTER TABLE import_rows FORCE ROW LEVEL SECURITY;

ALTER TABLE accounts ADD CONSTRAINT accounts_currency_code CHECK (currency ~ '^[A-Z]{3}$');
ALTER TABLE goals ADD CONSTRAINT goals_currency_code CHECK (currency ~ '^[A-Z]{3}$');
ALTER TABLE shared_groups ADD CONSTRAINT shared_groups_currency_code CHECK (currency ~ '^[A-Z]{3}$');
ALTER TABLE users
  ADD COLUMN main_currency text NOT NULL DEFAULT ''
  CHECK (main_currency = '' OR main_currency ~ '^[A-Z]{3}$');

-- +goose Down
ALTER TABLE users DROP COLUMN main_currency;
ALTER TABLE shared_groups DROP CONSTRAINT shared_groups_currency_code;
ALTER TABLE goals DROP CONSTRAINT goals_currency_code;
ALTER TABLE accounts DROP CONSTRAINT accounts_currency_code;
ALTER TABLE transactions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE import_rows NO FORCE ROW LEVEL SECURITY;
UPDATE transactions
   SET amount_minor = amount_minor * 100, balance_after_minor = balance_after_minor * 100
 WHERE currency IN ('JPY', 'KRW');
UPDATE import_rows
   SET amount_minor = amount_minor * 100, balance_after_minor = balance_after_minor * 100
 WHERE currency IN ('JPY', 'KRW');
ALTER TABLE transactions FORCE ROW LEVEL SECURITY;
ALTER TABLE import_rows FORCE ROW LEVEL SECURITY;
