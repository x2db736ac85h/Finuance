// Administration → Assistant (ADR 0035): the model servers users can pick, and per-model tuning.
// The connections file's are shown read only; those added here can be changed. An API key is
// entered once and never shown again; a new address needs it again.
//
// One thing is open at a time (Phase 26, U12): a connection's models under the list, or the dialog
// that adds or changes a connection. Adding starts with the provider (Anthropic, OpenAI, Google, a
// local server, other), which fills in the wire format and the address; after a save the new
// connection's models open, so adding and choosing a model is one flow.

import { useState } from 'react';

import {
  useConnections,
  useCreateConnection,
  useDeleteConnection,
  useModelAction,
  useModelServer,
  usePutConnectionControls,
  usePutTuning,
  useTestModelServer,
  useTuning,
  useUpdateConnection,
  type AdminConnection,
  type ModelServer,
  type ModelTuning,
} from '../api/hooks/admin';
import { t, tm, tn, tx } from '../i18n/core';
import { T } from '../i18n/T';
import { fmtDateTime } from '../lib/dates';
import { errorMessage } from '../lib/errors';
import { fmtBytes, fmtInt } from '../lib/format';
import { Button } from '../ui/Button';
import { Switch } from '../ui/Controls';
import { ErrorText } from '../ui/ErrorText';
import { Select, TextInput, type Option } from '../ui/inputs';
import { Modal } from '../ui/Modal';
import { errorToast, toast } from '../ui/toastStore';

import { ModelPicker } from './ModelPicker';
import {
  freeName,
  GOOGLE_LOCATION,
  GOOGLE_LOCATIONS,
  GOOGLE_PROJECT,
  googleBaseUrl,
  mayOffer,
  providerById,
  providerLabel,
  providerOf,
  PROVIDERS,
  providerTag,
  type ProviderId,
  knownModels,
} from './providers';

const fail = (e: unknown) => {
  errorToast(e);
};

/** Examples in the form's fields: an address, names and an id, the same in every language. */
const EXAMPLE_ADDRESS = 'http://192.168.1.20:11434/v1';
const EXAMPLE_NAME = 'gpu-box';
const EXAMPLE_PROJECT = 'my-project-123';
const EXAMPLE_MODEL = 'qwen3:4b-thinking-2507';

function keyState(c: AdminConnection): string {
  if (c.auth === 'google')
    return t('Google credentials, no key · {project} · {location}', {
      project: c.project ?? '',
      location: c.location ?? '',
    });
  if (c.keyUnreadable) return t('API key unreadable (another instance key): enter it again');
  return c.hasKey ? t('API key stored') : t('no API key');
}

/** What is open under or over the list: one connection's models, or the dialog for one connection. */
type Open = { kind: 'models' | 'edit'; name: string } | { kind: 'add' } | null;

export function Connections() {
  const list = useConnections();
  const del = useDeleteConnection();
  const [open, setOpen] = useState<Open>(null);
  const named = open && open.kind !== 'add' ? list.data?.find((c) => c.name === open.name) : undefined;
  return (
    <div className="set-card">
      <div className="lbl">{t('Connections')}</div>
      <p className="hint">
        {t(
          "The model servers people pick from. The configuration file's are shown here but changed only in the file. Local servers must be on a private address; a cloud service needs each person's agreement before it gets data.",
        )}
      </p>
      {list.isError && <ErrorText error={list.error} />}
      <ul className="set-list" aria-label={t('Connections')}>
        {list.data?.map((c) => (
          <li
            key={c.name}
            className={
              open?.kind === 'models' && open.name === c.name
                ? 'on with-panel'
                : open && open.kind !== 'add' && open.name === c.name
                  ? 'on'
                  : undefined
            }
          >
            <div className="set-li-main">
              <b>{c.label}</b>
              <span className="tag">{providerTag(c)}</span>
              {c.cloud && <span className="tag">{t('cloud')}</span>}
              <span className="tag src">{c.source === 'file' ? t('configuration file') : t('added here')}</span>
              {!c.controls.enabled && <span className="tag off">{tx('a connection nobody can use now', 'off')}</span>}
              <span className="hint">
                {[
                  c.name,
                  c.baseUrl,
                  keyState(c),
                  ...(c.defaultModel ? [t('default {model}', { model: c.defaultModel })] : []),
                ].join(' · ')}
              </span>
            </div>
            <Button
              size="sm"
              aria-expanded={open?.kind === 'models' && open.name === c.name}
              onClick={() => {
                setOpen(open?.kind === 'models' && open.name === c.name ? null : { kind: 'models', name: c.name });
              }}
            >
              {t('Models')}
            </Button>
            {c.source === 'panel' && (
              <>
                <Button
                  size="sm"
                  onClick={() => {
                    setOpen({ kind: 'edit', name: c.name });
                  }}
                >
                  {t('Edit')}
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  disabled={del.isPending}
                  onClick={() => {
                    del.mutate(c.name, {
                      onSuccess: () => {
                        toast(t('Deleted the connection {name}', { name: c.label }));
                        if (open && open.kind !== 'add' && open.name === c.name) setOpen(null);
                      },
                      onError: fail,
                    });
                  }}
                >
                  {t('Delete')}
                </Button>
              </>
            )}
            {/* its models open right under the connection they belong to, inside its own frame
                (they used to open under the whole list, Phase 27) */}
            {open?.kind === 'models' && open.name === c.name && (
              <div className="conn-panel">
                <ConnectionControls
                  // by name only: a save refetches the list with a new version, and remounting would
                  // drop the save's confirmation (the version is read from the latest list when saving)
                  key={c.name}
                  connection={c}
                  onDone={() => {
                    setOpen(null);
                  }}
                />
              </div>
            )}
          </li>
        ))}
      </ul>
      <div className="set-actions">
        <Button
          variant="primary"
          onClick={() => {
            setOpen({ kind: 'add' });
          }}
        >
          {t('Add a connection')}
        </Button>
      </div>
      {(open?.kind === 'add' || (open?.kind === 'edit' && named)) && (
        <ConnectionDialog
          connection={open.kind === 'edit' ? named : undefined}
          taken={list.data?.map((c) => c.name) ?? []}
          onClose={() => {
            setOpen(null);
          }}
          onSaved={(name, added) => {
            // a new connection goes on to its models: is the server there, which model answers
            setOpen(added ? { kind: 'models', name } : null);
          }}
        />
      )}
    </div>
  );
}

/** How long a local server keeps a model after its last question, in the language in force. */
function unloadOptions(): Option<string>[] {
  return [
    { value: '', label: t("The server's own setting") },
    ...[10, 15, 30, 45].map((m) => ({ value: String(m), label: tn(m, '{n} minute idle', '{n} minutes idle') })),
    ...[1, 2, 4].map((h) => ({ value: String(h * 60), label: tn(h, '{n} hour idle', '{n} hours idle') })),
  ];
}

/** A kind of model server as the check names it: two names, and words for any other. */
function serverName(kind: ModelServer['server']): string {
  if (kind === 'ollama') return 'Ollama';
  if (kind === 'lmstudio') return 'LM Studio';
  return t('OpenAI-compatible server');
}

/** What the last check of a connection's server found. */
/** `service` names a provider's own endpoint (Anthropic, OpenAI, Vertex AI), which is not a server somebody runs. */
export function serverLine(s: ModelServer, service?: string): { ok: boolean; text: string } {
  if (!s.reachable) {
    // the server's own words, as it sent them
    const error = s.error?.message ?? t('no answer');
    return {
      ok: false,
      text: service
        ? t("Can't reach {service}: {error}", { service, error })
        : t("Can't reach the server: {error}", { error }),
    };
  }
  const offered = s.models.filter((m) => m.offered).length;
  const parts = [
    t('Connected to {server}', { server: service ?? serverName(s.server) }),
    tn(offered, '{n} model', '{n} models'),
  ];
  if (s.latencyMs !== undefined) parts.push(t('{n} ms', { n: s.latencyMs }));
  return { ok: true, text: parts.join(' · ') };
}

/**
 * A connection's models and use (Phase 20 follow-ups): on or off, the model questions use and the
 * one for photos, how long the server keeps a model after the last question, and what it holds now
 * (Ollama can load and unload from here).
 */
function ConnectionControls({ connection, onDone }: { connection: AdminConnection; onDone: () => void }) {
  const ctl = connection.controls;
  const put = usePutConnectionControls();
  const server = useModelServer(connection.name);
  const test = useTestModelServer(connection.name);
  const act = useModelAction(connection.name);
  const [enabled, setEnabled] = useState(ctl.enabled);
  const [model, setModel] = useState(ctl.defaultModel);
  const [photo, setPhoto] = useState(ctl.photoModel);
  const [unload, setUnload] = useState(ctl.unloadAfterMinutes == null ? '' : String(ctl.unloadAfterMinutes));
  const [budget, setBudget] = useState(ctl.dailyTokens == null ? '' : String(ctl.dailyTokens));
  const budgetNumber = Number(budget.replace(/[\s,._]/g, ''));
  const budgetBad = budget.trim() !== '' && !(Number.isInteger(budgetNumber) && budgetNumber >= 1000);
  const s = server.data;
  const offered = s?.models.filter((m) => m.offered) ?? [];
  // a saved choice the server doesn't list now (unreachable, model removed) stays selectable
  const options = (list: string[], current: string, none: string): Option<string>[] => [
    { value: '', label: none },
    ...[...new Set([...list, ...(current ? [current] : [])])].map((id) => ({ value: id, label: id })),
  ];
  const timed = s?.server === 'ollama' || s?.server === 'lmstudio';
  const provider = providerOf(connection);
  const service =
    provider === 'google'
      ? 'Vertex AI'
      : provider === 'anthropic' || provider === 'openai' || provider === 'gemini'
        ? providerLabel(provider)
        : undefined;
  const line = s ? serverLine(s, service) : undefined;
  const save = () => {
    put.mutate(
      {
        name: connection.name,
        enabled,
        unloadAfterMinutes: unload === '' ? null : Number(unload),
        defaultModel: model,
        photoModel: photo,
        dailyTokens: budget.trim() === '' ? null : budgetNumber,
        version: ctl.version,
      },
      {
        onSuccess: () => {
          toast(
            enabled
              ? t('Saved {name}', { name: connection.label })
              : t('Saved {name}: switched off, its models unloaded', { name: connection.label }),
          );
        },
        onError: fail,
      },
    );
  };
  return (
    <form
      className="adm-form"
      aria-label={t('Models and use of {name}', { name: connection.label })}
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <div className="lbl">{t('{name}: models and use', { name: connection.label })}</div>
      <Switch
        label={tx('a connection people can use', 'On')}
        hint={t('People can use this connection')}
        checked={enabled}
        onChange={setEnabled}
      />
      <div className="conn-test" role="status">
        {server.isLoading || test.isPending ? (
          <span className="hint">{t('Checking…')}</span>
        ) : server.isError ? (
          <ErrorText
            as="span"
            className="conn-bad"
            error={server.error}
            text={t("Couldn't check: {error}", { error: errorMessage(server.error) })}
          />
        ) : line ? (
          <span className={line.ok ? 'conn-ok' : 'conn-bad'}>
            {line.ok ? '✓ ' : '✕ '}
            {line.text}
          </span>
        ) : null}
      </div>
      <div className="form-row">
        <label className="st-col">
          {t('Default model')}
          <Select
            value={model}
            options={options(
              offered.map((m) => m.id),
              model,
              connection.defaultModel
                ? t("The connection's own ({model})", { model: connection.defaultModel })
                : t("The server's first"),
            )}
            onChange={setModel}
          />
        </label>
        <label className="st-col">
          {t('Model for photos')}
          <Select
            value={photo}
            options={options(
              offered.filter((m) => m.vision).map((m) => m.id),
              photo,
              tx('no model for photos', 'None'),
            )}
            onChange={setPhoto}
          />
        </label>
        {timed && (
          <label className="st-col">
            {t('Unload a model after')}
            <Select value={unload} options={unloadOptions()} onChange={setUnload} />
          </label>
        )}
      </div>
      <label className="st-col">
        {t('Daily token budget')} <span className="hint">{t('(for everyone together; empty: none)')}</span>
        <TextInput
          autoComplete="off"
          inputMode="numeric"
          value={budget}
          placeholder={t('e.g. {n}', { n: fmtInt(2_000_000) })}
          aria-invalid={budgetBad || undefined}
          onChange={(e) => {
            setBudget(e.target.value);
          }}
        />
      </label>
      <p className="hint">
        {ctl.dailyTokens
          ? tn(
              ctl.tokensToday,
              'Used today (UTC): {n} token of {budget}.',
              'Used today (UTC): {n} tokens of {budget}.',
              { budget: fmtInt(ctl.dailyTokens) },
            )
          : tn(ctl.tokensToday, 'Used today (UTC): {n} token.', 'Used today (UTC): {n} tokens.')}{' '}
        {t(
          "Once a budget is used up, questions on this connection are refused until the next day; a cloud service bills whoever runs the instance. Each person also has a daily token limit of their own, on every connection together: it is set under Defaults and features, or on an account under Users, and raising this budget doesn't raise it.",
        )}
        {budgetBad &&
          ` ${tn(1000, 'A budget is a whole number of at least {n} token.', 'A budget is a whole number of at least {n} tokens.')}`}
      </p>
      <p className="hint">
        {t("Questions with photos go to the model for photos when the model in use can't read images.")}
        {timed &&
          ` ${t('The server unloads a model once nobody asked it anything for that long; the first answer after takes longer.')}`}
      </p>
      {s && s.models.some((m) => m.loaded !== undefined) && (
        <ul className="set-list" aria-label={t('Models on the server')}>
          {s.models.map((m) => (
            <li key={m.id}>
              <div className="set-li-main">
                <b>{m.id}</b>
                <span className={m.loaded ? 'tag on' : 'tag'}>{m.loaded ? t('loaded') : t('not loaded')}</span>
                {!m.offered && <span className="tag">{t('not offered')}</span>}
                {m.loaded && (
                  <span className="hint">
                    {[
                      m.vramBytes
                        ? t('{size} on the GPU', { size: fmtBytes(m.vramBytes) })
                        : m.sizeBytes
                          ? fmtBytes(m.sizeBytes)
                          : '',
                      m.unloadsAt ? t('unloads {time} if unused', { time: fmtDateTime(m.unloadsAt) }) : '',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                )}
              </div>
              {s.canManage && (m.loaded || m.offered) && (
                <Button
                  size="sm"
                  disabled={act.isPending}
                  onClick={() => {
                    act.mutate(
                      { action: m.loaded ? 'unload' : 'load', model: m.id },
                      {
                        onSuccess: () => {
                          toast(
                            m.loaded ? t('Unloaded {model}', { model: m.id }) : t('Loaded {model}', { model: m.id }),
                          );
                        },
                        onError: fail,
                      },
                    );
                  }}
                >
                  {m.loaded ? t('Unload') : t('Load')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className="set-actions">
        <Button
          icon="plug"
          disabled={test.isPending}
          onClick={() => {
            test.mutate(undefined, { onError: fail });
          }}
        >
          {tx('a button: try the connection now', 'Test')}
        </Button>
        <Button onClick={onDone}>{t('Close')}</Button>
        <Button type="submit" variant="primary" disabled={put.isPending || budgetBad}>
          {t('Save')}
        </Button>
      </div>
    </form>
  );
}

/** The wire formats, in the language in force ("Anthropic Messages" is the name of Anthropic's API). */
function apis(): Option<'openai' | 'anthropic'>[] {
  return [
    { value: 'openai', label: t('OpenAI-compatible (LM Studio, Ollama, vLLM, OpenAI…)') },
    { value: 'anthropic', label: 'Anthropic Messages' },
  ];
}

/** What a Google connection talks to: each family has its own wire format on Vertex AI. */
function googleFamilies(): Option<'openai' | 'anthropic'>[] {
  return [
    { value: 'openai', label: t('Gemini and open models') },
    { value: 'anthropic', label: t('Claude (Anthropic on Vertex AI)') },
  ];
}

/** Step one of adding a connection: whose models. Each card says what it is in a line. */
function ProviderPicker({ onPick }: { onPick: (id: ProviderId) => void }) {
  return (
    <div className="adm-form" role="radiogroup" aria-label={t('Provider')}>
      <p className="hint">
        {t('Whose models is this connection for? The choice fills in the address and the format.')}
      </p>
      <div className="prov-cards">
        {PROVIDERS.map((p) => (
          <button
            key={p.id}
            type="button"
            role="radio"
            aria-checked={false}
            aria-disabled={p.later ? true : undefined}
            className={p.later ? 'prov-card later' : 'prov-card'}
            title={p.later && tm(p.later)}
            onClick={() => {
              if (!p.later) onPick(p.id);
            }}
          >
            <b>{providerLabel(p.id)}</b>
            <span className="hint">{tm(p.about)}</span>
            {p.later && <span className="tag">{t('soon')}</span>}
          </button>
        ))}
      </div>
      {PROVIDERS.map(
        (p) =>
          p.later && (
            <p key={p.id} className="hint">
              {t('{provider}: {reason}', { provider: providerLabel(p.id), reason: tm(p.later) })}
            </p>
          ),
      )}
    </div>
  );
}

type DialogProps = {
  connection: AdminConnection | undefined;
  /** The names in use, so a provider's suggested name is free. */
  taken: string[];
  onClose: () => void;
  onSaved: (name: string, added: boolean) => void;
};

/** The dialog that adds a connection (provider first) or changes one. */
function ConnectionDialog({ connection, taken, onClose, onSaved }: DialogProps) {
  const [provider, setProvider] = useState<ProviderId | null>(connection ? providerOf(connection) : null);
  const title = connection ? t('Change {name}', { name: connection.label }) : t('Add a connection');
  return (
    <Modal
      open
      onClose={onClose}
      title={title}
      sub={provider && !connection ? providerLabel(provider) : undefined}
      size="sm"
      dismissOnBackdrop={false}
    >
      {provider === null ? (
        <ProviderPicker onPick={setProvider} />
      ) : (
        <ConnectionForm
          key={provider}
          provider={provider}
          connection={connection}
          taken={taken}
          onCancel={onClose}
          onBack={
            connection
              ? undefined
              : () => {
                  setProvider(null);
                }
          }
          onSaved={onSaved}
        />
      )}
    </Modal>
  );
}

type FormProps = {
  provider: ProviderId;
  connection: AdminConnection | undefined;
  taken: string[];
  onCancel: () => void;
  /** Back to the provider choice (adding only). */
  onBack: (() => void) | undefined;
  onSaved: (name: string, added: boolean) => void;
};

function ConnectionForm({ provider, connection, taken, onCancel, onBack, onSaved }: FormProps) {
  const create = useCreateConnection();
  const update = useUpdateConnection();
  const prov = providerById(provider);
  const [c, setC] = useState({
    name: connection?.name ?? freeName(prov.preset.name, taken),
    label: connection?.label ?? prov.preset.label,
    api: connection?.api ?? prov.preset.api,
    baseUrl: connection?.baseUrl ?? prov.preset.baseUrl,
    cloud: connection?.cloud ?? prov.preset.cloud,
    defaultModel: connection?.defaultModel ?? '',
    // a new connection to a provider starts with the provider's models ticked
    models: (connection?.models ?? knownModels(provider, prov.preset.api).map((k) => k.id)).join(', '),
    contextTokens: connection?.contextTokens ? String(connection.contextTokens) : '',
    project: connection?.project ?? '',
    location: connection?.location ?? '',
  });
  const google = provider === 'google';
  const [keyAction, setKeyAction] = useState<'keep' | 'replace' | 'remove'>(connection ? 'keep' : 'replace');
  const [apiKey, setApiKey] = useState('');
  const busy = create.isPending || update.isPending;
  const patterns = c.models
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean);
  // a default model the patterns leave out would be a connection whose own default nobody may use
  const defaultLeftOut = c.defaultModel.trim() !== '' && !mayOffer(patterns, c.defaultModel.trim());
  // a provider's own service needs its key (Google has none: its credentials are the instance's
  // own); a local server usually has none
  const needsKey = !connection && prov.fixedAddress && !google && !apiKey.trim();
  // a Google connection is a project, a chosen location and the models to offer: Vertex AI's
  // endpoint has no model list of its own
  const projectOk = GOOGLE_PROJECT.test(c.project.trim());
  const locationOk = GOOGLE_LOCATION.test(c.location.trim());
  const modelIds = patterns.filter((m) => !/[*?[]/.test(m));
  const googleMissing = google && (!projectOk || !locationOk || modelIds.length === 0);
  const save = () => {
    const body = {
      label: c.label.trim(),
      api: c.api,
      // a Google connection's address follows from its project and location (the server derives it)
      baseUrl: google ? '' : c.baseUrl.trim(),
      cloud: c.cloud,
      defaultModel: c.defaultModel.trim(),
      models: patterns,
      contextTokens: Number(c.contextTokens) || 0,
      ...(google
        ? { auth: 'google' as const, project: c.project.trim(), location: c.location.trim() }
        : { auth: 'key' as const }),
    };
    if (connection) {
      update.mutate(
        {
          name: connection.name,
          version: connection.version,
          ...body,
          keyAction: google ? 'remove' : keyAction,
          ...(!google && keyAction === 'replace' ? { apiKey } : {}),
        },
        {
          onSuccess: () => {
            toast(t('Saved the connection {name}', { name: body.label }));
            onSaved(connection.name, false);
          },
          onError: fail,
        },
      );
    } else {
      const name = c.name.trim();
      create.mutate(
        { name, ...body, ...(apiKey && !google ? { apiKey } : {}) },
        {
          onSuccess: () => {
            toast(t('Added the connection {name}. Now choose its model.', { name: body.label || name }));
            onSaved(name, true);
          },
          onError: fail,
        },
      );
    }
  };
  const nameField = (
    <label className="st-col">
      {t('Name')}
      <TextInput
        autoComplete="off"
        mono
        value={c.name}
        disabled={!!connection}
        maxLength={40}
        placeholder={EXAMPLE_NAME}
        onChange={(e) => {
          setC({ ...c, name: e.target.value });
        }}
      />
    </label>
  );
  const labelField = (
    <label className="st-col">
      {t('Label')}
      <TextInput
        autoComplete="off"
        value={c.label}
        maxLength={80}
        onChange={(e) => {
          setC({ ...c, label: e.target.value });
        }}
      />
    </label>
  );
  const addressField = (
    <label className="st-col">
      {t('Address')}
      <TextInput
        autoComplete="off"
        mono
        value={c.baseUrl}
        maxLength={500}
        placeholder={EXAMPLE_ADDRESS}
        onChange={(e) => {
          setC({ ...c, baseUrl: e.target.value });
        }}
      />
    </label>
  );
  const keyField = (
    <>
      {connection && (
        <label className="st-col">
          {t('API key')} <span className="hint">({keyState(connection)})</span>
          <Select
            value={keyAction}
            options={[
              { value: 'keep', label: t('Keep it (a new address drops it)') },
              { value: 'replace', label: t('Enter a new one') },
              { value: 'remove', label: t('Remove it') },
            ]}
            onChange={setKeyAction}
          />
        </label>
      )}
      {keyAction === 'replace' && (
        <label className="st-col">
          {connection ? t('New API key') : t('API key')}{' '}
          <span className="hint">{t('(stored sealed, never shown again)')}</span>
          {/* new-password and the password managers' own flags: "off" is ignored on password fields,
              and the browser then fills a saved password here and the account e-mail into the field before */}
          <TextInput
            type="password"
            autoComplete="new-password"
            data-1p-ignore
            data-lpignore="true"
            data-bwignore
            value={apiKey}
            maxLength={1000}
            onChange={(e) => {
              setApiKey(e.target.value);
            }}
          />
        </label>
      )}
    </>
  );
  const contextHint = t("(empty: the server's or {n})", { n: fmtInt(8192) });
  const contextField = (
    <label className="st-col">
      {t('Context tokens')} <span className="hint">{contextHint}</span>
      <TextInput
        autoComplete="off"
        inputMode="numeric"
        value={c.contextTokens}
        onChange={(e) => {
          setC({ ...c, contextTokens: e.target.value });
        }}
      />
    </label>
  );
  const modelFields = (
    <>
      <div className="form-row">
        <label className="st-col">
          {t('Default model')}
          <TextInput
            autoComplete="off"
            value={c.defaultModel}
            maxLength={200}
            aria-invalid={defaultLeftOut || undefined}
            onChange={(e) => {
              setC({ ...c, defaultModel: e.target.value });
            }}
          />
        </label>
        <label className="st-col">
          {t('Context tokens')} <span className="hint">{contextHint}</span>
          <TextInput
            autoComplete="off"
            inputMode="numeric"
            value={c.contextTokens}
            onChange={(e) => {
              setC({ ...c, contextTokens: e.target.value });
            }}
          />
        </label>
      </div>
      <label className="st-col">
        {t('Models offered')}{' '}
        <span className="hint">
          {t('(comma-separated patterns such as {example}; empty: every chat model)', { example: 'qwen3*' })}
        </span>
        <TextInput
          autoComplete="off"
          value={c.models}
          onChange={(e) => {
            setC({ ...c, models: e.target.value });
          }}
        />
      </label>
      {defaultLeftOut && (
        <p className="set-err" role="alert">
          {t(
            'The default model “{model}” fits none of the models offered. Add a pattern for it, or leave one of the two empty.',
            { model: c.defaultModel.trim() },
          )}
        </p>
      )}
    </>
  );
  return (
    <form
      className="adm-form"
      aria-label={t('Connection')}
      autoComplete="off"
      onSubmit={(e) => {
        e.preventDefault();
        if (!defaultLeftOut && !needsKey && !googleMissing) save();
      }}
    >
      {google ? (
        // Vertex AI: which project pays, where the data is processed, which models; no key
        <>
          <div className="form-row">
            {labelField}
            <label className="st-col">
              {t('Models')}
              <Select
                value={c.api}
                options={googleFamilies()}
                onChange={(api) => {
                  // each family has its own models: the other family's are of no use here
                  setC({
                    ...c,
                    api,
                    defaultModel: '',
                    models: knownModels('google', api)
                      .map((k) => k.id)
                      .join(', '),
                  });
                }}
              />
            </label>
          </div>
          <div className="form-row">
            <label className="st-col">
              {t('Google Cloud project')}
              <TextInput
                autoComplete="off"
                mono
                value={c.project}
                maxLength={30}
                placeholder={EXAMPLE_PROJECT}
                aria-invalid={(c.project.trim() !== '' && !projectOk) || undefined}
                onChange={(e) => {
                  setC({ ...c, project: e.target.value });
                }}
              />
            </label>
            <label className="st-col">
              {t('Location')}
              <TextInput
                autoComplete="off"
                mono
                list="google-locations"
                value={c.location}
                maxLength={40}
                placeholder={t('choose one: {examples}', { examples: 'europe-west4, eu, …' })}
                aria-invalid={(c.location.trim() !== '' && !locationOk) || undefined}
                onChange={(e) => {
                  setC({ ...c, location: e.target.value });
                }}
              />
            </label>
          </div>

          <datalist id="google-locations">
            {GOOGLE_LOCATIONS.map((l) => (
              <option key={l.value} value={l.value}>
                {t('{id} — {place}', { id: l.value, place: tm(l.place) })}
              </option>
            ))}
          </datalist>
          <p className="hint">
            <T
              text="The location decides where questions are processed; there is no default. Inside the EU: <c>{eu}</c> or a region such as <c>{region}</c>. <c>{global}</c> gives no say over where."
              params={{ eu: 'eu', region: 'europe-west4', global: 'global' }}
              c={<code />}
            />
          </p>
          {c.location.trim() === 'global' && (
            <p className="set-err" role="status">
              <T
                text="With “{global}” Google chooses where each request is processed. Pick a region or <c>{eu}</c> to keep it in one place."
                params={{ global: 'global', eu: 'eu' }}
                c={<code />}
              />
            </p>
          )}
          <ModelPicker
            known={knownModels('google', c.api)}
            patterns={false}
            models={c.models}
            defaultModel={c.defaultModel}
            emptyHint={t('Tick at least one, or type its id: Vertex AI has no list to read them from.')}
            onChange={(next) => {
              setC({ ...c, ...next });
            }}
          />
          <p className="hint">
            <T
              text="No key is stored: this instance asks Google for a short-lived token with its own credentials (workload identity on Google Cloud, or the credentials file its environment names), which need the role <c>{role}</c> on the project. Each person agrees before their data is sent."
              params={{ role: 'roles/aiplatform.user' }}
              c={<code />}
            />
          </p>
          {projectOk && locationOk && (
            <p className="hint conn-addr">
              <T
                text="Address: <c>{address}</c>"
                params={{ address: googleBaseUrl(c.project.trim(), c.location.trim(), c.api) }}
                c={<code />}
              />
            </p>
          )}
          <details className="conn-more">
            <summary>{t('More options')}</summary>
            {!connection && nameField}
            {contextField}
          </details>
        </>
      ) : provider === 'other' ? (
        // everything, as typed: nothing about the server is known
        <>
          <div className="form-row">
            {nameField}
            {labelField}
          </div>
          <label className="st-col">
            {t('API')}
            <Select
              value={c.api}
              options={apis()}
              onChange={(api) => {
                setC({ ...c, api });
              }}
            />
          </label>
          {addressField}
          <Switch
            label={t('A cloud service')}
            hint={t('A public address over https; people agree before their data is sent')}
            checked={c.cloud}
            onChange={(cloud) => {
              setC({ ...c, cloud });
            }}
          />
          {modelFields}
          {keyField}
        </>
      ) : provider === 'local' ? (
        <>
          <div className="form-row">
            {nameField}
            {labelField}
          </div>
          {addressField}
          <p className="hint">
            <T
              text="A private address on your network. Ollama answers at <c>{ollama}</c>, LM Studio at <c>{lmstudio}</c>."
              params={{ ollama: 'http://<host>:11434/v1', lmstudio: 'http://<host>:1234/v1' }}
              c={<code />}
            />
          </p>
          <details className="conn-more">
            <summary>{t('More options')}</summary>
            {modelFields}
            {keyField}
          </details>
        </>
      ) : (
        // the provider's own service: its label and key; the rest is known
        <>
          {labelField}
          {keyField}
          <ModelPicker
            known={knownModels(provider, c.api)}
            patterns
            models={c.models}
            defaultModel={c.defaultModel}
            emptyHint={t('With none chosen, every chat model {provider} lists is offered.', {
              provider: providerLabel(provider),
            })}
            onChange={(next) => {
              setC({ ...c, ...next });
            }}
          />
          <p className="hint">
            {t(
              '{provider} is a cloud service: each person agrees before their data is sent there, and long numbers are shortened first.',
              { provider: providerLabel(provider) },
            )}
            {/* the provider's terms: about the same thing, so in the same paragraph (no double margin) */}
            {prov.terms && (
              <>
                <br />
                {tm(prov.terms)}
              </>
            )}
          </p>
          <details className="conn-more">
            <summary>{t('More options')}</summary>
            {!connection && nameField}
            {addressField}
            {contextField}
          </details>
        </>
      )}
      <div className="set-actions">
        {onBack && (
          <Button variant="ghost" icon="left" onClick={onBack}>
            {t('Provider')}
          </Button>
        )}
        <Button onClick={onCancel}>{t('Cancel')}</Button>
        <Button
          type="submit"
          variant="primary"
          disabled={
            busy ||
            (!google && !c.baseUrl.trim()) ||
            (!connection && !c.name.trim()) ||
            defaultLeftOut ||
            needsKey ||
            googleMissing
          }
        >
          {t('Save')}
        </Button>
      </div>
    </form>
  );
}

/** How hard a tuned model thinks, in the language in force. */
function thinkOptions(): Option<string>[] {
  return [
    { value: '', label: t("The question's") },
    { value: 'off', label: tx('how hard the model thinks', 'Off') },
    { value: 'auto', label: t('Model default') },
    { value: 'low', label: tx('how hard the model thinks', 'Low') },
    { value: 'medium', label: tx('how hard the model thinks', 'Medium') },
    { value: 'high', label: tx('how hard the model thinks', 'High') },
  ];
}

/** The tools a tuned model gets, in the language in force. */
function toolsetOptions(): Option<string>[] {
  return [
    { value: '', label: t("The question's") },
    { value: 'full', label: tx('the set of tools a model gets', 'Full') },
    { value: 'compact', label: t('Compact (three tools)') },
  ];
}

/** A tuning's thinking level in words; a level this app doesn't know is shown as the server sent it. */
function thinking(level: string): string {
  switch (level) {
    case 'off':
      return t('thinking off');
    case 'auto':
      return t('thinking auto');
    case 'low':
      return t('thinking low');
    case 'medium':
      return t('thinking medium');
    case 'high':
      return t('thinking high');
    default:
      return t('thinking {level}', { level });
  }
}

/** A tuning in a line. */
function describe(tuning: ModelTuning): string {
  const parts: string[] = [];
  if (tuning.temperature !== undefined) parts.push(t('temperature {value}', { value: String(tuning.temperature) }));
  if (tuning.contextTokens !== undefined)
    parts.push(tn(tuning.contextTokens, '{n} token of context', '{n} tokens of context'));
  if (tuning.think) parts.push(thinking(tuning.think));
  if (tuning.toolset) parts.push(tuning.toolset === 'compact' ? t('compact tools') : t('full tools'));
  if (tuning.extraPrompt) parts.push(t('a note'));
  return parts.join(' · ');
}

export function Tuning() {
  const list = useTuning();
  const conns = useConnections();
  const [editing, setEditing] = useState<ModelTuning | null>(null);
  return (
    <div className="set-card">
      <div className="lbl">{t('Tuning per model')}</div>
      <p className="hint">
        {t(
          "Defaults for one model when a question doesn't set them, the context size to plan with, and a short note added after the instructions. No model is trained: these are settings.",
        )}
      </p>
      {list.isError && <ErrorText error={list.error} />}
      <ul className="set-list">
        {list.data?.map((tuning) => (
          <li key={`${tuning.connection}/${tuning.model}`}>
            <div className="set-li-main">
              <b>{tuning.model}</b>
              <span className="tag">{tuning.connection}</span>
              <span className="hint">{describe(tuning)}</span>
            </div>
            <Button
              size="sm"
              onClick={() => {
                setEditing(tuning);
              }}
            >
              {t('Edit')}
            </Button>
          </li>
        ))}
      </ul>
      {editing ? (
        <TuningForm
          key={`${editing.connection}/${editing.model}`}
          tuning={editing}
          connections={(conns.data ?? []).map((c) => c.name)}
          onDone={() => {
            setEditing(null);
          }}
        />
      ) : (
        <div className="set-actions">
          <Button
            variant="primary"
            onClick={() => {
              setEditing({ connection: conns.data?.[0]?.name ?? '', model: '', extraPrompt: '' });
            }}
          >
            {t('Tune a model')}
          </Button>
        </div>
      )}
    </div>
  );
}

function TuningForm({
  tuning,
  connections,
  onDone,
}: {
  tuning: ModelTuning;
  connections: string[];
  onDone: () => void;
}) {
  const put = usePutTuning();
  const [form, setForm] = useState({
    connection: tuning.connection,
    model: tuning.model,
    temperature: tuning.temperature === undefined ? '' : String(tuning.temperature),
    contextTokens: tuning.contextTokens === undefined ? '' : String(tuning.contextTokens),
    think: tuning.think ?? '',
    toolset: tuning.toolset ?? '',
    extraPrompt: tuning.extraPrompt,
  });
  const send = (body: ModelTuning, done: string) => {
    put.mutate(body, {
      onSuccess: () => {
        toast(done);
        onDone();
      },
      onError: fail,
    });
  };
  const save = () => {
    const body: ModelTuning = { connection: form.connection, model: form.model.trim(), extraPrompt: form.extraPrompt };
    if (form.temperature.trim()) body.temperature = Number(form.temperature.replace(',', '.'));
    if (form.contextTokens.trim()) body.contextTokens = Number(form.contextTokens);
    if (form.think) body.think = form.think as NonNullable<ModelTuning['think']>;
    if (form.toolset) body.toolset = form.toolset as NonNullable<ModelTuning['toolset']>;
    send(body, t('Saved the tuning of {model}', { model: body.model }));
  };
  return (
    <form
      className="adm-form"
      aria-label={t('Tuning')}
      autoComplete="off"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <div className="form-row">
        <label className="st-col">
          {t('Connection')}
          <Select
            value={form.connection}
            options={connections.map((c) => ({ value: c, label: c }))}
            onChange={(connection) => {
              setForm({ ...form, connection });
            }}
          />
        </label>
        <label className="st-col">
          {t('Model')}
          <TextInput
            autoComplete="off"
            value={form.model}
            maxLength={200}
            placeholder={EXAMPLE_MODEL}
            onChange={(e) => {
              setForm({ ...form, model: e.target.value });
            }}
          />
        </label>
      </div>
      <div className="form-row">
        <label className="st-col">
          {t('Temperature')} <span className="hint">{t('(0–2; empty: 0.2)')}</span>
          <TextInput
            autoComplete="off"
            inputMode="decimal"
            value={form.temperature}
            onChange={(e) => {
              setForm({ ...form, temperature: e.target.value });
            }}
          />
        </label>
        <label className="st-col">
          {t('Context tokens')}
          <TextInput
            autoComplete="off"
            inputMode="numeric"
            value={form.contextTokens}
            onChange={(e) => {
              setForm({ ...form, contextTokens: e.target.value });
            }}
          />
        </label>
      </div>
      <div className="form-row">
        <label className="st-col">
          {t('Thinking')}
          <Select
            value={form.think}
            options={thinkOptions()}
            onChange={(think) => {
              setForm({ ...form, think });
            }}
          />
        </label>
        <label className="st-col">
          {t('Tools')}
          <Select
            value={form.toolset}
            options={toolsetOptions()}
            onChange={(toolset) => {
              setForm({ ...form, toolset });
            }}
          />
        </label>
      </div>
      <label className="st-col">
        {t('Note for this model')}{' '}
        <span className="hint">
          {tn(
            1000,
            '(after the instructions, at most {n} character)',
            '(after the instructions, at most {n} characters)',
          )}
        </span>
        <textarea
          className="adm-text"
          rows={3}
          maxLength={1000}
          value={form.extraPrompt}
          onChange={(e) => {
            setForm({ ...form, extraPrompt: e.target.value });
          }}
        />
      </label>
      <div className="set-actions">
        {tuning.model && (
          <Button
            variant="danger"
            disabled={put.isPending}
            onClick={() => {
              send(
                { connection: tuning.connection, model: tuning.model, extraPrompt: '' },
                t('Removed the tuning of {model}', { model: tuning.model }),
              );
            }}
          >
            {t('Remove')}
          </Button>
        )}
        <Button onClick={onDone}>{t('Cancel')}</Button>
        <Button type="submit" variant="primary" disabled={put.isPending || !form.model.trim() || !form.connection}>
          {t('Save')}
        </Button>
      </div>
    </form>
  );
}
