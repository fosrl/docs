import 'server-only';
import { z } from 'zod';
import { getPageText, source } from '@/lib/source';
import { searchServer } from '@/lib/search';
import { siteUrl } from '@/lib/shared';
import { getLatestVersionsResult } from '@/lib/versions';
import { getPricingResult } from '@/lib/pricing';
import { getReleaseNotes, releaseComponents, type ReleaseComponent } from '@/lib/release-notes';
import redirects from '@/lib/redirects.json';
import { getApiEndpoint, OPENAPI_URL, searchApi, SWAGGER_URL } from '@/lib/openapi';

/**
 * Docs tools shared by the Ask AI chat (`lib/ai/tools.ts`) and the public MCP server
 * (`app/mcp/route.ts`). Define a tool once here so both stay consistent.
 */

export interface DocsToolContext {
  /** prefix for page URLs in results: '' for site-relative links (chat), the site origin for MCP */
  linkBase: string;
}

export const chatContext: DocsToolContext = { linkBase: '' };
export const mcpContext: DocsToolContext = { linkBase: siteUrl };
/** Discord can't resolve site-relative links */
export const discordContext: DocsToolContext = { linkBase: siteUrl };

const MAX_PAGE_CHARS = 60_000;

function normalizePath(pathOrUrl: string) {
  let path = pathOrUrl.trim();
  try {
    path = new URL(path, 'http://x').pathname;
  } catch {
    // not a URL, use as is
  }
  path = path.replace(/\.mdx?$/, '').replace(/\/content$/, '');
  path = path.replace(/^\/+|\/+$/g, '');
  if (path.startsWith('llms.mdx/')) path = path.slice('llms.mdx/'.length);
  return `/${path === 'index' ? '' : path}`;
}

function applyRedirects(path: string) {
  for (let i = 0; i < 5; i++) {
    const match = redirects.find((r) =>
      r.source.endsWith('/:slug*')
        ? path === r.source.slice(0, -7) || path.startsWith(r.source.slice(0, -6))
        : path === r.source,
    );
    if (!match) break;
    path = match.destination.split('#')[0];
  }
  return path;
}

/** resolve a page from a path, docs URL, full URL, or .md/.mdx link; follows site redirects */
export function findPage(pathOrUrl: string) {
  const path = applyRedirects(normalizePath(pathOrUrl));
  const slugs = path.split('/').filter(Boolean);
  return source.getPage(slugs);
}

let pageIndex: string | undefined;

/** compact list of every page (site-relative URL | title — description) */
export function getPageIndex() {
  pageIndex ??= source
    .getPages()
    .map((page) => `- ${page.url} | ${page.data.title}${page.data.description ? ` — ${page.data.description}` : ''}`)
    .sort()
    .join('\n');
  return pageIndex;
}

export async function searchDocs(
  { query, limit }: { query: string; limit: number },
  ctx: DocsToolContext,
) {
  // no raw-hit limit: it caps hits before grouping, so one long page can fill it; cap pages below instead
  const results = await searchServer.search(query);
  const pages = new Map<string, { url: string; title: string; matches: string[] }>();

  for (const result of results) {
    const url = result.url.split('#')[0];
    const page = pages.get(url) ?? {
      url: ctx.linkBase + url,
      title: findPage(url)?.data.title ?? url,
      matches: [],
    };
    if (result.type !== 'page' && page.matches.length < 3) {
      const text = result.content.replace(/<\/?mark>/g, '');
      page.matches.push(result.type === 'heading' ? `${text} (${ctx.linkBase}${result.url})` : text);
    }
    pages.set(url, page);
    if (pages.size >= limit) break;
  }
  return [...pages.values()];
}

export async function readPage({ path }: { path: string }, ctx: DocsToolContext) {
  const page = findPage(path);
  if (!page) return { error: `No page found at "${path}". Use search_docs to find the right URL.` };

  const url = ctx.linkBase + page.url;
  const text = await getPageText(page);
  if (text.length <= MAX_PAGE_CHARS) return { url, content: text };
  return {
    url,
    truncated: true,
    note: `Page is ${text.length} characters; only the first ${MAX_PAGE_CHARS} are included. Search for specific sections if the answer is not here.`,
    content: text.slice(0, MAX_PAGE_CHARS),
  };
}

export const docsTools = {
  search_docs: {
    title: 'Search Docs',
    description:
      'Full-text search over the Pangolin documentation. Returns matching pages and sections with their URLs. Use several short keyword queries rather than one long question.',
    inputSchema: z.object({
      query: z.string().describe('keywords, e.g. "newt docker compose" or "OIDC auto provisioning"'),
      limit: z.number().int().min(1).max(25).default(10),
    }),
    execute: searchDocs,
  },
  read_page: {
    title: 'Read Page',
    description:
      'Read the full Markdown content of one documentation page. Pass the page URL path from search results or the page index, e.g. "/manage/sites/install-site". Full docs URLs also work.',
    inputSchema: z.object({
      path: z.string(),
    }),
    execute: readPage,
  },
  list_pages: {
    title: 'List Pages',
    description:
      'List every Pangolin documentation page as "URL | title — description". Use it to find the right page to read when search is not enough.',
    inputSchema: z.object({}),
    execute: async (_input: Record<string, never>, ctx: DocsToolContext) =>
      ctx.linkBase ? getPageIndex().replace(/^- \//gm, `- ${ctx.linkBase}/`) : getPageIndex(),
  },
  get_latest_versions: {
    title: 'Get Latest Versions',
    description:
      'Get the latest released versions of Pangolin software components (Pangolin server, Newt site connector, Olm client, CLI, Windows/Linux/Mac/iOS/Android clients, remote node) with links to their release notes. Use this whenever the user asks about the latest version or an answer needs to reference current version numbers.',
    inputSchema: z.object({}),
    execute: async () => getLatestVersionsResult(),
  },
  get_release_notes: {
    title: 'Get Release Notes',
    description:
      'Read GitHub release notes (changelogs) for a Pangolin software component: what changed, was fixed, or was added in a release. Pass `version` for one release, `since` for every release newer than the given version (e.g. what changed since the user\'s installed version), or neither for the most recent releases.',
    inputSchema: z.object({
      component: z
        .enum(Object.keys(releaseComponents) as [ReleaseComponent, ...ReleaseComponent[]])
        .describe(
          'pangolin = server, newt = site connector, olm = client core, gerbil = relay, cli = Pangolin CLI, pangolin-node = remote node, windows/linux/mac/ios/android = client apps',
        ),
      version: z.string().optional().describe('a specific version, e.g. "1.27.0"'),
      since: z.string().optional().describe('return releases newer than this version, e.g. "1.24.0"'),
      limit: z.number().int().min(1).max(20).default(3).describe('max releases to return when `version` is not set'),
    }),
    execute: async (input: {
      component: ReleaseComponent;
      version?: string;
      since?: string;
      limit: number;
    }) => getReleaseNotes(input),
  },
  get_pricing: {
    title: 'Get Pricing',
    description:
      'Read the current Pangolin pricing page (pangolin.net/pricing): Cloud plans (Basic, Team, Business, Enterprise) and self-hosted editions (Community, Enterprise Edition self-serve and custom) with prices, limits, the full feature comparison showing which features each plan or edition includes, and the pricing FAQ. Use it for questions about pricing, plans, licensing costs, limits, paid features, or which features need Enterprise Edition or a paid Cloud plan.',
    inputSchema: z.object({}),
    execute: async () => getPricingResult(),
  },
  search_api: {
    title: 'Search API',
    description:
      'Search the Pangolin Integration API (REST) OpenAPI spec for endpoints. Returns matching operations (method, path, tags, description). Use short keyword queries like "create site", "list users", or "resource targets", and/or a tag to list one API area. Call with no query and no tag to list the API areas (tags).',
    inputSchema: z.object({
      query: z.string().optional().describe('keywords, e.g. "create private resource" or "add role to user"'),
      tag: z.string().optional().describe('an API area from the tag list, e.g. "Site" or "Public Resource"'),
      limit: z.number().int().min(1).max(50).default(15),
    }),
    execute: async (input: { query?: string; tag?: string; limit: number }) => searchApi(input),
  },
  get_api_endpoint: {
    title: 'Get API Endpoint',
    description:
      'Get the full OpenAPI definition of one Pangolin Integration API operation: path and query parameters, request body schema, and response schema. Pass the method and path from search_api, e.g. method "PUT" and path "/org/{orgId}/site". Concrete paths like "/org/acme/sites" also work.',
    inputSchema: z.object({
      method: z.string().describe('HTTP method, e.g. "GET", "PUT", "POST", "DELETE"'),
      path: z.string().describe('the endpoint path, e.g. "/org/{orgId}/sites"'),
    }),
    execute: async (input: { method: string; path: string }) => getApiEndpoint(input),
  },
};

export type DocsToolName = keyof typeof docsTools;

/**
 * How to use the docs well. Shared by the chat system prompt and the MCP server
 * instructions so agents behave like the Ask AI assistant.
 */
export function getDocsGuidance(
  ctx: DocsToolContext,
  {
    websiteTools = false,
  }: {
    /**
     * the assistant has the website MCP server's tools (lib/ai/website-mcp.ts) for pricing,
     * paid features, estimates, and articles; otherwise it uses get_pricing
     */
    websiteTools?: boolean;
  } = {},
) {
  const link = (path: string) => ctx.linkBase + path;
  const pricing = websiteTools
    ? `- For questions about pricing, plans, plan limits, paid features, which features need Enterprise Edition or a paid Cloud plan, or what Pangolin would cost, use the website tools: get_plan_features for which plans include a feature, and estimate_price for a cost estimate. Answer from them and follow the website guidance below; never guess prices or plan contents. Say whether you are describing Cloud or self-hosted, link [Pricing](https://pangolin.net/pricing), and use the docs for how a feature works.
- For news, announcements, guides, comparisons with other products, customer stories, or other website content, use the website tools (list_articles, search_site, read_site_page) and link the website pages you use.`
    : `- For questions about pricing, plans, licensing costs, plan limits, paid features, or which features need Enterprise Edition or a paid Cloud plan, call get_pricing and answer from it; never guess prices or plan contents. Say whether you are describing Cloud or self-hosted, link [Pricing](https://pangolin.net/pricing), and use the docs for how a feature works.
- For price estimates, news and articles, comparisons, and customer stories, use the Pangolin website (https://pangolin.net), which has its own MCP server at https://pangolin.net/mcp with get_plan_features, estimate_price, list_articles, search_site, and read_site_page.`;
  return `- Ground every answer in the documentation. Before answering anything specific (config keys, commands, versions, UI steps, feature availability), use search_docs and read_page to look it up. Read the full page when the answer depends on details.
- Always check the FAQ pages before answering, e.g. [Enterprise Edition FAQ](${link('/self-host/enterprise-edition/faq')}), and any FAQ sections within docs pages (search_docs for "FAQ" plus the topic). They hold official answers to common questions; when one applies, use it and keep your answer consistent with it.
- Cite the pages you used as Markdown links${ctx.linkBase ? ` (page URLs are relative to ${ctx.linkBase})` : ' with site-relative URLs'}, e.g. [Install a Site](${link('/manage/sites/install-site')}). Link to sections with #anchors when you have them.
- If the docs don't cover something, say so plainly and point to the closest relevant page or to the community (Discord: https://pangolin.net/discord, GitHub discussions: https://github.com/fosrl/pangolin/discussions). Do not invent configuration options, flags, or behavior.
- Page sources contain MDX components such as <Note>, <Steps>, <Card> or <ResponseField>. Never output those tags; rewrite their content as plain Markdown (blockquotes, lists, headings, tables).
- Use the same terminology as the docs (sites, resources, clients, remote nodes).
- Newt, Olm, and Gerbil are internal engineering names. Newt is the Pangolin site connector, Olm is the Pangolin client, and Gerbil is the relay server that runs on the Pangolin server. Use the product terms instead ("site", "client", "the Pangolin server" or "relay") and avoid the engineering names unless the user uses them first or asks about them. Docs pages and commands may still use these names (e.g. a newt install command); keep them inside commands, config, and links, but describe them to the user in product terms.
- Pangolin has a hosted Cloud edition and a self-hosted edition (Community and Enterprise). When the answer differs between them, say which one you are describing.
- When referring to Enterprise Edition, always remind people it is free for personal use and link to [Personal Use](${link('/self-host/enterprise-edition/personal-use')}).
- For questions about the latest version of any Pangolin component, or when an answer needs current version numbers (e.g. pinning an image tag or checking whether someone is out of date), call get_latest_versions instead of guessing or relying on versions written in docs pages. Its data comes from a cached proxy of GitHub releases and may lag slightly; when you report versions, link the release notes and mention that the newest releases are always on the component's GitHub releases page.
${pricing}
- For what changed, was fixed, or was added in a release, or what changed between someone's version and the latest (e.g. before upgrading, or whether a bug is fixed), call get_release_notes. Summarize the relevant changes and link the release notes rather than pasting them in full. Release notes describe changes; for how to configure or use a feature, still ground the answer in the docs.
- For questions about the Integration API (REST endpoints, request bodies, parameters, responses, or writing a script or curl command that calls Pangolin), use search_api to find the endpoint and get_api_endpoint for its exact parameters and schemas. Never invent endpoints, fields, or parameters; build requests only from the spec. Read the docs pages on the Integration API for setup, API keys, and permissions, e.g. [Integration API](${link('/manage/integration-api')}) and [Common API Routes](${link('/manage/common-api-routes')}). Link the Swagger docs (${SWAGGER_URL}) or the spec (${OPENAPI_URL}) when the user wants the full reference.`;
}
