/**
 * Every relative link of the published pages lands: the file is there, and
 * so is the heading or the named anchor after its `#`.
 *
 * The Forge quickstart sent a reader to sections of its own by anchor, and
 * the module pages, the FAQ and both READMEs sent readers into it. When its
 * reference moved to a page of its own, every one of those links had to follow
 * by hand, and nothing would have said which did not: GitHub renders a link to
 * a missing anchor as the top of the page, and a missing file as a 404 the
 * maintainer never sees. The Marketplace README is left out: the generator
 * rewrites its links to absolute GitHub addresses from the root README's,
 * which this reads.
 *
 *   node --test docs/doc-links.test.mjs
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const docsDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(docsDir, '..');

/** Markdown files under a directory, the archive of withdrawn pages left out. */
function markdownUnder(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'archive') markdownUnder(full, out);
    } else if (entry.name.endsWith('.md')) {
      out.push(full);
    }
  }
  return out;
}

/** The pages a reader follows links from. */
const PAGES = () => [
  join(repoRoot, 'README.md'),
  join(repoRoot, 'ci-examples', 'README.md'),
  ...markdownUnder(docsDir),
  ...markdownUnder(join(repoRoot, 'packages', 'extension', 'walkthrough')),
];

/** A page's text with its fenced and inline code removed: a link there is an example. */
const prose = (text) =>
  text
    .replace(/\r\n/g, '\n')
    .replace(/^```[\s\S]*?^```/gm, '')
    .replace(/`[^`\n]*`/g, '');

/**
 * The anchor GitHub gives a heading: its text as rendered — emphasis, code
 * marks and link targets gone — in lower case, every character but letters,
 * digits, spaces, hyphens and underscores dropped, spaces turned to hyphens.
 */
function slugOf(heading) {
  return heading
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*`]/g, '')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}\p{Pc} -]/gu, '')
    .replace(/ /g, '-');
}

/** The anchors a page offers: its headings' slugs, numbered as GitHub numbers repeats, and its named anchors. */
function anchorsOf(file) {
  const text = readFileSync(file, 'utf8')
    .replace(/\r\n/g, '\n')
    .replace(/^```[\s\S]*?^```/gm, '');
  const anchors = new Set();
  const seen = new Map();
  for (const [, heading] of text.matchAll(/^#{1,6} +(.+?) *#*$/gm)) {
    const slug = slugOf(heading);
    const count = seen.get(slug) ?? 0;
    anchors.add(count === 0 ? slug : `${slug}-${count}`);
    seen.set(slug, count + 1);
  }
  for (const [, name] of text.matchAll(/<a (?:name|id)="([^"]+)"/g)) anchors.add(name);
  return anchors;
}

/** Each relative link of a page, as `{ target, anchor }`. */
function linksOf(file) {
  const links = [];
  for (const [, url] of prose(readFileSync(file, 'utf8')).matchAll(
    /\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g,
  )) {
    if (/^(?:[a-z][a-z+.-]*:|\/\/)/i.test(url)) continue;
    const [path, anchor] = url.split('#');
    links.push({
      url,
      target: path ? resolve(dirname(file), decodeURIComponent(path)) : file,
      anchor,
    });
  }
  return links;
}

test('the anchor of a heading is the one GitHub gives it', () => {
  assert.equal(slugOf("The run's audit entry"), 'the-runs-audit-entry');
  assert.equal(slugOf('Load Flow (Replayable)'), 'load-flow-replayable');
  assert.equal(slugOf('One empty org? Fill it in a minute'), 'one-empty-org-fill-it-in-a-minute');
  assert.equal(slugOf('Generate data (Seed Wizard)'), 'generate-data-seed-wizard');
  assert.equal(slugOf('`sandforge.forge.graphView`'), 'sandforgeforgegraphview');
  assert.equal(slugOf('**Seed** and [Sync](sync.md)'), 'seed-and-sync');
});

test('every relative link of the published pages reaches its file and its anchor', () => {
  const pages = PAGES();
  // Positive control: the walk reads the pages and their links.
  assert.ok(pages.length > 20, `only ${pages.length} pages read — re-point this gate`);
  const anchors = new Map();
  const broken = [];
  let followed = 0;
  for (const page of pages) {
    for (const { url, target, anchor } of linksOf(page)) {
      followed += 1;
      const where = `${relative(repoRoot, page)} → ${url}`;
      if (!existsSync(target)) {
        broken.push(`${where}: no such file`);
        continue;
      }
      if (!anchor || statSync(target).isDirectory() || !target.endsWith('.md')) continue;
      if (!anchors.has(target)) anchors.set(target, anchorsOf(target));
      if (!anchors.get(target).has(anchor)) broken.push(`${where}: no such heading or anchor`);
    }
  }
  assert.ok(followed > 100, `only ${followed} links followed — the walk reads no link`);
  assert.deepEqual(broken, [], `links that land nowhere:\n  ${broken.join('\n  ')}`);
});

/** Whether `page#anchor`, a path under docs/, lands: the file is there, and so is the heading. */
function landsInDocs(link) {
  const [path, anchor] = link.split('#');
  const target = join(docsDir, path);
  if (!existsSync(target)) return `${link}: no such file`;
  if (anchor && !anchorsOf(target).has(anchor)) return `${link}: no such heading`;
  return undefined;
}

/**
 * Help ends each of its sections on a page of these docs, at times on a
 * heading of it. Help's own test reads these links too, but in the webview's
 * suite, which a change to the docs alone does not run.
 */
test('every page and heading Help links to today is there', () => {
  const help = readFileSync(
    join(repoRoot, 'packages', 'webview', 'src', 'pages', 'Help', 'HelpPage.tsx'),
    'utf8',
  );
  const guides = [...help.matchAll(/\bguide: '([^']+)'/g)].map((m) => m[1]);
  // Positive control: the sections' guides are read, an anchored one among them.
  assert.ok(guides.length > 10, `only ${guides.length} guides read — re-point this gate`);
  assert.ok(
    guides.some((guide) => guide.includes('#')),
    'no guide of Help names a heading — re-point this gate',
  );
  const broken = guides.map(landsInDocs).filter(Boolean);
  assert.deepEqual(broken, [], `Help links that land nowhere:\n  ${broken.join('\n  ')}`);
});

/**
 * The headings a published surface links to, whatever links them today.
 * Every version of the extension keeps the Help it shipped with: from 1.71.0
 * to 1.88.0, its Organizations section sent readers to Getting Started's "Connect
 * Your Org", and its Safety and Troubleshooting sections to the FAQ's. The FAQ
 * sends readers to the guide's fill, and the npm package's README to the MCP
 * guide's settings. Read from every anchor Help ever shipped (`git log -p
 * -G"\.md#" -- packages/webview/src/pages/Help/HelpPage.tsx`) and from the
 * pages that link the guide. A heading renamed here sends the readers of each
 * of those to the top of the page, and Help's own gate, which reads the
 * current Help, no longer sees it once Help links elsewhere.
 */
const PUBLISHED_ANCHORS = [
  'getting-started.md#connect-your-org',
  'getting-started.md#one-empty-org-fill-it-with-seed',
  'faq.md#does-sandforge-modify-production-data',
  'faq.md#troubleshooting',
  'mcp.md#the-orgs-it-writes-to',
];

test('every heading a published version or page links to is still there', () => {
  const broken = PUBLISHED_ANCHORS.map(landsInDocs).filter(Boolean);
  assert.deepEqual(broken, [], `published links that land nowhere now:\n  ${broken.join('\n  ')}`);
});
