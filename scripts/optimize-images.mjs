#!/usr/bin/env node
// Finds PNG/JPEG images under public/<dir> that haven't been converted to WebP yet,
// converts them, updates every reference in the repo, and deletes the originals.
// Images already in WebP are never touched, and files judged not worth converting are
// remembered in scripts/.optimize-images-skip.json so later runs don't re-encode them.
//
//   node scripts/optimize-images.mjs <dir...>           convert (e.g. `images news`)
//   node scripts/optimize-images.mjs <dir...> --check   only report; exits 1 if any found
//
// Old .png/.jpg URLs keep working through the WebP fallback rewrite in next.config.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const MIN_BYTES = 40 * 1024; // smaller files aren't worth converting
const MAX_WIDTH = 2400; // 2x a ~1200px content column
const QUALITY = 80;
const MIN_SAVING = 0.15; // keep the original unless WebP is at least 15% smaller
const EXCLUDE = [
  /social-graph/i, // Open Graph images: some social crawlers don't take WebP
  /\/logos?\//i, // brand logos, some used in JSON-LD
  /\/icons\//i,
  /favicon|apple-icon|web-app-manifest/i,
];
const TEXT_EXT = /\.(mdx?|tsx?|jsx?|mjs|cjs|json|css|ya?ml|html|txt)$/i;
const SKIP_DIRS = new Set(['node_modules', '.next', '.git', '.source', '.vercel', 'out', 'coverage']);

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pub = path.join(repo, 'public');
const skipFile = path.join(repo, 'scripts', '.optimize-images-skip.json');
const args = process.argv.slice(2);
const check = args.includes('--check');
const dirs = args.filter((a) => !a.startsWith('--'));
if (!dirs.length) {
  console.error('usage: optimize-images.mjs <public subdir...> [--check]');
  process.exit(2);
}

const walk = (dir, out = []) => {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
};
const rel = (f) => path.relative(pub, f).split(path.sep).join('/'); // images/foo.png
const mb = (b) => (b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.round(b / 1024) + ' KB');

// path -> size of a file that wasn't worth converting; re-checked only if the file changes
const skipped = fs.existsSync(skipFile) ? JSON.parse(fs.readFileSync(skipFile, 'utf8')) : {};
const skippedBefore = JSON.stringify(skipped);

const candidates = dirs
  .flatMap((d) => walk(path.join(pub, d)))
  .filter((f) => /\.(png|jpe?g)$/i.test(f))
  .filter((f) => !EXCLUDE.some((re) => re.test('/' + rel(f))))
  .filter((f) => fs.statSync(f).size >= MIN_BYTES)
  .filter((f) => skipped[rel(f)] !== fs.statSync(f).size);

if (check) {
  for (const f of candidates) console.log(`  /${rel(f)} (${mb(fs.statSync(f).size)})`);
  console.log(candidates.length ? `${candidates.length} unoptimized image(s)` : 'All images optimized.');
  process.exit(candidates.length ? 1 : 0);
}
if (!candidates.length) {
  console.log('All images optimized.');
  process.exit(0);
}

const texts = new Map();
(function walkText(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name) && p !== pub) walkText(p);
    } else if (TEXT_EXT.test(e.name) && p !== skipFile) texts.set(p, fs.readFileSync(p, 'utf8'));
  }
})(repo);
const original = new Map(texts);

let before = 0, after = 0, converted = 0;
const unreferenced = [];
for (const file of candidates) {
  const r = rel(file);
  const out = file.replace(/\.(png|jpe?g)$/i, '.webp');
  if (fs.existsSync(out)) {
    console.warn(`  skip /${r}: /${rel(out)} already exists`);
    continue;
  }
  const img = sharp(file, { limitInputPixels: false });
  const { width = 0 } = await img.metadata();
  const buf = await (width > MAX_WIDTH ? img.resize({ width: MAX_WIDTH }) : img)
    .webp({ quality: QUALITY, effort: 4, smartSubsample: true })
    .toBuffer();
  const size = fs.statSync(file).size;
  if (buf.length > size * (1 - MIN_SAVING)) {
    skipped[r] = size;
    console.log(`  keep /${r}: WebP only ${Math.round((1 - buf.length / size) * 100)}% smaller`);
    continue;
  }

  // references: the full public path ("/images/foo.png"), or a bare file name passed to
  // an asset helper such as image("foo.png") in lib/marketing/assets.ts
  const newR = rel(out);
  const bare = path.basename(r);
  let hits = 0;
  for (const [f, t] of texts) {
    let n = t.split('/' + r).join('/' + newR);
    if (n === t && /assets\.[jt]s$/.test(f)) n = t.split(`"${bare}"`).join(`"${path.basename(newR)}"`);
    if (n !== t) {
      hits++;
      texts.set(f, n);
    }
  }
  if (!hits) unreferenced.push(r);

  fs.writeFileSync(out, buf);
  fs.unlinkSync(file);
  delete skipped[r];
  before += size;
  after += buf.length;
  converted++;
  console.log(`  /${r} -> .webp (${mb(size)} -> ${mb(buf.length)})`);
}

for (const [f, t] of texts) if (t !== original.get(f)) fs.writeFileSync(f, t);
if (JSON.stringify(skipped) !== skippedBefore)
  fs.writeFileSync(skipFile, JSON.stringify(Object.fromEntries(Object.entries(skipped).sort()), null, 2) + '\n');

if (converted)
  console.log(`Converted ${converted} image(s): ${mb(before)} -> ${mb(after)} (${Math.round((1 - after / before) * 100)}% smaller)`);
if (unreferenced.length)
  console.log(`No references found for (check for paths built at runtime):\n  /${unreferenced.join('\n  /')}`);
