import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseArgs as checkpointArgs } from '../packages/extension/cli/sandforge-checkpoint.js';
import { parseArgs as envArgs } from '../packages/extension/cli/sandforge-env.js';

/*
 * The pipelines a Salesforce project copies: each runs the sandforge npm
 * package at the version it ships with, under Node 22, with nothing of this
 * repository checked out or built, and each line it runs is one the command
 * reads as it stands.
 */

const EXAMPLES_DIR = fileURLToPath(new URL('.', import.meta.url));

const PIPELINES = ['github-actions.yml', 'gitlab-ci.yml', 'Jenkinsfile', 'azure-pipelines.yml'];

function read(name: string): string {
  // Normalised: the assertions are LF-anchored and miss on a CRLF checkout.
  return readFileSync(join(EXAMPLES_DIR, name), 'utf8').replace(/\r\n/g, '\n');
}

/** The version the npm package is published at, which the release moves with the extension's. */
const VERSION = (
  JSON.parse(read(join('..', 'packages', 'cli', 'package.json'))) as { version: string }
).version;

/**
 * Only the lines the CI platform executes. The `#` / `//` comments of these
 * examples name the very commands under test, so a raw file scan would grade
 * the prose instead of the pipeline.
 */
function commandLines(source: string): string[] {
  return source
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#') && !line.startsWith('//'));
}

/**
 * Each call of the package a pipeline executes, its backslash-continued lines
 * joined, as the words after the package: `['env', 'plan', '--file', …]`. A
 * shell variable that holds a flag the line may add is left out, a quoted word
 * is read without its quotes.
 */
function packageCalls(source: string): string[][] {
  const text = commandLines(source).join('\n').replace(/\\\n/g, ' ');
  return [...text.matchAll(/npx -y "\$\(?SANDFORGE\)?" ([^\n]+)/g)].map((m) =>
    (m[1] as string)
      .replace(/\$(?:NO_STATE_FLAG|ACCEPT_NO_STATE)\b/g, '')
      .split(/\s+/)
      .filter((word) => word !== '')
      // A Groovy `sh '…'` closes on the line's last word.
      .map((word) => word.replace(/^"|"$|'$/g, '')),
  );
}

/** The command line the words make, as a script's `parseArgs` is given it. */
const lineOf = (words: readonly string[]): string[] => ['node', 'sandforge', ...words.slice(1)];

describe('the pipelines a Salesforce project copies', () => {
  let exits: number[];

  beforeEach(() => {
    exits = [];
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      exits.push(code ?? 0);
      throw new Error(`exit ${code}`);
    }) as never);
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe.each(PIPELINES)('%s', (pipeline) => {
    const source = read(pipeline);
    const calls = packageCalls(source);

    it('names the package once, at the version it ships with, and runs every call through it', () => {
      expect(source.match(/sandforge@[\w.-]+/g)).toEqual([`sandforge@${VERSION}`]);
      expect(calls.length).toBeGreaterThan(5);
      // A bare npx sandforge runs the latest release, not the one the file names.
      expect(commandLines(source).filter((line) => /npx (?:-y )?sandforge\b/.test(line))).toEqual(
        [],
      );
    });

    it('runs under Node 22, with nothing of SandForge checked out or built', () => {
      expect(source).toMatch(
        /node-version: '22'|image: node:22|nodejs 'Node-22'|versionSpec: '22\.x'/,
      );
      expect(source).not.toMatch(/node(?:-version)?:? '?2[04]|Node-24|node:24/);
      expect(source).not.toMatch(
        /pnpm|tsx|packages\/extension\/cli|StephaneBerthoz\/sandforge|\.vsix|SLACK/i,
      );
    });

    it('logs in with a JWT, the key never at a fixed path', () => {
      const logins = commandLines(source).filter((line) => line.includes('sf org login'));
      expect(logins.length).toBeGreaterThan(1);
      for (const login of logins) expect(login).toMatch(/^(?:- )?sf org login jwt --client-id /);
      expect(source).not.toMatch(/> ?\/tmp\//);
    });

    it('reads each line it runs as the command reads it, refusing none', () => {
      for (const words of calls) {
        const parse =
          words[0] === 'env' ? envArgs : words[0] === 'checkpoint' ? checkpointArgs : undefined;
        expect(parse, words.join(' ')).toBeDefined();
        expect(() => parse?.(lineOf(words)), words.join(' ')).not.toThrow();
      }
      expect(exits).toEqual([]);
    });

    it('plans on a pull request, writing nothing, the plan in Markdown and the drift said', () => {
      const plan = calls[0] ?? [];
      expect(plan.slice(0, 2)).toEqual(['env', 'plan']);
      expect(plan).toContain('--fail-on-drift');
      expect(plan).toContain('--summary');
      expect(plan.join(' ')).toContain('--org ci-env');
    });

    it('applies, runs the tests, then destroys, each with --yes, whatever the tests came to', () => {
      const verbs = calls.map((words) => words.slice(0, 2).join(' '));
      const apply = verbs.indexOf('env apply');
      const destroy = verbs.indexOf('env destroy');
      expect(apply).toBeGreaterThan(0);
      expect(destroy).toBeGreaterThan(apply);
      for (const at of [apply, destroy]) {
        expect(calls[at]).toContain('--yes');
        expect((calls[at] ?? []).join(' ')).toContain('--org ci-env');
      }
      // The destroy runs after a test that failed, as each platform says it.
      const after: Record<string, RegExp> = {
        'github-actions.yml':
          /if: always\(\) && steps\.apply\.outcome != 'skipped'\n\s+run: npx -y "\$SANDFORGE" env destroy/,
        'gitlab-ci.yml': /- TESTS_FAILED=0\n[\s\S]*?env destroy[^\n]*\n\s+- exit \$TESTS_FAILED/,
        Jenkinsfile: /post \{\n\s+always \{[\s\S]*?env destroy/,
        'azure-pipelines.yml': /env destroy[^\n]*\n[^\n]*\n\s+condition: succeededOrFailed\(\)/,
      };
      expect(source).toMatch(after[pipeline] as RegExp);
    });

    it('accepts no state only when a person asks it, on the run they start', () => {
      // The flag is never written in a line: a variable a person sets holds it.
      expect(
        commandLines(source).filter(
          (line) => line.includes('env apply') && line.includes('--accept-no-state'),
        ),
      ).toEqual([]);
      expect(source).toMatch(/accept_no_state|ACCEPT_NO_STATE|acceptNoState/);
    });

    it('hands a refreshed sandbox back as the guide says: the checkpoint and the inventory the day before, then plan and apply', () => {
      const refresh = calls.filter((words) => words.join(' ').includes('--org uat'));
      expect(refresh.map((words) => words.slice(0, 2).join(' '))).toEqual([
        'checkpoint take',
        'env audit',
        'env plan',
        'env apply',
      ]);
      expect(refresh[0]?.join(' ')).toBe(
        'checkpoint take --org uat --name uat-before-refresh --keep-days 0',
      );
      expect(refresh[1]).toContain('--save');
      const apply = refresh[3] ?? [];
      for (const flag of ['--yes', '--accept-user-emails', '--handoff'])
        expect(apply).toContain(flag);
      // The refresh is proven by the state of before: never accepted blind.
      expect(apply).not.toContain('--accept-no-state');
    });

    it('lets a person accept no state for the first refresh, which no state of before proves, on the run they start', () => {
      // before-refresh writes no state of the sandbox: on the first cycle the
      // apply after the refresh found none of before, and was refused,
      // NO_STATE, with no input that could give it the flag.
      const joined = commandLines(source).join('\n').replace(/\\\n/g, ' ');
      const refresh = joined
        .split('\n')
        .filter((line) => /npx -y "\$\(?SANDFORGE\)?" env (?:plan|apply) .*--org uat\b/.test(line));
      expect(refresh).toHaveLength(2);
      for (const line of refresh) expect(line).toMatch(/\$(?:NO_STATE_FLAG|ACCEPT_NO_STATE)\b/);
      // A dispatch carries no workflow input: GitHub reads it from its payload.
      if (pipeline === 'github-actions.yml') {
        expect(source).toContain(
          "ACCEPT_NO_STATE: ${{ github.event.client_payload.accept_no_state || 'false' }}",
        );
      }
    });

    it('keeps the journal directory outside the repository that holds the file', () => {
      const outside: Record<string, RegExp> = {
        'github-actions.yml':
          /echo "SANDFORGE_JOURNAL_DIR=\$RUNNER_TEMP\/sandforge" >> "\$GITHUB_ENV"/,
        'gitlab-ci.yml': /SANDFORGE_JOURNAL_DIR: \$CI_BUILDS_DIR\/sandforge-journal-\$CI_JOB_ID/,
        Jenkinsfile: /SANDFORGE_JOURNAL_DIR = "\$\{env\.HOME\}\/sandforge-ci"/,
        'azure-pipelines.yml':
          /name: SANDFORGE_JOURNAL_DIR\n\s+value: \$\(Pipeline\.Workspace\)\/sandforge/,
      };
      expect(source).toMatch(outside[pipeline] as RegExp);
      // A handoff note is written outside the repository too.
      const handoff = calls.find((words) => words.includes('--handoff')) ?? [];
      expect(handoff[handoff.indexOf('--handoff') + 1]).toMatch(
        /^\$RUNNER_TEMP\/|^\$CI_BUILDS_DIR\/|^\$WORKSPACE@tmp\/|^\$\(Agent\.TempDirectory\)\//,
      );
    });
  });

  it('the guide gives the jobs the pipelines run, and the version as a placeholder', () => {
    const guide = read('README.md');
    for (const file of PIPELINES) expect(guide).toContain(`| \`${file}\``);
    expect(guide).toContain('`npx -y sandforge@<version> …`');
    expect(guide.match(/sandforge@\d+\.\d+\.\d+/g) ?? []).toEqual([]);
    expect(guide).not.toMatch(/Every pipeline implements the same four stages|pnpm validate/);
    // How the first refresh, which no state of before proves, is let through.
    expect(guide).toContain("-F 'client_payload[accept_no_state]=true'");
  });
});
