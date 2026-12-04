// The bell in the title bar (Phase 19, 19.8): what other people did that concerns you, the
// assistant's digests (Phase 20) and its answers that ended while you weren't looking (Phase 26,
// U10; kept in this browser only), newest first, with the unread count. Everything of the
// assistant's carries its sparkle. Checked every minute and
// when the window gets focus; opening the list marks everything read. In the app only, never
// e-mail. The words come from the kind and the data (display names, never e-mail addresses).

import { useNavigate } from 'react-router';

import { useMarkNotificationsRead, useNotifications, type Notification } from '../api/hooks/friends';
import { useAnswerNotes, type AnswerNote } from '../assistant/answerNotes';
import { useChat } from '../assistant/chatStore';
import { t, tn } from '../i18n/core';
import { fmtAgo } from '../lib/dates';
import { useUi } from '../stores/uiStore';
import { Icon } from '../ui/Icon';
import { IconButton } from '../ui/IconButton';
import { Popover, usePopover } from '../ui/Popover';
import { toast } from '../ui/toastStore';
import { sharedPath } from '../lib/paths';

/** A digest's notification: which one, and how many proposals wait in it (ADR 0033). */
function sayDigest(d: Record<string, string>): string {
  const weekly = d['schedule'] === 'weekly';
  if (d['failed'])
    return weekly
      ? t("Your weekly digest couldn't be written. Open the assistant to see why.")
      : t("Your daily digest couldn't be written. Open the assistant to see why.");
  const n = Number(d['proposals'] || 0);
  const ready = weekly ? t('Your weekly digest is ready') : t('Your daily digest is ready');
  return n > 0 ? `${ready} · ${tn(n, '{n} proposal waiting', '{n} proposals waiting')}` : ready;
}

/** Who did it: their display name, or a word for them when the server has none. */
const friend = (d: Record<string, string>) => d['name'] || t('A friend');
const member = (d: Record<string, string>) => d['name'] || t('A member');

/**
 * What a notification says. Every kind of the API has an entry (the compiler checks). A sentence
 * without the group's name is a sentence of its own, so that a language can decline its words.
 */
const SAY: Record<Notification['kind'], (d: Record<string, string>) => string> = {
  'friend.added': (d) => t('{name} entered your code: you are friends now', { name: d['name'] || t('Someone') }),
  'friend.removed': (d) => t('{name} removed you as a friend', { name: friend(d) }),
  'shared.invited': (d) =>
    d['group']
      ? t('{name} invited you to {group}', { name: friend(d), group: d['group'] })
      : t('{name} invited you to a shared group', { name: friend(d) }),
  'shared.joined': (d) =>
    d['group']
      ? t('{name} joined {group}', { name: friend(d), group: d['group'] })
      : t('{name} joined your shared group', { name: friend(d) }),
  'shared.left': (d) =>
    d['group']
      ? t('{name} left {group}', { name: member(d), group: d['group'] })
      : t('{name} left your shared group', { name: member(d) }),
  'shared.expense_added': (d) =>
    d['group']
      ? t('{name} added an expense to {group}', { name: member(d), group: d['group'] })
      : t('{name} added an expense to a shared group', { name: member(d) }),
  'shared.settled': (d) =>
    d['group']
      ? t('{name} recorded a payment in {group}', { name: member(d), group: d['group'] })
      : t('{name} recorded a payment in a shared group', { name: member(d) }),
  'shared.settlement_removed': (d) =>
    d['group']
      ? t('{name} removed a payment between you in {group}', { name: member(d), group: d['group'] })
      : t('{name} removed a payment between you in a shared group', { name: member(d) }),
  'assistant.digest': sayDigest,
};

/** Where a notification leads. */
const LINK: Record<Notification['kind'], string> = {
  'friend.added': `${sharedPath()}#friends`,
  'friend.removed': `${sharedPath()}#friends`,
  'shared.invited': sharedPath(),
  'shared.joined': sharedPath(),
  'shared.left': sharedPath(),
  'shared.expense_added': sharedPath(),
  'shared.settled': sharedPath(),
  'shared.settlement_removed': sharedPath(),
  'assistant.digest': '',
};

/** A digest opens its chat in the assistant panel, wherever the user is. */
function openDigest(n: Notification) {
  useUi.getState().setAiOpen(true);
  const id = n.data['chatId'];
  if (id)
    void useChat
      .getState()
      .open(id)
      .catch(() => {
        toast(t('This digest is gone (expired or deleted)'), { kind: 'error', icon: 'ai' });
      });
}

/** Where a notification leads: a shared-group notification opens its group. */
function linkOf(n: Notification): string {
  const g = n.data['groupId'];
  return n.kind.startsWith('shared.') && g && n.kind !== 'shared.left' ? sharedPath(g) : LINK[n.kind];
}

export function describeNotification(n: Notification): string {
  return SAY[n.kind](n.data);
}

/** What an answer's note says: the question tells the chats apart. */
export function describeAnswer(n: AnswerNote): string {
  return n.failed
    ? t("The assistant couldn't answer “{question}”", { question: n.question })
    : t('The assistant answered “{question}”', { question: n.question });
}

/** An answer's note opens its chat in the assistant panel, which also takes the note away. */
function openAnswer(n: AnswerNote) {
  useUi.getState().setAiOpen(true);
  void useChat
    .getState()
    .open(n.chatId)
    .then(() => {
      useAnswerNotes.getState().drop(n.chatId);
    })
    .catch(() => {
      useAnswerNotes.getState().drop(n.chatId);
      toast(t('This chat is gone (expired or deleted)'), { kind: 'error', icon: 'ai' });
    });
}

export function NotificationsButton() {
  const list = useNotifications();
  const read = useMarkNotificationsRead();
  const pop = usePopover();
  const navigate = useNavigate();
  const answers = useAnswerNotes((s) => s.notes);
  const unreadServer = list.data?.unread ?? 0;
  const unread = unreadServer + answers.filter((a) => !a.seen).length;
  const items = list.data?.items ?? [];
  // an answer's note stops counting once the list was looked at: marked when the list closes, so
  // it shows as new while the list is open
  const closeList = () => {
    useAnswerNotes.getState().markSeen();
    pop.close();
  };
  const label = unread ? tn(unread, 'Notifications, {n} unread', 'Notifications, {n} unread') : t('Notifications');
  return (
    <>
      <span className="bell">
        <IconButton
          icon="bell"
          title={label}
          aria-label={label}
          aria-expanded={pop.open}
          onClick={(e) => {
            if (!pop.open && unreadServer) read.mutate();
            if (pop.open) closeList();
            else pop.toggle(e);
          }}
        />
        {unread > 0 && (
          <span className="bell-n" aria-hidden="true">
            {unread > 9 ? '9+' : String(unread)}
          </span>
        )}
      </span>
      <Popover open={pop.open} anchor={pop.anchor} onClose={closeList} label={t('Notifications')} width={320}>
        <div className="nt">
          <div className="nt-h">{t('Notifications')}</div>
          {items.length + answers.length === 0 ? (
            <p className="hint nt-empty">{t('Nothing yet')}</p>
          ) : (
            <ul className="nt-list">
              {answers.map((a) => (
                <li key={`answer-${a.chatId}`} className={a.seen ? undefined : 'new'}>
                  <button
                    type="button"
                    className="ai"
                    onClick={() => {
                      pop.close();
                      openAnswer(a);
                    }}
                  >
                    <span>
                      <Icon name="ai" />
                      {describeAnswer(a)}
                    </span>
                    <span className="hint">{fmtAgo(a.at)}</span>
                  </button>
                </li>
              ))}
              {items.map((n) => (
                <li key={n.id} className={n.readAt ? undefined : 'new'}>
                  <button
                    type="button"
                    onClick={() => {
                      pop.close();
                      if (n.kind === 'assistant.digest') openDigest(n);
                      else void navigate(linkOf(n));
                    }}
                  >
                    <span>
                      {n.kind.startsWith('assistant.') && <Icon name="ai" />}
                      {describeNotification(n)}
                    </span>
                    <span className="hint">{fmtAgo(n.createdAt)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Popover>
    </>
  );
}
