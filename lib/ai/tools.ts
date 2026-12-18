import 'server-only';
import { tool } from 'ai';
import { chatContext, docsTools, type DocsToolContext } from '@/lib/docs-tools';

// Tool definitions live in lib/docs-tools.ts and are shared with the MCP server.
// The chat gets the page index in its system prompt, so it does not need list_pages.
const { search_docs, read_page, get_latest_versions, get_release_notes, get_pricing, search_api, get_api_endpoint } =
  docsTools;

/**
 * chat tools; `ctx` decides whether result links are site-relative (web) or absolute
 * (Discord). get_pricing is only a fallback for when the website MCP server, which has the
 * pricing and paid feature tools, can't be reached (see lib/ai/agent.ts).
 */
export function createTools(ctx: DocsToolContext, { pricing = true }: { pricing?: boolean } = {}) {
  return {
    search_docs: tool({
      description: search_docs.description,
      inputSchema: search_docs.inputSchema,
      execute: (input) => search_docs.execute(input, ctx),
    }),
    read_page: tool({
      description: read_page.description,
      inputSchema: read_page.inputSchema,
      execute: (input) => read_page.execute(input, ctx),
    }),
    get_latest_versions: tool({
      description: get_latest_versions.description,
      inputSchema: get_latest_versions.inputSchema,
      execute: () => get_latest_versions.execute(),
    }),
    get_release_notes: tool({
      description: get_release_notes.description,
      inputSchema: get_release_notes.inputSchema,
      execute: (input) => get_release_notes.execute(input),
    }),
    search_api: tool({
      description: search_api.description,
      inputSchema: search_api.inputSchema,
      execute: (input) => search_api.execute(input),
    }),
    get_api_endpoint: tool({
      description: get_api_endpoint.description,
      inputSchema: get_api_endpoint.inputSchema,
      execute: (input) => get_api_endpoint.execute(input),
    }),
    ...(pricing
      ? {
          get_pricing: tool({
            description: get_pricing.description,
            inputSchema: get_pricing.inputSchema,
            execute: () => get_pricing.execute(),
          }),
        }
      : {}),
  };
}

export const tools = createTools(chatContext);
export type ChatTools = typeof tools;
