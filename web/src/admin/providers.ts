// The providers a connection can be made for (Phase 26, U12). A connection itself only knows its
// wire format (`api`), its address and whether it is a cloud service; the provider is a way to
// fill those in without knowing them, and is read back from them for the list.

import { msg, t, tx, type Msg } from '../i18n/core';

export type ProviderId = 'anthropic' | 'openai' | 'google' | 'gemini' | 'local' | 'other';

export type Provider = {
  id: ProviderId;
  /** The provider's name, which is data; "Local server" and "Other" are words: show it with providerLabel(). */
  label: string;
  /** One line under the name on its card. */
  about: Msg;
  /** What choosing it fills in. */
  preset: { api: 'openai' | 'anthropic'; baseUrl: string; cloud: boolean; name: string; label: string };
  /** The address is the provider's own: shown under "More options", not asked for. */
  fixedAddress: boolean;
  /** Not offered yet, with the reason. */
  later?: Msg;
  /** What the provider's terms let it do with what is sent, said in the form before saving. */
  terms?: Msg;
};

export const PROVIDERS: readonly Provider[] = [
  {
    id: 'anthropic',
    label: 'Anthropic',
    about: msg('Claude models, with an API key'),
    preset: { api: 'anthropic', baseUrl: 'https://api.anthropic.com', cloud: true, name: 'anthropic', label: 'Claude' },
    fixedAddress: true,
  },
  {
    id: 'openai',
    label: 'OpenAI',
    about: msg('GPT models, with an API key'),
    preset: { api: 'openai', baseUrl: 'https://api.openai.com/v1', cloud: true, name: 'openai', label: 'OpenAI' },
    fixedAddress: true,
  },
  {
    id: 'google',
    label: 'Google',
    about: msg('Gemini, or Claude, on Vertex AI, without a stored key'),
    preset: { api: 'openai', baseUrl: '', cloud: true, name: 'vertex', label: 'Gemini' },
    fixedAddress: true,
  },
  {
    // the Gemini API of Google AI Studio: a key instead of Google's credentials, other data terms
    // and no say over where data is processed (ADR 0045's addendum), so not "Google" above
    id: 'gemini',
    label: 'Gemini API',
    about: msg('Gemini models, with a key from Google AI Studio'),
    preset: {
      api: 'openai',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
      cloud: true,
      name: 'gemini',
      label: 'Gemini',
    },
    fixedAddress: true,
    terms: msg(
      "Google's terms: the Gemini API is for developers, not for consumer use. A key without billing is not for personal information, and an app offered to people in the EEA, Switzerland or the UK needs billing. Elsewhere, without billing, Google may use what is sent to improve its products, and people may read it. Nobody chooses where it is processed. For real statements, prefer Google (Vertex AI).",
    ),
  },
  {
    id: 'local',
    label: 'Local server',
    about: msg('Ollama, LM Studio or another server on your network'),
    preset: { api: 'openai', baseUrl: '', cloud: false, name: 'local', label: 'Local models' },
    fixedAddress: false,
  },
  {
    id: 'other',
    label: 'Other',
    about: msg('Any OpenAI- or Anthropic-compatible address'),
    preset: { api: 'openai', baseUrl: '', cloud: false, name: '', label: '' },
    fixedAddress: false,
  },
];

export const providerById = (id: ProviderId): Provider =>
  PROVIDERS.find((p) => p.id === id) ?? (PROVIDERS.find((p) => p.id === 'other') as Provider);

/** What a provider is called on screen: its name, or in words for a local server and "other". */
export function providerLabel(id: ProviderId): string {
  if (id === 'local') return t('Local server');
  if (id === 'other') return tx('a model provider that is not in the list', 'Other');
  return providerById(id).label;
}

/**
 * Vertex AI's hosts, whole names only: `aiplatform.googleapis.com`, a location in front as
 * `europe-west4-aiplatform…`, or a multi-region `aiplatform.eu.rep…`. A name that merely ends like
 * one (`evil-aiplatform.googleapis.com.example`) is not. The Gemini API's host is a provider of its
 * own (`gemini`): a key, not Google's credentials.
 */
const GOOGLE_HOST =
  /^(?:(?:[a-z0-9]+(?:-[a-z0-9]+)*-)?aiplatform\.googleapis\.com|aiplatform\.[a-z0-9-]+\.rep\.googleapis\.com)$/;
const GEMINI_API_HOST = 'generativelanguage.googleapis.com';

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

/** The provider a connection belongs to, from its address and kind. */
export function providerOf(c: { api: string; baseUrl: string; cloud: boolean; auth?: string }): ProviderId {
  // a connection that authenticates with Google's credentials is Google's, whatever else it says
  if (c.auth === 'google') return 'google';
  const host = hostOf(c.baseUrl);
  if (host === 'api.anthropic.com') return 'anthropic';
  if (host === 'api.openai.com') return 'openai';
  if (GOOGLE_HOST.test(host)) return 'google';
  if (host === GEMINI_API_HOST) return 'gemini';
  return c.cloud ? 'other' : 'local';
}

/** The words for a connection's provider in the list ("Other" says which wire format). */
export function providerTag(c: { api: string; baseUrl: string; cloud: boolean; auth?: string }): string {
  const id = providerOf(c);
  if (id === 'other') return c.api === 'anthropic' ? t('Anthropic-compatible') : t('OpenAI-compatible');
  return providerLabel(id);
}

/** A name nobody has yet: the provider's, then `-2`, `-3`, … */
export function freeName(base: string, taken: readonly string[]): string {
  if (!base || !taken.includes(base)) return base;
  for (let n = 2; ; n++) if (!taken.includes(`${base}-${String(n)}`)) return `${base}-${String(n)}`;
}

/**
 * False only when a model id certainly fits none of the patterns, so a form can say so before
 * saving. The server decides (Go's path.Match, case-insensitive); this knows `*` alone and says
 * "may fit" for anything else (`?`, `[…]`, a `/` in the id). No patterns offer everything.
 */
export function mayOffer(patterns: readonly string[], model: string): boolean {
  if (!patterns.length || model.includes('/')) return true;
  return patterns.some((p) => {
    if (/[?[\]\\]/.test(p)) return true;
    // every character of the pattern stands for itself, except `*`
    const re = new RegExp(
      `^${p
        .split('*')
        .map((part) => part.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&'))
        .join('.*')}$`,
      'i',
    );
    return re.test(model);
  });
}

/**
 * Vertex AI locations offered first when adding a Google connection: the ones inside the EU, where
 * the data is then processed. Any other location can be typed; "global" gives no say over where.
 * Each is listed as its id and its country (shown with tm()), where the data is processed:
 * "europe-west4 — Netherlands".
 */
export const GOOGLE_LOCATIONS: readonly { value: string; place: Msg }[] = [
  { value: 'eu', place: msg('European Union (multi-region)') },
  { value: 'europe-west4', place: msg('Netherlands') },
  { value: 'europe-west1', place: msg('Belgium') },
  { value: 'europe-west3', place: msg('Germany') },
  { value: 'europe-central2', place: msg('Poland') },
  { value: 'europe-north1', place: msg('Finland') },
];

/**
 * Vertex AI's address for a project and a location, as the server derives it: the OpenAI-compatible
 * endpoint for Gemini and the open models, the location itself for Claude (the anthropic format).
 */
export function googleBaseUrl(project: string, location: string, api: 'openai' | 'anthropic' = 'openai'): string {
  const host =
    location === 'global'
      ? 'aiplatform.googleapis.com'
      : /[-0-9]/.test(location)
        ? `${location}-aiplatform.googleapis.com`
        : `aiplatform.${location}.rep.googleapis.com`;
  const base = `https://${host}/v1/projects/${project}/locations/${location}`;
  return api === 'anthropic' ? base : `${base}/endpoints/openapi`;
}

export const GOOGLE_PROJECT = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
export const GOOGLE_LOCATION = /^(global|[a-z]{2,12}|[a-z]+(-[a-z]+)*[0-9]+)$/;

/** A model a provider is known to have, offered by name (data) when a connection is added. */
export type KnownModel = { id: string; label: string; about: Msg };

const CLAUDE: readonly KnownModel[] = [
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', about: msg('the fastest and cheapest') },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', about: msg('the balanced one') },
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', about: msg('for the hardest questions') },
  { id: 'claude-fable-5-2', label: 'Claude Fable 5.2', about: msg('the most capable, the most expensive') },
];

/**
 * The models to tick for a provider (and, for Google, a family: each has its own wire format).
 * A list that ages: an id the provider no longer has is simply not offered to anyone, and a newer
 * one can always be typed next to the list. Local servers and "other" have none: their models are
 * whatever the server holds.
 */
export function knownModels(provider: ProviderId, api: 'openai' | 'anthropic'): readonly KnownModel[] {
  switch (provider) {
    case 'anthropic':
      return CLAUDE;
    case 'openai':
      return [
        { id: 'gpt-5-mini', label: 'GPT-5 mini', about: msg('fast and cheap') },
        { id: 'gpt-5', label: 'GPT-5', about: msg('the larger one') },
      ];
    case 'google':
      return api === 'anthropic'
        ? CLAUDE
        : [
            {
              id: 'google/gemini-3.5-flash-lite',
              label: 'Gemini 3.5 Flash-Lite',
              about: msg('the fastest and cheapest'),
            },
            { id: 'google/gemini-3.8-flash', label: 'Gemini 3.8 Flash', about: msg('the balanced one') },
          ];
    case 'gemini':
      // the Gemini API lists speech, live and image models beside these, and its ids carry `models/`
      return [
        { id: 'models/gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite', about: msg('the fastest and cheapest') },
        { id: 'models/gemini-3.8-flash', label: 'Gemini 3.8 Flash', about: msg('the balanced one') },
      ];
    default:
      return [];
  }
}

/** A comma-separated list of ids and patterns, as the forms keep it. */
export function splitModels(text: string): string[] {
  return text
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean);
}

/** True for a pattern (`claude-*`), false for one model's id. */
export const isPattern = (m: string): boolean => /[*?[]/.test(m);
