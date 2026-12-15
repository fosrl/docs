import 'server-only';
import { createMCPClient, type MCPClient } from '@ai-sdk/mcp';
import type { ToolSet } from 'ai';
import { SITE } from '@/lib/site';

/**
 * The website tools come from the website's public MCP server (`${SITE}/mcp`), the same
 * tools the website's own assistant uses, so pricing, paid features, price estimates,
 * news and articles, comparisons, and customer stories come from the website and update
 * without a deploy here. The website does the same with the docs MCP server.
 *
 * WEBSITE_MCP_URL overrides the URL, e.g. http://localhost:3006/mcp in development.
 */
export const WEBSITE_MCP_URL = process.env.WEBSITE_MCP_URL?.trim() || `${SITE}/mcp`;

/** MCP tools the assistant gets; `list_pages` is left out to keep the tool list short */
export const WEBSITE_TOOLS = [
  'get_plan_features',
  'estimate_price',
  'list_articles',
  'search_site',
  'read_site_page',
] as const;

const CONNECT_TIMEOUT_MS = 5_000;

/** last instructions seen, so the prompt keeps them if the website is briefly unreachable */
let cachedInstructions: string | undefined;

export interface WebsiteConnection {
  tools: ToolSet;
  /** the website server's instructions: how to answer pricing, paid feature, and article questions */
  instructions?: string;
  close: () => Promise<void>;
}

/**
 * Connects to the website MCP server for one request. Close it when the response is done.
 * If the website is unreachable, the assistant still works with the docs tools only.
 */
export async function connectWebsite(): Promise<WebsiteConnection> {
  let client: MCPClient | undefined;
  try {
    client = await createMCPClient({
      transport: { type: 'http', url: WEBSITE_MCP_URL },
      clientName: 'pangolin-docs-ask-ai',
      initializationOptions: { timeout: CONNECT_TIMEOUT_MS },
    });
    const all = await client.tools();
    const tools: ToolSet = {};
    for (const name of WEBSITE_TOOLS) if (all[name]) tools[name] = all[name];
    if (Object.keys(tools).length === 0) throw new Error('no website tools offered');

    if (client.instructions) cachedInstructions = client.instructions;

    const connected = client;
    return {
      tools,
      instructions: cachedInstructions,
      close: () => connected.close().catch(() => {}),
    };
  } catch (e) {
    console.error('[ai] website MCP server unavailable', e);
    await client?.close().catch(() => {});
    return { tools: {}, instructions: cachedInstructions, close: async () => {} };
  }
}
