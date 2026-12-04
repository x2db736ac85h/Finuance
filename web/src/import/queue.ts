// The upload queue (PLAN tasks 9.1, 9.2, 9.7): every way of opening files ends here. Files go up
// one at a time. A file that needs review opens the preview window; the next one waits until that
// window commits or cancels (`settle`). With the fast path on, a known layout is committed by the
// server straight away and reported with Review and Undo. A file imported before gets a toast
// with a link to that import.

import { create } from 'zustand';

import { ApiError } from '../api/client';
import {
  deleteImport,
  duplicateOf,
  getImport,
  uploadImport,
  type ImportDetail,
  type ImportPreview,
  type UploadResult,
} from '../api/hooks/imports';
import { t, tn, tx } from '../i18n/core';
import { fmtDateTime } from '../lib/dates';
import { errorMessage } from '../lib/errors';
import { fmtInt } from '../lib/format';
import { toast } from '../ui/toastStore';

export type QueueStatus = 'waiting' | 'uploading' | 'preview' | 'committing' | 'done' | 'skipped' | 'failed';
export type QueueItem = { key: number; name: string; status: QueueStatus; importId?: string };

export const useImportQueue = create<{ items: QueueItem[] }>()(() => ({ items: [] }));

export type QueueDeps = {
  upload: (file: File, opts: { autoCommit: boolean; accountId?: string }) => Promise<UploadResult>;
  getImport: (id: string) => Promise<ImportDetail>;
  deleteImport: (id: string) => Promise<void>;
  navigate: (to: string) => void;
  /** Data changed (an import was committed or removed). */
  refresh: () => void;
  autoCommit: () => boolean;
  /**
   * The account in view, if any: files dropped while looking at an account go into it (the
   * server still pre-fills one from the file's own account number otherwise).
   */
  account?: () => string | undefined;
  /** Poll interval and limit while waiting for a commit (PLAN: every 500 ms, at most 2 min). */
  pollMs?: number;
  pollLimitMs?: number;
};

const defaults: Omit<QueueDeps, 'navigate' | 'refresh' | 'autoCommit'> = {
  upload: uploadImport,
  getImport,
  deleteImport,
};

let deps: QueueDeps | null = null;
const files = new Map<number, File>();
/** Upload answers, so the preview window starts without asking again. */
const uploaded = new Map<string, ImportPreview>();

/** The upload's preview of importId (kept until the window settles). */
export function uploadedPreview(importId: string): ImportPreview | undefined {
  return uploaded.get(importId);
}
let nextKey = 1;
let running = false;
/** Resolves when the preview window of the file being reviewed commits or cancels. */
let reviewDone: (() => void) | null = null;

/** Wires the queue to the app (AppShell) or to fakes (tests). */
export function configureImports(d: Partial<QueueDeps> & Pick<QueueDeps, 'navigate' | 'refresh' | 'autoCommit'>): void {
  deps = { ...defaults, ...d };
}

/** Queues files and starts uploading if nothing is running. Non-CSV files are refused. */
export function importFiles(list: FileList | readonly File[]): void {
  const accepted = [...list].filter((f) => /\.(csv|tsv|txt)$/i.test(f.name) || f.type.startsWith('text/'));
  const refused = list.length - accepted.length;
  if (refused) {
    const said = tn(
      refused,
      "Skipped {n} file that isn't CSV, TSV or TXT.",
      "Skipped {n} files that aren't CSV, TSV or TXT.",
    );
    toast(said, { kind: 'error' });
  }
  if (!accepted.length) return;
  const added = accepted.map((f) => {
    const key = nextKey++;
    files.set(key, f);
    return { key, name: f.name, status: 'waiting' as const };
  });
  useImportQueue.setState((s) => ({ items: [...s.items.filter((i) => !finished(i)), ...added] }));
  void run();
}

/** The preview window of importId is done (committed or cancelled): the next file goes up. */
export function settle(importId: string, status: 'done' | 'skipped'): void {
  uploaded.delete(importId);
  setStatus((i) => i.importId === importId, status);
  const done = reviewDone;
  reviewDone = null;
  done?.();
}

/** "file 2 of 3" for the file under review, or null when it isn't part of a multi-file batch. */
export function stepOf(items: QueueItem[], importId: string): string | null {
  if (items.length < 2) return null;
  const at = items.findIndex((i) => i.importId === importId);
  return at < 0 ? null : t('file {n} of {count}', { n: fmtInt(at + 1), count: fmtInt(items.length) });
}

const finished = (i: QueueItem) => i.status === 'done' || i.status === 'skipped' || i.status === 'failed';

function setStatus(match: (i: QueueItem) => boolean, status: QueueStatus, importId?: string): void {
  useImportQueue.setState((s) => ({
    items: s.items.map((i) => (match(i) ? { ...i, status, ...(importId ? { importId } : {}) } : i)),
  }));
}

async function run(): Promise<void> {
  if (running || !deps) return;
  running = true;
  try {
    for (;;) {
      const item = useImportQueue.getState().items.find((i) => i.status === 'waiting');
      if (!item) break;
      await uploadOne(deps, item);
    }
    // a finished batch leaves nothing behind for the next one
    if (useImportQueue.getState().items.every(finished)) useImportQueue.setState({ items: [] });
  } finally {
    running = false;
  }
}

async function uploadOne(d: QueueDeps, item: QueueItem): Promise<void> {
  const file = files.get(item.key);
  files.delete(item.key);
  if (!file) return;
  const is = (i: QueueItem) => i.key === item.key;
  setStatus(is, 'uploading');
  let res: UploadResult;
  try {
    const accountId = d.account?.();
    res = await d.upload(file, { autoCommit: d.autoCommit(), ...(accountId ? { accountId } : {}) });
  } catch (e) {
    const existing = duplicateOf(e);
    if (existing) {
      setStatus(is, 'skipped', existing);
      await reportDuplicate(d, file.name, existing);
    } else {
      setStatus(is, 'failed');
      toast(t('{file}: {message}', { file: file.name, message: errorMessage(e) }), { kind: 'error' });
    }
    return;
  }
  const id = res.preview.import.id;
  if (res.autoCommitted) {
    setStatus(is, 'committing', id);
    const imp = await waitForCommit(d, id);
    if (imp?.status === 'committed') {
      setStatus(is, 'done');
      d.refresh();
      toast(committedMessage(imp, file.name), {
        actions: [
          {
            label: t('Review'),
            run: () => {
              d.navigate(`/imports/${id}`);
            },
          },
          { label: t('Undo'), run: () => void undo(d, id, file.name) },
        ],
      });
    } else {
      setStatus(is, 'failed');
      // the server's own words when it has them (task 30.16)
      const message = imp?.error ?? t('the import did not finish');
      toast(t('{file}: {message}', { file: file.name, message }), {
        kind: 'error',
        actions: [
          {
            label: tx('verb', 'Open'),
            run: () => {
              d.navigate(`/imports/${id}`);
            },
          },
        ],
      });
    }
    return;
  }
  setStatus(is, 'preview', id);
  uploaded.set(id, res.preview);
  const reviewed = new Promise<void>((resolve) => {
    reviewDone = resolve;
  });
  d.navigate(`/imports/${id}`);
  await reviewed;
}

async function reportDuplicate(d: QueueDeps, name: string, existing: string): Promise<void> {
  let date = '';
  try {
    date = fmtDateTime((await d.getImport(existing)).createdAt);
  } catch {
    // the link still works without the date
  }
  const said = date
    ? t('{file} was already imported on {date}.', { file: name, date })
    : t('{file} was already imported.', { file: name });
  toast(said, {
    actions: [
      {
        label: tx('verb', 'Open'),
        run: () => {
          d.navigate(`/imports/${existing}`);
        },
      },
    ],
  });
}

/** Polls the import until it is no longer committing (or the limit passes); null on errors. */
export async function waitForCommit(
  d: Pick<QueueDeps, 'getImport' | 'pollMs' | 'pollLimitMs'>,
  id: string,
): Promise<ImportDetail | null> {
  const every = d.pollMs ?? 500;
  const until = Date.now() + (d.pollLimitMs ?? 120_000);
  for (;;) {
    try {
      const imp = await d.getImport(id);
      if (imp.status !== 'committing') return imp;
    } catch (e) {
      if (e instanceof ApiError && e.status < 500) return null;
      // a network blip or a server error: keep waiting
    }
    if (Date.now() >= until) return null;
    await new Promise((r) => setTimeout(r, every));
  }
}

const counts = (imp: ImportDetail) => ({
  n: Number(imp.stats['new'] ?? 0),
  dup: Number(imp.stats['duplicates'] ?? 0),
});

/** " · 45 duplicates skipped", after the file's name when the toast names it; empty without any. */
function skipped(dup: number, file: string | undefined): string {
  if (!dup) return '';
  const said = file
    ? tn(dup, '{n} duplicate skipped from {file}', '{n} duplicates skipped from {file}', { file })
    : tn(dup, '{n} duplicate skipped', '{n} duplicates skipped');
  return ` · ${said}`;
}

/**
 * "Imported 312 transactions · 45 duplicates skipped" from a committed import's stats, and "from
 * bank.csv" at the end when the file is named (the fast path's toast).
 */
export function committedMessage(imp: ImportDetail, file?: string): string {
  const { n, dup } = counts(imp);
  const head =
    file && !dup
      ? tn(n, 'Imported {n} transaction from {file}', 'Imported {n} transactions from {file}', { file })
      : tn(n, 'Imported {n} transaction', 'Imported {n} transactions');
  return head + skipped(dup, file);
}

/** "Reprocessed: 312 transactions · 45 duplicates skipped" once an import was read again. */
export function reprocessedMessage(imp: ImportDetail): string {
  const { n, dup } = counts(imp);
  return tn(n, 'Reprocessed: {n} transaction', 'Reprocessed: {n} transactions') + skipped(dup, undefined);
}

async function undo(d: QueueDeps, id: string, name: string): Promise<void> {
  try {
    await d.deleteImport(id);
    d.refresh();
    toast(t('Removed the import of {file}', { file: name }));
  } catch (e) {
    toast(errorMessage(e), { kind: 'error' });
  }
}

/** Forgets queued files and state (sign-out, another account signing in; tests). */
export function resetQueue(): void {
  files.clear();
  uploaded.clear();
  running = false;
  reviewDone = null;
  useImportQueue.setState({ items: [] });
}
