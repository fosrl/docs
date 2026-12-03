import 'server-only';

/**
 * GitHub release notes for Pangolin components. Some components share a repo and are
 * told apart by a tag prefix (e.g. windows-0.18.0 and linux-0.3.0 in fosrl/windows-linux).
 */
export const releaseComponents = {
  pangolin: { repo: 'pangolin', prefix: '' },
  newt: { repo: 'newt', prefix: '' },
  olm: { repo: 'olm', prefix: '' },
  gerbil: { repo: 'gerbil', prefix: '' },
  cli: { repo: 'cli', prefix: '' },
  'pangolin-node': { repo: 'pangolin-node', prefix: '' },
  windows: { repo: 'windows-linux', prefix: 'windows-' },
  linux: { repo: 'windows-linux', prefix: 'linux-' },
  mac: { repo: 'apple', prefix: 'mac-' },
  ios: { repo: 'apple', prefix: 'ios-' },
  android: { repo: 'android', prefix: '' },
} as const;

export type ReleaseComponent = keyof typeof releaseComponents;

const RELEASES_TTL_MS = 10 * 60_000;
const MAX_BODY_CHARS = 6_000;
const MAX_TOTAL_CHARS = 40_000;

type GitHubRelease = {
  tag_name: string;
  name: string | null;
  body: string | null;
  html_url: string;
  published_at: string | null;
  prerelease: boolean;
  draft: boolean;
};

const releasesCache = new Map<string, { at: number; data: GitHubRelease[] }>();

async function fetchReleases(repo: string) {
  const cached = releasesCache.get(repo);
  if (cached && Date.now() - cached.at < RELEASES_TTL_MS) return cached.data;

  try {
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    };
    // optional: unauthenticated requests are limited to 60/hour per IP
    if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
    const res = await fetch(`https://api.github.com/repos/fosrl/${repo}/releases?per_page=100`, {
      headers,
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = ((await res.json()) as GitHubRelease[]).filter((r) => !r.draft);
    releasesCache.set(repo, { at: Date.now(), data });
    return data;
  } catch (e) {
    console.error('[release-notes]', repo, e);
    // serve stale data rather than nothing
    return cached?.data;
  }
}

/** "1.27.0", "v1.27.0" and "windows-0.18.0" all compare equal to their bare version */
function bareVersion(tag: string, prefix: string) {
  let v = tag.trim();
  if (prefix && v.startsWith(prefix)) v = v.slice(prefix.length);
  return v.replace(/^v/i, '');
}

export async function getReleaseNotes({
  component,
  version,
  since,
  limit,
}: {
  component: ReleaseComponent;
  version?: string;
  since?: string;
  limit: number;
}) {
  const { repo, prefix } = releaseComponents[component];
  const allReleases = `https://github.com/fosrl/${repo}/releases`;
  const fetched = await fetchReleases(repo);
  if (!fetched)
    return { error: `Could not fetch release notes. Point the user to ${allReleases}.`, allReleases };

  // GitHub lists releases newest first
  const releases = fetched.filter((r) => !prefix || r.tag_name.startsWith(prefix));

  let selected: GitHubRelease[];
  if (version) {
    const want = bareVersion(version, prefix);
    const match = releases.find((r) => bareVersion(r.tag_name, prefix) === want);
    if (!match)
      return {
        error: `No ${component} release "${version}" found among the ${releases.length} most recent releases.`,
        recentVersions: releases.slice(0, 15).map((r) => bareVersion(r.tag_name, prefix)),
        allReleases,
      };
    selected = [match];
  } else if (since) {
    const want = bareVersion(since, prefix);
    const index = releases.findIndex((r) => bareVersion(r.tag_name, prefix) === want);
    if (index === -1)
      return {
        error: `No ${component} release "${since}" found among the ${releases.length} most recent releases.`,
        recentVersions: releases.slice(0, 15).map((r) => bareVersion(r.tag_name, prefix)),
        allReleases,
      };
    selected = releases.slice(0, index).slice(0, limit);
  } else {
    selected = releases.slice(0, limit);
  }

  let total = 0;
  let truncated = false;
  const out = [];
  for (const r of selected) {
    let notes = (r.body ?? '').replace(/\r\n/g, '\n').trim();
    if (notes.length > MAX_BODY_CHARS) {
      notes = `${notes.slice(0, MAX_BODY_CHARS)}\n[truncated, see ${r.html_url}]`;
    }
    if (total + notes.length > MAX_TOTAL_CHARS) {
      truncated = true;
      break;
    }
    total += notes.length;
    out.push({
      version: bareVersion(r.tag_name, prefix),
      tag: r.tag_name,
      name: r.name || r.tag_name,
      publishedAt: r.published_at,
      prerelease: r.prerelease || undefined,
      url: r.html_url,
      notes,
    });
  }

  return {
    component,
    allReleases,
    ...(since && { note: `${out.length} release(s) newer than ${since}, newest first.` }),
    ...(truncated && {
      truncatedNote: 'Not every requested release fit; ask for fewer or a specific version.',
    }),
    releases: out,
  };
}
