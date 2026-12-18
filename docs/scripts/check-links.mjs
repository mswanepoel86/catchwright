// Fails the docs build when a link between pages, or to a heading, doesn't resolve.
// Run it after `astro build`. It reads the built HTML in dist/ and checks only links that
// stay on this site.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import site from '../site.config.mjs';

const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const base = (process.env.BASE_PATH ?? `/${site.repo}`).replace(/\/$/, '');
const origin = 'http://docs.invalid';

function pages(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return pages(path);
    return name.endsWith('.html') ? [path] : [];
  });
}

/** The file in dist/ that serves a path on the site, or undefined. */
function fileFor(pathname) {
  if (!pathname.startsWith(`${base}/`) && pathname !== base) return undefined;
  const rest = decodeURIComponent(pathname.slice(base.length)).replace(/^\//, '');
  for (const candidate of [rest, join(rest, 'index.html'), `${rest}.html`]) {
    const path = join(dist, candidate);
    if (existsSync(path) && statSync(path).isFile()) return path;
  }
  return undefined;
}

const ids = new Map();
function idsOf(file) {
  if (!ids.has(file)) ids.set(file, new Set([...readFileSync(file, 'utf8').matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])));
  return ids.get(file);
}

const problems = [];
const all = pages(dist);
for (const file of all) {
  const html = readFileSync(file, 'utf8');
  const route = `/${relative(dist, file).split(sep).join('/')}`.replace(/index\.html$/, '');
  const pageUrl = new URL(`${base}${route}`, origin);
  for (const [, href] of html.matchAll(/<a\s[^>]*href="([^"]*)"/g)) {
    if (/^(?:[a-z]+:|\/\/)/i.test(href)) continue;
    const url = new URL(href.replaceAll('&amp;', '&'), pageUrl);
    const target = fileFor(url.pathname);
    if (!target) {
      problems.push(`${route}: ${href} (no page at ${url.pathname})`);
      continue;
    }
    const hash = decodeURIComponent(url.hash.slice(1));
    if (hash && hash !== '_top' && !idsOf(target).has(hash)) problems.push(`${route}: ${href} (no heading #${hash})`);
  }
}

if (problems.length > 0) {
  console.error(`Broken links in the built site:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  process.exit(1);
}
console.log(`check-links: every link on this site resolves (${all.length} pages)`);
