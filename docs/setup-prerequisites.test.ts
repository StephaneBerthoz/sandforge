import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import { SANDBOX_HOST_WORDS } from '../packages/extension/src/core/connection/signInLine.js';

/**
 * Documentation gate for what a reader needs before a command works.
 *
 * The command-line scripts are not an installed binary: they run with tsx from
 * a checkout whose shared package has been built. The guides used to present
 * them as a headless CLI, called them with `pnpm tsx` and no setup, and sent
 * readers who hit DUPLICATE_VALUE to a wizard upsert toggle that does not
 * exist. The cleanup recipe also called its sweep "what you cloned today"
 * while it matches every record the user created in the window. Each of those
 * read fine and failed on the first paste.
 *
 * Run from the repo root: npx vitest run docs/setup-prerequisites.test.ts
 */

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const read = (relativePath: string): string =>
  readFileSync(resolve(REPO_ROOT, relativePath), 'utf8').replace(/\r\n/g, '\n');

const QUICKSTART = read('docs/forge-quickstart.md');
const GETTING_STARTED = read('docs/getting-started.md');
const CONNECTING_ORGS = read('docs/connecting-orgs.md');
const CONTRIBUTING = read('CONTRIBUTING.md');

interface Manifest {
  name?: string;
  engines?: Record<string, string>;
  dependencies?: Record<string, string>;
}

const manifest = (relativePath: string): Manifest => JSON.parse(read(relativePath)) as Manifest;

/** The folders of `packages/` that are packages of the workspace. */
const FOLDERS = readdirSync(join(REPO_ROOT, 'packages'))
  .filter((folder) => existsSync(join(REPO_ROOT, 'packages', folder, 'package.json')))
  .sort();

/** Each `sandforge-cleanup.ts` call in the guide, with its continued lines. */
const cleanupCalls = (source: string): string[] =>
  [...source.matchAll(/cli\/sandforge-cleanup\.ts(?:[^\n]*\\\n)*[^\n]*/g)].map(([call]) => call);

describe('docs/forge-quickstart.md', () => {
  it('lists the checkout steps the command-line scripts need', () => {
    expect(QUICKSTART).toContain('pnpm install');
    expect(QUICKSTART).toContain('pnpm build:shared');
    expect(QUICKSTART).toContain('pnpm exec tsx');
    expect(QUICKSTART).not.toMatch(/pnpm tsx /);
  });

  it('sends DUPLICATE_VALUE to the upsert flag, not to a wizard toggle', () => {
    const row = QUICKSTART.split('\n').find((line) => line.startsWith('| `DUPLICATE_VALUE`'));

    expect(row).toBeDefined();
    expect(row).toContain('--upsert');
    expect(QUICKSTART).not.toMatch(/Enable upsert mode/i);
  });

  it('signs in again to any org, a sandbox or a scratch org at its own login host, in the words of the product', () => {
    const row = QUICKSTART.split('\n').find((line) => line.startsWith('| `INVALID_SESSION_ID`'));

    expect(row).toBeDefined();
    // Without an instance URL, `sf org login web` opens login.salesforce.com,
    // where a sandbox's user cannot log in; with that of a sandbox, neither can
    // the user of a production source.
    expect(row).toContain(
      `\`sf org login web --alias <alias>\`, ${SANDBOX_HOST_WORDS.replaceAll('"', '`')}`,
    );
    expect(row).toMatch(/for a sandbox or a scratch org/);
    expect(row).not.toContain('`sf org login web`');
  });

  it('describes the cleanup by what it matches and narrows the real delete', () => {
    expect(QUICKSTART).not.toMatch(/delete what you cloned/i);
    expect(QUICKSTART).toMatch(/every record[^\n]*created/);

    const calls = cleanupCalls(QUICKSTART);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls[0]).toMatch(/\s--dry-run\b/);
    for (const call of calls.filter((c) => !/\s--dry-run\b/.test(c))) {
      expect(call).toMatch(/\s--objects\s/);
    }
  });
});

describe('docs/getting-started.md', () => {
  it('does not present the scripts as an installed headless CLI', () => {
    expect(GETTING_STARTED).not.toMatch(/headless CLI/);
    expect(GETTING_STARTED).toContain('pnpm exec tsx');
    expect(GETTING_STARTED).toContain('pnpm build:shared');
  });
});

describe('docs/connecting-orgs.md', () => {
  it('names the Salesforce CLI import as the way to add an org on another Salesforce cloud', () => {
    // OAuth Web and Username/Password refuse any host outside the Salesforce
    // login hosts, so an org on another cloud has exactly one way in: the
    // import, named as the Organizations page labels it. Getting Started
    // said it until the ways to connect moved to a page of their own.
    const section = CONNECTING_ORGS.split('\n## The Organizations page\n')[1] ?? '';
    const paragraph = section
      .split('\n\n')
      .find((p) => !p.startsWith('#') && /another Salesforce cloud/.test(p));

    expect(paragraph).toBeDefined();
    expect(paragraph).toContain('sf org login web --instance-url');
    const { auth } = JSON.parse(read('packages/webview/src/i18n/locales/en.json')) as {
      auth: { sfdxImport: string };
    };
    expect(paragraph).toContain(`**${auth.sfdxImport}**`);
    for (const host of [
      'login.salesforce.com',
      'test.salesforce.com',
      'force.com',
      'cloudforce.com',
    ]) {
      expect(section).toContain(host);
    }
    expect(section).toMatch(/My Domain/);
  });
});

describe('CONTRIBUTING.md', () => {
  it('cites no pnpm release other than the packageManager pin', () => {
    // A copied patch number goes stale on the next bump while the sentence
    // around it still says the version is pinned in package.json.
    const pin = (JSON.parse(read('package.json')) as { packageManager: string }).packageManager;
    const cited = [...CONTRIBUTING.matchAll(/pnpm@\d+\.\d+\.\d+/g)].map(([v]) => v);

    expect(cited.filter((version) => !pin.startsWith(version))).toEqual([]);
  });

  it('asks for the Node and names the React of the manifests', () => {
    const { engines } = manifest('package.json');
    const { dependencies } = manifest('packages/webview/package.json');
    const major = (range?: string) => /\d+/.exec(range ?? '')?.[0];

    const node = [...CONTRIBUTING.matchAll(/\*\*Node\*\* (\d+)|\bNode (\d+)/g)].map(
      ([, asked, said]) => asked ?? said,
    );
    expect(node.length).toBeGreaterThan(1);
    expect(new Set(node)).toEqual(new Set([major(engines?.node)]));
    expect(/React (\d+)/.exec(CONTRIBUTING)?.[1]).toBe(major(dependencies?.react));
  });

  it('shows every package of the workspace in its layout', () => {
    const layout = /```\npackages\/\n([\s\S]*?)\n\w/.exec(CONTRIBUTING)?.[1] ?? '';
    const shown = [...layout.matchAll(/^ {2}(\w+)\//gm)].map(([, folder]) => folder).sort();

    expect(shown).toEqual(FOLDERS);
  });

  it('names files that exist where it says where things live', () => {
    const paths = [...CONTRIBUTING.matchAll(/`((?:packages|scripts|docs)\/[^`\s*<]+)`/g)].map(
      ([, path]) => path!,
    );

    expect(paths).toContain('packages/extension/src/modules/forge/ForgeRunRemoval.ts');
    // Made on the contributor's machine, never committed.
    const made = ['packages/extension/.vscode-test/'];
    expect(paths.filter((p) => !made.includes(p) && !existsSync(join(REPO_ROOT, p)))).toEqual([]);
  });
});

describe('the pnpm commands of the pages a contributor follows', () => {
  // `pnpm --filter @sandforge/extension …` matched no project: the extension
  // is named `sandforge`, as the root is, so `--filter sandforge` ran both.
  const names = [
    manifest('package.json').name,
    ...FOLDERS.map((folder) => manifest(`packages/${folder}/package.json`).name),
  ];
  const pages = [
    'CONTRIBUTING.md',
    ...(readdirSync(join(REPO_ROOT, 'docs'), { recursive: true }) as string[])
      .filter((file) => file.endsWith('.md'))
      .map((file) => join('docs', file)),
  ];

  it('picks one package by a name only it carries, or by its folder', () => {
    const wrong: string[] = [];
    let seen = 0;
    for (const page of pages) {
      for (const [, name] of read(page).matchAll(/pnpm --filter (\S+)/g)) {
        seen += 1;
        if (names.filter((known) => known === name).length !== 1) wrong.push(`${page}: ${name}`);
      }
      for (const [, folder] of read(page).matchAll(/pnpm -C (\S+)/g)) {
        seen += 1;
        if (!existsSync(join(REPO_ROOT, folder!, 'package.json'))) wrong.push(`${page}: ${folder}`);
      }
    }

    expect(seen).toBeGreaterThan(4);
    expect(wrong).toEqual([]);
  });
});
