#!/usr/bin/env node
/**
 * Verify every public URL the listing exposes actually reaches a reader.
 *
 * This started life as an image-only check, written after all six screenshots
 * shipped broken: they pointed at raw.githubusercontent.com on a private repo,
 * the Marketplace fetches anonymously, and every file sat present and correct
 * on disk while the listing showed six broken images.
 *
 * The reasoning was never carried across to the links, and the same failure
 * was sitting one line below the whole time. At v1.17.0 the listing carried
 * twenty-four dead public URLs: thirteen documentation links, Releases,
 * Issues, Discussions, LICENSE and SECURITY in the Marketplace README, plus
 * `repository`, `homepage`, `bugs`, `qna` and the CI badge — image and href
 * both — in the manifest. Every one a 404 to anyone but the author. A
 * visitor who clicks "Repository" and lands on a 404 concludes the project is
 * abandoned, which costs more installs than any bug in it.
 *
 * So this checks what a stranger sees, not what the maintainer sees: images
 * AND links, in the README the Marketplace renders AND in the manifest fields
 * it turns into sidebar links.
 *
 *   node scripts/check-public-links.mjs           # report and exit 1 on failure
 *   node scripts/check-public-links.mjs --local   # skip the network checks
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createFetchVerdict,
  FIRST_RELEASE_WITH_NAMED_VSIX,
  pathOnBranch,
  releaseBeforeNamedVsix,
  releaseLackingVsix,
} from './public-link-verdict.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LOCAL_ONLY = process.argv.includes('--local');

/**
 * On a pull request, the branch it merges into. GitHub sets it for pull
 * request runs only, so a release, a push to master and a run on the
 * maintainer's machine leave it empty.
 */
const BASE_BRANCH = process.env.GITHUB_BASE_REF || null;

/**
 * READMEs to scan, with the directory their relative links resolve against.
 *
 * Both are checked anonymously since v1.18.0: the repository is public, so
 * "a signed-in collaborator can see it" is no longer an excuse for either.
 */
const TARGETS = [
  { file: 'README.md', base: ROOT },
  { file: 'packages/extension/README.md', base: join(ROOT, 'packages', 'extension') },
];

/** Manifest fields the Marketplace turns into links on the listing page. */
const MANIFEST = 'packages/extension/package.json';

/** Every markdown image reference in a document. */
function extractImages(markdown) {
  const images = [];
  const pattern = /!\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  let match;
  while ((match = pattern.exec(markdown)) !== null) images.push(match[1]);
  return images;
}

/**
 * Every markdown link target that is not an image.
 *
 * `[text](url)` not preceded by `!`. Badge links wrap an image in a link, so
 * the href is a link and the src is an image; both get checked, separately.
 */
function extractLinks(markdown) {
  const links = [];
  const pattern = /(^|[^!])\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  let match;
  while ((match = pattern.exec(markdown)) !== null) links.push(match[2]);
  return links;
}

/** URL-bearing fields of the extension manifest, as `label → url`. */
function manifestUrls() {
  const pkg = JSON.parse(readFileSync(join(ROOT, MANIFEST), 'utf-8'));
  const found = [];
  const push = (label, value) => {
    if (typeof value === 'string' && /^https?:\/\//.test(value)) found.push([label, value]);
  };
  push('repository.url', pkg.repository?.url);
  push('homepage', pkg.homepage);
  push('bugs.url', pkg.bugs?.url);
  push('qna', pkg.qna);
  push('sponsor.url', pkg.sponsor?.url);
  for (const [i, badge] of (pkg.badges ?? []).entries()) {
    push(`badges[${i}].url`, badge.url);
    push(`badges[${i}].href`, badge.href);
  }
  return found;
}

/**
 * Ceiling on the whole network pass.
 *
 * The first version of the backoff had no budget and made the problem it was
 * written for worse: three retries per URL turn a rate-limited host into four
 * times the requests, and the run went from seconds to over twenty minutes
 * without ever finishing. A release gate that cannot say when it will answer
 * is a gate people cancel.
 */
const NETWORK_BUDGET_MS = 90_000;
const startedAt = Date.now();
const budgetLeft = () => NETWORK_BUDGET_MS - (Date.now() - startedAt);

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** One verdict per distinct URL: the same image appears in both READMEs. */
const verdicts = new Map();

/**
 * Is this URL reachable without credentials? See `public-link-verdict.mjs`:
 * it backs off on rate limiting and transient errors, and asks a URL still
 * answered "ask again later" once more with HEAD.
 */
const fetchVerdict = createFetchVerdict({ fetchImpl: fetch, wait, budgetLeft });

/** Cached, so a URL written in two places costs one request. */
async function isReachable(url) {
  const cached = verdicts.get(url);
  if (cached) return cached;
  const verdict = await fetchVerdict(url);
  verdicts.set(url, verdict);
  return verdict;
}

const failures = [];
/** Answered only "ask again later": not broken, not proven reachable either. */
const unverified = [];
/**
 * The package's address while the latest release lacks the file: one that
 * named it otherwise, or one published without it. GitHub takes no file on a
 * published release, so only the next release can mend it, and failing would
 * stop the `pnpm package` that makes that release.
 */
const awaited = [];
let checked = 0;

/** Anchors and mailto: are not fetchable; data: URIs carry their own payload. */
const unfetchable = (url) =>
  url.startsWith('#') || url.startsWith('mailto:') || url.startsWith('data:');

/** `owner/name` of the repository the manifest names, or null. */
const REPOSITORY =
  /^https:\/\/github\.com\/([^/]+\/[^/]+?)(?:\.git)?\/?$/.exec(
    JSON.parse(readFileSync(join(ROOT, MANIFEST), 'utf-8')).repository?.url ?? '',
  )?.[1] ?? null;

/**
 * On a pull request, a link into the branch it merges into is read in the
 * checked-out tree: GitHub checks a pull request out as its merge into that
 * branch, so the tree holds what the branch will once it merges. Asked of
 * GitHub instead, every page the pull request adds answered 404 and failed the
 * Package job, which went green once the same commit was on master; and a page
 * it removes would pass. Anywhere else the link is asked of GitHub, so a
 * release cannot ship a link to a page not yet pushed.
 */
const treePathOf = (url) =>
  BASE_BRANCH && REPOSITORY ? pathOnBranch(url, REPOSITORY, BASE_BRANCH) : null;
let readInTree = 0;

for (const { file, base } of TARGETS) {
  const path = join(ROOT, file);
  if (!existsSync(path)) continue;
  const markdown = readFileSync(path, 'utf-8');

  for (const [kind, urls] of [
    ['image', extractImages(markdown)],
    ['link', extractLinks(markdown)],
  ]) {
    for (const url of urls) {
      if (unfetchable(url)) continue;
      checked += 1;

      if (url.startsWith('http://') || url.startsWith('https://')) {
        if (LOCAL_ONLY) continue;
        const inTree = treePathOf(url);
        if (inTree !== null) {
          readInTree += 1;
          if (!existsSync(join(ROOT, inTree))) {
            failures.push(
              `${file}: ${url} → not in this pull request's tree (a visitor sees a broken ${kind === 'image' ? 'image' : 'link'} once it merges)`,
            );
          }
          continue;
        }
        if (!verdicts.has(url)) await wait(120); // spacing is what avoids the 429
        const { ok, status, unverified: unsure, landed } = await isReachable(url);
        const before = ok ? null : releaseBeforeNamedVsix(url, landed, REPOSITORY);
        const lacking = ok ? null : releaseLackingVsix(url, landed, REPOSITORY);
        if (before) {
          awaited.push(
            `${file}: ${url} → ${status}: ${before} names its package otherwise, ` +
              `${FIRST_RELEASE_WITH_NAMED_VSIX} is the first to carry it under this name`,
          );
        } else if (lacking) {
          awaited.push(
            `${file}: ${url} → ${status}: v${lacking} was published without sandforge.vsix, ` +
              `and GitHub takes no file on a published release: the next release must attach it ` +
              `(a visitor sees a broken link until then)`,
          );
        } else if (!ok) {
          failures.push(
            `${file}: ${url} → ${status} (a visitor sees a broken ${kind === 'image' ? 'image' : 'link'})`,
          );
        } else if (unsure) {
          unverified.push(`${file}: ${url} → ${status}`);
        }
        continue;
      }

      // Everything else is a path that must exist on disk.
      if (!existsSync(resolve(base, url.split('#')[0]))) {
        failures.push(`${file}: ${url} → file not found`);
      }
    }
  }
}

if (!LOCAL_ONLY) {
  for (const [label, url] of manifestUrls()) {
    checked += 1;
    if (!verdicts.has(url)) await wait(120);
    const { ok, status, unverified: unsure } = await isReachable(url);
    if (!ok) {
      failures.push(`${MANIFEST} ${label}: ${url} → ${status} (dead link on the listing sidebar)`);
    } else if (unsure) {
      unverified.push(`${MANIFEST} ${label}: ${url} → ${status}`);
    }
  }
}

if (failures.length > 0) {
  console.error(`Public URLs: ${failures.length} of ${checked} unreachable\n`);
  for (const failure of failures) console.error(`  ✗ ${failure}`);
  console.error(
    '\nThe Marketplace renders the README on its own site and fetches everything\n' +
      'anonymously over the public internet — it cannot read the VSIX and it has\n' +
      'no GitHub session. A URL that only resolves for someone signed in is a\n' +
      'broken link on the listing.',
  );
  process.exit(1);
}

if (unverified.length > 0) {
  console.warn(`Public URLs: ${unverified.length} answered only "ask again later" (not failed)`);
  for (const line of unverified) console.warn(`  ⚠ ${line}`);
}
if (awaited.length > 0) {
  console.warn(`Public URLs: ${awaited.length} waiting for the next release (not failed)`);
  for (const line of awaited) console.warn(`  ⚠ ${line}`);
}
const fromTree =
  readInTree > 0
    ? ` (${readInTree} ${readInTree === 1 ? 'link' : 'links'} into ${BASE_BRANCH} read in this pull request's tree)`
    : '';
console.log(`Public URLs: ${checked - unverified.length - awaited.length} reachable${fromTree}`);

// Exit explicitly. The failure path above already did, so only a PASSING run
// hung — the worst possible shape: the gate printed its verdict and then held
// the release forever. Node's global fetch keeps its sockets alive after the
// last response, and nothing here closes them, so the event loop never drains
// and the process outlives its own work.
process.exit(0);
