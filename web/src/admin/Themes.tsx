// Administration → Colour themes (Phase 19, ADR 0026): themes made here start as drafts; an
// approved theme is offered to everyone next to the four built-in ones. Approval needs every text
// colour to reach WCAG AA (4.5:1) on its surfaces in both variants, checked here while editing and
// again by the server. Themes are colours only (hex), never CSS.

import { useState } from 'react';

import {
  useAdminThemes,
  useCreateTheme,
  useDeleteTheme,
  useSetThemeStatus,
  useUpdateTheme,
  type AdminTheme,
} from '../api/hooks/admin';
import { ApiError } from '../api/client';
import { msg, t, tm, tn, type Msg } from '../i18n/core';
import { errorMessage } from '../lib/errors';
import { BUILTIN_THEMES, completeTokens, contrastReport, type Mode, type ThemeTokens } from '../styles/themes';
import { Button } from '../ui/Button';
import { Select, TextInput } from '../ui/inputs';
import { ThemeColours } from '../ui/ThemeColours';
import { toast } from '../ui/toastStore';

/** A theme's state, shown with tm(). */
const STATUS: Record<AdminTheme['status'], Msg> = {
  draft: msg('draft'),
  approved: msg('offered to everyone'),
  retired: msg('retired'),
};

function slugOf(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
}

export function ThemesAdmin() {
  const themes = useAdminThemes();
  const [editing, setEditing] = useState<string | null>(null);
  const current = themes.data?.find((th) => th.id === editing);
  return (
    <>
      <NewTheme onCreated={setEditing} />
      <div className="set-card">
        <div className="lbl">{t('Themes made here')}</div>
        {themes.isError && <p className="set-err">{errorMessage(themes.error)}</p>}
        {themes.data?.length === 0 && <p className="hint">{t('None yet. Start one from a built-in theme above.')}</p>}
        <ul className="set-list">
          {themes.data?.map((th) => (
            <ThemeRow key={th.id} theme={th} editing={editing === th.id} onEdit={setEditing} />
          ))}
        </ul>
      </div>
      {current && <ThemeEditor key={`${current.id}:${String(current.version)}`} theme={current} />}
    </>
  );
}

function NewTheme({ onCreated }: { onCreated: (id: string) => void }) {
  const create = useCreateTheme();
  const [base, setBase] = useState('indigo');
  const [name, setName] = useState('');
  const submit = () => {
    const from = BUILTIN_THEMES.find((th) => th.id === base) ?? BUILTIN_THEMES[0];
    if (!from) return;
    create.mutate(
      { slug: slugOf(name), name: name.trim(), basedOn: from.id as 'indigo', tokens: structuredClone(from.tokens) },
      {
        onSuccess: (made) => {
          setName('');
          onCreated(made.id);
          toast(t('Created the draft {name}', { name: made.name }));
        },
        onError: (e) => {
          toast(errorMessage(e), { kind: 'error' });
        },
      },
    );
  };
  return (
    <form
      className="set-card"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <div className="lbl">{t('New theme')}</div>
      <p className="hint">
        {t('Start from a built-in theme and change its colours. Users only see it once you approve it.')}
      </p>
      <div className="form-row">
        <label className="st-col">
          {t('Start from')}
          <Select
            value={base}
            options={BUILTIN_THEMES.map((th) => ({ value: th.id, label: th.name }))}
            onChange={setBase}
          />
        </label>
        <label className="st-col">
          {t('Name')}
          <TextInput
            value={name}
            maxLength={40}
            onChange={(e) => {
              setName(e.target.value);
            }}
          />
        </label>
        <Button type="submit" variant="primary" disabled={!slugOf(name) || create.isPending}>
          {t('Create draft')}
        </Button>
      </div>
    </form>
  );
}

function ThemeRow({
  theme,
  editing,
  onEdit,
}: {
  theme: AdminTheme;
  editing: boolean;
  onEdit: (id: string | null) => void;
}) {
  const status = useSetThemeStatus();
  const del = useDeleteTheme();
  const fail = (e: unknown) => {
    toast(errorMessage(e), { kind: 'error' });
  };
  const set = (to: AdminTheme['status'], done: string) => {
    status.mutate(
      { id: theme.id, body: { version: theme.version, status: to } },
      {
        onSuccess: () => {
          toast(done);
        },
        onError: fail,
      },
    );
  };
  return (
    <li>
      <div className="set-li-main">
        <b>{theme.name}</b>
        <span className="tag src">{tm(STATUS[theme.status])}</span>
        <span className="hint">
          {t('id {slug} · from {theme}', {
            slug: theme.slug,
            theme: BUILTIN_THEMES.find((b) => b.id === theme.basedOn)?.name ?? theme.basedOn,
          })}
        </span>
      </div>
      <Button
        size="sm"
        onClick={() => {
          onEdit(editing ? null : theme.id);
        }}
      >
        {editing ? t('Close') : t('Edit')}
      </Button>
      {theme.status === 'draft' && (
        <Button
          size="sm"
          variant="danger"
          onClick={() => {
            // mutateAsync: the refetch removes this row, and mutate()'s callbacks would be dropped with it
            void del.mutateAsync(theme.id).then(() => {
              toast(t('Deleted the draft {name}', { name: theme.name }));
            }, fail);
          }}
        >
          {t('Delete')}
        </Button>
      )}
      {theme.status === 'approved' && (
        <Button
          size="sm"
          onClick={() => {
            set('retired', t('Retired {name}; its users go back to the default theme', { name: theme.name }));
          }}
        >
          {t('Retire')}
        </Button>
      )}
      {theme.status === 'retired' && (
        <Button
          size="sm"
          onClick={() => {
            set('draft', t('{name} is a draft again', { name: theme.name }));
          }}
        >
          {t('Back to draft')}
        </Button>
      )}
    </li>
  );
}

function ThemeEditor({ theme }: { theme: AdminTheme }) {
  const update = useUpdateTheme();
  const status = useSetThemeStatus();
  const [name, setName] = useState(theme.name);
  const [tokens, setTokens] = useState<ThemeTokens>(() => structuredClone(theme.tokens));
  const [dirty, setDirty] = useState(false);
  const report = contrastReport(tokens);
  const failing = report.filter((r) => !r.ok);
  const valid = completeTokens(tokens);
  const set = (mode: Mode, key: string, value: string) => {
    setTokens({ ...tokens, [mode]: { ...tokens[mode], [key]: value.trim().toLowerCase() } });
    setDirty(true);
  };
  const fail = (e: unknown) => {
    if (e instanceof ApiError && e.problem.contrast?.length) {
      toast(
        tn(
          e.problem.contrast.length,
          '{n} colour pair is too hard to read; see the report below.',
          '{n} colour pairs are too hard to read; see the report below.',
        ),
        { kind: 'error' },
      );
      return;
    }
    toast(errorMessage(e), { kind: 'error' });
  };
  const save = () => {
    // mutateAsync: the new version remounts the editor, and mutate()'s callbacks would be dropped
    void update.mutateAsync({ id: theme.id, body: { version: theme.version, name: name.trim(), tokens } }).then(() => {
      toast(t('Saved {name}', { name }));
    }, fail);
  };
  return (
    <div className="set-card">
      <div className="lbl">{t('Edit {name}', { name: theme.name })}</div>
      <label className="st-col">
        {t('Name')}
        <TextInput
          value={name}
          maxLength={40}
          onChange={(e) => {
            setName(e.target.value);
            setDirty(true);
          }}
        />
      </label>
      <ThemeColours tokens={tokens} onChange={set} />
      <div className="set-actions">
        <Button disabled={!dirty || !valid || update.isPending} onClick={save}>
          {t('Save')}
        </Button>
        {theme.status !== 'approved' && (
          <Button
            variant="primary"
            disabled={dirty || failing.length > 0 || !valid || status.isPending}
            title={
              dirty ? t('Save first') : failing.length > 0 ? t('Fix the colour pairs below 4.5:1 first') : undefined
            }
            onClick={() => {
              void status
                .mutateAsync({ id: theme.id, body: { version: theme.version, status: 'approved' } })
                .then(() => {
                  toast(t('Approved {name}; everyone can pick it now', { name: theme.name }));
                }, fail);
            }}
          >
            {t('Approve')}
          </Button>
        )}
      </div>
    </div>
  );
}
