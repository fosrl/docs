import { param, type SearchParams } from './range';

/**
 * Which site an event came from. The docs (docs.pangolin.net) and pangolin.net
 * ("landing") both send AI chats and searches to the same tables, tagged with `site`.
 * The Pangolin Cloud dashboard ("dashboard") sends its "Ask Pangolin AI" chats, with the
 * user's org and email. Page votes only exist on the docs.
 */
export type Site = 'docs' | 'landing' | 'dashboard';

export const sites = [
  { id: undefined, label: 'All sites' },
  { id: 'docs', label: 'Docs' },
  { id: 'landing', label: 'pangolin.net' },
  { id: 'dashboard', label: 'Dashboard' },
] as const satisfies readonly { id: Site | undefined; label: string }[];

/** `?site=docs|landing|dashboard`; anything else (or nothing) means every site */
export function resolveSite(params: SearchParams): Site | undefined {
  const value = param(params, 'site');
  return value === 'docs' || value === 'landing' || value === 'dashboard' ? value : undefined;
}

export const siteLabel: Record<Site, string> = { docs: 'Docs', landing: 'pangolin.net', dashboard: 'Dashboard' };

const siteUrls: Record<Site, string> = {
  docs: process.env.DOCS_SITE_URL ?? 'https://docs.pangolin.net',
  landing: process.env.LANDING_SITE_URL ?? 'https://pangolin.net',
  dashboard: process.env.DASHBOARD_SITE_URL ?? 'https://app.pangolin.net',
};

/** absolute link for a path (or full URL) recorded on `site` */
export function siteHref(site: Site, path: string) {
  return /^https?:\/\//.test(path) ? path : `${siteUrls[site]}${path}`;
}
