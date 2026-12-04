// The Shared page (Phase 19, ADR 0028): /shared is the timeline of personal and shared groups with
// invitations, per-year sums, a comparison of the groups and "next time" hints, and since Phase 26
// (U8) the friends they can be shared with; /shared/:groupId is one shared group. Its own chunk,
// loaded when the page first opens.

import { useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router';

import { useMeta } from '../api/hooks/me';
import { useSharedGroups, useTimeline, type TimelineGroup } from '../api/hooks/shared';
import { money } from '../charts/lib/money';
import { groupColor } from '../groups/colors';
import { fmtDay } from '../lib/dates';
import { errorMessage } from '../lib/errors';
import { fmtInt, fmtShare } from '../lib/format';
import { msg, t, tm, tn, tx, type Msg } from '../i18n/core';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import type { IconName } from '../ui/icons';
import { useScrollToHash } from '../lib/useScrollToHash';
import { ShareDialog } from './dialogs';
import { FriendsPanel } from './Friends';
import { GroupPage } from './GroupPage';
import { SpendCurve } from './SpendCurve';
import { hintText, TIMELINE_KIND_LABEL } from './text';
import { sharedPath, txPath } from '../lib/paths';
import { useViews, viewOf } from '../stores/viewStore';

export function SharedPage() {
  const { groupId } = useParams();
  const meta = useMeta();
  const groupsOn = meta.data?.features.sharedGroups !== false;
  // friends only where the instance has them: switched on, and not a demo (ADR 0027)
  const friendsOn = meta.data?.features.friends !== false && !meta.data?.demoMode;
  if (meta.data && !groupsOn && !friendsOn) return <Navigate to="/" replace />;
  if (meta.data && !groupsOn) return groupId ? <Navigate to="/shared" replace /> : <FriendsOnly />;
  return groupId ? <GroupPage key={groupId} id={groupId} /> : <Timeline friends={friendsOn} />;
}

/** An instance with friends but without shared groups: the page is the friends alone. */
function FriendsOnly() {
  useScrollToHash();
  return (
    <div className="sh-page">
      <header className="sh-head">
        <div className="sh-title">
          <h1>{t('Shared')}</h1>
          <span className="muted">{t('Your friends on this instance')}</span>
        </div>
      </header>
      <FriendsPanel />
    </div>
  );
}

/** The timeline's three positions (Phase 27): everything, your own groups, the ones shared with friends. */
type Show = 'all' | TimelineGroup['source'];
const SHOW: readonly { id: Show; label: Msg; icon: IconName }[] = [
  { id: 'all', label: msg('All'), icon: 'layers' },
  { id: 'personal', label: msg('Personal'), icon: 'tag' },
  { id: 'shared', label: msg('Shared'), icon: 'users' },
];

function span(g: TimelineGroup): string {
  if (!g.firstOn || !g.lastOn) return t('no expenses yet');
  return g.firstOn === g.lastOn
    ? fmtDay(g.firstOn)
    : t('{from} – {to}', { from: fmtDay(g.firstOn), to: fmtDay(g.lastOn) });
}

function Timeline({ friends }: { friends: boolean }) {
  const tl = useTimeline();
  useScrollToHash(tl.isSuccess);
  const shared = useSharedGroups();
  const navigate = useNavigate();
  const [show, setShow] = useState<Show>('all');
  const [creating, setCreating] = useState(false);
  const invites = (shared.data ?? []).filter((g) => g.me.state === 'invited');
  const data = tl.data;
  const groups = (data?.groups ?? []).filter((g) => show === 'all' || g.source === show);
  const both = new Set((data?.groups ?? []).map((g) => g.source)).size > 1;
  const byId = new Map((data?.groups ?? []).map((g) => [g.id, g]));
  // A shared group opens its page; a personal group opens the table showing exactly its
  // transactions, whenever they were (Phase 26, U9: it used to be a name with nothing behind it).
  const open = (g: TimelineGroup) => {
    if (g.source === 'shared') {
      void navigate(sharedPath(g.id));
      return;
    }
    const { patch, views } = useViews.getState();
    patch('all', {
      filters: { group: { cond: `=${g.name}`, excluded: [] } },
      hidden: viewOf(views, 'all').hidden.filter((c) => c !== 'group'),
      period: 'all',
      custom: null,
      search: '',
      toolFilter: null,
    });
    void navigate(txPath());
  };
  return (
    <div className="sh-page">
      <header className="sh-head">
        <div className="sh-title">
          <h1>{t('Shared')}</h1>
          <span className="muted">{t('Trips and groups, yours and shared with friends')}</span>
          <span className="sh-tools">
            <Button
              size="sm"
              icon="plus"
              onClick={() => {
                setCreating(true);
              }}
            >
              {t('New shared group')}
            </Button>
          </span>
        </div>
      </header>
      {tl.isError && <p className="set-err">{errorMessage(tl.error)}</p>}
      {friends && <FriendsPanel />}
      {invites.length > 0 && (
        <section className="sh-invite" aria-label={t('Invitations')}>
          <h2>{t('Invitations')}</h2>
          <ul>
            {invites.map((g) => (
              <li key={g.id}>
                <b>{g.name}</b>
                <Button
                  size="sm"
                  onClick={() => {
                    void navigate(sharedPath(g.id));
                  }}
                >
                  {tx('verb', 'Open')}
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {data && data.hints.length > 0 && (
        <section className="sh-hints" aria-label={t('Next time')}>
          <h2>{t('Next time')}</h2>
          <ul>
            {data.hints.map((h) => (
              <li key={`${h.groupId}-${h.kind}`}>{hintText(h, byId.get(h.groupId))}</li>
            ))}
          </ul>
        </section>
      )}
      {data && data.years.length > 0 && (
        <section className="sh-years" aria-label={t('Per year')}>
          <h2>{t('Per year')}</h2>
          <div className="sh-years-in">
            <table className="adm-table">
              <thead>
                <tr>
                  <th>{t('Year')}</th>
                  <th className="num">{t('Groups')}</th>
                  <th className="num">{t('Days')}</th>
                  <th className="num">{t('Spent')}</th>
                </tr>
              </thead>
              <tbody>
                {data.years.map((y) => (
                  <tr key={y.year}>
                    <td>{y.year}</td>
                    <td className="num">{fmtInt(y.groups)}</td>
                    <td className="num">{fmtInt(y.days)}</td>
                    <td className="num">{money(y.spentMinor, y.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <SpendCurve groups={data.groups} currency={data.years[0]?.currency ?? ''} />
          </div>
        </section>
      )}
      <section className="sh-timeline" aria-label={t('Timeline')}>
        <div className="sh-bal-h">
          <h2>{t('Timeline')}</h2>
          {both && (
            <span className="seg seg-l sh-show" role="radiogroup" aria-label={t('Show')}>
              {SHOW.map((o) => (
                <button
                  key={o.id}
                  type="button"
                  role="radio"
                  aria-checked={show === o.id}
                  className={show === o.id ? 'on' : undefined}
                  onClick={() => {
                    setShow(o.id);
                  }}
                >
                  <Icon name={o.icon} />
                  {tm(o.label)}
                </button>
              ))}
            </span>
          )}
        </div>
        {data && !data.groups.length && (
          <p className="hint">
            {t(
              "No groups yet. Make a group in the table (Groups → New group), put a trip's transactions in it, then share it here or from the group menu — or start an empty shared group and add expenses as you go.",
            )}
          </p>
        )}
        {groups.length > 0 && (
          <table className="adm-table sh-table">
            <thead>
              <tr>
                <th>{t('Group')}</th>
                <th>{t('Dates')}</th>
                <th className="num">{t('Days')}</th>
                <th className="num">{t('Spent')}</th>
                <th className="num">{t('Per day')}</th>
                <th>{t('Largest category')}</th>
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => (
                <tr key={g.id} className={g.source === 'shared' ? 'sh-row' : undefined}>
                  <td>
                    <i className="gdot-i" style={{ background: groupColor(g.color) }} />{' '}
                    <button
                      type="button"
                      className="adm-link"
                      title={g.source === 'shared' ? t('Open the shared group') : t("Show this group's transactions")}
                      onClick={() => {
                        open(g);
                      }}
                    >
                      {g.name}
                    </button>{' '}
                    <span className="sh-badge">
                      {g.source === 'shared'
                        ? tx('a tag: the group is shared with friends', 'shared')
                        : tm(TIMELINE_KIND_LABEL[g.kind])}
                    </span>
                  </td>
                  <td>{span(g)}</td>
                  <td className="num">{fmtInt(g.days)}</td>
                  <td className="num">{money(g.spentMinor, g.currency)}</td>
                  <td className="num">{money(g.perDayMinor, g.currency)}</td>
                  <td>
                    {g.topCategory
                      ? `${g.topCategory.name || t('(uncategorised)')} · ${fmtShare(g.topCategoryShare ?? 0)}`
                      : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {data && (
          <p className="hint">
            {tn(
              data.groups.length,
              "{n} group; a shared group's totals are everyone's expenses in it.",
              "{n} groups; a shared group's totals are everyone's expenses in it.",
            )}
          </p>
        )}
      </section>
      {creating && (
        <ShareDialog
          onClose={() => {
            setCreating(false);
          }}
        />
      )}
    </div>
  );
}
