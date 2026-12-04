-- Phase 30 (30.2, ADR 0053): the interface language a person chose. '' means "follow the
-- instance": the administrator's default language (instance_settings.doc, defaults.language),
-- English when none is set. A column and not a key of user_preferences.prefs, because the server
-- reads it (the assistant answers and writes digests in it) and because the preferences document
-- takes a copy of the instance's defaults at a person's first save, after which a default changed
-- by the administrator would no longer reach them.
--
-- The value is a language tag such as "pl" or "pt-BR". Which languages the interface has is the
-- web app's business (web/src/i18n/languages.ts); one it doesn't have shows English.

-- +goose Up
ALTER TABLE users
  ADD COLUMN language text NOT NULL DEFAULT ''
  CHECK (language = '' OR language ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,2}$');

-- +goose Down
ALTER TABLE users DROP COLUMN language;
