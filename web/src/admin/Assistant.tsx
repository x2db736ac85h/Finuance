// Administration → Assistant (Phase 20): the connections and per-model tuning (ADR 0035), the
// instructions added to every system prompt, and the advice library the assistant searches
// (ADR 0034). Articles are markdown, shown with the chat's renderer; the starter articles arrive
// as drafts for an administrator to read and publish.

import { useState } from 'react';

import {
  useAddStarterAdvice,
  useAdviceArticle,
  useAdviceList,
  useConnections,
  useCreateAdvice,
  useDeleteAdvice,
  useInstanceSettings,
  usePutInstanceSettings,
  useUpdateAdvice,
  type AdviceArticle,
  type AdviceInput,
  type InstanceSettings,
} from '../api/hooks/admin';
import { Markdown } from '../assistant/md';
import { Connections, Tuning } from './AssistantConnections';
import { fmtDateTime } from '../lib/dates';
import { errorMessage } from '../lib/errors';
import { Button } from '../ui/Button';
import { Checkbox, Select, TextInput } from '../ui/inputs';
import { toast } from '../ui/toastStore';

const MAX_INSTRUCTIONS = 2000;

export function AssistantAdmin() {
  const [editing, setEditing] = useState<string | null>(null);
  return (
    <>
      <ModelChoice />
      <Connections />
      <Tuning />
      <Instructions />
      <Library editing={editing} onEdit={setEditing} />
      {editing && <ArticleEditor key={editing} id={editing === 'new' ? null : editing} onDone={setEditing} />}
    </>
  );
}

function ModelChoice() {
  const settings = useInstanceSettings();
  if (!settings.data)
    return <div className="set-card">{settings.isError ? errorMessage(settings.error) : 'Loading…'}</div>;
  return <ModelChoiceForm key={settings.data.version} doc={settings.data} />;
}

/**
 * Who picks the assistant's model (Phase 20 follow-ups): the administrator by default (everyone's
 * questions use the default connection and its default model), or each person.
 */
function ModelChoiceForm({ doc }: { doc: InstanceSettings }) {
  const put = usePutInstanceSettings();
  const conns = useConnections();
  const [choice, setChoice] = useState<'admin' | 'people'>(doc.assistant?.modelChoice ?? 'admin');
  const [conn, setConn] = useState(doc.assistant?.defaultConnection ?? '');
  // people choose how hard the model thinks unless this is off (Phase 27)
  const [freeThinking, setFreeThinking] = useState(!doc.assistant?.lockThinking);
  // how proposals are applied: each person's choice, or one mode for everyone (Phase 28)
  const [applyMode, setApplyMode] = useState<'' | 'auto' | 'manual'>(doc.assistant?.applyMode ?? '');
  const on = (conns.data ?? []).filter((c) => c.controls.enabled || c.name === conn);
  const unchanged =
    choice === (doc.assistant?.modelChoice ?? 'admin') &&
    conn === (doc.assistant?.defaultConnection ?? '') &&
    freeThinking === !doc.assistant?.lockThinking &&
    applyMode === (doc.assistant?.applyMode ?? '');
  return (
    <div className="set-card">
      <div className="lbl">Who picks the model</div>
      <p className="hint">
        The administrator: everyone's questions use the default connection and its default model, and photos its model
        for photos; people see which one but can't change it. Each person: people pick among the connections that are on
        and the models they offer.
      </p>
      <div className="form-row">
        <label className="st-col">
          Who picks
          <Select
            value={choice}
            options={[
              { value: 'admin', label: 'The administrator' },
              { value: 'people', label: 'Each person' },
            ]}
            onChange={setChoice}
          />
        </label>
        <label className="st-col">
          Default connection
          <Select
            value={conn}
            options={[
              { value: '', label: 'The first one that is on' },
              ...on.map((c) => ({ value: c.name, label: c.label })),
            ]}
            onChange={setConn}
          />
        </label>
      </div>
      <Checkbox
        label="People may change the thinking level (the button beside Send)"
        checked={freeThinking}
        onChange={setFreeThinking}
      />
      <p className="hint">
        Off: every question runs at the model’s default, which you set per model under a connection’s Models (Tune a
        model). More thinking is slower and, on a paid model, costs more.
      </p>
      <label className="st-col">
        How the assistant’s changes are applied
        <Select
          value={applyMode}
          options={[
            { value: '', label: 'Each person chooses auto or manual' },
            { value: 'manual', label: 'Manual for everyone: every change waits for a click' },
            { value: 'auto', label: 'Auto for everyone: changes are applied when the answer is complete' },
          ]}
          onChange={setApplyMode}
        />
      </label>
      <p className="hint">
        With a mode for everyone, people see it under the question field and can’t change it; the server refuses an
        automatic change in manual mode whatever a browser sends. Sharing with a shared group, a changed split and
        anything that takes a group or a category away wait for a click in both modes.
      </p>
      <div className="set-actions">
        <Button
          variant="primary"
          disabled={put.isPending || unchanged}
          onClick={() => {
            void put
              .mutateAsync({
                ...doc,
                // the lock is written only when it is on, so a document without it stays as it was
                assistant: {
                  ...withoutLock(doc.assistant),
                  modelChoice: choice,
                  defaultConnection: conn,
                  ...(freeThinking ? {} : { lockThinking: true }),
                  ...(applyMode ? { applyMode } : {}),
                },
              })
              .then(
                () => {
                  toast(choice === 'admin' ? 'Saved: you pick the model' : 'Saved: each person picks the model');
                },
                (e: unknown) => {
                  toast(errorMessage(e), { kind: 'error' });
                },
              );
          }}
        >
          Save
        </Button>
      </div>
    </div>
  );
}

/** The assistant's settings without the thinking lock and the mode for everyone (each is put back when it is set). */
function withoutLock(a: InstanceSettings['assistant']): NonNullable<InstanceSettings['assistant']> {
  const rest = { ...a };
  delete rest.lockThinking;
  delete rest.applyMode;
  return rest;
}

function Instructions() {
  const settings = useInstanceSettings();
  if (!settings.data)
    return <div className="set-card">{settings.isError ? errorMessage(settings.error) : 'Loading…'}</div>;
  return (
    <>
      <InstructionsForm key={settings.data.version} doc={settings.data} />
      <CloudNoteForm key={`note-${String(settings.data.version)}`} doc={settings.data} />
    </>
  );
}

const MAX_CLOUD_NOTE = 400;

/** What a cloud provider keeps, in the administrator's words: shown where a person agrees (26.5). */
function CloudNoteForm({ doc }: { doc: InstanceSettings }) {
  const put = usePutInstanceSettings();
  const [text, setText] = useState(doc.assistant?.cloudNote ?? '');
  return (
    <div className="set-card">
      <div className="lbl">What a cloud provider keeps</div>
      <p className="hint">
        One paragraph shown where a person agrees to a cloud connection: how long the provider keeps questions, whether
        it logs them, what you switched off. Finuance can't know this; you can. Empty: nothing is shown.
      </p>
      <textarea
        className="adm-text"
        aria-label="What a cloud provider keeps"
        rows={3}
        maxLength={MAX_CLOUD_NOTE}
        value={text}
        placeholder="e.g. Google keeps prompts for up to 30 days for abuse monitoring; caching is switched off."
        onChange={(e) => {
          setText(e.target.value.replace(/[\r\n]+/g, ' '));
        }}
      />
      <div className="set-actions">
        <span className="hint">
          {text.length} / {MAX_CLOUD_NOTE}
        </span>
        <Button
          variant="primary"
          disabled={put.isPending || text === (doc.assistant?.cloudNote ?? '')}
          onClick={() => {
            void put.mutateAsync({ ...doc, assistant: { ...doc.assistant, cloudNote: text.trim() } }).then(
              () => {
                toast('Saved the note');
              },
              (e: unknown) => {
                toast(errorMessage(e), { kind: 'error' });
              },
            );
          }}
        >
          Save
        </Button>
      </div>
    </div>
  );
}

function InstructionsForm({ doc }: { doc: InstanceSettings }) {
  const put = usePutInstanceSettings();
  const [text, setText] = useState(doc.assistant?.instructions ?? '');
  return (
    <div className="set-card">
      <div className="lbl">Instructions for the assistant</div>
      <p className="hint">
        Added to every question's instructions on this instance, after the app's own rules (which they can't change): a
        tone, a language, articles to point to. Every user's model reads them.
      </p>
      <textarea
        className="adm-text"
        aria-label="Instructions for the assistant"
        rows={5}
        maxLength={MAX_INSTRUCTIONS}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
        }}
      />
      <div className="set-actions">
        <span className="hint">
          {text.length} / {MAX_INSTRUCTIONS}
        </span>
        <Button
          variant="primary"
          disabled={put.isPending || text === (doc.assistant?.instructions ?? '')}
          onClick={() => {
            void put.mutateAsync({ ...doc, assistant: { ...doc.assistant, instructions: text.trim() } }).then(
              () => {
                toast('Saved the instructions');
              },
              (e: unknown) => {
                toast(errorMessage(e), { kind: 'error' });
              },
            );
          }}
        >
          Save
        </Button>
      </div>
    </div>
  );
}

function Library({ editing, onEdit }: { editing: string | null; onEdit: (id: string | null) => void }) {
  const list = useAdviceList();
  const starter = useAddStarterAdvice();
  return (
    <div className="set-card">
      <div className="lbl">Advice library</div>
      <p className="hint">
        Short articles the assistant searches for general money questions and names in its answer. Only published ones
        are found. They are general information, not financial advice; the starter articles say so at the end.
      </p>
      {list.isError && <p className="set-err">{errorMessage(list.error)}</p>}
      {list.data?.length === 0 && <p className="hint">No articles yet.</p>}
      <ul className="set-list">
        {list.data?.map((a) => (
          <li key={a.id} className={editing === a.id ? 'on' : undefined}>
            <div className="set-li-main">
              <b>{a.title}</b>
              <span className="tag">{a.language}</span>
              <span className="tag src">{a.status === 'published' ? 'Published' : 'Draft'}</span>
              <span className="hint">
                {a.slug} · {a.bodyLength.toLocaleString()} characters · changed {fmtDateTime(a.updatedAt)}
              </span>
            </div>
            <Button
              size="sm"
              onClick={() => {
                onEdit(a.id);
              }}
            >
              Edit
            </Button>
          </li>
        ))}
      </ul>
      <div className="set-actions">
        <Button
          disabled={starter.isPending}
          onClick={() => {
            starter.mutate(undefined, {
              onSuccess: (r) => {
                toast(
                  r.added
                    ? `Added ${String(r.added)} starter articles as drafts`
                    : 'Every starter article is in the library already',
                );
              },
              onError: (e) => {
                toast(errorMessage(e), { kind: 'error' });
              },
            });
          }}
        >
          Add the starter articles
        </Button>
        <Button
          variant="primary"
          onClick={() => {
            onEdit('new');
          }}
        >
          New article
        </Button>
      </div>
    </div>
  );
}

const EMPTY: AdviceInput = { slug: '', language: 'en', title: '', body: '', tags: [], status: 'draft' };

function ArticleEditor({ id, onDone }: { id: string | null; onDone: (id: string | null) => void }) {
  const article = useAdviceArticle(id);
  if (id && !article.data)
    return <div className="set-card">{article.isError ? errorMessage(article.error) : 'Loading…'}</div>;
  return <ArticleForm article={article.data} onDone={onDone} />;
}

function slugOf(title: string): string {
  return title
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

function ArticleForm({ article, onDone }: { article: AdviceArticle | undefined; onDone: (id: string | null) => void }) {
  const create = useCreateAdvice();
  const update = useUpdateAdvice();
  const del = useDeleteAdvice();
  const [a, setA] = useState<AdviceInput>(article ? { ...article } : EMPTY);
  const [tags, setTags] = useState((article?.tags ?? []).join(', '));
  const [preview, setPreview] = useState(false);
  const busy = create.isPending || update.isPending || del.isPending;
  const fail = (e: unknown) => {
    toast(errorMessage(e), { kind: 'error' });
  };
  const save = () => {
    const body: AdviceInput = {
      slug: a.slug || slugOf(a.title),
      language: a.language,
      title: a.title,
      body: a.body,
      status: a.status,
      tags: tags
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean),
    };
    if (article) {
      update.mutate(
        { id: article.id, version: article.version, ...body },
        {
          onSuccess: () => {
            toast(`Saved ${body.title}`);
            onDone(null);
          },
          onError: fail,
        },
      );
    } else {
      create.mutate(body, {
        onSuccess: () => {
          toast(`Saved ${body.title}`);
          onDone(null);
        },
        onError: fail,
      });
    }
  };
  return (
    <form
      className="set-card"
      aria-label="Article"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <div className="lbl">{article ? `Edit ${article.title}` : 'New article'}</div>
      <label className="st-col">
        Title
        <TextInput
          value={a.title}
          maxLength={200}
          onChange={(e) => {
            setA({ ...a, title: e.target.value });
          }}
        />
      </label>
      <div className="form-row">
        <label className="st-col">
          Address (slug)
          <TextInput
            mono
            value={a.slug}
            placeholder={slugOf(a.title)}
            maxLength={64}
            onChange={(e) => {
              setA({ ...a, slug: e.target.value });
            }}
          />
        </label>
        <label className="st-col">
          Language
          <TextInput
            value={a.language}
            maxLength={2}
            onChange={(e) => {
              setA({ ...a, language: e.target.value.toLowerCase() });
            }}
          />
        </label>
        <label className="st-col">
          Status
          <Select
            value={a.status}
            options={[
              { value: 'draft', label: 'Draft' },
              { value: 'published', label: 'Published' },
            ]}
            onChange={(status) => {
              setA({ ...a, status });
            }}
          />
        </label>
      </div>
      <label className="st-col">
        Tags <span className="hint">(comma-separated, searched like the title)</span>
        <TextInput
          value={tags}
          onChange={(e) => {
            setTags(e.target.value);
          }}
        />
      </label>
      <div className="set-actions adm-toolbar">
        <span className="lbl">Text (markdown)</span>
        <Button
          onClick={() => {
            setPreview(!preview);
          }}
        >
          {preview ? 'Edit the text' : 'Preview'}
        </Button>
      </div>
      {preview ? (
        <div className="advice-body adm-preview">
          <Markdown text={a.body} />
        </div>
      ) : (
        <textarea
          className="adm-text"
          aria-label="Text (markdown)"
          rows={14}
          maxLength={20000}
          value={a.body}
          onChange={(e) => {
            setA({ ...a, body: e.target.value });
          }}
        />
      )}
      <div className="set-actions">
        {article && (
          <Button
            variant="danger"
            disabled={busy}
            onClick={() => {
              del.mutate(article.id, {
                onSuccess: () => {
                  toast(`Deleted ${article.title}`);
                  onDone(null);
                },
                onError: fail,
              });
            }}
          >
            Delete
          </Button>
        )}
        <Button
          onClick={() => {
            onDone(null);
          }}
        >
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={busy || !a.title.trim()}>
          Save
        </Button>
      </div>
    </form>
  );
}
