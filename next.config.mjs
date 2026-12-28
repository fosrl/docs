import { createMDX } from 'fumadocs-mdx/next';
import { readFileSync } from 'node:fs';

const withMDX = createMDX();

/** ported from Mintlify docs.json `redirects` (regenerate with scripts/migrate-from-mintlify.py) */
const redirects = JSON.parse(readFileSync(new URL('./lib/redirects.json', import.meta.url), 'utf8'));

/** @type {import('next').NextConfig} */
const config = {
  allowedDevOrigins: ["192.168.*.*", "10.*.*.*", "*.local"],
  reactStrictMode: true,
  // self-contained server bundle for the Docker image
  output: 'standalone',
  async redirects() {
    return redirects;
  },
  // content images were converted to WebP: old .png/.jpg URLs (search engines, external
  // links) fall through to the WebP file. Runs after public/, so files still there win.
  async rewrites() {
    return ['png', 'jpg', 'jpeg'].map((ext) => ({
      source: `/images/:path(.+)\\.${ext}`,
      destination: '/images/:path.webp',
    }));
  },
};

export default withMDX(config);
