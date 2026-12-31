import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseArgs as checkpointArgs } from '../packages/extension/cli/sandforge-checkpoint.js';
import { parseArgs as envArgs } from '../packages/extension/cli/sandforge-env.js';
import { githubActionsWorkflow } from '../packages/extension/src/modules/automation/pipelineRunners.js';
import { nodeRunJournal } from '../packages/extension/src/modules/forge/ForgeRunJournal.js';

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

  describe('scratch-org.yml', () => {
    const source = read('scratch-org.yml');
    const calls = packageCalls(source);
    const lines = commandLines(source).join('\n').replace(/\\\n/g, ' ').split('\n');

    it('is short enough to copy: at most fifty lines, one call of the package at the version it ships with, on Node 22', () => {
      expect(source.trimEnd().split('\n').length).toBeLessThanOrEqual(50);
      expect(source.match(/sandforge@[\w.-]+/g)).toEqual([`sandforge@${VERSION}`]);
      expect(calls).toEqual([['env', 'apply', '--org', 'ci', '--yes']]);
      expect(source).toMatch(/node-version: '22'/);
      // Read by the command as it stands: a scratch org asks for no state accepted.
      expect(envArgs(lineOf(calls[0] ?? []))).toMatchObject({ yes: true, acceptNoState: false });
      expect(exits).toEqual([]);
    });

    it('fills the org it created after the metadata and before the tests, and deletes it whatever they came to', () => {
      const order = [
        'sf org login jwt --client-id',
        'sf org create scratch --definition-file config/project-scratch-def.json',
        'sf project deploy start --target-org ci',
        'npx -y "$SANDFORGE" env apply',
        'sf apex run test --target-org ci',
        'sf org delete scratch --target-org ci --no-prompt',
      ].map((words) => lines.findIndex((line) => line.includes(words)));
      expect(order).not.toContain(-1);
      expect(order).toEqual([...order].sort((a, b) => a - b));
      // Signed in to but not set up, the org is there and its step failed: only
      // a create that never ran leaves nothing to delete.
      expect(source).toMatch(
        /- if: always\(\) && steps\.scratch\.outcome != 'skipped'\n\s+run: sf org delete scratch/,
      );
      // One sf could not sign in to has no alias to be deleted by.
      expect(source).toContain('expires after its one day');
      expect(lines.join('\n')).toContain('--duration-days 1 ');
    });

    it('says where a permission set shows the fields the metadata brought, before the data that would go in without them', () => {
      const steps = source.split('\n');
      const at = (words: string): number => steps.findIndex((line) => line.includes(words));
      const assign = at('# - run: sf org assign permset --target-org ci --name ');
      expect(assign).toBeGreaterThan(at('sf project deploy start'));
      expect(assign).toBeLessThan(at('env apply --org ci'));
      expect(steps[assign - 1]).toMatch(/^ {6}# .*field.*hidden.*permission set/);
      const guide = read('README.md');
      const recipe = guide.slice(guide.indexOf('### A scratch org for each pull request'));
      expect(recipe.slice(0, recipe.indexOf('```'))).toContain('`sf org assign permset`');
      // An app of the new kind is not copied to the org sf signs in to.
      expect(guide).toContain('SF_SCRATCH_SIGNUP_CONNECTED_APP=PlatformCLI');
      expect(guide).toContain('SF_SCRATCH_SIGNUP_CALLBACK_URL=http://localhost:1717/OauthRedirect');
    });

    it('keeps the key private and there until the org is deleted: sf reads it again to sign in to the org it creates', () => {
      const key = '"$RUNNER_TEMP/hub.key"';
      const at = (words: string): number => lines.findIndex((line) => line.includes(words));
      expect(at('umask 077')).toBeLessThan(at(`> ${key}`));
      expect(lines[at('sf org login jwt')]).toContain(`--jwt-key-file ${key}`);
      // Nothing removes a file before the last step, which runs whatever the others came to.
      expect(lines.filter((line) => /\brm\b|\btrap\b|mktemp/.test(line))).toEqual([
        `run: rm -f ${key}`,
      ]);
      expect(at(`rm -f ${key}`)).toBeGreaterThan(at('sf org delete scratch'));
      expect(source.trimEnd()).toMatch(/- if: always\(\)\n\s+run: rm -f [^\n]+$/);
    });

    it('is skipped for the pull requests GitHub gives no secret, from a fork and from Dependabot, where its login would have an empty key', () => {
      const condition = /^ {4}if: (.+)$/m.exec(source)?.[1] ?? '';
      expect(condition.split(' && ')).toEqual([
        "vars.SF_HUB_USERNAME != ''",
        'github.event.pull_request.head.repo.full_name == github.repository',
        "github.actor != 'dependabot[bot]'",
      ]);
      const guide = read('README.md');
      const recipe = guide.slice(guide.indexOf('### A scratch org for each pull request'));
      expect(recipe.slice(0, recipe.indexOf('```'))).toContain(
        'A pull request from a fork, or from Dependabot, is skipped: GitHub gives it none of the secrets.',
      );
    });

    it('keeps no state from one run to the next, nor anything at a fixed path', () => {
      expect(source).not.toMatch(/> ?\/tmp\/|actions\/cache|SANDFORGE_JOURNAL_DIR/);
    });
  });

  it('the guide opens on three recipes and the exit codes, within eighty lines, each line one the command reads', () => {
    const guide = read('README.md');
    const lines = guide.split('\n');
    const end = lines.indexOf("## What exists (and what doesn't)");
    expect(end).toBeGreaterThan(0);
    expect(end).toBeLessThanOrEqual(80);
    const screen = lines.slice(0, end).join('\n');

    const recipes = [...screen.matchAll(/^### (.+)$/gm)].map((m) => m[1]);
    expect(recipes).toEqual([
      'A scratch org for each pull request',
      'One org kept for the tests',
      'A plan on a pull request',
      'What a step exits with',
    ]);
    for (const block of screen.matchAll(/```bash\n([\s\S]*?)```/g)) {
      expect((block[1] ?? '').trimEnd().split('\n').length).toBeLessThanOrEqual(10);
    }
    const calls = [...screen.matchAll(/^npx -y sandforge@<version> (.+)$/gm)].map((m) =>
      (m[1] as string).split(' '),
    );
    expect(calls.map((words) => words.slice(0, 2).join(' '))).toEqual([
      'env apply',
      'env apply',
      'env destroy',
      'env plan',
    ]);
    for (const words of calls) expect(() => envArgs(lineOf(words)), words.join(' ')).not.toThrow();
    expect(exits).toEqual([]);
    // Removed after the login, the key fails the create that reads it again.
    expect(screen).toContain('keep its JWT key file until the org is deleted');
    // The first apply to an org that stays is refused without it: said before the line.
    expect(screen).toContain('The first time only, add `--accept-no-state` to the apply.');
    // A destroy deletes what the apply added, and empties nothing.
    expect(screen).toContain('what was added is deleted after them');
    expect(screen).not.toMatch(/empt(?:y|ied)/);
    // Without the state the kept org's jobs left, a plan shows all as new.
    const planned = screen.slice(screen.indexOf('### A plan on a pull request'));
    expect(planned.slice(0, planned.indexOf('```'))).toContain('SANDFORGE_JOURNAL_DIR');
    for (const file of ['scratch-org.yml', ...PIPELINES]) expect(screen).toContain(`](${file})`);
    // Its exit codes are the whole table's, the stop signals aside. Bare here:
    // the gates of the whole table find its rows by their codes in backticks.
    const codes = (text: string): string[] =>
      [...text.matchAll(/^\| `?(\d)`? /gm)].map((m) => m[1] as string);
    const whole = guide.slice(guide.indexOf('\n## Exit codes\n'));
    expect(codes(screen)).toEqual(['0', '1', '2', '3', '4']);
    expect(codes(whole.slice(0, whole.indexOf('\n## ', 4)))).toEqual(codes(screen));
  });

  it('the guide gives the jobs the pipelines run, and the version as a placeholder', () => {
    const guide = read('README.md');
    for (const file of ['scratch-org.yml', ...PIPELINES]) expect(guide).toContain(`| \`${file}\``);
    expect(guide).toContain('`npx -y sandforge@<version> …`');
    expect(guide.match(/sandforge@\d+\.\d+\.\d+/g) ?? []).toEqual([]);
    expect(guide).not.toMatch(/Every pipeline implements the same four stages|pnpm validate/);
    // How the first refresh, which no state of before proves, is let through.
    expect(guide).toContain("-F 'client_payload[accept_no_state]=true'");
  });

  it('the guide has a job publish the folder of the journals alone, which holds no key', async () => {
    const guide = read('README.md');
    const [, published] =
      /the clone's journal, `([\w-]+)\/` under `SANDFORGE_JOURNAL_DIR`/.exec(guide) ?? [];
    expect(guide).toContain('Publish that folder alone, not the whole of `SANDFORGE_JOURNAL_DIR`');

    const store = mkdtempSync(join(tmpdir(), 'sandforge-published-'));
    // On a CI runner none is kept at all: here, as on a machine that hands its folder over.
    for (const name of ['CI', 'TF_BUILD', 'JENKINS_URL']) vi.stubEnv(name, '');
    try {
      const journals = nodeRunJournal(store);
      await journals.begin('forge-run-1', 'an-org', new Date());
      const run = journals.open('forge-run-1');
      const key = run.maskingKey() as string;
      run.close();
      await journals.stop('forge-run-1', 'failure', 'forge-1');

      const names = readdirSync(join(store, published as string));
      expect(names.sort()).toEqual(['forge-run-1.end.json', 'forge-run-1.ndjson']);
      for (const name of names) {
        expect(readFileSync(join(store, published as string, name), 'utf8')).not.toContain(key);
      }
      expect(readdirSync(join(store, 'keys'))).toEqual(['forge-run-1.masking-key']);
    } finally {
      vi.unstubAllEnvs();
      rmSync(store, { recursive: true, force: true });
    }
  });

  it('name each GitHub action at one version, the one the workflow of an exported pipeline names too', () => {
    // `actions/cache/restore` and `actions/cache/save` are parts of one action.
    const versions = (source: string): Map<string, Set<string>> => {
      const found = new Map<string, Set<string>>();
      for (const [, action, version] of source.matchAll(
        /^ *- uses: ([\w-]+\/[\w-]+)[\w/-]*@(\S+)$/gm,
      )) {
        found.set(
          action as string,
          (found.get(action as string) ?? new Set()).add(version as string),
        );
      }
      return found;
    };
    const examples = versions(read('github-actions.yml') + read('scratch-org.yml'));
    for (const [action, named] of examples) expect([...named], action).toHaveLength(1);

    const exported = versions(
      githubActionsWorkflow({
        pipelineId: 'pipe-nightly',
        pipelineName: 'Nightly',
        fileName: 'nightly.sandforge-pipeline.json',
        sandforgeVersion: VERSION,
        exportedAt: '2026-12-26T10:00:00.000Z',
        schedule: null,
        machineTimezone: 'UTC',
        now: Date.parse('2026-12-26T10:00:00.000Z'),
        orgs: [{ key: 'org-dev', alias: 'DEV', label: 'DEV' }],
        variables: [],
        approvals: [],
        maskings: [],
        rewinds: [],
        copiedAsHeld: [],
      }).text,
    );
    expect([...exported.keys()]).toEqual([
      'actions/checkout',
      'actions/setup-node',
      'actions/cache',
    ]);
    for (const [action, named] of exported) expect(named, action).toEqual(examples.get(action));
  });
});
