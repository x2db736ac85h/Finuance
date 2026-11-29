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
import { errorMessage } from '../lib/errors';
import { fmtInt } from '../lib/format';
import { Button } from '../ui/Button';
import { Checkbox, TextInput } from '../ui/inputs';
import { Modal } from '../ui/Modal';
import { toast } from '../ui/toastStore';

/** About how many tokens a text is: four characters each, as a rule of thumb for European languages. */
export const approxTokens = (text: string): number => Math.ceil(text.length / 4);

const failed = (e: unknown) => {
  toast(errorMessage(e), { kind: 'error' });
};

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
        <div className="lbl">Assistant memory</div>
        <span className="mem-head">
          <span className="hint">
            {fmtInt(files.length)} of {fmtInt(max)} files
          </span>
          <Button
            size="sm"
            disabled={full}
            title={full ? `You keep at most ${String(max)} files. Remove one or put two together first.` : undefined}
            onClick={() => {
              setEditing('new');
            }}
          >
            Add a file
          </Button>
        </span>
      </div>
      <p className="hint">
        Notes the assistant reads: who you are for it, how you like answers, what to keep in mind. A question gets the
        files whose words fit it and the ones marked “always”, never all of them. They are sent to the model you use, a
        cloud one included, so leave out what a model should not see.
      </p>
      <Checkbox
        label="Use my memory in my questions"
        checked={memory.enabled}
        disabled={saveSettings.isPending}
        onChange={(enabled) => {
          saveSettings.mutate(
            { ...settings.data, memory: { ...memory, enabled } },
            {
              onSuccess: () => {
                toast(enabled ? 'The assistant uses your memory again' : 'Your memory is kept but not used');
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
                {f.pinned && <span className="tag src">always</span>}
                <span className="hint">
                  {f.pinned ? 'With every question' : f.whenToUse ? `For: ${f.whenToUse}` : 'When a question names it'}{' '}
                  · {fmtInt(f.body.length)} characters, about {fmtInt(approxTokens(f.body))} tokens
                </span>
              </div>
              <Button
                size="sm"
                aria-label={`Change ${f.title}`}
                onClick={() => {
                  setEditing(f);
                }}
              >
                Change
              </Button>
              <Button
                size="sm"
                variant="danger"
                aria-label={`Remove ${f.title}`}
                onClick={() => {
                  setRemoving(f);
                }}
              >
                Remove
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
          title={`Remove “${removing.title}”?`}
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
                Cancel
              </Button>
              <Button
                variant="danger"
                disabled={remove.isPending}
                onClick={() => {
                  remove.mutate(removing.id, {
                    onSuccess: () => {
                      toast(`Removed ${removing.title}`);
                      setRemoving(null);
                    },
                    onError: failed,
                  });
                }}
              >
                Remove
              </Button>
            </>
          }
        >
          <p className="adm-form hint">The assistant forgets what this file says. This can’t be undone.</p>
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
  const [error, setError] = useState('');
  const over = body.length > MEMORY_MAX_CHARS;
  const submit = () => {
    setError('');
    save.mutate(
      { id: file?.id, file: { title: title.trim(), whenToUse: whenToUse.trim(), body: body.trim(), pinned } },
      {
        onSuccess: (f) => {
          toast(`Saved ${f.title}`);
          onClose();
        },
        onError: (e) => {
          setError(errorMessage(e));
        },
      },
    );
  };
  return (
    <Modal
      open
      onClose={onClose}
      title={file ? 'Change a memory file' : 'Add a memory file'}
      size="md"
      actions={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={save.isPending || over || title.trim() === ''} onClick={submit}>
            Save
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
          Title
          <TextInput
            value={title}
            maxLength={60}
            placeholder="Household"
            onChange={(e) => {
              setTitle(e.target.value);
            }}
          />
        </label>
        <label className="st-col">
          When to use it
          <TextInput
            value={whenToUse}
            maxLength={200}
            disabled={pinned}
            placeholder="rent, bills, the flat, czynsz, rachunki"
            onChange={(e) => {
              setWhenToUse(e.target.value);
            }}
          />
        </label>
        <p className="hint">
          Words a question about this would use, in the languages you ask in. The file is added when a question has one
          of them or of the title.
        </p>
        <Checkbox label="Always include (with every question)" checked={pinned} onChange={setPinned} />
        <label className="st-col">
          <span>
            The notes{' '}
            <span className={over ? 'set-err' : 'hint'}>
              {fmtInt(body.length)} of {fmtInt(MEMORY_MAX_CHARS)} characters, about {fmtInt(approxTokens(body))} tokens
            </span>
          </span>
          <textarea
            className="inp memory-text"
            rows={8}
            value={body}
            aria-invalid={over || undefined}
            placeholder="The rent is split with Kasia half and half. Electricity is in my name."
            onChange={(e) => {
              setBody(e.target.value);
            }}
          />
        </label>
        {error && (
          <p className="set-err" role="alert">
            {error}
          </p>
        )}
      </form>
    </Modal>
  );
}
