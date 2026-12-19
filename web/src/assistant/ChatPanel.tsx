// The assistant panel (legacy #chat, PLAN §7.13): recent chats, connection state, the conversation
// with its lookups, and the question box. ⌘/Ctrl J opens and closes it (shell/keys); the left edge
// resizes it (double-click resets) and the header maximises it.

import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useEffectEvent, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { useNavigate } from 'react-router';

import { useAccounts } from '../api/hooks/accounts';
import { useViewScope } from '../api/hooks/currency';
import {
  useApplyProposal,
  useAssistantSettings,
  useAssistantStatus,
  useChats,
  useDeleteChat,
  useSaveAssistantSettings,
  attachmentUrl,
  uploadAttachment,
  type AssistantConnection,
  type Attachment,
  type Step,
} from '../api/hooks/assistant';
import { keys } from '../api/keys';
import { browserTimeZone, fmtDateTime } from '../lib/dates';
import { ApiError } from '../api/client';
import { msg, t, tm, tn, tx } from '../i18n/core';
import { T } from '../i18n/T';
import { errorMessage } from '../lib/errors';
import { fmtInt } from '../lib/format';
import { useUi } from '../stores/uiStore';
import { useViews, viewOf } from '../stores/viewStore';
import { uiScale } from '../styles/scale';
import { contextOf, withoutTransfers } from '../table/context';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { IconButton } from '../ui/IconButton';
import { Modal } from '../ui/Modal';
import { aiToast as toast, errorToast } from '../ui/toastStore';
import { questionIndex, questionNumber, useChat, type AiTurn } from './chatStore';
import { ChatSettings, pick, readsPhotos } from './ChatSettings';
import { useLayers } from '../ui/layers';
import { useApplyMode, waitsBecause } from './mode';
import { proposalTitle } from './Proposal';
import { dropKind, MAX_CHAT_FILE_BYTES, useChatDrops } from './drops';
import { MAX_PDF_PAGES, pdfToImages } from './pdf';
import { reencodePhoto } from './photos';
import { PROMPT_GALLERY } from './prompts';
import { blanksOf, markBlanks, QuestionField } from './QuestionField';
import { ThinkButton } from './ThinkButton';
import { TurnView } from './Turn';
import { txPath } from '../lib/paths';
import { ALL_VIEW, allViewId, isAllView } from '../lib/views';
import { cloudWhere, CloudWho } from './cloud';

/** Questions to start with; one is asked in the language of the interface. */
const SUGGEST = [
  msg('How much did I spend last month, by category?'),
  msg('Find my Amazon purchases from the last 30 days'),
  msg('Which subscriptions or regular bills do I pay?'),
  msg('What were my 5 biggest expenses this year?'),
  msg('Compare my restaurant spending this month vs last month'),
];

/** A note about a file ends with its full stop, whoever wrote it (the server's words may have none). */
const sentence = (text: string) => (/[.!?…]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`);

const MIN_W = 300;
/** The widest the panel is dragged to: half the room beside it (Phase 28; it was 85 %). Maximise is apart. */
export const MAX_SHARE = 0.5;

/** The panel's width while dragging: never under its minimum, never over half the main area. */
export function panelWidth(wanted: number, main: number, scale: number): number {
  return Math.round(Math.max(MIN_W * scale, Math.min(main * MAX_SHARE, wanted)));
}
/** Photos per question (the API's limit). */
const MAX_PHOTOS = 3;

export function ChatPanel({ viewId }: { viewId: string }) {
  const ai = useUi((s) => s.ai);
  const setAi = useUi((s) => s.setAi);
  const status = useAssistantStatus(ai.open);
  const settings = useAssistantSettings(ai.open);
  const saveSettings = useSaveAssistantSettings();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { turns, busy, send, stop, newChat, chatId, markApplied, ensureChat } = useChat();
  const apply = useApplyProposal();
  const [showCfg, setShowCfg] = useState(false);
  const [consentFor, setConsentFor] = useState<AssistantConnection | null>(null);
  // the question that was refused for want of agreement: asked again once the person agrees
  const refused = useRef<{ text: string; photos: Attachment[] } | null>(null);
  const [text, setText] = useState('');
  // the [blanks] of a prompt from the gallery, marked in the field until each is changed (28.29)
  const [blanks, setBlanks] = useState<string[]>([]);
  const setQuestion = (t: string, b: string[] = []) => {
    setText(t);
    setBlanks(b);
  };
  // the question being edited (which one of the chat, 0 = the first), or none
  const [editing, setEditing] = useState<number | null>(null);
  const [gallery, setGallery] = useState(false);
  // the panel itself: the prompt gallery is laid over it, not over the window (Phase 28)
  const [panelEl, setPanelEl] = useState<HTMLElement | null>(null);
  // photos waiting for the next question (uploaded into the chat already)
  const [photos, setPhotos] = useState<Attachment[]>([]);
  const [uploading, setUploading] = useState(0);
  const picker = useRef<HTMLInputElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const near = useRef(true);
  const accounts = useAccounts().data ?? [];

  const { conn, model } = pick(status.data, ai);
  // photos can go with a question when the model reads them or the connection has a model for photos
  const vision = readsPhotos(conn, model);
  const enabled = status.data?.enabled ?? false;
  const dot = status.isLoading ? 'busy' : conn?.reachable ? 'on' : conn ? 'err' : '';

  // follow the answer while it streams, unless the user scrolled up
  useEffect(() => {
    const el = body.current;
    if (el && near.current) el.scrollTop = el.scrollHeight;
  }, [turns]);
  useEffect(() => {
    if (ai.open && !showCfg) input.current?.focus();
  }, [ai.open, showCfg]);

  const { accounts: scoped, currencies } = useViewScope(viewId);
  const rows = (ai.scope === 'view' ? scoped : accounts).reduce((n, a) => n + a.txCount, 0);

  /** `replaceFrom`: ask again from that question of the chat (a retry, or an edited question). */
  const ask = (typed: string, withPhotos: Attachment[] = photos, replaceFrom?: number) => {
    // a photo alone asks about the receipt
    const q = typed.trim() || (vision && withPhotos.length > 0 ? t('Here is a receipt.') : '');
    if (!q || busy) return;
    if (!conn) {
      setShowCfg(true);
      return;
    }
    const view = ai.scope === 'view';
    const v = viewOf(useViews.getState().views, viewId);
    const sent = vision ? withPhotos : [];
    setQuestion('');
    setPhotos([]);
    setEditing(null);
    near.current = true;
    void send(
      q,
      {
        scope: view ? 'view' : 'all',
        ...(view ? { context: withoutTransfers(contextOf(viewId, { ...v, side: null })) } : {}),
        timeZone: browserTimeZone(),
        ...(replaceFrom === undefined ? {} : { replaceFrom }),
        settings: {
          connection: conn.name,
          ...(model ? { model } : {}),
          mode: ai.mode === 'tools' || ai.mode === 'plan' ? ai.mode : 'auto',
          think: ai.thinking,
          maxRows: Math.max(1, Math.min(50, ai.maxRows)),
          temperature: ai.temperature,
        },
      },
      { view, viewId: view ? viewId : 'all' },
      {
        onConsent: () => {
          refused.current = { text: q, photos: sent };
          setConsentFor(conn);
        },
        onChanged: () => void qc.invalidateQueries({ queryKey: keys.chats }),
        onDone: (t, chatId) => {
          void autoApply(t, chatId);
        },
      },
      sent,
    );
  };

  // Photos are re-encoded in the browser (no EXIF or location leaves the device), then uploaded.
  // A PDF's first pages are drawn to pictures first (Phase 27), so they go the same way.
  const attach = async (files: FileList | readonly File[] | null) => {
    const picked = [...(files ?? [])];
    if (!picked.length) return;
    let room = Math.max(0, MAX_PHOTOS - photos.length - uploading);
    if (!room) {
      toast(
        tn(
          MAX_PHOTOS,
          'A question takes {n} picture at most. Remove one first.',
          'A question takes {n} pictures at most. Remove one first.',
        ),
        { kind: 'error' },
      );
      return;
    }
    // what went wrong or was left out, a sentence each, said once at the end (toasts come one at a time)
    const notes: string[] = [];
    let failed = false;
    setUploading((n) => n + 1);
    try {
      const id = await ensureChat({ onChanged: () => void qc.invalidateQueries({ queryKey: keys.chats }) });
      for (const f of picked) {
        const kind = dropKind(f);
        const file = f.name;
        let problem = '';
        if (!room)
          problem = tn(
            MAX_PHOTOS,
            '{file}: left out, a question takes {n} picture at most.',
            '{file}: left out, a question takes {n} pictures at most.',
            { file },
          );
        else if (f.size > MAX_CHAT_FILE_BYTES) problem = t('{file}: larger than 10 MB.', { file });
        else if (kind !== 'photo' && kind !== 'pdf') problem = t('{file}: not a picture or a PDF.', { file });
        if (problem) {
          failed = true;
          notes.push(problem);
          continue;
        }
        try {
          let pictures: Blob[];
          if (kind === 'pdf') {
            const pdf = await pdfToImages(f, Math.min(MAX_PDF_PAGES, room));
            pictures = pdf.images;
            if (pdf.pages > pictures.length)
              notes.push(
                tn(
                  pictures.length,
                  '{file}: the first {n} page of {pages} attached.',
                  '{file}: the first {n} pages of {pages} attached.',
                  { file, pages: fmtInt(pdf.pages) },
                ),
              );
          } else pictures = [await reencodePhoto(f)];
          for (const picture of pictures) {
            const a = await uploadAttachment(id, picture);
            setPhotos((p) => [...p, a]);
            room--;
          }
        } catch (e) {
          failed = true;
          // the server's words for a refused upload; the file's own problem otherwise (a PDF that
          // can't be read, a picture the browser can't decode)
          notes.push(
            e instanceof ApiError || e instanceof Error
              ? t('{file}: {problem}', {
                  file,
                  problem: sentence(e instanceof ApiError ? errorMessage(e) : e.message),
                })
              : t('{file}: could not be read.', { file }),
          );
        }
      }
    } catch (e) {
      failed = true;
      notes.push(sentence(errorMessage(e)));
    } finally {
      setUploading((n) => Math.max(0, n - 1));
    }
    if (notes.length) toast(notes.join(' '), { kind: failed ? 'error' : 'ok', ms: 6000 });
  };
  // pictures and PDFs dropped on the transactions list or on this panel (Phase 27)
  const dropped = useChatDrops((d) => d.files);
  const attachDropped = useEffectEvent(() => {
    const files = useChatDrops.getState().take();
    if (!files.length) return;
    if (!enabled) toast(t('The assistant is not set up, so it can’t read files.'), { kind: 'error' });
    else if (!vision)
      toast(t('This model can’t read pictures. Choose one that can in the assistant’s settings.'), {
        kind: 'error',
      });
    else void attach(files);
  });
  useEffect(() => {
    // once the status is known: before that nobody can say whether the model reads pictures
    if (!dropped.length || !status.data) return;
    // after this render, like any other event that brings files
    const t = setTimeout(attachDropped, 0);
    return () => {
      clearTimeout(t);
    };
  }, [dropped, status.data]);

  // AUTO mode (ADR 0030, Phase 28): the proposals of a finished answer are applied without a click,
  // except the ones that always wait (waitsBecause; the server refuses those too) and the ones
  // applied already. In MANUAL nothing is.
  const applyMode = useApplyMode(ai.open);
  // Alt+A switches the mode from anywhere while the panel is open, the question field included
  // (the key's place on the keyboard, not the letter it types with Alt on a Mac)
  const onModeKey = useEffectEvent((e: globalThis.KeyboardEvent) => {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.code !== 'KeyA') return;
    if (useLayers.getState().modal > 0) return;
    e.preventDefault();
    applyMode.toggle();
  });
  useEffect(() => {
    if (!ai.open) return;
    const listener = (e: globalThis.KeyboardEvent) => {
      onModeKey(e);
    };
    document.addEventListener('keydown', listener);
    return () => {
      document.removeEventListener('keydown', listener);
    };
  }, [ai.open]);
  const autoApply = async (turn: AiTurn, chatId: string) => {
    for (const s of turn.steps) {
      const p = s.proposal;
      if (!p) continue;
      // a line to remember goes in by itself when automatic memories are on (its own switch)
      const remembers = p.action === 'remember' && settings.data?.memory?.auto === true;
      if (!remembers && (p.action === 'remember' || applyMode.mode !== 'auto' || waitsBecause(p))) continue;
      if (useChat.getState().applied.includes(p.key)) continue;
      try {
        await apply.mutateAsync({ proposal: p, chatId, auto: true });
        markApplied(p.key);
        toast(t('Applied automatically: {change}', { change: proposalTitle(p) }));
      } catch (e) {
        errorToast(e, t('Not applied automatically: {error}', { error: errorMessage(e) }), { icon: 'ai' });
      }
    }
  };

  // legacy showAiSelection: the lookup's filter in the table, as a removable "✦" chip
  const showInTable = (s: Step, t: AiTurn) => {
    if (!s.toolFilter) return;
    const asked = t.scope.view ? t.scope.viewId : ALL_VIEW;
    // a lookup is about one currency (ADR 0054): from a question about all accounts its rows are
    // in that currency's "All accounts", which need not be the one the question was asked from
    const target =
      s.currency && isAllView(asked) && currencies.includes(s.currency) ? allViewId(s.currency, currencies) : asked;
    useViews.getState().patch(target, { toolFilter: s.toolFilter, period: 'all', custom: null, search: '' });
    void navigate(txPath(target));
    if (s.matched !== undefined) toast(tn(s.matched, 'Showing {n} matching row', 'Showing {n} matching rows'));
  };

  // Run a failed question again (Phase 27): it and its failed answer leave the chat, here and on
  // the server, and the same words and photos go out once more.
  const retry = (n: number) => {
    const q = useChat.getState().cutFrom(n);
    if (q) ask(q.content, q.attachments ?? [], n);
  };
  // Edit a question: its words come back to the field; sending replaces it and what followed.
  const startEdit = (n: number) => {
    const at = questionIndex(turns, n);
    const q = at < 0 ? undefined : turns[at];
    if (busy || q?.role !== 'user') return;
    setEditing(n);
    setQuestion(q.content);
    setPhotos([]);
    input.current?.focus();
  };
  const submit = () => {
    if (editing === null) {
      ask(text);
      return;
    }
    if (!text.trim() || busy) return;
    const q = useChat.getState().cutFrom(editing);
    // its photos go with the edited question again
    ask(text, q?.attachments ?? [], editing);
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    } else if (e.key === 'ArrowUp' && !text && editing === null && !busy) {
      // the last question back into the empty field, as a terminal does
      const n = turns.filter((t) => t.role === 'user').length - 1;
      if (n >= 0) {
        e.preventDefault();
        startEdit(n);
      }
    } else if (e.key === 'Escape' && editing !== null) {
      e.preventDefault();
      e.stopPropagation();
      setEditing(null);
      setQuestion('');
    }
  };

  // resizing from the left edge (legacy chatRz): the width is logical px, scaled with the UI
  const startResize = (e: PointerEvent<HTMLDivElement>) => {
    const panel = e.currentTarget.parentElement;
    if (!panel) return;
    e.preventDefault();
    const startX = e.clientX;
    const startW = panel.getBoundingClientRect().width;
    const handle = e.currentTarget;
    handle.classList.add('on');
    const move = (ev: globalThis.PointerEvent) => {
      const main = panel.parentElement?.clientWidth ?? window.innerWidth;
      panel.style.width = `${String(panelWidth(startW + startX - ev.clientX, main, uiScale()))}px`;
    };
    const up = () => {
      handle.classList.remove('on');
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setAi({ width: Math.round(panel.getBoundingClientRect().width / uiScale()) });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const width = ai.width && !ai.max ? `${String(Math.round(ai.width * uiScale()))}px` : undefined;
  const cfgShown = showCfg || (enabled && !conn);

  return (
    <aside
      ref={setPanelEl}
      className="chat"
      id="chat"
      aria-label={t('Assistant')}
      data-drop="chat"
      style={width ? { width } : undefined}
    >
      <div
        className="chat-rz"
        title={t('Drag to resize · double-click to reset')}
        onPointerDown={startResize}
        onDoubleClick={() => {
          setAi({ width: 0 });
        }}
      />
      <div className="chat-h">
        <ChatMenu enabled={enabled} />
        <span
          className={`dot ${dot}`}
          title={conn?.reachable ? t('Connected') : conn ? t('Not connected') : t('Not configured')}
        />
        <span className="chat-model">
          {conn ? model || conn.label : enabled ? '' : t('not configured')}
          {conn?.cloud && (
            <span className="badge cloud" title={cloudWhere(conn) || t('A cloud service')}>
              {conn.location ? t('cloud · {location}', { location: conn.location }) : t('cloud')}
            </span>
          )}
        </span>
        <span className="spacer" />
        <IconButton
          icon="plus"
          title={t('New chat')}
          disabled={!enabled}
          onClick={() => {
            void newChat();
            setShowCfg(false);
          }}
        />
        <IconButton
          icon={ai.max ? 'shrink' : 'expand'}
          title={ai.max ? t('Restore panel size') : t('Maximise')}
          on={ai.max}
          onClick={() => {
            setAi({ max: !ai.max });
          }}
        />
        <IconButton
          icon="notepad"
          title={t('Assistant settings')}
          on={showCfg}
          disabled={!enabled}
          onClick={() => {
            setShowCfg(!showCfg);
          }}
        />
        <IconButton
          icon="x"
          title={t('Close (⌘J)')}
          onClick={() => {
            setAi({ open: false });
          }}
        />
      </div>
      <div
        className="chat-b"
        ref={body}
        onScroll={(e) => {
          const el = e.currentTarget;
          near.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
      >
        {!status.isLoading && !enabled ? (
          <div className="chat-empty">
            <Icon name="ai" />
            <h3>{t('The assistant isn’t available')}</h3>
            <p className="hint">
              {t(
                'No model server is connected and switched on. Your admin connects one (LM Studio, Ollama or a cloud service) with {variable}, a connections file or Administration → Assistant, where it is also switched on and off. See {document}.',
                { variable: 'FINUANCE_AI_BASE_URL', document: 'docs/assistant.md' },
              )}
            </p>
          </div>
        ) : cfgShown ? (
          <ChatSettings
            status={status.data}
            onCloud={setConsentFor}
            onDone={() => {
              setShowCfg(false);
            }}
          />
        ) : turns.length === 0 ? (
          <div className="chat-empty">
            <Icon name="ai" />
            <h3>{t('Ask about your money')}</h3>
            <p className="hint">
              {rows > 0
                ? t('The model only receives what it looks up — never a full dump.')
                : t('Import CSV files first.')}
            </p>
            {conn && !conn.reachable && conn.error && (
              <div className="conn-err">
                {conn.error.message}{' '}
                <button
                  type="button"
                  className="link"
                  onClick={() => {
                    setShowCfg(true);
                  }}
                >
                  {t('Assistant settings')}
                </button>
              </div>
            )}
            <div className="sugg">
              {SUGGEST.map((q) => (
                <button
                  type="button"
                  key={q}
                  onClick={() => {
                    ask(tm(q));
                  }}
                >
                  {tm(q)}
                </button>
              ))}
              {/* more to ask, to be filled in first (Phase 27) */}
              <button
                type="button"
                className="sugg-more"
                onClick={() => {
                  setGallery(true);
                }}
              >
                <Icon name="book" />
                {t('Prompt gallery')}
              </button>
            </div>
          </div>
        ) : (
          turns.map((t, i) => {
            const n = questionNumber(turns, i);
            const lastOne = i === turns.length - 1;
            return (
              <TurnView
                key={i}
                turn={t}
                last={lastOne}
                chatId={chatId}
                onShow={showInTable}
                // a question can be edited while nothing is being written; the newest failed answer
                // can be run again (the agreement to a cloud connection has its own dialog)
                {...(t.role === 'user' && !busy
                  ? {
                      editing: editing === n,
                      onEdit: () => {
                        startEdit(n);
                      },
                    }
                  : {})}
                {...(t.role === 'assistant' && lastOne && t.error && !busy && t.error.code !== 'consent_required'
                  ? {
                      onRetry: () => {
                        retry(n);
                      },
                    }
                  : {})}
              />
            );
          })
        )}
      </div>
      <form
        className="chat-f"
        hidden={cfgShown || !enabled}
        autoComplete="off"
        onSubmit={(e) => {
          e.preventDefault();
          if (busy) void stop();
          else submit();
        }}
      >
        {photos.length + uploading > 0 && (
          <div className="photos waiting" aria-label={t('Photos for the next question')}>
            {chatId &&
              photos.map((a) => (
                <span key={a.id} className="photo">
                  <img src={attachmentUrl(chatId, a.id)} width={a.width} height={a.height} alt={t('Photo to send')} />
                  <IconButton
                    icon="x"
                    size="sm"
                    title={t("Don't send this photo")}
                    onClick={() => {
                      setPhotos((p) => p.filter((x) => x.id !== a.id));
                    }}
                  />
                </span>
              ))}
            {uploading > 0 && <span className="photo busy">{t('Preparing…')}</span>}
          </div>
        )}
        {/* the mode changes are applied in, above the question field and always in view (Phase 28) */}
        <div className="chat-mode">
          <button
            type="button"
            className={applyMode.mode === 'auto' ? 'chat-mode-b auto' : 'chat-mode-b'}
            disabled={!applyMode.ready}
            title={
              applyMode.locked
                ? t('The administrator set the mode for everyone')
                : applyMode.mode === 'auto'
                  ? t('The assistant applies its changes itself, and you can undo them. Switch to manual (Alt+A)')
                  : t('Each change waits for your Apply. Switch to auto (Alt+A)')
            }
            onClick={applyMode.toggle}
          >
            {applyMode.mode === 'auto'
              ? tx('the mode in which the assistant applies its changes by itself', 'auto')
              : tx('the mode in which each change of the assistant waits for a click', 'manual')}
          </button>{' '}
          {applyMode.mode === 'auto'
            ? t('changes are applied right away, undo any time')
            : t('nothing changes until you click Apply')}
          {applyMode.locked && ` · ${t('set by the administrator')}`}
        </div>
        <div className="chat-in">
          {vision && (
            <>
              <IconButton
                icon="camera"
                title={t('Attach a photo or a PDF of a receipt')}
                disabled={busy || photos.length + uploading >= MAX_PHOTOS}
                onClick={() => picker.current?.click()}
              />
              <input
                ref={picker}
                type="file"
                accept="image/*,application/pdf,.pdf"
                multiple
                hidden
                aria-label={t('Photo of a receipt')}
                onChange={(e) => {
                  void attach(e.currentTarget.files);
                  e.currentTarget.value = '';
                }}
              />
            </>
          )}
          <QuestionField
            inputRef={input}
            value={text}
            blanks={blanks}
            placeholder={editing === null ? t('Ask about your transactions…') : t('Change your question…')}
            onChange={setText}
            onKeyDown={onKey}
          />
          <ThinkButton
            reasoning={conn?.models.find((m) => m.id === model)?.reasoning}
            value={ai.thinking}
            locked={status.data?.thinkingLocked === true}
            onChange={(thinking) => {
              setAi({ thinking });
            }}
          />
          <IconButton
            icon={busy ? 'stop' : 'send'}
            title={busy ? t('Stop') : t('Send (Enter; Shift+Enter for a new line)')}
            type="submit"
          />
        </div>
        {/* while a question is being edited (the scope and row count went in 28.30) */}
        {editing !== null && (
          <div className="chat-hint">
            <span className="chat-editing" role="status">
              {t('Editing your question: sending it replaces it and what followed.')}{' '}
              <button
                type="button"
                className="adm-link"
                onClick={() => {
                  setEditing(null);
                  setQuestion('');
                }}
              >
                {t('Cancel')}
              </button>
            </span>
          </div>
        )}
      </form>
      <Modal
        open={gallery}
        within={panelEl}
        title={t('Prompt gallery')}
        onClose={() => {
          setGallery(false);
        }}
      >
        <div className="modal-form prompt-gallery">
          <p className="hint pg-intro">
            <T
              text="Choose a prompt, then replace its <blank>[highlighted]</blank> words."
              blank={<span className="blank" />}
            />
          </p>
          {PROMPT_GALLERY.map((g) => (
            <section key={g.id} aria-label={tm(g.title)}>
              <h3>{tm(g.title)}</h3>
              <p className="hint">{tm(g.about)}</p>
              <ul>
                {g.prompts.map((pr) => {
                  const text = tm(pr.text);
                  return (
                    <li key={pr.title}>
                      <button
                        type="button"
                        onClick={() => {
                          setGallery(false);
                          setEditing(null);
                          setQuestion(text, blanksOf(text));
                          // after the window has given the focus back
                          setTimeout(() => input.current?.focus(), 0);
                        }}
                      >
                        <b>{tm(pr.title)}</b>
                        <span>
                          {markBlanks(text, blanksOf(text)).map((part, k) =>
                            part.blank ? (
                              <span key={k} className="blank">
                                {part.text}
                              </span>
                            ) : (
                              part.text
                            ),
                          )}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      </Modal>
      <Modal
        open={!!consentFor}
        size="sm"
        title={t('Send data to a cloud service?')}
        onClose={() => {
          setConsentFor(null);
        }}
      >
        {consentFor && (
          <div className="modal-form conn">
            <p>
              <CloudWho c={consentFor} />{' '}
              {t(
                'Your questions, the photos you attach (receipts), your memory files a question uses, and the transactions the model looks up (payees, amounts, dates, titles and your notes on them) will be sent there. Long numbers such as account numbers are shortened first; photos are sent as they are.',
              )}
            </p>
            {status.data?.cloudNote && (
              <p className="cloud-note">
                <T
                  text="<b>What it keeps, from your administrator:</b> {note}"
                  params={{ note: status.data.cloudNote }}
                  b={<b />}
                />
              </p>
            )}
            <p className="hint">{t('You can withdraw this in the assistant settings at any time.')}</p>
            <div className="row2">
              <Button
                variant="primary"
                disabled={!settings.data || saveSettings.isPending}
                onClick={() => {
                  const s = settings.data;
                  if (!s) return;
                  saveSettings.mutate(
                    { ...s, cloudConsent: [...s.cloudConsent.filter((n) => n !== consentFor.name), consentFor.name] },
                    {
                      onSuccess: () => {
                        setConsentFor(null);
                        // the question that asked for this goes out again, so nobody types it twice
                        const again = refused.current;
                        refused.current = null;
                        // (only while that refusal is still the last thing in the chat)
                        if (again && useChat.getState().dropRefused()) ask(again.text, again.photos);
                      },
                    },
                  );
                }}
              >
                {t('Allow {label}', { label: consentFor.label })}
              </Button>
              <Button
                variant="ghost"
                onClick={() => {
                  setConsentFor(null);
                }}
              >
                {t('Cancel')}
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </aside>
  );
}

/** Recent chats (legacy renderChatMenu): opens on hover or click; each chat can be deleted. */
function ChatMenu({ enabled }: { enabled: boolean }) {
  const chats = useChats(enabled);
  const del = useDeleteChat();
  const { chatId, open, newChat, dropped } = useChat();
  const [state, setState] = useState<'' | 'open' | 'shut'>('');
  const list = chats.data?.chats ?? [];
  const max = chats.data?.maxChats ?? 25;
  const title = list.find((c) => c.id === chatId)?.title;
  return (
    <div
      className={`chat-hist ${state}`}
      onPointerLeave={() => {
        setState('');
      }}
    >
      <button
        type="button"
        className="chat-ttl"
        title={title ? t('Recent chats · this one: {title}', { title }) : t('Recent chats')}
        aria-label={t('History: recent chats')}
        aria-expanded={state === 'open'}
        onClick={() => {
          setState(state === 'open' ? 'shut' : 'open');
        }}
      >
        <Icon name="ai" />
        {/* always the same word, never cut: the chat's own title is in the list (Phase 27) */}
        <span>{t('History')}</span>
        <Icon name="chev" className="chev" />
      </button>
      <div className="chat-menu">
        <div className="cm">
          <div className="cm-h">
            {t('Recent chats')}{' '}
            <span>
              {list.length}/{max}
            </span>
          </div>
          {list.length ? (
            list.map((c) => (
              <div
                key={c.id}
                className={c.id === chatId ? 'cm-i on' : 'cm-i'}
                title={c.title}
                role="button"
                tabIndex={0}
                onClick={() => {
                  setState('shut');
                  void open(c.id).catch(() => {
                    toast(t('This chat is gone (expired or deleted)'), { kind: 'error' });
                  });
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.click();
                }}
              >
                {/* what it was about on top, when underneath */}
                <div className="cm-t">
                  {c.kind === 'digest' && (
                    <span className="tag">{tx('a chat the assistant wrote by itself', 'digest')}</span>
                  )}{' '}
                  {c.title || '…'}
                </div>
                <IconButton
                  icon="x"
                  size="sm"
                  title={t('Delete this chat')}
                  onClick={(e) => {
                    e.stopPropagation();
                    del.mutate(c.id, {
                      onSuccess: () => {
                        dropped(c.id);
                      },
                    });
                  }}
                />
                <div className="cm-s">{fmtDateTime(c.updatedAt)}</div>
              </div>
            ))
          ) : (
            <div className="cm-e">{t('No chats yet — they appear here after the first question.')}</div>
          )}
          <button
            type="button"
            className="cm-new"
            onClick={() => {
              setState('shut');
              void newChat();
            }}
          >
            <Icon name="plus" />
            {t('New chat')}
          </button>
        </div>
      </div>
    </div>
  );
}
