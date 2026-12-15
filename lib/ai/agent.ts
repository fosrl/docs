import 'server-only';
import { stepCountIs, streamText, type ModelMessage, type SystemModelMessage } from 'ai';
import type { ModelConfig } from '@/lib/ai/model';
import { getSystemPrompt, type Surface } from '@/lib/ai/prompt';
import { createTools } from '@/lib/ai/tools';
import { connectWebsite } from '@/lib/ai/website-mcp';
import { chatContext, discordContext } from '@/lib/docs-tools';

/**
 * The docs assistant: one agent (prompt, tools, step limit) shared by the docs site chat
 * (`/api/chat`) and Pango-Bot in Discord (`/api/bot/answer`). Surfaces differ only in the
 * prompt's surface rules and whether tool results use absolute links.
 *
 * Each request also connects to the website MCP server for pricing, paid features, price
 * estimates, and articles. If it can't be reached, the agent falls back to get_pricing.
 */
export async function streamDocsAgent({
  config,
  surface,
  messages,
}: {
  config: ModelConfig;
  surface: Surface;
  messages: ModelMessage[];
}) {
  const website = await connectWebsite();
  const available = Object.keys(website.tools).length > 0;

  const instructions: SystemModelMessage = {
    role: 'system',
    content: getSystemPrompt(surface, { available, instructions: website.instructions }),
    // the system prompt is large and identical across requests
    providerOptions: { anthropic: { cacheControl: { type: 'ephemeral' } } },
  };

  return streamText({
    model: config.model,
    stopWhen: stepCountIs(8),
    tools: {
      ...createTools(surface === 'web' ? chatContext : discordContext, { pricing: !available }),
      ...website.tools,
    },
    toolChoice: 'auto',
    instructions,
    messages,
    onFinish: website.close,
    onAbort: website.close,
    onError({ error }) {
      console.error(`[ai/agent] ${surface}`, error);
      void website.close();
    },
  });
}
