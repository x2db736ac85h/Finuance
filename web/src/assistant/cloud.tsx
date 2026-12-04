// Who gets the data of a cloud connection, and where (Phase 26, 26.5): the words the consent
// dialog, the "cloud" badge and the settings use, from what the server says about the connection.

import type { AssistantConnection } from '../api/hooks/assistant';
import { T } from '../i18n/T';

/** "Google Cloud (Vertex AI), europe-west4", "Anthropic", or "" when the server names nobody. */
export function cloudWhere(c: Pick<AssistantConnection, 'provider' | 'location'>): string {
  if (!c.provider) return '';
  return c.location ? `${c.provider}, ${c.location}` : c.provider;
}

/**
 * The sentence that says who runs the connection, its name in bold: "**Claude** is a cloud service
 * run by Anthropic. It runs outside this server." A sentence of its own for each case, so that a
 * language can place the name, the provider and the place where it needs them.
 */
export function CloudWho({ c }: { c: Pick<AssistantConnection, 'label' | 'provider' | 'location'> }) {
  const b = <b />;
  if (!c.provider) return <T text="<b>{label}</b> runs outside this server." params={{ label: c.label }} b={b} />;
  const params = { label: c.label, provider: c.provider, location: c.location ?? '' };
  if (c.location === 'global')
    return (
      <T
        text="<b>{label}</b> is a cloud service run by {provider}, wherever it chooses to process each request. It runs outside this server."
        params={params}
        b={b}
      />
    );
  if (c.location)
    return (
      <T
        text="<b>{label}</b> is a cloud service run by {provider}, in {location}. It runs outside this server."
        params={params}
        b={b}
      />
    );
  return (
    <T text="<b>{label}</b> is a cloud service run by {provider}. It runs outside this server." params={params} b={b} />
  );
}
