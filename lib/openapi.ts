import 'server-only';

/**
 * The Pangolin Integration API's OpenAPI spec, for the docs tools. It is read from the live
 * spec through Next's data cache, which is shared across serverless instances, so the API
 * is hit at most once per revalidation period and answers never drift far from the served
 * spec. The spec is far too large
 * to hand to a model whole (hundreds of operations), so it is exposed as a search over
 * operations (search_api) and a lookup of one operation's full parameters and schemas
 * (get_api_endpoint).
 */

export const OPENAPI_URL = 'https://api.pangolin.net/v1/openapi.json';
export const SWAGGER_URL = 'https://api.pangolin.net/v1/docs';
const CLOUD_BASE_URL = 'https://api.pangolin.net/v1';
/** how often the data cache refetches the spec from the API */
const REVALIDATE_SECONDS = 5 * 60;
/** how long an instance reuses its parsed copy before asking the data cache again */
const MEMO_TTL_MS = 5 * 60_000;
const METHODS = ['get', 'put', 'post', 'delete', 'patch', 'head', 'options'] as const;

type Operation = {
  description?: string;
  summary?: string;
  operationId?: string;
  tags?: string[];
  parameters?: unknown[];
  requestBody?: unknown;
  responses?: Record<string, unknown>;
  security?: unknown;
  deprecated?: boolean;
};
type Spec = {
  info?: { title?: string; version?: string };
  tags?: { name: string; description?: string }[];
  components?: Record<string, Record<string, unknown>>;
  paths: Record<string, Partial<Record<(typeof METHODS)[number], Operation>>>;
};
type Endpoint = { method: string; path: string; op: Operation; text: string };

let specCache: { at: number; spec: Spec; endpoints: Endpoint[] } | undefined;

function indexSpec(spec: Spec) {
  const endpoints: Endpoint[] = [];
  for (const [path, item] of Object.entries(spec.paths)) {
    for (const method of METHODS) {
      const op = item[method];
      if (!op) continue;
      const text = [method, path, op.operationId, op.summary, op.description, ...(op.tags ?? [])]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      endpoints.push({ method: method.toUpperCase(), path, op, text });
    }
  }
  return endpoints;
}

async function loadSpec() {
  if (!specCache || Date.now() - specCache.at > MEMO_TTL_MS) {
    try {
      const res = await fetch(OPENAPI_URL, {
        next: { revalidate: REVALIDATE_SECONDS },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const spec = (await res.json()) as Spec;
      if (!spec.paths) throw new Error('missing paths');
      specCache = { at: Date.now(), spec, endpoints: indexSpec(spec) };
    } catch (e) {
      console.error('[openapi]', e);
      // keep answering from the last good copy
      if (!specCache) return undefined;
    }
  }
  return specCache;
}

const unavailable = {
  error: `Could not fetch the API spec. Point the user to the Swagger docs at ${SWAGGER_URL} or the spec at ${OPENAPI_URL}.`,
};

const baseUrlNote = `Paths are relative to the API base URL: ${CLOUD_BASE_URL} for Pangolin Cloud, or https://api.<your-domain>/v1 for self-hosted (once the Integration API is enabled). Authenticate with an API key as a bearer token: "Authorization: Bearer <key>".`;

/** resolve local "#/components/..." refs, guarding against cycles */
function resolveRefs(value: unknown, spec: Spec, seen: string[] = []): unknown {
  if (Array.isArray(value)) return value.map((v) => resolveRefs(v, spec, seen));
  if (!value || typeof value !== 'object') return value;
  const obj = value as Record<string, unknown>;
  const ref = obj.$ref;
  if (typeof ref === 'string' && ref.startsWith('#/')) {
    if (seen.includes(ref)) return { $ref: ref, note: 'recursive' };
    let target: unknown = spec;
    for (const part of ref.slice(2).split('/')) {
      target = (target as Record<string, unknown> | undefined)?.[part.replace(/~1/g, '/').replace(/~0/g, '~')];
    }
    return target === undefined ? obj : resolveRefs(target, spec, [...seen, ref]);
  }
  return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, resolveRefs(v, spec, seen)]));
}

/** the API creates with PUT and updates with POST */
const verbMethods: Record<string, string[]> = {
  create: ['PUT'],
  add: ['PUT', 'POST'],
  update: ['POST', 'PATCH'],
  edit: ['POST', 'PATCH'],
  delete: ['DELETE'],
  remove: ['DELETE', 'POST'],
  list: ['GET'],
  get: ['GET'],
};

function tokenize(text: string) {
  return text
    .toLowerCase()
    .split(/[^a-z0-9{}]+/)
    .filter((t) => t.length > 1);
}

function summarize(e: Endpoint) {
  return {
    method: e.method,
    path: e.path,
    tags: e.op.tags,
    description: e.op.summary ?? e.op.description,
    ...(e.op.deprecated ? { deprecated: true } : {}),
  };
}

export async function searchApi({ query, tag, limit }: { query?: string; tag?: string; limit: number }) {
  const data = await loadSpec();
  if (!data) return unavailable;

  const tagFilter = tag?.trim().toLowerCase();
  let endpoints = tagFilter
    ? data.endpoints.filter((e) => e.op.tags?.some((t) => t.toLowerCase() === tagFilter))
    : data.endpoints;

  const terms = tokenize(query ?? '');
  if (!terms.length && !tagFilter) {
    // no query: list the tags (API areas) so the caller can narrow down
    const counts = new Map<string, number>();
    for (const e of data.endpoints) for (const t of e.op.tags ?? []) counts.set(t, (counts.get(t) ?? 0) + 1);
    return {
      note: `Pass a query (keywords like "create site" or "list users") and/or a tag to find endpoints. ${baseUrlNote}`,
      tags: [...counts].map(([name, operations]) => ({ name, operations })),
    };
  }

  if (terms.length) {
    endpoints = endpoints
      .map((e) => {
        let score = 0;
        const path = e.path.toLowerCase();
        // the resource the endpoint acts on, e.g. "site" in "/org/{orgId}/site"
        const last = path.split('/').filter((s) => s && !s.startsWith('{')).pop() ?? '';
        for (const term of terms) {
          if (verbMethods[term]?.includes(e.method)) score += 1;
          // a term can match a word stem, e.g. "site" in "sites"
          const stem = term.replace(/s$/, '');
          if (!e.text.includes(stem)) continue;
          score += 1;
          if (path.includes(stem)) score += 2;
          const lastStem = last.replace(/s$/, '');
          if (lastStem === stem || lastStem.endsWith(`-${stem}`)) score += 2;
          if (e.method.toLowerCase() === term) score += 2;
          if (e.op.tags?.some((t) => t.toLowerCase().includes(stem))) score += 1;
        }
        // legacy endpoints are kept for compatibility; prefer the current ones
        if (e.op.deprecated || e.op.tags?.some((t) => /legacy/i.test(t))) score -= 1;
        return { e, score };
      })
      .filter((r) => r.score > 0)
      .sort((a, b) => b.score - a.score)
      .map((r) => r.e);
  }

  const results = endpoints.slice(0, limit).map(summarize);
  return {
    note: `${results.length} of ${endpoints.length} matching endpoints. Call get_api_endpoint with a method and path for parameters, request body, and response schema. ${baseUrlNote}`,
    endpoints: results,
  };
}

export async function getApiEndpoint({ method, path }: { method: string; path: string }) {
  const data = await loadSpec();
  if (!data) return unavailable;

  // accept full URLs and paths with or without the /v1 prefix
  let p = path.trim();
  try {
    p = decodeURIComponent(new URL(p, 'http://x').pathname);
  } catch {
    // not a URL, use as is
  }
  p = p.replace(/^\/v1(?=\/)/, '').replace(/\/+$/, '') || '/';
  const m = method.trim().toUpperCase();

  // match path templates loosely so "/org/acme/sites" finds "/org/{orgId}/sites"
  const pattern = (template: string) =>
    new RegExp(`^${template.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{[^/]+?\}/g, '[^/]+')}$`);
  const candidates = data.endpoints.filter((e) => e.path === p || pattern(e.path).test(p));
  const match = candidates.find((e) => e.method === m && e.path === p) ?? candidates.find((e) => e.method === m);

  if (!match) {
    const samePath = candidates.map((e) => `${e.method} ${e.path}`);
    return {
      error: samePath.length
        ? `No ${m} operation on "${p}". Operations on this path: ${samePath.join(', ')}.`
        : `No endpoint at "${p}". Use search_api to find the right path.`,
    };
  }

  const op = resolveRefs(match.op, data.spec) as Operation;
  return {
    method: match.method,
    path: match.path,
    url: `${CLOUD_BASE_URL}${match.path}`,
    note: baseUrlNote,
    tags: op.tags,
    description: op.summary ?? op.description,
    ...(op.summary && op.description ? { details: op.description } : {}),
    ...(op.deprecated ? { deprecated: true } : {}),
    parameters: op.parameters,
    requestBody: op.requestBody,
    responses: op.responses,
  };
}
