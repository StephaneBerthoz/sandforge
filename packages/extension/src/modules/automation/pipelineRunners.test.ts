import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  bashLauncher,
  bashQuote,
  githubActionsWorkflow,
  pipelineLaunchers,
  pwshLauncher,
  pwshQuote,
  type LauncherInput,
} from './pipelineRunners.js';

const PIPELINE = 'pipe-nightly';

function launcherInput(overrides: Partial<LauncherInput> = {}): LauncherInput {
  return {
    pipelineId: PIPELINE,
    pipelineName: 'Nightly reset',
    fileName: 'nightly-reset.sandforge-pipeline.json',
    sandforgeVersion: '1.81.0',
    exportedAt: '2026-11-20T10:00:00.000Z',
    schedule: { cron: '0 2 * * *', timezone: 'Europe/Paris' },
    machineTimezone: 'UTC',
    now: Date.parse('2026-11-20T10:00:00.000Z'),
    orgs: [
      { key: 'org-uat', alias: 'UAT', label: 'UAT' },
      { key: 'org-dev', label: 'org-dev' },
    ],
    variables: [{ name: 'apiToken', env: 'SANDFORGE_VAR_APITOKEN', secret: true }],
    approvals: [
      { name: "Go? (it's late)", staging: false },
      { name: 'Staging gate', staging: true },
    ],
    maskings: ['Mask people'],
    rewinds: [{ name: 'Back', alias: 'UAT' }],
    copiedAsHeld: [],
    ...overrides,
  };
}

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sandforge-launcher-'));
  made.push(dir);
  return dir;
}

/**
 * Whether this machine lacks the bash a cron launcher is written for:
 * Windows has no /bin/bash, and its launcher is the PowerShell one.
 */
const NO_BASH = process.platform === 'win32';

/**
 * A folder of the commands the bash launcher uses, and nothing else: what
 * cron gives a script, without the node and sf this machine may have.
 */
function bareBin(dir: string): string {
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  for (const tool of ['dirname', 'mkdir', 'chmod', 'date', 'tee', 'cat']) {
    const found = ['/usr/bin', '/bin'].map((at) => join(at, tool)).find((path) => existsSync(path));
    if (found) symlinkSync(found, join(bin, tool));
  }
  return bin;
}

/** Stand-ins for node, sf and npx: npx writes the words it was given, and ends as `npxExit` says. */
function fakeTools(bin: string, npxExit: number, withNode = true): string {
  const said = join(bin, '..', 'npx-args');
  const tool = (name: string, body: string): void => {
    writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  if (withNode) tool('node', 'exit 0');
  tool('sf', 'exit 0');
  tool('npx', `printf '%s\\n' "$@" > ${bashQuote(said)}\nexit ${npxExit}`);
  return said;
}

/**
 * Stand-ins for sf and npx as PowerShell finds them, the node of this test
 * left to answer the launcher's check of its release: on Windows, scripts of
 * PowerShell, as npm puts npx.ps1 beside npx.cmd; elsewhere, those above.
 */
function pwshTools(bin: string, npxExit: number): string {
  if (process.platform !== 'win32') return fakeTools(bin, npxExit, false);
  const said = join(bin, '..', 'npx-args');
  writeFileSync(join(bin, 'sf.ps1'), 'exit 0\n');
  writeFileSync(
    join(bin, 'npx.ps1'),
    `[IO.File]::WriteAllText(${pwshQuote(said)}, (($args -join "\`n") + "\`n"))\nexit ${npxExit}\n`,
  );
  return said;
}

/** This environment, its PATH searched in `first`, then where the node of this test is, then as it was. */
function envWithPath(first: string, more: Record<string, string>): NodeJS.ProcessEnv {
  // Windows names it Path and reads any case of it: one entry alone, or the
  // child may be handed the one left as it was.
  const env: NodeJS.ProcessEnv = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => name.toUpperCase() !== 'PATH'),
  );
  env['PATH'] = [first, dirname(process.execPath), process.env['PATH'] ?? ''].join(delimiter);
  return { ...env, ...more };
}

function runBash(script: string, home: string, bin: string, env: Record<string, string> = {}) {
  return spawnSync('/bin/bash', [script], {
    env: { HOME: home, PATH: bin, ...env },
    encoding: 'utf8',
  });
}

describe('the bash launcher of a pipeline', () => {
  it('is bash that parses, named after the file, with its crontab line in this machine’s zone', () => {
    const dir = scratch();
    const launcher = bashLauncher(launcherInput());
    const script = join(dir, launcher.fileName);
    writeFileSync(script, launcher.text);

    expect(launcher.fileName).toBe('nightly-reset.sh');
    if (!NO_BASH) {
      expect(spawnSync('/bin/bash', ['-n', script], { encoding: 'utf8' }).status).toBe(0);
    }
    // 02:00 in Paris in November is 01:00 in UTC; in summer it is 00:00.
    expect(launcher.schedule).toMatchObject({
      kind: 'line',
      text: '0 1 * * * /bin/bash /path/to/nightly-reset.sh',
      timezone: 'UTC',
      offsetMinutes: -60,
    });
    // 01:00 in UTC is 03:00 in Paris once its clocks go forward.
    expect(launcher.text).toContain('# From 2027-03-28T01:00:00.000Z, it runs 60 minutes later');
    expect(launcher.text).toContain(
      "# From 2027-10-31T01:00:00.000Z, it runs at the pipeline's times again.",
    );
  });

  it.skipIf(NO_BASH)(
    'says Node.js 20.19 or later is not found and ends in 127, under the bare environment cron gives it, an older node first on it',
    () => {
      const dir = scratch();
      const launcher = bashLauncher(launcherInput());
      const script = join(dir, launcher.fileName);
      writeFileSync(script, launcher.text);
      // The launcher adds /usr/local/bin and ~/.local/bin to cron's PATH, and
      // a runner may hold a recent node in the first: one stands in the
      // second here. A Node.js older than 20.19 stands first, as a
      // distribution packages one, and its check of the release fails.
      const bin = bareBin(dir);
      writeFileSync(join(bin, 'node'), '#!/bin/bash\nexit 1\n');
      chmodSync(join(bin, 'node'), 0o755);
      mkdirSync(join(dir, 'home', '.local', 'bin'), { recursive: true });
      symlinkSync(process.execPath, join(dir, 'home', '.local', 'bin', 'node'));

      const ran = runBash(script, join(dir, 'home'), bin);

      expect(ran.status).toBe(127);
      expect(ran.stderr).toContain('Node.js 20.19 or later is not found on this PATH');
      const log = readFileSync(
        join(dir, 'home', '.sandforge', 'pipelines', PIPELINE, 'runs.log'),
        'utf8',
      );
      expect(log).toContain('nothing ran');
    },
  );

  it.skipIf(NO_BASH)(
    'runs nothing, ending in 2, while the alias of an org or a secret is not set, and names each',
    () => {
      const dir = scratch();
      const bin = bareBin(dir);
      const said = fakeTools(bin, 0);
      const script = join(dir, 'nightly-reset.sh');
      writeFileSync(script, bashLauncher(launcherInput()).text);

      const ran = runBash(script, join(dir, 'home'), bin);

      expect(ran.status).toBe(2);
      expect(ran.stderr).toContain('org_alias_1 (the alias of org "org-dev")');
      expect(ran.stderr).toContain('SANDFORGE_VAR_APITOKEN (variable "apiToken", a secret)');
      expect(existsSync(said)).toBe(false);
    },
  );

  it.skipIf(NO_BASH)(
    'runs the exact release on the file beside it, with what it was given, and ends as the run ends',
    () => {
      const dir = scratch();
      const bin = bareBin(dir);
      const said = fakeTools(bin, 3);
      const script = join(dir, 'nightly-reset.sh');
      writeFileSync(script, bashLauncher(launcherInput()).text);
      const store = join(dir, 'journal', 'pipelines', PIPELINE);
      mkdirSync(store, { recursive: true });
      writeFileSync(
        join(store, 'env'),
        "export ORG_ALIAS_1='DEV'\nexport SANDFORGE_VAR_APITOKEN='x'\n",
      );

      const ran = runBash(script, join(dir, 'home'), bin, {
        SANDFORGE_JOURNAL_DIR: join(dir, 'journal'),
      });

      expect(ran.status).toBe(3);
      expect(readFileSync(said, 'utf8').trim().split('\n')).toEqual([
        '-y',
        'sandforge@1.81.0',
        'pipeline',
        'run',
        '--file',
        join(dir, 'nightly-reset.sandforge-pipeline.json'),
        '--triggered-by',
        'schedule',
        '--fail-on-partial',
        '--org',
        'org-dev=DEV',
        '--var-env',
        'apiToken=SANDFORGE_VAR_APITOKEN',
      ]);
      expect(readFileSync(join(store, 'runs.log'), 'utf8')).toMatch(/start\n[\s\S]*exit 3\n$/);
    },
  );

  it('never agrees to a masking, answers an Approval nor confirms a Rewind itself: the lines that would are commented out, none for a Staging gate', () => {
    const text = bashLauncher(launcherInput()).text;
    expect(text).toContain(`# args+=(--approve ${bashQuote("Go? (it's late)")})`);
    expect(text).toContain("# args+=(--confirm-rewind 'UAT')");
    expect(text).toContain('# "Mask people": masks records, their values written over.');
    expect(text).toContain('\n# args+=(--yes)\n');
    expect(text).not.toMatch(/^args\+=\(--approve/m);
    expect(text).not.toContain("--approve 'Staging gate'");
    expect(text).toContain('"Staging gate" stands before a write to a sandbox marked Staging');
  });

  it('says why a schedule has no line in this machine’s crontab', () => {
    const launcher = bashLauncher(
      launcherInput({
        schedule: { cron: '30 23 * * 1', timezone: 'UTC' },
        machineTimezone: 'Asia/Tokyo',
      }),
    );
    // 23:30 on Monday in UTC is 08:30 on Tuesday in Tokyo: a weekly line moves its day.
    expect(launcher.schedule).toMatchObject({
      kind: 'line',
      text: '30 8 * * 2 /bin/bash /path/to/nightly-reset.sh',
    });

    const refused = bashLauncher(
      launcherInput({
        schedule: { cron: '30 23 1 * *', timezone: 'UTC' },
        machineTimezone: 'Asia/Tokyo',
      }),
    );
    expect(refused.schedule).toMatchObject({ kind: 'refused', code: 'notExact' });
    expect(refused.text).toContain(
      "# Its schedule cannot be written as a line of this machine's crontab:",
    );
  });
});

describe('the PowerShell launcher of a pipeline', () => {
  it('registers a daily or weekly trigger in Task Scheduler, and leaves a schedule of many starts to a person', () => {
    expect(pwshLauncher(launcherInput()).schedule).toMatchObject({
      kind: 'line',
      text: expect.stringContaining("New-ScheduledTaskTrigger -Daily -At '01:00'"),
    });
    expect(
      pwshLauncher(launcherInput({ schedule: { cron: '0 7 * * 1,5', timezone: 'UTC' } })).schedule,
    ).toMatchObject({
      text: expect.stringContaining(
        "New-ScheduledTaskTrigger -Weekly -DaysOfWeek Monday,Friday -At '07:00'",
      ),
    });
    expect(
      pwshLauncher(launcherInput({ schedule: { cron: '*/15 * * * *', timezone: 'UTC' } })).schedule,
    ).toMatchObject({
      kind: 'manual',
      reason: expect.stringContaining('create the task in Task Scheduler by hand'),
    });
  });

  it('quotes a word as PowerShell reads it whole, typographic quotes too', () => {
    expect(pwshQuote("it's")).toBe("'it''s'");
    expect(pwshQuote('it’s')).toBe("'it’’s'");
  });

  const pwsh = spawnSync('pwsh', ['-NoProfile', '-Command', 'exit 0']).status === 0;
  it.skipIf(!pwsh)(
    'is PowerShell that parses, and runs the exact release with what it was given',
    () => {
      // By its long name: Windows gives the temporary folder by its short
      // one, which the launcher's own path would not name.
      const dir = realpathSync.native(scratch());
      const launcher = pwshLauncher(launcherInput());
      const script = join(dir, launcher.fileName);
      writeFileSync(script, launcher.text);

      const parsed = spawnSync(
        'pwsh',
        [
          '-NoProfile',
          '-Command',
          `[ScriptBlock]::Create((Get-Content -Raw -LiteralPath ${pwshQuote(script)})) | Out-Null`,
        ],
        { encoding: 'utf8' },
      );
      expect(parsed.stderr).toBe('');
      expect(parsed.status).toBe(0);

      const bin = join(dir, 'bin');
      mkdirSync(bin);
      const said = pwshTools(bin, 0);
      const ran = spawnSync('pwsh', ['-NoProfile', '-File', script], {
        env: envWithPath(bin, {
          SANDFORGE_JOURNAL_DIR: join(dir, 'journal'),
          ORG_ALIAS_1: 'DEV',
          SANDFORGE_VAR_APITOKEN: 'x',
        }),
        encoding: 'utf8',
      });
      expect(ran.status, ran.stderr).toBe(0);
      expect(readFileSync(said, 'utf8').trim().split('\n')).toEqual([
        '-y',
        'sandforge@1.81.0',
        'pipeline',
        'run',
        '--file',
        join(dir, 'nightly-reset.sandforge-pipeline.json'),
        '--triggered-by',
        'schedule',
        '--fail-on-partial',
        '--org',
        'org-dev=DEV',
        '--var-env',
        'apiToken=SANDFORGE_VAR_APITOKEN',
      ]);
    },
  );

  it.skipIf(!pwsh)('finds Node where PowerShell passes arguments as it did before 7.3', () => {
    // PowerShell 7.0 to 7.2 dropped the double quotes inside an argument
    // of a native command: node read `split(.)`, failed, and the launcher
    // said Node.js was not found, nothing run.
    const dir = realpathSync.native(scratch());
    const launcher = pwshLauncher(launcherInput());
    const script = join(dir, launcher.fileName);
    writeFileSync(script, launcher.text);
    const bin = join(dir, 'bin');
    mkdirSync(bin);
    const said = pwshTools(bin, 0);

    const ran = spawnSync(
      'pwsh',
      [
        '-NoProfile',
        '-Command',
        `$PSNativeCommandArgumentPassing = 'Legacy'; & ${pwshQuote(script)}; exit $LASTEXITCODE`,
      ],
      {
        env: envWithPath(bin, {
          SANDFORGE_JOURNAL_DIR: join(dir, 'journal'),
          ORG_ALIAS_1: 'DEV',
          SANDFORGE_VAR_APITOKEN: 'x',
        }),
        encoding: 'utf8',
      },
    );

    expect(ran.stderr).not.toContain('is not found');
    expect(ran.status, ran.stderr).toBe(0);
    expect(readFileSync(said, 'utf8')).toContain('sandforge@1.81.0');
  });

  it('says it needs PowerShell 7 before anything else, where an older one, Windows PowerShell 5.1 among them, runs it', () => {
    const text = pwshLauncher(launcherInput()).text;
    const gate = text.indexOf('if ($PSVersionTable.PSVersion.Major -lt 7) {');
    expect(gate).toBeGreaterThan(text.indexOf('function Say('));
    expect(gate).toBeLessThan(text.indexOf('$node = Get-Command node'));
    expect(text).toContain(
      'Say ("PowerShell 7 (pwsh) runs this script, not PowerShell {0}: nothing ran. Start it with pwsh." -f $PSVersionTable.PSVersion)',
    );
    // Read by PowerShell itself: no argument of a native command holds a double quote.
    expect(text).not.toContain('& node -e');
  });

  it('says it is UTF-8 where a name of the pipeline or of an org is past ASCII, which PowerShell 5.1 would read as other letters', () => {
    const named = (label: string): string =>
      pwshLauncher(launcherInput({ orgs: [{ key: 'org-dev', label }] })).text;
    expect(named('Dev').startsWith('#')).toBe(true);
    expect(named('ESPAÑA — ÓRDENES').startsWith('\uFEFF#')).toBe(true);
    // The mark is the script's alone: bash and GitHub Actions read theirs as UTF-8.
    const launchers = pipelineLaunchers(
      launcherInput({ orgs: [{ key: 'org-dev', label: 'ESPAÑA — ÓRDENES' }] }),
    );
    expect(launchers.cron.text.startsWith('#!/usr/bin/env bash')).toBe(true);
    expect(launchers.githubActions.text).not.toContain('\uFEFF');
  });

  it.skipIf(!pwsh)('runs under PowerShell 7 with that mark, the names kept', () => {
    const dir = realpathSync.native(scratch());
    const label = 'ESPAÑA — ÓRDENES';
    const launcher = pwshLauncher(launcherInput({ orgs: [{ key: 'org-dev', label }] }));
    const script = join(dir, launcher.fileName);
    writeFileSync(script, launcher.text);
    const bin = join(dir, 'bin');
    mkdirSync(bin);
    pwshTools(bin, 0);
    const ran = spawnSync('pwsh', ['-NoProfile', '-File', script], {
      env: envWithPath(bin, { SANDFORGE_JOURNAL_DIR: join(dir, 'journal') }),
      encoding: 'utf8',
    });
    expect(ran.stderr).toContain(`org_alias_1 (the alias of org "${label}")`);
    expect(ran.status).toBe(2);
  });

  // `powershell` starts 5.1, which every Windows has; elsewhere there is none to
  // start. The names past ASCII made 5.1 stop on lines that do not parse.
  it.runIf(process.platform === 'win32')(
    'is refused by Windows PowerShell 5.1 in the words that say what runs it, nothing started, whatever the names it holds',
    () => {
      for (const label of ['Dev', 'ESPAÑA — ÓRDENES']) {
        const dir = realpathSync.native(scratch());
        const launcher = pwshLauncher(
          launcherInput({ pipelineName: label, orgs: [{ key: 'org-dev', label }] }),
        );
        const script = join(dir, launcher.fileName);
        writeFileSync(script, launcher.text);
        const bin = join(dir, 'bin');
        mkdirSync(bin);
        const said = pwshTools(bin, 0);

        const ran = spawnSync(
          'powershell.exe',
          ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script],
          {
            env: envWithPath(bin, {
              SANDFORGE_JOURNAL_DIR: join(dir, 'journal'),
              ORG_ALIAS_1: 'DEV',
              SANDFORGE_VAR_APITOKEN: 'x',
            }),
            encoding: 'utf8',
          },
        );

        expect(ran.stderr, label).toMatch(
          /PowerShell 7 \(pwsh\) runs this script, not PowerShell 5\.1\.[\d.]+: nothing ran\. Start it with pwsh\./,
        );
        expect(ran.status, label).toBe(127);
        expect(existsSync(said), label).toBe(false);
      }
    },
  );
});

describe('the GitHub Actions workflow of a pipeline', () => {
  it('is YAML on the pipeline’s schedule in its own zone, and by hand, one run at a time', () => {
    const launcher = githubActionsWorkflow(launcherInput());
    const workflow = parse(launcher.text) as {
      on: { schedule: Array<{ cron: string; timezone: string }>; workflow_dispatch: null };
      concurrency: { group: string; 'cancel-in-progress': boolean };
      jobs: {
        run: { steps: Array<{ name?: string; run?: string; env?: Record<string, string> }> };
      };
    };

    expect(launcher.fileName).toBe('nightly-reset.yml');
    expect(workflow.on.schedule).toEqual([{ cron: '0 2 * * *', timezone: 'Europe/Paris' }]);
    expect(workflow.on).toHaveProperty('workflow_dispatch');
    expect(workflow.concurrency).toEqual({
      group: `sandforge-pipeline-${PIPELINE}`,
      'cancel-in-progress': false,
    });
    const signIn = workflow.jobs.run.steps.find((s) => s.name === "Sign in to the pipeline's orgs");
    expect(signIn?.env).toEqual({
      SFDX_AUTH_URL_UAT: '${{ secrets.SFDX_AUTH_URL_UAT }}',
      SFDX_AUTH_URL_PIPELINE_ORG_2: '${{ secrets.SFDX_AUTH_URL_PIPELINE_ORG_2 }}',
    });
    const run = workflow.jobs.run.steps.find((s) => s.name === 'Run the pipeline');
    expect(run?.env?.['SANDFORGE_VAR_APITOKEN']).toBe('${{ secrets.SANDFORGE_VAR_APITOKEN }}');
    expect(run?.run).toContain("args+=(--org 'org-dev=pipeline-org-2')");
    expect(run?.run).toContain('npx -y \'sandforge@1.81.0\' "${args[@]}"');
    // Its steps run in bash on an ubuntu runner.
    if (!NO_BASH) {
      expect(spawnSync('/bin/bash', ['-n'], { input: run?.run, encoding: 'utf8' }).status).toBe(0);
    }
  });

  it('runs by hand alone a pipeline with no schedule, and says GitHub starts a schedule every 5 minutes at most', () => {
    const none = parse(githubActionsWorkflow(launcherInput({ schedule: null, orgs: [] })).text) as {
      on: Record<string, unknown>;
      jobs: { run: { steps: Array<{ name?: string }> } };
    };
    expect(Object.keys(none.on)).toEqual(['workflow_dispatch']);
    expect(none.jobs.run.steps.map((s) => s.name)).not.toContain("Sign in to the pipeline's orgs");

    const often = githubActionsWorkflow(
      launcherInput({ schedule: { cron: '*/2 * * * *', timezone: 'UTC' } }),
    );
    expect(often.text).toContain('# GitHub starts a schedule every 5 minutes at most');
  });

  it('tells how to print each org’s auth URL by the command current CLIs reveal it by, never sf org display, which redacts it', () => {
    const text = githubActionsWorkflow(launcherInput()).text;
    expect(text).toContain(
      '#   SFDX_AUTH_URL_UAT: the sfdx auth URL of "UAT" (sf org auth show-sfdx-auth-url --target-org UAT --json, its result.sfdxAuthUrl)',
    );
    expect(text).toContain(
      '#   SFDX_AUTH_URL_PIPELINE_ORG_2: the sfdx auth URL of "org-dev" (sf org auth show-sfdx-auth-url --target-org <its username> --json, its result.sfdxAuthUrl)',
    );
    expect(text).not.toContain('sf org display');
  });

  it('signs in to each org with sf org login sfdx-url, the command sf has, never sfdxurl', () => {
    // Run against a trap org, the workflow it wrote stopped at its sign-in:
    // sf answered the word it named "Command org:login:sfdxurl not found."
    const workflow = parse(githubActionsWorkflow(launcherInput()).text) as {
      jobs: { run: { steps: Array<{ name?: string; run?: string }> } };
    };
    const signIn = workflow.jobs.run.steps.find((s) => s.name === "Sign in to the pipeline's orgs");
    const logins = (signIn?.run ?? '').split('\n').filter((line) => line.includes('sf org login'));
    expect(logins).toHaveLength(2);
    expect(logins[0]).toMatch(
      /^sf org login sfdx-url --sfdx-url-file "\$auth_dir\/org-1\.txt" --alias '?UAT'?$/,
    );
    expect(logins[1]).toMatch(/^sf org login sfdx-url --sfdx-url-file "\$auth_dir\/org-2\.txt" /);
    expect(signIn?.run).not.toContain('sfdxurl');
  });

  it('turns off the cache setup-node starts by itself, which stops the job where there is no lockfile', () => {
    const workflow = parse(githubActionsWorkflow(launcherInput()).text) as {
      jobs: { run: { steps: Array<{ uses?: string; with?: Record<string, unknown> }> } };
    };
    const node = workflow.jobs.run.steps.find((s) => s.uses?.startsWith('actions/setup-node@'));
    expect(node?.with).toEqual({ 'node-version': 22, 'package-manager-cache': false });
  });
});

/** A name a person may give the file in the save box, with what a shell reads in it. */
const CHOSEN = "week's reset $HOME 100%.json";

describe('the launchers of a file saved under another name', () => {
  const chosen = () => launcherInput({ fileName: CHOSEN });

  it.skipIf(NO_BASH)('run that very file, whatever its name holds', () => {
    const dir = scratch();
    const { fileName, text } = bashLauncher(chosen());
    writeFileSync(join(dir, fileName), text);
    const bin = bareBin(dir);
    const said = fakeTools(bin, 0);
    const ran = runBash(join(dir, fileName), dir, bin, {
      ORG_ALIAS_1: 'DEV',
      SANDFORGE_VAR_APITOKEN: 'x',
    });
    expect(ran.status, ran.stderr).toBe(0);
    const args = readFileSync(said, 'utf8').split('\n');
    // The folder of temporary files is a link on macOS, which bash names as it was given.
    const file = args[args.indexOf('--file') + 1]!;
    expect(basename(file)).toBe(CHOSEN);
    expect(realpathSync(dirname(file))).toBe(realpathSync(dir));
  });

  it('name it in their comments as a shell takes it, and escape the % cron ends a line at', () => {
    const { fileName, schedule, text } = bashLauncher(chosen());
    expect(fileName).toBe("week's reset $HOME 100%.sh");
    expect(text).toContain(`pipeline run --file ${bashQuote(CHOSEN)}\n`);
    expect(schedule).toMatchObject({
      text: `0 1 * * * /bin/bash /path/to/'week'\\''s reset $HOME 100\\%.sh'`,
    });
    const pwsh = pwshLauncher(chosen());
    expect(pwsh.fileName).toBe("week's reset $HOME 100%.ps1");
    expect(pwsh.text).toContain("$file = Join-Path $here 'week''s reset $HOME 100%.json'");
    expect(pwsh.text).toContain(`pipeline run --file ${pwshQuote(CHOSEN)}\n`);
    expect(githubActionsWorkflow(chosen()).text).toContain(
      `args=(pipeline run --file ${bashQuote(CHOSEN)}`,
    );
  });

  it('leave a plain name as it is', () => {
    const { schedule, text } = bashLauncher(launcherInput({ fileName: 'nightly_2.json' }));
    expect(text).toContain('pipeline run --file nightly_2.json');
    expect(schedule).toMatchObject({ text: '0 1 * * * /bin/bash /path/to/nightly_2.sh' });
  });
});

describe('the launchers of an export', () => {
  it('are one for each runner, each saying the release and the file it runs', () => {
    const launchers = pipelineLaunchers(launcherInput());
    expect(Object.keys(launchers)).toEqual(['cron', 'taskScheduler', 'githubActions']);
    for (const launcher of Object.values(launchers)) {
      expect(launcher.text).toContain(
        'It runs: npx -y sandforge@1.81.0 pipeline run --file nightly-reset.sandforge-pipeline.json',
      );
    }
  });

  it('offer, commented out, the variable that anonymizes the Sync steps copied as the source holds them', () => {
    const input = launcherInput({
      orgs: [{ key: 'org-uat', alias: 'UAT', label: 'UAT' }],
      variables: [],
      copiedAsHeld: ['Accounts', 'Leads\nrm -rf ~'],
    });
    const { cron, taskScheduler, githubActions } = pipelineLaunchers(input);
    for (const launcher of [cron, taskScheduler, githubActions]) {
      expect(launcher.text).toMatch(/^ *# Sync "Accounts", "Leads rm -rf ~":$/m);
      expect(launcher.text).toMatch(/^ *# personal data copied as the source holds it, but /m);
      expect(launcher.text).not.toMatch(/^\s*rm -rf/m);
    }
    expect(cron.text).toContain('\n# export SANDFORGE_ANONYMIZATION=everything\n');
    expect(taskScheduler.text).toContain("\n# $env:SANDFORGE_ANONYMIZATION = 'everything'\n");
    const env = (text: string): Record<string, string> => {
      const workflow = parse(text) as {
        jobs: { run: { steps: Array<{ name?: string; env?: Record<string, string> }> } };
      };
      return workflow.jobs.run.steps.find((s) => s.name === 'Run the pipeline')?.env ?? {};
    };
    expect(env(githubActions.text)).not.toHaveProperty('SANDFORGE_ANONYMIZATION');
    // Its "# " removed, each line is the variable the run reads.
    expect(env(githubActions.text.replace(/^( *)# (?=SANDFORGE_)/gm, '$1'))).toMatchObject({
      SANDFORGE_ANONYMIZATION: 'everything',
      SANDFORGE_FROZEN_SALT: '${{ secrets.SANDFORGE_FROZEN_SALT }}',
    });

    for (const launcher of Object.values(pipelineLaunchers({ ...input, copiedAsHeld: [] }))) {
      expect(launcher.text).not.toContain('SANDFORGE_ANONYMIZATION');
    }
  });

  it('offer, on GitHub alone, whose runner keeps none, a secret for the salt of the Sync steps that anonymize', () => {
    const input = launcherInput({
      orgs: [{ key: 'org-uat', alias: 'UAT', label: 'UAT' }],
      variables: [],
      copiedAsHeld: [],
      anonymizing: ['Contacts', 'Leads\nrm -rf ~'],
    });
    const { cron, taskScheduler, githubActions } = pipelineLaunchers(input);
    for (const launcher of [cron, taskScheduler]) {
      expect(launcher.text).not.toContain('SANDFORGE_FROZEN_SALT');
    }
    expect(githubActions.text).toContain(
      '# Sync "Contacts", "Leads rm -rf ~": anonymized. A CI runner keeps no salt, so\n',
    );
    const envOf = (text: string): Record<string, string> => {
      const workflow = parse(text) as {
        jobs: { run: { steps: Array<{ name?: string; env?: Record<string, string> }> } };
      };
      return workflow.jobs.run.steps.find((s) => s.name === 'Run the pipeline')?.env ?? {};
    };
    expect(envOf(githubActions.text)).not.toHaveProperty('SANDFORGE_FROZEN_SALT');
    expect(envOf(githubActions.text.replace(/^( *)# (?=SANDFORGE_)/gm, '$1'))).toMatchObject({
      SANDFORGE_FROZEN_SALT: '${{ secrets.SANDFORGE_FROZEN_SALT }}',
    });
    // Offered once where another step is copied as the source holds it.
    const both = pipelineLaunchers({ ...input, copiedAsHeld: ['Accounts'] }).githubActions.text;
    expect(both.match(/# SANDFORGE_FROZEN_SALT: /g)).toHaveLength(1);
  });

  it.skipIf(NO_BASH)(
    'hand the run, from the bash one, the variable once its line is uncommented, and the salt its env file holds',
    () => {
      const dir = scratch();
      const bin = bareBin(dir);
      fakeTools(bin, 0);
      const told = join(dir, 'told.txt');
      writeFileSync(
        join(bin, 'npx'),
        `#!/bin/bash\nprintf '%s|%s' "\${SANDFORGE_ANONYMIZATION:-}" "\${SANDFORGE_FROZEN_SALT:-}" > ${bashQuote(told)}\n`,
      );
      chmodSync(join(bin, 'npx'), 0o755);
      const { text } = bashLauncher(
        launcherInput({
          orgs: [{ key: 'org-uat', alias: 'UAT', label: 'UAT' }],
          variables: [],
          copiedAsHeld: ['Accounts'],
        }),
      );
      const store = join(dir, 'journal', 'pipelines', PIPELINE);
      mkdirSync(store, { recursive: true });
      writeFileSync(join(store, 'env'), "export SANDFORGE_FROZEN_SALT='the-salt'\n");
      const script = join(dir, 'nightly-reset.sh');
      const ran = (body: string): string => {
        writeFileSync(script, body);
        const run = runBash(script, join(dir, 'home'), bin, {
          SANDFORGE_JOURNAL_DIR: join(dir, 'journal'),
        });
        expect(run.status).toBe(0);
        return readFileSync(told, 'utf8');
      };

      expect(ran(text)).toBe('|the-salt');
      expect(ran(text.replace('# export SANDFORGE_ANON', 'export SANDFORGE_ANON'))).toBe(
        'everything|the-salt',
      );
    },
  );

  it('keep a name that breaks a line on one line of a comment', () => {
    const text = bashLauncher(launcherInput({ pipelineName: 'Nightly\nrm -rf ~' })).text;
    expect(text).toContain('# SandForge pipeline "Nightly rm -rf ~", run from its file');
    expect(text.split('\n').filter((line) => line.startsWith('rm '))).toEqual([]);
  });

  it('leave out of their lines a variable, an Approval and an alias whose names break a line, and say which', () => {
    const broken = launcherInput({
      orgs: [{ key: 'org-uat', alias: 'UAT\n  - run: evil', label: 'UAT' }],
      variables: [{ name: 'token\n      - run: evil', env: 'SANDFORGE_VAR_TOKEN', secret: true }],
      approvals: [{ name: 'Go\nrm -rf ~', staging: false }],
      rewinds: [],
    });
    const dir = scratch();
    for (const launcher of Object.values(pipelineLaunchers(broken))) {
      expect(launcher.text).not.toMatch(/^\s*(?:- run: evil|rm -rf ~)/m);
    }
    const bash = bashLauncher(broken).text;
    writeFileSync(join(dir, 'run.sh'), bash);
    if (!NO_BASH) expect(spawnSync('/bin/bash', ['-n', join(dir, 'run.sh')]).status).toBe(0);
    expect(bash).toContain(
      '# Variable "token - run: evil" holds a line break in its name, which no line gives: rename it.',
    );
    expect(bash).toContain(
      '# Approval step "Go rm -rf ~" holds a line break in its name: only a terminal answers it.',
    );
    expect(bash).toContain('org_alias_1="${ORG_ALIAS_1:-}"');
    const workflow = parse(githubActionsWorkflow(broken).text) as {
      jobs: { run: { steps: Array<{ name?: string }> } };
    };
    expect(workflow.jobs.run.steps.map((s) => s.name ?? 'uses')).toEqual([
      'uses',
      'uses',
      'Install the Salesforce CLI',
      "Sign in to the pipeline's orgs",
      'uses',
      'Run the pipeline',
    ]);
  });
});
