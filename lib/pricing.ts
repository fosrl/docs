import 'server-only';

/**
 * Reads https://pangolin.net/pricing and turns it into Markdown for the docs tools: plan
 * cards and the full feature comparison tables (Cloud and Self-hosted) from the page's
 * Next.js flight data, and the pricing FAQ from its FAQPage JSON-LD.
 */

export const PRICING_URL = 'https://pangolin.net/pricing';
const PRICING_TTL_MS = 60 * 60_000;

type Plan = {
  id: string;
  tier: string;
  edition?: string;
  price?: string;
  priceNote?: string;
  features?: string[];
  footnote?: string;
};
type Row = { label: string; docs?: string; values: unknown[] };
type Group = { title: string; rows: Row[] };

let pricingCache: { at: number; text: string } | undefined;

/** flight data escapes literal strings that start with "$" as "$$" */
function unescapeFlight(value: unknown): unknown {
  if (typeof value === 'string') return value.startsWith('$$') ? value.slice(1) : value;
  if (Array.isArray(value)) return value.map(unescapeFlight);
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, unescapeFlight(v)]));
  return value;
}

/** decoded React flight payload pushed by `self.__next_f.push([1, "..."])` scripts */
function getFlightData(html: string) {
  let out = '';
  for (const m of html.matchAll(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g)) {
    try {
      out += JSON.parse(m[1]);
    } catch {
      // skip malformed chunk
    }
  }
  return out;
}

/** parse the JSON object or array that starts at `start` (a "{" or "[") */
function parseJsonAt(text: string, start: number) {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') {
      if (--depth === 0) {
        try {
          return unescapeFlight(JSON.parse(text.slice(start, i + 1)));
        } catch {
          return undefined;
        }
      }
    }
  }
  return undefined;
}

function findAll<T>(text: string, key: string, open: '{' | '['): T[] {
  const results: T[] = [];
  const needle = `"${key}":${open}`;
  for (let i = text.indexOf(needle); i !== -1; i = text.indexOf(needle, i + needle.length)) {
    const value = parseJsonAt(text, i + needle.length - 1);
    if (value !== undefined) results.push(value as T);
  }
  return results;
}

function getPlans(flight: string) {
  const seen = new Set<string>();
  return findAll<Plan>(flight, 'plan', '{').filter((p) => {
    if (!p?.tier) return false;
    const key = `${p.edition ?? ''}|${p.tier}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function getFaq(html: string) {
  const faq: { q: string; a: string }[] = [];
  for (const m of html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)) {
    try {
      const data = JSON.parse(m[1]);
      for (const item of Array.isArray(data) ? data : [data]) {
        if (item?.['@type'] !== 'FAQPage') continue;
        for (const q of item.mainEntity ?? []) {
          if (q?.name && q?.acceptedAnswer?.text) faq.push({ q: q.name, a: q.acceptedAnswer.text });
        }
      }
    } catch {
      // ignore invalid JSON-LD
    }
  }
  return faq;
}

function cell(value: unknown) {
  if (value === true) return 'Yes';
  if (value === false) return 'No';
  if (value === null || value === undefined) return '-';
  return String(typeof value === 'object' ? JSON.stringify(value) : value).replace(/\|/g, '\\|');
}

function renderPlans(title: string, plans: Plan[]) {
  const lines = [`## ${title} plans`, ''];
  for (const p of plans) {
    const name = p.edition && !p.edition.startsWith(p.tier) ? `${p.edition}: ${p.tier}` : p.tier;
    lines.push(`### ${name} — ${p.price ?? 'see page'}${p.priceNote ? ` (${p.priceNote})` : ''}`);
    for (const f of p.features ?? []) lines.push(`- ${f}`);
    if (p.footnote) lines.push(`- ${p.footnote}`);
    lines.push('');
  }
  return lines.join('\n');
}

function renderGroups(title: string, columns: string[], groups: Group[]) {
  const lines = [`## ${title} feature comparison`, ''];
  for (const g of groups) {
    lines.push(`### ${g.title}`, '', `| Feature | ${columns.join(' | ')} |`, `|---|${columns.map(() => '---').join('|')}|`);
    for (const r of g.rows ?? []) {
      const label = r.docs ? `[${r.label}](${r.docs})` : r.label;
      lines.push(`| ${label} | ${r.values.map(cell).join(' | ')} |`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

/** visible text, used only when the structured data can't be read */
function htmlToText(html: string) {
  return html
    .replace(/<(script|style|svg|noscript)[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

function parsePricing(html: string) {
  const flight = getFlightData(html);
  const plans = getPlans(flight);
  const groupSets = findAll<Group[]>(flight, 'groups', '[').filter(
    (g) => Array.isArray(g) && g.length > 0 && g[0]?.rows,
  );
  const faq = getFaq(html);

  const cloud = plans.filter((p) => !p.edition);
  const selfHosted = plans.filter((p) => p.edition);
  if (!cloud.length && !selfHosted.length && !groupSets.length) return undefined;

  const sections = [`# Pangolin pricing\n\nSource: ${PRICING_URL}`];
  if (cloud.length) sections.push(renderPlans('Pangolin Cloud', cloud));
  if (groupSets[0] && cloud.length)
    sections.push(renderGroups('Pangolin Cloud', cloud.map((p) => p.tier), groupSets[0]));
  if (selfHosted.length) sections.push(renderPlans('Self-hosted', selfHosted));
  if (groupSets[1] && selfHosted.length)
    sections.push(
      renderGroups(
        'Self-hosted',
        selfHosted.map((p) => (p.edition === 'Community Edition' ? 'Community' : `Enterprise (${p.tier})`)),
        groupSets[1],
      ),
    );
  if (faq.length)
    sections.push(['## Pricing FAQ', '', ...faq.map(({ q, a }) => `### ${q}\n\n${a}\n`)].join('\n'));
  return sections.join('\n\n');
}

export async function getPricingResult() {
  if (!pricingCache || Date.now() - pricingCache.at > PRICING_TTL_MS) {
    try {
      const res = await fetch(PRICING_URL, { signal: AbortSignal.timeout(8_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const html = await res.text();
      const text = parsePricing(html) ?? `# Pangolin pricing\n\nSource: ${PRICING_URL}\n\n${htmlToText(html)}`;
      pricingCache = { at: Date.now(), text };
    } catch (e) {
      console.error('[pricing]', e);
      if (!pricingCache)
        return {
          error: `Could not fetch the pricing page. Point the user to ${PRICING_URL} for current plans and prices.`,
        };
    }
  }
  return { url: PRICING_URL, content: pricingCache.text };
}
