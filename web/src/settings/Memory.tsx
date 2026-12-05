// The assistant's memory (ADR 0046; files since Phase 28): up to ten notes of yours. A question
// gets the ones that fit it and the ones marked "always", so a note about your car costs nothing
// when you ask about rent. Kept here, in your own settings, so that what the assistant "knows"
// about you is always in front of you to read, change or remove.

import { useState } from 'react';

import {
  MEMORY_MAX_CHARS,
  useAssistantSettings,
  useDeleteMemoryFile,
  useMemoryFiles,
  useSaveAssistantSettings,
  useSaveMemoryFile,
  type MemoryFile,
} from '../api/hooks/assistant';
import { t, tn, tx } from '../i18n/core';
import { fmtInt } from '../lib/format';
import { Button } from '../ui/Button';
import { Switch } from '../ui/Controls';
import { TextInput } from '../ui/inputs';
import { Modal } from '../ui/Modal';
import { errorToast, toast } from '../ui/toastStore';
import { ErrorInfo } from '../ui/ErrorInfo';
import { useErrorState } from '../ui/ErrorText';

/** About how many tokens a text is: four characters each, as a rule of thumb for European languages. */
export const approxTokens = (text: string): number => Math.ceil(text.length / 4);

/** "about 5 tokens": what a text costs a question. */
const aboutTokens = (text: string) => {
  const n = approxTokens(text);
  return tn(n, 'about {n} token', 'about {n} tokens');
};

const failed = (e: unknown) => {
  errorToast(e);
};

/** When a file goes with a question, in words. */
function whenUsed(f: MemoryFile): string {
  if (f.pinned) return t('With every question');
  return f.whenToUse ? t('For: {words}', { words: f.whenToUse }) : t('When a question names it');
}

export function MemoryCard() {
  const settings = useAssistantSettings();
  const list = useMemoryFiles();
  const saveSettings = useSaveAssistantSettings();
  const remove = useDeleteMemoryFile();
  // the file in the dialog: one of the list, 'new', or none
  const [editing, setEditing] = useState<MemoryFile | 'new' | null>(null);
  const [removing, setRemoving] = useState<MemoryFile | null>(null);
  // nothing until both are read: the card says what is stored
  if (!settings.data || !list.data) return null;
  const { files, max } = list.data;
  const memory = settings.data.memory ?? { enabled: true, auto: false };
  const full = files.length >= max;
  return (
    <div className="set-card" id="memory">
      <div className="set-head">
        <div className="lbl">{t('Assistant memory')}</div>
        <span className="mem-head">
          <span className="hint">
            {tn(max, '{used} of {n} file', '{used} of {n} files', { used: fmtInt(files.length) })}
          </span>
          <Button
            size="sm"
            disabled={full}
            title={
              full
                ? tn(
                    max,
                    'You keep at most {n} file. Remove one or put two together first.',
                    'You keep at most {n} files. Remove one or put two together first.',
                  )
                : undefined
            }
            onClick={() => {
              setEditing('new');
            }}
          >
            {t('Add a file')}
          </Button>
        </span>
      </div>
      <p className="hint">
        {t('Notes the assistant reads with your questions. They go to the model you use, a cloud one included.')}
      </p>
      <Switch
        label={t('Use my memory in my questions')}
        checked={memory.enabled}
        disabled={saveSettings.isPending}
        onChange={(enabled) => {
          saveSettings.mutate(
            { ...settings.data, memory: { ...memory, enabled } },
            {
              onSuccess: () => {
                toast(enabled ? t('The assistant uses your memory again') : t('Your memory is kept but not used'));
              },
              onError: failed,
            },
          );
        }}
      />
      {files.length > 0 && (
        <ul className="set-list mem-list">
          {files.map((f) => (
            <li key={f.id}>
              <div className="set-li-main">
                <b>{f.title}</b>
                {f.pinned && <span className="tag src">{t('always')}</span>}
                <span className="hint">
                  {whenUsed(f)} · {tn(f.body.length, '{n} character', '{n} characters')}, {aboutTokens(f.body)}
                </span>
              </div>
              <Button
                size="sm"
                aria-label={t('Change {name}', { name: f.title })}
                onClick={() => {
                  setEditing(f);
                }}
              >
                {tx('verb', 'Change')}
              </Button>
              <Button
                size="sm"
                variant="danger"
                aria-label={t('Remove {name}', { name: f.title })}
                onClick={() => {
                  setRemoving(f);
                }}
              >
                {t('Remove')}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {editing && (
        <MemoryDialog
          file={editing === 'new' ? null : editing}
          onClose={() => {
            setEditing(null);
          }}
        />
      )}
      {removing && (
        <Modal
          open
          size="sm"
          title={t('Remove “{name}”?', { name: removing.title })}
          onClose={() => {
            setRemoving(null);
          }}
          actions={
            <>
              <Button
                onClick={() => {
                  setRemoving(null);
                }}
              >
                {t('Cancel')}
              </Button>
              <Button
                variant="danger"
                disabled={remove.isPending}
                onClick={() => {
                  remove.mutate(removing.id, {
                    onSuccess: () => {
                      toast(t('Removed {name}', { name: removing.title }));
                      setRemoving(null);
                    },
                    onError: failed,
                  });
                }}
              >
                {t('Remove')}
              </Button>
            </>
          }
        >
          <p className="adm-form hint">{t('The assistant forgets what this file says. This can’t be undone.')}</p>
        </Modal>
      )}
    </div>
  );
}

function MemoryDialog({ file, onClose }: { file: MemoryFile | null; onClose: () => void }) {
  const save = useSaveMemoryFile();
  const [title, setTitle] = useState(file?.title ?? '');
  const [whenToUse, setWhenToUse] = useState(file?.whenToUse ?? '');
  const [body, setBody] = useState(file?.body ?? '');
  const [pinned, setPinned] = useState(file?.pinned ?? false);
  const [error, setError, errorInfo] = useErrorState();
  const over = body.length > MEMORY_MAX_CHARS;
  const submit = () => {
    setError('');
    save.mutate(
      { id: file?.id, file: { title: title.trim(), whenToUse: whenToUse.trim(), body: body.trim(), pinned } },
      {
        onSuccess: (f) => {
          toast(t('Saved {name}', { name: f.title }));
          onClose();
        },
        onError: (e) => {
          setError(e);
        },
      },
    );
  };
  return (
    <Modal
      open
      onClose={onClose}
      title={file ? t('Change a memory file') : t('Add a memory file')}
      size="md"
      actions={
        <>
          <Button onClick={onClose}>{t('Cancel')}</Button>
          <Button variant="primary" disabled={save.isPending || over || title.trim() === ''} onClick={submit}>
            {t('Save')}
          </Button>
        </>
      }
    >
      <form
        className="adm-form"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <label className="st-col">
          {t('Title')}
          <TextInput
            value={title}
            maxLength={60}
            placeholder={t('Household')}
            onChange={(e) => {
              setTitle(e.target.value);
            }}
          />
        </label>
        <label className="st-col">
          {t('When to use it')}
          <TextInput
            value={whenToUse}
            maxLength={200}
            disabled={pinned}
            placeholder={t('rent, bills, the flat, Miete, loyer')}
            onChange={(e) => {
              setWhenToUse(e.target.value);
            }}
          />
        </label>
        <p className="hint">
          {t(
            'Words a question about this would use, in the languages you ask in. The file is added when a question has one of them or of the title.',
          )}
        </p>
        <Switch label={t('Always include')} hint={t('With every question')} checked={pinned} onChange={setPinned} />
        <label className="st-col">
          <span>
            {t('The notes')}{' '}
            <span className={over ? 'set-err' : 'hint'}>
              {tn(MEMORY_MAX_CHARS, '{used} of {n} character', '{used} of {n} characters', {
                used: fmtInt(body.length),
              })}
              , {aboutTokens(body)}
            </span>
          </span>
          <textarea
            className="inp memory-text"
            rows={8}
            value={body}
            aria-invalid={over || undefined}
            placeholder={t('The rent is split with Sam half and half. Electricity is in my name.')}
            onChange={(e) => {
              setBody(e.target.value);
            }}
          />
        </label>
        {error && (
          <p className="set-err" role="alert">
            {error}
            <ErrorInfo details={errorInfo} />
          </p>
        )}
      </form>
    </Modal>
  );
}
