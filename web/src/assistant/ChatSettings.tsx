// The assistant's settings inside the panel (legacy connForm, PLAN task 13.7). The server address is
// instance config, so the user picks a connection and a model; the rest are the legacy run
// settings (saved in the preferences) and the chat retention (a server setting).

import { useState } from 'react';
import { Link } from 'react-router';

import {
  useAssistantSettings,
  useRefreshStatus,
  useRequestDigest,
  useSaveAssistantSettings,
  type AssistantConnection,
  type AssistantSettings,
  type AssistantStatus,
} from '../api/hooks/assistant';
import { useMe, useMeta } from '../api/hooks/me';
import type { Schemas } from '../api/client';
import { msg, t, tm, tn, tx, type Msg } from '../i18n/core';
import { T } from '../i18n/T';
import { errorDetails, errorMessage } from '../lib/errors';
import { browserTimeZone, fmtDateTime } from '../lib/dates';
import { fmtInt } from '../lib/format';
import { aiToast as toast, errorToast } from '../ui/toastStore';
import { THINKING, type AiPrefs, type Thinking } from '../stores/prefs';
import { useUi } from '../stores/uiStore';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { Segmented, StepSlider, Switch, type Step } from '../ui/Controls';
import { Select, type Option } from '../ui/inputs';
import { fixFor } from './errors';
import { AUTO_APPLY_MAX_ROWS, useApplyMode } from './mode';
import { cloudWhere } from './cloud';
import { ErrorBubble } from './ErrorBubble';

/**
 * The connection and model the panel uses: the saved choice when offered, else the defaults. When
 * the administrator picks (status.choice admin), the default connection and its default model, the
 * only ones the server uses then.
 */
export function pick(status: AssistantStatus | undefined, ai: Pick<AiPrefs, 'connection' | 'model'>) {
  const conns = status?.connections ?? [];
  if (status?.choice === 'admin') {
    const conn = conns[0];
    return conn ? { conn, model: conn.defaultModel ?? '' } : { conn: undefined, model: '' };
  }
  const conn = conns.find((c) => c.name === ai.connection) ?? conns[0];
  if (!conn) return { conn: undefined, model: '' };
  const offered =
    conn.models.some((m) => m.id === ai.model) || (!conn.reachable && ai.model !== '' && conn.name === ai.connection);
  return { conn, model: offered ? ai.model : (conn.defaultModel ?? '') };
}

/** Whether questions with photos can be asked: the model reads images, or the connection's model for photos does. */
export function readsPhotos(conn: AssistantConnection | undefined, model: string): boolean {
  if (!conn) return false;
  const can = (id: string | undefined) => !!id && (conn.models.find((m) => m.id === id)?.vision ?? false);
  return can(model) || can(conn.photoModel);
}

/** The server's message about a connection it can't reach, with the advice for its kind. */
const unreachable = (error: NonNullable<AssistantConnection['error']>) =>
  `${error.message} ${fixFor(error.kind) ?? ''}`.trim();

/** What a check of the connection found, as a line under Test. */
export function testLine(conn: AssistantConnection): { ok: boolean; text: string } {
  if (!conn.reachable) {
    return {
      ok: false,
      text: conn.error
        ? t("Can't reach {label}: {error}", { label: conn.label, error: unreachable(conn.error) })
        : t("Can't reach {label}: no answer", { label: conn.label }),
    };
  }
  const parts = [t('Connected to {label}', { label: conn.label }), tn(conn.models.length, '{n} model', '{n} models')];
  if (conn.latencyMs !== undefined) parts.push(t('{ms} ms', { ms: fmtInt(conn.latencyMs) }));
  return { ok: true, text: parts.join(' · ') };
}

/** Options of a segmented control, their words translated when drawn. */
const shown = <V extends string>(options: readonly { value: V; label: Msg; title: Msg }[]) =>
  options.map((o) => ({ value: o.value, label: tm(o.label), title: tm(o.title) }));

const MODES = [
  { value: 'auto', label: msg('Auto'), title: msg("Calls tools, and falls back to plan mode when the model can't") },
  { value: 'tools', label: msg('Tools'), title: msg('The model calls the lookups itself') },
  { value: 'plan', label: msg('Plan'), title: msg('Plan & answer: works with any model') },
] as const;
/** A thinking level's short label; "Off" and the others in the sense the administration's page gives them. */
const thinkLabel = (level: Thinking): string =>
  ({
    off: tx('how hard the model thinks', 'Off'),
    auto: t('Default'),
    low: tx('how hard the model thinks', 'Low'),
    medium: tx('how hard the model thinks, shortened for room', 'Med'),
    high: tx('how hard the model thinks', 'High'),
  })[level];
const thinkTitle = (level: Thinking): string =>
  ({
    off: t('Off: the fastest answers'),
    auto: t("The model's own default"),
    low: tx('how hard the model thinks', 'Low'),
    medium: tx('how hard the model thinks', 'Medium'),
    high: t('High: slowest, best on hard questions'),
  })[level];
const SCOPES = [
  { value: 'all', label: msg('All data'), title: msg('Everything you imported') },
  {
    value: 'view',
    label: msg('Current view'),
    title: msg('Only the table view in front of you (its filters and period)'),
  },
] as const;
const ROWS: Step<string>[] = ['10', '25', '50'].map((v) => ({ value: v, label: v }));
/** How long chats are kept: a week at most, or until deleted. */
const retention = (): Step<string>[] => [
  ...[1, 2, 3, 4, 5, 6, 7].map((d) => ({ value: String(d), label: tn(d, '{n} day', '{n} days') })),
  { value: 'forever', label: t('Until deleted') },
];

type Props = {
  status: AssistantStatus | undefined;
  /** Asks for consent before a cloud connection is used. */
  onCloud: (c: AssistantConnection) => void;
  onDone: () => void;
};

type Digest = Schemas['AssistantDigest'];
const SCHEDULES: { value: string; label: Msg }[] = [
  { value: 'off', label: msg('Off') },
  { value: 'daily', label: msg('Every day') },
  { value: 'weekly', label: msg('Every week') },
];
const WEEKDAYS: Msg[] = [
  msg('Monday'),
  msg('Tuesday'),
  msg('Wednesday'),
  msg('Thursday'),
  msg('Friday'),
  msg('Saturday'),
  msg('Sunday'),
];
/** Options whose words are translated when drawn. */
const options = (list: readonly { value: string; label: Msg }[]): Option<string>[] =>
  list.map((o) => ({ value: o.value, label: tm(o.label) }));
const HOURS: Option<string>[] = Array.from({ length: 24 }, (_, h) => ({
  value: String(h),
  label: `${String(h).padStart(2, '0')}:00`,
}));

/** The digest (ADR 0033): written in the background with the connection and model chosen here,
 * at an hour of the browser's time zone; its proposals wait in its chat. */
function DigestSettings({
  settings,
  connection,
  model,
  disabled,
  onSave,
}: {
  settings: AssistantSettings;
  connection: string;
  model: string;
  disabled: boolean;
  onSave: (s: AssistantSettings) => void;
}) {
  const me = useMe();
  const now = useRequestDigest();
  const d: Digest = settings.digest ?? {
    schedule: 'off',
    hour: 7,
    weekday: 1,
    timeZone: browserTimeZone(),
    connection: '',
    model: '',
  };
  const save = (change: Partial<Digest>) => {
    onSave({
      ...settings,
      digest: { ...d, ...change, connection, model, timeZone: browserTimeZone() },
    });
  };
  const limit = me.data?.limits.assistantTokensPerDay ?? 0;
  return (
    <fieldset className="auto-apply digest" disabled={disabled}>
      <legend>{t('Digest')}</legend>
      <p className="hint">{t('A short summary written in the background. Its proposals wait in its chat.')}</p>
      <label>
        {t('How often')}
        <Select
          value={d.schedule}
          options={options(SCHEDULES)}
          onChange={(schedule) => {
            save({ schedule: schedule as Digest['schedule'] });
          }}
        />
      </label>
      {d.schedule === 'weekly' && (
        <label>
          {tx('the day of the week a digest is written', 'On')}
          <Select
            value={String(d.weekday)}
            options={WEEKDAYS.map((day, i) => ({ value: String(i + 1), label: tm(day) }))}
            onChange={(v) => {
              save({ weekday: Number(v) });
            }}
          />
        </label>
      )}
      {d.schedule !== 'off' && (
        <label>
          {tx('the hour a digest is written', 'At')}
          <Select
            value={String(d.hour)}
            options={HOURS}
            onChange={(v) => {
              save({ hour: Number(v) });
            }}
          />
        </label>
      )}
      {settings.digestNextAt && (
        <p className="hint">
          {d.model
            ? t('Next one {when}, with {model}.', { when: fmtDateTime(settings.digestNextAt), model: d.model })
            : t('Next one {when}, with the default model.', { when: fmtDateTime(settings.digestNextAt) })}
        </p>
      )}
      <div className="row2">
        <Button
          size="sm"
          icon="ai"
          disabled={now.isPending}
          onClick={() => {
            now.mutate(undefined, {
              onSuccess: () => {
                toast(t('A digest is being written. The bell tells you when it is ready.'));
              },
              onError: (e) => {
                errorToast(e, undefined, { icon: 'ai' });
              },
            });
          }}
        >
          {t('Write one now')}
        </Button>
      </div>
      {limit > 0 && (
        <p className="hint">
          {tn(limit, 'Used today: {used} of {n} token.', 'Used today: {used} of {n} tokens.', {
            used: fmtInt(settings.tokensToday ?? 0),
          })}
        </p>
      )}
    </fieldset>
  );
}

export function ChatSettings({ status, onCloud, onDone }: Props) {
  const ai = useUi((s) => s.ai);
  const setAi = useUi((s) => s.setAi);
  const settings = useAssistantSettings();
  const save = useSaveAssistantSettings();
  const refresh = useRefreshStatus();
  const meta = useMeta();
  const { conn, model } = pick(status, ai);
  const locked = status?.choice === 'admin';
  const thinkingLocked = status?.thinkingLocked === true;
  const applyMode = useApplyMode(true);
  const [tested, setTested] = useState(false);
  const line = conn ? testLine(conn) : undefined;
  const consented = !!conn && (settings.data?.cloudConsent ?? []).includes(conn.name);
  const info = conn?.models.find((m) => m.id === model);
  const testButton = (
    <Button
      size="sm"
      icon="plug"
      title={t('Check the model servers again')}
      disabled={refresh.isPending}
      onClick={() => {
        setTested(true);
        refresh.mutate();
      }}
    >
      {tx('a button: try the connection now', 'Test')}
    </Button>
  );
  const kept = settings.data
    ? settings.data.retentionDays === null
      ? 'forever'
      : String(settings.data.retentionDays)
    : '2';

  return (
    <div className="conn">
      <h3>
        <Icon name="notepad" />
        {t('Assistant settings')}
      </h3>
      <section className="conn-sec" aria-label={t('Model')}>
        <h4>
          <Icon name="chip" />
          {t('Model')}
        </h4>
        {locked ? (
          <div className="conn-locked">
            <span>
              <b>{conn?.label ?? t('No connection')}</b>
              {model ? ` · ${model}` : ''}
            </span>
            <span className="hint">{t('Set by your administrator.')}</span>
          </div>
        ) : (
          <>
            <label>
              {t('Connection')}
              <Select
                value={conn?.name ?? ''}
                options={(status?.connections ?? []).map((c) => ({
                  value: c.name,
                  label: c.cloud ? t('{label} (cloud)', { label: c.label }) : c.label,
                }))}
                onChange={(name) => {
                  const c = status?.connections.find((x) => x.name === name);
                  setAi({ connection: name, model: '' });
                  if (c?.cloud && !(settings.data?.cloudConsent ?? []).includes(c.name)) onCloud(c);
                }}
              />
            </label>
            <label>
              {t('Model')}
              <div className="row2 nowrap">
                {conn && conn.models.length > 0 ? (
                  <Select
                    value={model}
                    options={conn.models.map((m) => ({
                      value: m.id,
                      label: m.tools ? m.id : t('{model} (plan mode)', { model: m.id }),
                    }))}
                    onChange={(id) => {
                      setAi({ connection: conn.name, model: id });
                    }}
                  />
                ) : (
                  <span className="hint">
                    {conn?.reachable ? t('This server offers no chat model. Load one first.') : t('Not connected.')}
                  </span>
                )}
              </div>
            </label>
          </>
        )}
        {/* Test and what it found on one line (28.31): a success in words, a failure as an Error button
          whose bubble holds the whole message; the result stays until the next Test */}
        <div className="conn-test">
          {testButton}
          <span role="status" className="conn-test-r">
            {tested ? (
              refresh.isPending ? (
                <span className="hint">{t('Checking…')}</span>
              ) : refresh.isError ? (
                <ErrorBubble
                  title={t("Couldn't check")}
                  text={errorMessage(refresh.error)}
                  details={errorDetails(refresh.error)}
                />
              ) : conn && line ? (
                line.ok ? (
                  <span className="conn-ok" title={line.text}>
                    ✓ {line.text}
                  </span>
                ) : (
                  <ErrorBubble title={t("Can't reach {label}", { label: conn.label })} text={line.text} />
                )
              ) : null
            ) : conn?.error ? (
              <ErrorBubble title={t("Can't reach {label}", { label: conn.label })} text={unreachable(conn.error)} />
            ) : null}
          </span>
        </div>
        {info?.loaded === false && <p className="hint">{t('Not loaded yet: the first answer takes longer.')}</p>}
      </section>
      {/* how it answers: few named options side by side, a number of rows on a slider (Phase 28) */}
      <section className="conn-sec" aria-label={t('Answers')}>
        <h4>
          <Icon name="database" />
          {t('Answers')}
        </h4>
        <Segmented
          label={t('Looks things up')}
          value={ai.mode}
          options={shown(MODES)}
          onChange={(mode) => {
            setAi({ mode });
          }}
        />
        <Segmented
          label={t('Thinking')}
          value={ai.thinking}
          options={THINKING.map((level) => ({
            value: level,
            label: thinkLabel(level),
            title: thinkTitle(level),
          }))}
          disabled={thinkingLocked}
          onChange={(thinking) => {
            setAi({ thinking });
          }}
        />
        {thinkingLocked && <p className="hint">{t('Set by the administrator.')}</p>}
        {info?.reasoning === 'none' && ai.thinking !== 'auto' && (
          <p className="hint">{t('No thinking control for this model.')}</p>
        )}
        <Segmented
          label={t('Data')}
          value={ai.scope}
          options={shown(SCOPES)}
          onChange={(scope) => {
            setAi({ scope });
          }}
        />
        <StepSlider
          label={t('Rows per lookup, at most')}
          steps={ROWS}
          value={String(Math.min(ai.maxRows, 50))}
          onChange={(v) => {
            setAi({ maxRows: Number(v) });
          }}
        />
      </section>
      <section className="conn-sec" aria-label={t('Changes')}>
        <h4>
          <Icon name="bolt" />
          {t('Changes')}
        </h4>
        <Switch
          label={t('Apply changes automatically')}
          hint={
            applyMode.locked
              ? t('Set by the administrator.')
              : tn(
                  AUTO_APPLY_MAX_ROWS,
                  'Up to {n} transaction; sharing, splits and removals always wait. Alt+A.',
                  'Up to {n} transactions; sharing, splits and removals always wait. Alt+A.',
                )
          }
          checked={applyMode.mode === 'auto'}
          disabled={!applyMode.ready}
          onChange={(on) => {
            applyMode.set(on ? 'auto' : 'manual');
          }}
        />
      </section>
      {/* the memory: the files are in Settings → Profile; here only whether the assistant may add to them */}
      <section className="conn-sec" aria-label={t('Memory and chats')}>
        <h4>
          <Icon name="archive" />
          {t('Memory and chats')}
        </h4>
        <Switch
          label={t('Remember things by itself')}
          hint={
            settings.data?.memory && !settings.data.memory.enabled ? (
              <T
                text="Off: you add each line with a click. The files are in <a>Settings → Profile</a> (switched off there)."
                a={<Link to="/settings/profile#memory" />}
              />
            ) : (
              <T
                text="Off: you add each line with a click. The files are in <a>Settings → Profile</a>."
                a={<Link to="/settings/profile#memory" />}
              />
            )
          }
          checked={settings.data?.memory?.auto ?? false}
          disabled={!settings.data || save.isPending}
          onChange={(on) => {
            if (!settings.data) return;
            const m = settings.data.memory ?? { enabled: true, auto: false };
            save.mutate({ ...settings.data, memory: { ...m, auto: on } });
          }}
        />
        <StepSlider
          label={t('Keep chats')}
          steps={retention()}
          value={kept}
          disabled={!settings.data || save.isPending}
          onChange={(v) => {
            if (!settings.data) return;
            save.mutate({ ...settings.data, retentionDays: v === 'forever' ? null : Number(v) });
          }}
        />
        {kept === 'forever' && (
          <div className="conn-err" role="note">
            {t('Chats are kept until you delete them, with what the assistant looked up.')}
          </div>
        )}
      </section>
      {meta.data?.features.assistantDigests && settings.data && (
        <DigestSettings
          settings={settings.data}
          connection={conn?.name ?? ''}
          model={model}
          disabled={save.isPending}
          onSave={(s) => {
            save.mutate(s);
          }}
        />
      )}
      {conn?.cloud && (
        <p className="hint">
          <Icon name="lock" />
          {consented ? (
            <>
              {cloudWhere(conn) ? (
                <T
                  text="Your questions and what the model looks up go to <b>{label}</b> ({where})."
                  params={{ label: conn.label, where: cloudWhere(conn) }}
                  b={<b />}
                />
              ) : (
                <T
                  text="Your questions and what the model looks up go to <b>{label}</b>."
                  params={{ label: conn.label }}
                  b={<b />}
                />
              )}{' '}
              <button
                type="button"
                className="link"
                onClick={() => {
                  if (settings.data)
                    save.mutate({
                      ...settings.data,
                      cloudConsent: settings.data.cloudConsent.filter((n) => n !== conn.name),
                    });
                }}
              >
                {t('Withdraw')}
              </button>
            </>
          ) : cloudWhere(conn) ? (
            <T
              text="<b>{label}</b> is a cloud service ({where}): it needs your agreement first."
              params={{ label: conn.label, where: cloudWhere(conn) }}
              b={<b />}
            />
          ) : (
            <T
              text="<b>{label}</b> is a cloud service: it needs your agreement first."
              params={{ label: conn.label }}
              b={<b />}
            />
          )}
        </p>
      )}
      {!conn?.cloud && (
        <p className="hint">
          <Icon name="lock" /> {t("Runs on your administrator's server and gets only what it looks up.")}
        </p>
      )}
      <div className="row2">
        <Button variant="primary" onClick={onDone}>
          {t('Done')}
        </Button>
      </div>
    </div>
  );
}
