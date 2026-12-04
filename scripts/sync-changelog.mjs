#!/usr/bin/env node
/**
 * Builds the changelog at /about/changelog.
 *
 * Each release lives in its own file, content/changelog/<version>.mdx, and
 * content/docs/about/changelog.mdx includes them newest first. Running this script:
 *
 *   1. pulls the fosrl/pangolin releases with the GitHub CLI (`gh` must be logged in)
 *   2. writes a file for every stable release that does not have one yet, keeping only
 *      the announcement/article sections and "What's Changed" (compare links, "New
 *      Contributors" and "How to Update" are dropped), and saves release images to
 *      public/images/changelog/
 *   3. rewrites the include list in changelog.mdx from every file in content/changelog
 *
 * Existing release files are never overwritten (pass --force to regenerate them), so
 * hand edits survive. To add an entry by hand, create content/changelog/<version>.mdx
 * and run `npm run changelog -- --no-fetch` to add it to the page.
 *
 * Usage: npm run changelog [-- --force] [-- --no-fetch]
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO = 'fosrl/pangolin';
const releasesDir = path.join(root, 'content/changelog');
const imagesDir = path.join(root, 'public/images/changelog');
const pagePath = path.join(root, 'content/docs/about/changelog.mdx');

const args = new Set(process.argv.slice(2));
const force = args.has('--force');
const noFetch = args.has('--no-fetch');

/** Sections dropped from release notes, matched against the heading text */
const DROP_SECTIONS = /^(how to update|new contributors|full change ?log|acknowledgements)$/i;

/** GitHub alert type -> docs callout component */
const ALERTS = {
  NOTE: 'Note',
  TIP: 'Tip',
  IMPORTANT: 'Info',
  WARNING: 'Warning',
  CAUTION: 'Danger',
};

// -----------------------------------------------------------------------------
// versions

function parseVersion(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(v);
  if (!m) return null;
  return { nums: [+m[1], +m[2], +m[3]], pre: m[4] ? m[4].split('.') : [] };
}

/** semver order, newest first */
function compareDesc(a, b) {
  const va = parseVersion(a);
  const vb = parseVersion(b);
  if (!va || !vb) return b.localeCompare(a);
  for (let i = 0; i < 3; i++) if (va.nums[i] !== vb.nums[i]) return vb.nums[i] - va.nums[i];
  // a release sorts above its prereleases
  if (!va.pre.length || !vb.pre.length) return va.pre.length - vb.pre.length;
  for (let i = 0; i < Math.max(va.pre.length, vb.pre.length); i++) {
    const x = va.pre[i];
    const y = vb.pre[i];
    if (x === undefined) return 1;
    if (y === undefined) return -1;
    const nx = /^\d+$/.test(x);
    const ny = /^\d+$/.test(y);
    if (nx && ny && +x !== +y) return +y - +x;
    if (x !== y) return y.localeCompare(x);
  }
  return 0;
}

// -----------------------------------------------------------------------------
// sanitizing GitHub release notes into MDX

async function downloadImage(url) {
  await mkdir(imagesDir, { recursive: true });
  const id = url.split('/').pop().replace(/[^\w-]/g, '');
  const existing = (await readdir(imagesDir)).find((f) => f.startsWith(`${id}.`));
  if (existing) return `/images/changelog/${existing}`;

  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  const type = res.headers.get('content-type') ?? '';
  const ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg' }[type.split(';')[0]] ?? 'png';
  const file = `${id}.${ext}`;
  await writeFile(path.join(imagesDir, file), Buffer.from(await res.arrayBuffer()));
  return `/images/changelog/${file}`;
}

async function localImage(src) {
  // images from the old Mintlify docs are already in public/images
  const mintlify = /^https:\/\/mintlify\.s3[^/]*\.amazonaws\.com\/fossorial(\/images\/.+)$/.exec(src);
  if (mintlify && existsSync(path.join(root, 'public', mintlify[1]))) return mintlify[1];
  if (src.startsWith('https://github.com/user-attachments/') || src.startsWith('https://user-images.githubusercontent.com/')) {
    try {
      return await downloadImage(src);
    } catch (e) {
      console.warn(`  could not download ${src}: ${e.message}`);
    }
  }
  return src;
}

const escapeAttr = (s) => s.replace(/"/g, '&quot;');

/** Escape characters MDX would read as JSX or expressions, outside inline code */
function escapeMdx(line) {
  return line
    .split(/(`+[^`]*`+)/)
    .map((part, i) => {
      if (i % 2 === 1) return part; // inline code
      return part
        .replace(/<(https?:\/\/[^>\s]+)>/g, '$1') // <https://...> autolinks
        .replace(/[{}]/g, '\\$&')
        .replace(/<(?!img |\/?(Note|Tip|Info|Warning|Danger)>)/g, '\\<');
    })
    .join('');
}

async function sanitize(body) {
  const lines = body.replace(/\r\n?/g, '\n').replace(/<!--[\s\S]*?-->/g, '').split('\n');
  const out = [];
  let fence = null;
  let dropLevel = 0; // > 0 while skipping a dropped section
  let alert = null; // callout component while inside a GitHub alert

  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];

    const fenceMatch = /^\s*(```|~~~)/.exec(line);
    if (fence) {
      if (fenceMatch && fenceMatch[1] === fence) fence = null;
      if (!dropLevel) out.push(line);
      continue;
    }

    const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      if (dropLevel && level > dropLevel) continue;
      dropLevel = 0;
      if (DROP_SECTIONS.test(heading[2].replace(/[^\w ]/g, '').trim())) {
        dropLevel = level;
        continue;
      }
    }
    if (dropLevel) continue;

    if (fenceMatch) {
      fence = fenceMatch[1];
      out.push(line);
      continue;
    }

    // compare links
    if (/^\s*\*\*Full Changelog\*\*/i.test(line)) continue;

    // GitHub alerts become callouts
    const alertStart = /^>\s*\[!(\w+)\]\s*$/.exec(line);
    if (alertStart && ALERTS[alertStart[1].toUpperCase()]) {
      alert = ALERTS[alertStart[1].toUpperCase()];
      out.push(`<${alert}>`);
      continue;
    }
    if (alert) {
      if (/^>/.test(line)) {
        out.push(escapeMdx(line.replace(/^>\s?/, '')));
        continue;
      }
      out.push(`</${alert}>`);
      alert = null;
    }

    if (heading) {
      // the release title is the h2, so its sections start at h3 (nested ones at h4) and
      // stay out of the TOC; app/global.css sizes them below the version heading
      const level = Math.min(Math.max(heading[1].length + 1, 3), 6);
      const text = heading[2]
        .replace(/[‘’]/g, "'")
        .replace(/^What' Changed$/i, "What's Changed");
      out.push(`${'#'.repeat(level)} ${escapeMdx(text)} [!toc]`);
      continue;
    }

    // author credits on list items: "by @user in https://github.com/.../pull/123"
    if (/^\s*[-*]\s/.test(line)) {
      line = line.replace(/\s+(?:by|thanks to)?\s*@[\w-]+(?:\s+in\s+https:\/\/github\.com\/\S+)?\s*$/i, '');
    }

    // docs links become site-relative
    line = line.replace(/https:\/\/docs\.pangolin\.net(\/[^\s)]*)/g, '$1');

    // HTML and markdown images, stored locally
    const images = [...line.matchAll(/<img\b[^>]*>/gi)];
    for (const [tag] of images) {
      const src = /\bsrc="([^"]*)"/.exec(tag)?.[1];
      const alt = /\balt="([^"]*)"/.exec(tag)?.[1] ?? '';
      if (!src) continue;
      line = line.replace(tag, `<img src="${await localImage(src)}" alt="${escapeAttr(alt)}" />`);
    }
    for (const [md, alt, src] of [...line.matchAll(/!\[([^\]]*)\]\(([^)\s]+)\)/g)]) {
      line = line.replace(md, `<img src="${await localImage(src)}" alt="${escapeAttr(alt)}" />`);
    }

    out.push(escapeMdx(line));
  }
  if (alert) out.push(`</${alert}>`);

  return out
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function formatDate(iso) {
  return new Date(iso).toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

// -----------------------------------------------------------------------------

async function fetchReleases() {
  const json = execFileSync('gh', ['api', '--paginate', '--slurp', `repos/${REPO}/releases?per_page=100`], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  return JSON.parse(json)
    .flat()
    .filter((r) => !r.draft && !r.prerelease && !/-rc\./.test(r.tag_name));
}

async function writeReleases() {
  await mkdir(releasesDir, { recursive: true });
  const releases = await fetchReleases();
  let written = 0;
  for (const r of releases) {
    const version = r.tag_name.replace(/^v/, '');
    const file = path.join(releasesDir, `${version}.mdx`);
    if (existsSync(file) && !force) continue;

    // created_at, because older releases were all republished on the same day
    const body = await sanitize(r.body ?? '');
    const mdx = `## ${version}\n\n<p className="changelog-date">${formatDate(r.created_at)}</p>\n\n${body}\n`;
    await writeFile(file, mdx);
    written++;
    console.log(`  wrote content/changelog/${version}.mdx`);
  }
  console.log(`${written} release file(s) written, ${releases.length} stable releases on GitHub`);
}

async function writeIndex() {
  const versions = (await readdir(releasesDir))
    .filter((f) => f.endsWith('.mdx'))
    .map((f) => f.slice(0, -'.mdx'.length))
    .sort(compareDesc);

  const page = await readFile(pagePath, 'utf8');
  const start = '{/* releases:start */}';
  const end = '{/* releases:end */}';
  const from = page.indexOf(start);
  const to = page.indexOf(end);
  if (from === -1 || to === -1) throw new Error(`${pagePath} is missing the ${start} / ${end} markers`);

  const includes = versions.map((v) => `<include>../../changelog/${v}.mdx</include>`).join('\n\n');
  await writeFile(pagePath, `${page.slice(0, from + start.length)}\n\n${includes}\n\n${page.slice(to)}`);
  console.log(`changelog.mdx lists ${versions.length} release(s)`);
}

if (!noFetch) await writeReleases();
await writeIndex();
