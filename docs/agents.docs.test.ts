import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  DONE_EXIT,
  FAILED_EXIT,
  PARTIAL_EXIT,
  UNSTABLE_EXIT,
} from '../packages/extension/cli/exitCodes.js';
import { ORG_WORDS } from '../packages/extension/cli/orgFlags.js';
import { TOOLS } from '../packages/extension/cli/sandforge.js';
import { AGENTS_GUIDE_BYTES } from '../scripts/npm-package.mjs';

/**
 * Documentation gate for the guide an AI agent reads before it runs a
 * command, `packages/cli/AGENTS.md`, which `sandforge agents` prints and the
 * npm package carries.
 *
 * An agent copies a line of it as it stands. A flag the guide names that a
 * command no longer reads is refused, exit 2; a rule that says an exit code
 * the table does not end with lets a pipeline go on past a failure. So every
 * line it gives a command is handed to that command, through the dispatcher,
 * with a word no command reads after it: the command's own table of flags
 * reads each word of the line, and refuses that last word alone. No sf is on
 * the PATH and the home is the test's: the refusal comes before any org.
 *
 * Run from the repo root: npx vitest run docs/agents.docs.test.ts
 */

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const GUIDE = readFileSync(resolve(REPO_ROOT, 'packages', 'cli', 'AGENTS.md'), 'utf8').replace(
  /\r\n/g,
  '\n',
);
/** Where tsx is found from: the extension's folder, the scripts' own. */
const EXTENSION = resolve(REPO_ROOT, 'packages', 'extension');
const DISPATCHER = resolve(EXTENSION, 'cli', 'sandforge.ts');

/** How a guide's line runs a command: the package at the version that prints it. */
const RUN = 'npx -y sandforge@<version> ';

/** The word no command reads, added to each line: the one a line read whole is refused for. */
const PROBE = '--agents-guide-probe';

/** Long enough for tsx to start the heaviest script on a loaded Windows runner. */
const STARTS_WITHIN = 120_000;

/** How many lines are run at once. */
const AT_ONCE = 3;

/** The guide's text outside its fenced blocks. */
const PROSE = GUIDE.replace(/```[^\n]*\n[\s\S]*?```/g, '');

/**
 * The lines the guide gives a command: each line of a fenced block, and each
 * quoted span that starts with the package's command or a command's name,
 * without the package's words before it and what a shell redirects after it.
 */
function commandLines(): string[][] {
  const blocks = [...GUIDE.matchAll(/```sh\n([\s\S]*?)```/g)].flatMap(([, body = '']) =>
    body.split('\n').filter((line) => line.trim() !== ''),
  );
  const spans = [...PROSE.matchAll(/`([^`]+)`/g)].map(([, span = '']) => span);
  const tools = Object.keys(TOOLS);
  const lines = [...blocks, ...spans]
    .map((line) => (line.startsWith(RUN) ? line.slice(RUN.length) : line))
    .map((line) => line.split(' > ')[0]?.trim() ?? '')
    .map((line) => line.split(/\s+/))
    .filter(([first = '', second]) => tools.includes(first) && second !== undefined);
  return [...new Map(lines.map((words) => [words.join(' '), words])).values()];
}

/** The flags a text names, each once. */
function flagsIn(text: string): Set<string> {
  return new Set([...text.matchAll(/(?<![\w-])--[a-z][a-z-]*[a-z]/g)].map(([flag]) => flag));
}

interface Ran {
  line: string;
  /** The code it ended on, or that it did not end within {@link STARTS_WITHIN}. */
  code: number | null | 'did not end';
  stderr: string;
}

let home: string;
let ran: Ran[] = [];

/** Run the dispatcher with `words` and the probe after them, no sf on the PATH. */
function run(words: readonly string[]): Promise<Ran> {
  return new Promise((done, failed) => {
    const env: NodeJS.ProcessEnv = {};
    for (const [name, value] of Object.entries(process.env)) {
      if (!/^path$/i.test(name)) env[name] = value;
    }
    const child = spawn(process.execPath, ['--import', 'tsx', DISPATCHER, ...words, PROBE], {
      cwd: EXTENSION,
      env: {
        ...env,
        PATH: dirname(process.execPath),
        HOME: home,
        USERPROFILE: home,
        SANDFORGE_JOURNAL_DIR: join(home, '.sandforge'),
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
    // A line that does not end is stopped, and named by the test that reads
    // it: under the limit of the hook alone, nothing said which line hung.
    let hung = false;
    const limit = setTimeout(() => {
      hung = true;
      child.kill('SIGKILL');
    }, STARTS_WITHIN);
    child.once('error', failed);
    child.once('close', (code) => {
      clearTimeout(limit);
      done({ line: words.join(' '), code: hung ? 'did not end' : code, stderr });
    });
  });
}

/** {@link run}, once more for a line that did not end: one slow start on a loaded machine is no fault of it. */
async function runToItsEnd(words: readonly string[]): Promise<Ran> {
  const first = await run(words);
  return first.code === 'did not end' ? run(words) : first;
}

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), 'sandforge-agents-guide-'));
  const lines = commandLines();
  const results: Ran[] = [];
  for (let at = 0; at < lines.length; at += AT_ONCE) {
    results.push(...(await Promise.all(lines.slice(at, at + AT_ONCE).map(runToItsEnd))));
  }
  ran = results;
  // Each line has a limit of its own: this one is past a hung line and its second run.
}, STARTS_WITHIN * 6);

afterAll(() => {
  rmSync(home, { recursive: true, force: true });
});

describe('the guide for an AI agent', () => {
  it('holds to the size an agent reads whole before its first command', () => {
    expect(Buffer.byteLength(GUIDE)).toBeLessThanOrEqual(AGENTS_GUIDE_BYTES);
  });

  it('gives seven rules and five recipes', () => {
    const rules = GUIDE.slice(GUIDE.indexOf('\n## Rules\n'), GUIDE.indexOf('\n## Recipes\n'));
    expect(rules.match(/^\d+\. \*\*/gm)).toHaveLength(7);
    const recipes = GUIDE.slice(GUIDE.indexOf('\n## Recipes\n'));
    expect(recipes.match(/^### /gm)).toHaveLength(5);
    // Each recipe gives lines to run.
    for (const recipe of recipes.split('\n### ').slice(1)) {
      expect(recipe, recipe.split('\n')[0]).toMatch(/```sh\n/);
    }
  });

  it('runs each line at the version that prints it, a command of the package', () => {
    const blocks = [...GUIDE.matchAll(/```sh\n([\s\S]*?)```/g)].flatMap(([, body = '']) =>
      body.split('\n').filter((line) => line.trim() !== ''),
    );
    expect(blocks.length).toBeGreaterThanOrEqual(10);
    for (const line of blocks) {
      expect(line.startsWith(RUN), line).toBe(true);
      expect(Object.keys(TOOLS), line).toContain(line.slice(RUN.length).split(' ')[0]);
    }
  });

  it('gives each command only flags it reads: every line read whole, refused for the word added alone', () => {
    // Positive control: the lines are found, the clone's and the emptying's among them.
    expect(ran.length).toBeGreaterThanOrEqual(15);
    expect(ran.map((each) => each.line.split(' ')[0])).toEqual(
      expect.arrayContaining(['seed', 'clone', 'dataops', 'env', 'empty', 'mcp']),
    );
    for (const { line, code, stderr } of ran) {
      expect(code, `${line}: ${stderr}`).toBe(2);
      // A run's line says `"<word>" is not a flag this command reads`, a
      // removal's the flags it takes, `not "<word>"`: either way the one word
      // it quotes is the one added.
      expect(stderr, line).toMatch(
        new RegExp(`(?:^|\\s)(?:"${PROBE}" is not a flag this command reads\\.|not "${PROBE}"\\.)`),
      );
      expect(
        [...stderr.matchAll(/"(--?[a-z][a-z-]*)"/g)].map(([, word]) => word),
        line,
      ).toEqual([PROBE]);
    }
  });

  it('names in its words only flags a line of it gives a command, or the org words of the dispatcher', () => {
    const given = new Set(commandLines().flatMap((words) => [...flagsIn(words.join(' '))]));
    const named = [...flagsIn(PROSE)].filter(
      (flag) => !given.has(flag) && !(ORG_WORDS as readonly string[]).includes(flag),
    );
    // `--help`, which every command reads, and `--accept-…`, the stem of the
    // flags that lift a refusal, each given by a line.
    expect(named.filter((flag) => flag !== '--help' && flag !== '--accept')).toEqual([]);
    expect(PROSE).toContain('`--accept-…`');
    expect([...given].some((flag) => flag.startsWith('--accept-'))).toBe(true);
  });

  it('says the exit codes of the table every command ends with', () => {
    const rule = GUIDE.split('\n').find((line) => line.includes('**Exit codes.**')) ?? '';
    expect(rule).toContain(`\`${DONE_EXIT}\` done`);
    expect(rule).toContain(`\`${FAILED_EXIT}\` refused`);
    expect(rule).toContain('`2` a bad command line');
    expect(rule).toContain(`\`${PARTIAL_EXIT}\` partial`);
    expect(rule).toContain(`\`${UNSTABLE_EXIT}\` unstable`);
    expect(rule).toContain('`--fail-on-partial`');
  });

  it('names the keys a dry run and a failure answer with, as the scripts write them', () => {
    const source = (file: string): string =>
      readFileSync(resolve(REPO_ROOT, 'packages', 'extension', 'cli', file), 'utf8');
    expect(source('runRefused.ts')).toContain('wouldBeRefused: refusals.map(');
    expect(source('runRefused.ts')).toContain('wouldBeRefusedCodes: refusals.map(');
    expect(source('jsonFailure.ts')).toContain(
      'refused: { code: string; message: string; retryAt?: string };',
    );
    for (const key of [
      'wouldBeRefused',
      'wouldBeRefusedCodes',
      'refused.code',
      'refused.message',
    ]) {
      expect(GUIDE).toContain(`\`${key}\``);
    }
  });
});

/** The skill an agent picks SandForge by, at the folder its plugin is read from. */
const MARKETPLACE = JSON.parse(
  readFileSync(resolve(REPO_ROOT, '.claude-plugin', 'marketplace.json'), 'utf8'),
) as { plugins: { name: string; source: string }[] };

describe('the skill an agent picks SandForge by', () => {
  const plugin = MARKETPLACE.plugins.find((each) => each.name === 'sandforge');
  // Claude Code and the skills CLI both read a plugin's skills/ folder.
  const file = resolve(REPO_ROOT, plugin?.source ?? '', 'skills', 'sandforge', 'SKILL.md');
  const text = readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  const [, head = '', body = ''] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text) ?? [];
  const field = (name: string): string =>
    new RegExp(`^${name}: (.*)$`, 'm').exec(head)?.[1]?.trim() ?? '';
  const description = field('description');

  it('is the plugin’s own skill, named as the plugin is', () => {
    expect(plugin?.source).toBe('./packages/cli');
    expect(field('name')).toBe('sandforge');
    // The Agent Skills format takes 1024 characters at most.
    expect(description.length).toBeGreaterThan(0);
    expect(description.length).toBeLessThanOrEqual(1024);
  });

  it('wakes on the requests a person types, not on the product’s name', () => {
    const [trigger = '', notTrigger = ''] = description.split('DO NOT TRIGGER');
    expect(trigger).toContain('TRIGGER when');
    for (const words of [
      'scratch org',
      'sandbox',
      'test data',
      'from another org',
      'mask',
      'empty',
      'rewind',
      'undo',
    ]) {
      expect(trigger, words).toContain(words);
    }
    // What it leaves to other skills, and the org it never writes to.
    for (const words of ['one record', 'SOQL', 'Apex test', 'metadata', 'production']) {
      expect(notTrigger, words).toContain(words);
    }
  });

  it('promises to take back what a run of SandForge created, and the rest by a checkpoint taken before', () => {
    // What a load of another tool or a test run left is in no file of
    // SandForge: only a checkpoint taken before it brings the org back.
    expect(description).toContain(
      'take a checkpoint before tests or a load, and rewind the org to it',
    );
    expect(description).toContain('undo what a run of SandForge created');
    expect(description).not.toMatch(/undo what a load|take any of it back/);
  });

  it('gives no command of its own but the one that prints the guide at its version', () => {
    const commands = [...body.matchAll(/`([^`]*sandforge[^`]*)`/g)].map(([, span]) => span);
    expect(commands).toEqual(['npx -y sandforge agents']);
  });
});
