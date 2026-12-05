// /admin/:section (PLAN Phase 19, ADR 0025): the instance's administration, for administrators
// only. It shows accounts and counts, never anyone's financial data. A lazy chunk: most users never
// load it.

import { Navigate, useOutletContext, useParams } from 'react-router';

import { useDeveloperInfo } from '../api/hooks/admin';
import { msg, t, tm, type Msg } from '../i18n/core';
import type { ShellContext } from '../shell/AppShell';
import type { IconName } from '../ui/icons';
import { Icon } from '../ui/Icon';
import { SectionNav } from '../ui/SectionNav';
import { AssistantAdmin } from './Assistant';
import { DeveloperAdmin } from './Developer';
import { InstanceSettings } from './Instance';
import { ThemesAdmin } from './Themes';
import { UsageAdmin } from './Usage';
import { UsersAdmin } from './Users';

export const SECTIONS = [
  { id: 'users', label: msg('Users'), icon: 'idcard', Body: UsersAdmin },
  { id: 'instance', label: msg('Defaults and features'), icon: 'toggles', Body: InstanceSettings },
  { id: 'themes', label: msg('Colour themes'), icon: 'palette', Body: ThemesAdmin },
  { id: 'assistant', label: msg('Assistant'), icon: 'robot', Body: AssistantAdmin },
  { id: 'usage', label: msg('Usage'), icon: 'meter', Body: UsageAdmin },
  // only while FINUANCE_DEVELOPER_MODE is on: GET /admin/developer answers 404 otherwise
  { id: 'developer', label: msg('Developer'), icon: 'terminal', Body: DeveloperAdmin },
] as const satisfies readonly { id: string; label: Msg; icon: IconName; Body: () => React.JSX.Element }[];

export function AdminPage() {
  const { user } = useOutletContext<ShellContext>();
  const { section } = useParams();
  const developer = useDeveloperInfo(user.isAdmin);
  if (!user.isAdmin) return <Navigate to="/" replace />;
  // the instance requires two-step sign-in of administrators, and this one hasn't set it up: every
  // administration route answers 403 until they do (ADR 0040)
  if (user.secondFactorRequired) return <Navigate to="/settings/security" replace />;
  const sections = SECTIONS.filter((s) => s.id !== 'developer' || developer.isSuccess);
  // a direct visit to the Developer section waits for the answer before deciding
  if (section === 'developer' && developer.isPending) return null;
  const current = sections.find((s) => s.id === section);
  if (!current) return <Navigate to="/admin/users" replace />;
  const Body = current.Body;
  return (
    <div className="settings">
      <SectionNav
        label={t('Administration')}
        items={[
          ...sections.map((s) => ({ to: `/admin/${s.id}`, icon: s.icon, label: tm(s.label) })),
          { to: '/settings/general', icon: 'cog', label: t('Settings') },
        ]}
      />
      <div className="set-body">
        <h1>
          <Icon name={current.icon} />
          {tm(current.label)}
        </h1>
        <Body />
      </div>
    </div>
  );
}
