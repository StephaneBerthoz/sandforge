#!/usr/bin/env node
/**
 * Whether the npm packages are at the published release.
 *
 * npm-publish.yml publishes them once the maintainer has approved its run. A
 * run nobody approves ends without a word: 1.89.0 and 1.90.0 never reached
 * npm, and `npx sandforge` went on running the version before them. This reads
 * the latest GitHub release and what npm serves, and fails when npm is behind
 * a day after the release.
 *
 *   node scripts/npm-behind.mjs
 *
 * Exit: 0 npm holds the release, or has less than a day to take it; 1 a
 * package is behind, or GitHub or npm did not answer.
 */
import { appendFileSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { toolNames } from './npm-package.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** What the approval of a publish is given before npm is said to be behind. */
export const GRACE_HOURS = 24;

const older = (version, than) => {
  const [a, b] = [version, than].map((v) => v.split('.').map(Number));
  const first = a.findIndex((part, i) => part !== b[i]);
  return first !== -1 && a[first] < b[first];
};

/**
 * What npm holds beside the release.
 *
 * @param {object} read
 * @param {{ version: string, publishedAt: string }} read.release
 * @param {number} read.now - Epoch milliseconds.
 * @param {Record<string, string | null>} read.onNpm - The latest version of each
 *   package, null for one npm does not have.
 * @returns {{ ok: boolean, behind: string[], missing: string[], line: string }}
 */
export function compareWithRelease({ release, now, onNpm }) {
  const names = Object.keys(onNpm);
  const missing = names.filter((name) => onNpm[name] === null);
  const behind = names.filter(
    (name) => onNpm[name] !== null && older(onNpm[name], release.version),
  );
  if (behind.length === 0) {
    return { ok: true, behind, missing, line: `npm holds release ${release.version}` };
  }
  const hours = Math.floor((now - Date.parse(release.publishedAt)) / 3_600_000);
  const said = `${behind.length} of ${names.length} npm packages are behind release ${release.version}`;
  if (hours < GRACE_HOURS) {
    return { ok: true, behind, missing, line: `${said}, published ${hours} h ago` };
  }
  const main = behind.includes('sandforge')
    ? `: \`npx sandforge\` still runs ${onNpm.sandforge}`
    : '';
  return { ok: false, behind, missing, line: said + main };
}

/**
 * Read the latest release and each package's latest version, and compare them.
 * An answer that is neither one is thrown, after two more tries: a registry
 * that is down says nothing of what it holds.
 */
export async function check({ repository, names, now, fetchImpl, wait, token }) {
  const read = async (url, { headers = {}, orNull = false } = {}) => {
    let said;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt > 0) await wait(5_000 * attempt);
      try {
        const response = await fetchImpl(url, { headers });
        if (response.ok) return await response.json();
        if (response.status === 404 && orNull) return null;
        said = `answered ${response.status}`;
      } catch (error) {
        said = `did not answer: ${error instanceof Error ? error.message : String(error)}`;
      }
    }
    throw new Error(`${url} ${said}`);
  };
  const latest = await read(`https://api.github.com/repos/${repository}/releases/latest`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
  const release = {
    version: String(latest.tag_name).replace(/^v/, ''),
    publishedAt: latest.published_at,
  };
  const onNpm = {};
  for (const name of names) {
    const found = await read(`https://registry.npmjs.org/${name}/latest`, { orNull: true });
    onNpm[name] = found?.version ?? null;
  }
  return { ...compareWithRelease({ release, now, onNpm }), release, onNpm };
}

async function main() {
  const manifest = JSON.parse(
    readFileSync(join(ROOT, 'packages', 'extension', 'package.json'), 'utf8'),
  );
  const repository = /github\.com\/([^/]+\/[^/]+?)(?:\.git)?$/.exec(manifest.repository.url)[1];
  const { ok, missing, line, onNpm } = await check({
    repository,
    names: ['sandforge', ...toolNames().map((tool) => `sandforge-${tool}`)],
    now: Date.now(),
    fetchImpl: fetch,
    wait: (ms) => new Promise((done) => setTimeout(done, ms)),
    token: process.env.GITHUB_TOKEN,
  });
  const next =
    `Approve the run of the release's tag, or start it again, on ` +
    `https://github.com/${repository}/actions/workflows/npm-publish.yml`;
  const notes = missing.map((name) => `${name} is not on npm: its first version goes up by hand`);
  console.log([line, ...(ok ? [] : [next]), ...notes].join('\n'));
  if (process.env.GITHUB_ACTIONS === 'true' && !ok) console.log(`::error::${line}. ${next}`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    const rows = Object.entries(onNpm).map(([name, at]) => `| ${name} | ${at ?? 'not on npm'} |`);
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      [`## ${line}`, '', ...(ok ? [] : [next, '']), '| Package | On npm |', '| --- | --- |']
        .concat(rows, '')
        .join('\n'),
    );
  }
  process.exitCode = ok ? 0 : 1;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await main().catch((error) => {
    console.error(`npm was not compared with the release: ${error.message}`);
    process.exitCode = 1;
  });
}
