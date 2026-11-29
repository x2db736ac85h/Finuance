-- Phase 28 (28.10, ADR 0030 addendum): AUTO and MANUAL. One switch per person takes the place of
-- the list of kinds the assistant applies by itself:
--   assistant_settings.apply_mode   'manual' (every proposal waits for a click; the default) or
--                                   'auto' (the kinds that may be applied without one are; what
--                                   moves money between people, takes something away or touches
--                                   more than 50 rows still waits)
-- A person who had ticked any kind starts in AUTO, everybody else in MANUAL. The list goes.
--
-- The table is under forced row-level security, which binds the migrating role too: the UPDATE
-- needs the force lifted inside this transaction (00003_rls.sql).

-- +goose Up
ALTER TABLE assistant_settings
  ADD COLUMN apply_mode text NOT NULL DEFAULT 'manual' CHECK (apply_mode IN ('manual', 'auto'));
ALTER TABLE assistant_settings NO FORCE ROW LEVEL SECURITY;
UPDATE assistant_settings SET apply_mode = 'auto' WHERE cardinality(auto_apply) > 0;
ALTER TABLE assistant_settings FORCE ROW LEVEL SECURITY;
ALTER TABLE assistant_settings DROP COLUMN auto_apply;

-- +goose Down
-- The list comes back empty for everyone: which kinds a person had ticked is not kept, and an
-- empty list is the safe reading of either mode (nothing is applied without a click).
ALTER TABLE assistant_settings
  ADD COLUMN auto_apply text[] NOT NULL DEFAULT '{}'
    CONSTRAINT assistant_settings_auto_apply_check
    CHECK (auto_apply <@ ARRAY['set_category', 'set_group', 'create_rule', 'set_budget', 'add_expense',
                               'create_goal', 'update_goal']::text[]);
ALTER TABLE assistant_settings DROP COLUMN apply_mode;
