/**
 * Doc/code drift guard for `docs/mcp.md`, the guide to the MCP server, and
 * for the pages that send a reader to it.
 *
 * The guide is where a person learns what an agent may do to their orgs: the
 * tools, which of them write, which need `confirm`, and that the extension
 * itself gives the model no tool. Each of those is held here to the server's
 * own source, read as text: a tool added, made to write or to delete without
 * the guide saying so fails here first.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..');

function source(path: string): string {
  return readFileSync(resolve(REPO_ROOT, path), 'utf8').replace(/\r\n/g, '\n');
}

/** A source on one line, whatever Oxfmt wrapped of it. */
const joined = (text: string): string => text.replace(/\s+/g, ' ');

const DOC = source('docs/mcp.md');
const SERVER = source('packages/extension/cli/sandforge-mcp.ts');
const PIPELINE_PLAN = source('packages/extension/cli/mcpPipelinePlan.ts');
/** What a plan and an apply of an environment accept: each flag, and the parameter it stands for. */
const ENV_ACCEPTED = source('packages/extension/cli/mcpEnvAccepts.ts');
/** What the clone tools accept: each flag, and the parameter it stands for. */
const CLONE_ACCEPTED = source('packages/extension/cli/mcpCloneAccepts.ts');
/** What the emptying tools accept: each flag, and the parameter it stands for. */
const EMPTY_ACCEPTED = source('packages/extension/cli/mcpEmptying.ts');
/** What it says and refuses of personal data. */
const REAL_DATA = source('packages/extension/cli/mcpRealData.ts');
/** What starts and stops the scripts the server runs. */
const RUNNER = source('packages/extension/cli/scriptRunner.ts');
/** The orgs the server may write to, as the person who starts it sets them. */
const WRITE_ORGS = source('packages/extension/cli/mcpWriteOrgs.ts');
/** The tool list, its tools whose every call writes marked for the person to approve. */
const APPROVES = source('packages/extension/cli/mcpPersonApproves.ts');
/** What a call answers past what an agent's context takes, and answer_read. */
const DIGEST = source('packages/extension/cli/mcpAnswerDigest.ts');
/** The tools that say where an agent stands: `orgs` and `runs_left`. */
const ORIENTATION = source('packages/extension/cli/mcpOrientation.ts');
/** What it says of a plan of clone_org a run already wrote. */
const PLAN_RUNS = source('packages/extension/cli/mcpClonePlanRuns.ts');
/** What it says of a run another server handed back. */
const RUN_OFF_DISK = source('packages/extension/cli/mcpRunOffDisk.ts');

/** The keys of a set the digest module declares, as it declares them. */
function digestKeys(name: string): string[] {
  const start = DIGEST.indexOf(`const ${name}: ReadonlySet<string> = new Set([`);
  if (start === -1) throw new Error(`mcpAnswerDigest.ts declares ${name} otherwise: re-point`);
  const keys = DIGEST.slice(start, DIGEST.indexOf(']);', start));
  return [...keys.matchAll(/'([A-Za-z]+)'/g)].map((m) => m[1] as string);
}

/** A constant of the write-orgs module, as it declares it. */
function writeOrgsConstant(name: string): string {
  const value = new RegExp(`export const ${name} = '([^']+)';`).exec(WRITE_ORGS)?.[1];
  if (!value) throw new Error(`mcpWriteOrgs.ts declares ${name} otherwise: re-point this test`);
  return value;
}

/** The codes the write-orgs module refuses a call with. */
function writeRefusalCodes(): string[] {
  const codes = /export const WRITE_REFUSAL_CODES = \{([^}]+)\}/.exec(WRITE_ORGS)?.[1];
  if (!codes) throw new Error('mcpWriteOrgs.ts names its codes otherwise: re-point this test');
  return [...codes.matchAll(/'([A-Z_]+)'/g)].map((m) => m[1] as string);
}

/** A section of the guide, from its heading to the next one of its level. */
function section(heading: string): string {
  const start = DOC.indexOf(`\n## ${heading}\n`);
  if (start === -1) throw new Error(`docs/mcp.md has no "## ${heading}": re-point this test`);
  const end = DOC.indexOf('\n## ', start + 1);
  return DOC.slice(start, end === -1 ? undefined : end);
}

/** The tools as the server declares them, in its order, with what each declares of itself. */
function declaredTools(): Array<{
  name: string;
  readOnly: boolean;
  destructive: boolean;
  confirms: boolean;
}> {
  const blocks = SERVER.split(/\n {2}tool\(\{\n/).slice(1);
  if (blocks.length < 10)
    throw new Error('the server declares its tools otherwise: re-point this test');
  return blocks.map((block) => {
    const name = /^\s+name: '([a-z_]+)',/m.exec(block)?.[1];
    const readOnly = /^\s+readOnly: (true|false),/m.exec(block)?.[1];
    if (!name || !readOnly) throw new Error('a tool block reads otherwise: re-point this test');
    return {
      name,
      readOnly: readOnly === 'true',
      destructive: /^\s+destructive: true,/m.test(block),
      confirms: /^\s+writesTo: /m.test(block),
    };
  });
}

/** The names in backticks of a stretch of prose, in order. */
const named = (text: string): string[] =>
  [...text.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)].map((m) => m[1] as string);

describe('docs/mcp.md', () => {
  it('lists every tool the server declares, in its order, and no other', () => {
    const rows = section('The tools')
      .split('\n')
      .filter((line) => /^\| `[a-z_]+`/.test(line))
      .map((line) => /^\| `([a-z_]+)`/.exec(line)?.[1]);

    expect(rows).toEqual(declaredTools().map((tool) => tool.name));
  });

  it('names the tools that say readOnlyHint and those that say destructiveHint, as the server declares them', () => {
    const hints = section('The tools')
      .split('\n')
      .find((line) => line.includes('say `readOnlyHint`'));
    if (!hints) throw new Error('the guide no longer says which tools are read-only: re-point');
    const [readOnly, destructive] = hints.split('say `readOnlyHint`');

    const tools = declaredTools();
    // Every name with an underscore is read, a tool gone or made up with
    // them; a word without one, `orgs`, only where it names a tool.
    const tool = new Set(tools.map((t) => t.name));
    const words = (text: string): string[] =>
      [...text.matchAll(/`([a-z]+(?:_[a-z]+)*)`/g)]
        .map((m) => m[1] as string)
        .filter((word) => word.includes('_') || tool.has(word));
    expect(words(readOnly ?? '')).toEqual(tools.filter((t) => t.readOnly).map((t) => t.name));
    expect(words(destructive ?? '')).toEqual(
      tools.filter((t) => !t.readOnly && t.destructive).map((t) => t.name),
    );
  });

  it('names under the confirm rule every tool that writes with confirm, and no other', () => {
    const rule = section('The confirm rule');
    const first = rule.slice(0, rule.indexOf('takes `confirm`'));

    expect(new Set(named(first))).toEqual(
      new Set(
        declaredTools()
          .filter((t) => t.confirms)
          .map((t) => t.name),
      ),
    );
    expect(rule).toContain(
      'the call is refused before any script runs, so before anything is read',
    );
    // The refusal the rule describes is the server's own.
    expect(SERVER).toContain("'nothing was read or written.'");
  });

  it('gives the line that adds the server to Claude Code as the server says it, and the scripts its tools run exist', () => {
    const line =
      'claude mcp add sandforge -- pnpm exec tsx packages/extension/cli/sandforge-mcp.ts';

    expect(section('Add it to Claude Code')).toContain(line);
    expect(SERVER).toContain(` *   ${line}`);
    expect(SERVER).toContain(`    ${line}\n`);
    const run = [...section('The tools').matchAll(/`sandforge ([a-z]+)\b/g)].map((m) => m[1]);
    // Positive control: the table names the command each tool runs.
    expect(new Set(run)).toEqual(
      new Set([
        'seed',
        'clone',
        'sync',
        'checkpoint',
        'empty',
        'env',
        'dataops',
        'pipeline',
        'audit',
      ]),
    );
    for (const tool of new Set(run)) {
      expect(
        existsSync(resolve(REPO_ROOT, `packages/extension/cli/sandforge-${tool}.ts`)),
        tool,
      ).toBe(true);
    }
  });

  it('names the protocol revisions the server serves', () => {
    const version = /export const PROTOCOL_VERSION = '([\d-]+)';/.exec(SERVER)?.[1];
    const handshake = /export const HANDSHAKE_VERSIONS: readonly string\[\] = \[([^\]]+)\];/.exec(
      SERVER,
    )?.[1];
    if (!version || !handshake)
      throw new Error('the server names its revisions otherwise: re-point');
    const versions = [...handshake.matchAll(/'([\d-]+)'/g)].map((m) => m[1] as string);
    const protocol = section('The protocol');

    expect(protocol).toContain(`MCP [${version}]`);
    expect(protocol).toContain(
      `${versions.slice(0, -1).join(', ')} and ${versions.at(-1) ?? ''} -- open with \`initialize\``,
    );
    expect(protocol).toContain(`is offered ${versions[0] ?? ''}`);
  });

  it('says a cancelled call stops its script on Windows with the message the scripts hear as Ctrl-C', () => {
    expect(section('What holds')).toContain(
      'On Windows, which has no signals, the server sends the script a stop message over an IPC channel instead',
    );
    expect(SERVER).toContain("from './scriptRunner.js'");
    expect(RUNNER).toContain('const channel = windows || run.ask !== undefined;');
    expect(RUNNER).toContain("stdio: channel ? ['ignore', 'pipe', 'pipe', 'ipc']");
    expect(RUNNER).toContain('child.send(STOP_MESSAGE');
  });

  it('says the environment tools offer no reset and no destroy by rewind, which the server runs no line of', () => {
    const not = section('What the environment tools do not offer');
    const envTools = declaredTools().filter((tool) => tool.name.startsWith('env_'));
    // What each environment tool runs, read off its block of the server.
    const lines = SERVER.split(/\n {2}tool\(\{\n/)
      .slice(1)
      .filter((block) => /^\s+name: 'env_/m.test(block))
      .map((block) => /script: 'sandforge-env',\s+args: \[\s+'([a-z]+)'/.exec(block)?.[1]);

    expect(envTools.map((tool) => tool.name)).toEqual([
      'env_plan',
      'env_apply',
      'env_destroy',
      'env_audit',
    ]);
    expect(lines).toEqual(['plan', 'apply', 'destroy', 'audit']);
    expect(not).toContain(
      'No tool resets an environment (`sandforge env reset`) or destroys it by rewinding the org to a checkpoint (`destroy --rewind`) in this version',
    );
    expect(not).toContain('`env_destroy` deletes by removal alone.');
    expect(SERVER).not.toContain("'--rewind'");
    expect(SERVER).not.toContain("'reset'");
  });

  it('names the parameter each environment flag the server passes stands for', () => {
    const rule = section('The confirm rule');

    expect(rule).toContain(
      '`acceptNoState` is `--accept-no-state`, and `replace` and `replaceDrifted` are ' +
        '`--replace` and `--replace-drifted` (`env_plan`, `env_apply`)',
    );
    expect(rule).toContain("`includeChanged` is `env_destroy`'s `--include-changed`");
    expect(ENV_ACCEPTED).toContain("'--accept-no-state': 'acceptNoState'");
    // A plan and an apply, each: a drift line names --replace and
    // --replace-drifted, and the refusal of an org with no state
    // --accept-no-state, whichever of the two tools ran it.
    for (const passed of [
      '...envAcceptLine(args),',
      "...(args.replaceDrifted === true ? ['--replace-drifted'] : []),",
      "...(args.replace ?? []).flatMap((name) => ['--replace', name]),",
    ]) {
      expect(SERVER.split(passed), passed).toHaveLength(3);
    }
    expect(SERVER).toContain(
      "flags: { '--include-changed': 'includeChanged', '--accept-staging': 'acceptStaging' },",
    );
    expect(SERVER).toContain("...(args.failOnDrift === true ? ['--fail-on-drift'] : []),");
    expect(rule).toContain(
      '`acceptUserEmails` is `--accept-user-emails` (`env_plan`, `env_apply`), which ' +
        '`acceptEmails` never stands for, nor it for `acceptEmails`',
    );
    expect(rule).toContain(
      "`env_audit`'s `save` and `failOnFindings` are `--save` and `--fail-on-findings`",
    );
    expect(rule).toContain(
      '`acceptOtherMasking` is `--accept-other-masking` (`env_plan`, `env_apply`)',
    );
    expect(rule).toMatch(
      /`acceptStaging` is `--accept-staging` \([^)]*`env_plan`, `env_apply`, `env_destroy`\)/,
    );
    for (const accepted of [
      "'--accept-user-emails': 'acceptUserEmails'",
      "'--accept-other-masking': 'acceptOtherMasking'",
      "'--accept-staging': 'acceptStaging'",
    ]) {
      expect(ENV_ACCEPTED).toContain(accepted);
    }
    expect(SERVER).toContain("...(args.save === true ? ['--save'] : []),");
    expect(SERVER).toContain("...(args.failOnFindings === true ? ['--fail-on-findings'] : []),");
  });

  it('says no tool sets up the users of a sandbox alone, as the server runs no line of sandforge users', () => {
    const not = section('What the environment tools do not offer');

    expect(not).toContain(
      'No tool sets up the users of a sandbox alone: a `users` resource of the file is applied ' +
        'by `env_apply` and undone by `env_destroy`, as any other resource',
    );
    expect(declaredTools().filter((tool) => tool.name.startsWith('users_'))).toEqual([]);
    expect(SERVER).not.toContain("'sandforge-users'");
  });

  it('says how many tools the server declares, in words', () => {
    const words = [
      'twenty',
      'twenty-one',
      'twenty-two',
      'twenty-three',
      'twenty-four',
      'twenty-five',
      'twenty-six',
      'twenty-seven',
      'twenty-eight',
      'twenty-nine',
    ];
    const count = declaredTools().length;
    // Positive control: the count of 1.82.0, the audit of an environment added.
    expect(count).toBeGreaterThanOrEqual(25);

    expect(DOC).toContain(`\`sandforge mcp\` gives an AI agent ${words[count - 20] ?? '?'} tools`);
  });

  it('names the parameters seed_run seeds a scenario pack with, as it passes them', () => {
    const row = section('The tools')
      .split('\n')
      .find((line) => line.startsWith('| `seed_run`'));

    expect(row).toContain('`scenario`');
    expect(row).toContain('`scenarioSeed`');
    expect(row).toContain('](agentforce-test-data.md)');
    expect(SERVER).toContain(
      "...(args.scenario !== undefined ? ['--scenario', args.scenario] : []),",
    );
  });

  it("says where a project's .mcp.json is read, and that the extension declares the server to no editor", () => {
    const file = section("Add it to a project's .mcp.json");
    const en = JSON.parse(source('packages/webview/src/i18n/locales/en.json')) as {
      sidePanel: { agent: { title: string; addToVsCode: string }; group: { automate: string } };
    };

    expect(file).toContain('Claude Code asks each person before it starts a server');
    expect(file).toContain('The extension declares the server to no editor');
    expect(file).toContain(
      `**${en.sidePanel.agent.title}**, under the launcher's **${en.sidePanel.group.automate}**`,
    );
    // VS Code's own install link, which the panel offers in VS Code, by its label.
    expect(file).toContain(
      `In VS Code, its **${en.sidePanel.agent.addToVsCode}** opens VS Code's own page`,
    );
    // The promise the anchor holds stays whole beside it.
    expect(DOC).toContain('**The extension itself gives the model no tool**');
  });

  it('names the parameter each flag a removal names in its advice stands for, as run_remove passes it', () => {
    const rule = section('The confirm rule');

    expect(rule).toContain(
      "as it is `run_remove`'s, whose `muteAutomation` and `leaveUndeletable` are " +
        '`--mute-automation` and `--leave-undeletable`',
    );
    for (const [flag, parameter] of [
      ['--include-changed', 'includeChanged'],
      ['--accept-automation', 'acceptAutomation'],
      ['--mute-automation', 'muteAutomation'],
      ['--leave-undeletable', 'leaveUndeletable'],
    ]) {
      expect(SERVER).toContain(`'${flag}': '${parameter}',`);
      expect(SERVER).toContain(`...(args.${parameter} === true ? ['${flag}'] : []),`);
    }
    expect(rule).toContain("whose `store` is a Sync removal's `--store`");
    expect(SERVER).toContain("...(args.store !== undefined ? ['--store', args.store] : []),");
  });

  it('names what stands for the acceptances of a rewind, an undo and a replay DataOps masked or erased the org since', () => {
    expect(section('The confirm rule')).toContain(
      '`acceptUnmask` and `acceptErased` are `--accept-unmask` and `--accept-erased` ' +
        '(`checkpoint_rewind`, `checkpoint_undo`, `checkpoint_replay`)',
    );
    for (const [flag, parameter] of [
      ['--accept-unmask', 'acceptUnmask'],
      ['--accept-erased', 'acceptErased'],
    ]) {
      expect(SERVER).toContain(`'${flag}': '${parameter}',`);
      // The three tools, each passing its own on.
      expect(
        SERVER.split(`...(args.${parameter} === true ? ['${flag}'] : []),`),
        parameter,
      ).toHaveLength(4);
    }
    expect(DOC).toContain('given once the person has agreed, never by the agent alone');
  });

  it('names muteAutomation on the seed and the clone, as they pass it, and says a flag no tool takes is the script’s own', () => {
    // seed_run and clone_record relayed "--mute-automation" and took no such
    // parameter.
    const rule = section('The confirm rule');

    // checkpoint_rewind and checkpoint_undo relayed "--mute-automation keeps
    // quiet …" of their refusal for the emails, and took no such parameter.
    expect(rule).toContain(
      '`muteAutomation` is `--mute-automation` for `seed_run`, `clone_record`, `clone_records`, ' +
        '`clone_org_plan`, `checkpoint_rewind`, `checkpoint_undo`, `checkpoint_replay`, ' +
        '`checkpoint_replay_remove`, `empty_preview`, `empty_run` and `empty_undo` too',
    );
    // The three clone tools take one list, which names it too.
    expect(SERVER.split("'--mute-automation': 'muteAutomation',")).toHaveLength(7);
    expect(EMPTY_ACCEPTED).toContain("'--mute-automation': 'muteAutomation',");
    expect(CLONE_ACCEPTED).toContain("'--mute-automation': 'muteAutomation',");
    expect(
      SERVER.match(/flags: (?:CLONE_ACCEPT_FLAGS,|\{ \.\.\.CLONE_ACCEPT_FLAGS)/g),
    ).toHaveLength(3);
    // Given by the line of its tool, or by the one the writes that take
    // every acceptance share.
    expect(
      (SERVER + CLONE_ACCEPTED).split(
        "...(args.muteAutomation === true ? ['--mute-automation'] : []),",
      ),
    ).toHaveLength(7);
    expect(SERVER.match(/\.\.\.accordLine\(args\)/g)).toHaveLength(7);
    expect(rule).toContain("the script's line calls this script's own");
    expect(rule).toContain('No environment mutes, and none of its runs offers it.');
    expect(SERVER).toContain(
      "named: { '--accept-automation': fileAcceptsAutomation('env_destroy') },",
    );
  });

  it('says for each tool what it runs and what it writes, each script its declaration runs named', () => {
    const blocks = SERVER.split(/\n {2}tool\(\{\n/).slice(1);
    const rows = new Map(
      section('The tools')
        .split('\n')
        .filter((line) => /^\| `[a-z_]+`/.test(line))
        .map((line) => {
          const cells = line
            .replace(/^\|/, '')
            .replace(/\|\s*$/, '')
            .split(' | ')
            .map((cell) => cell.trim());
          return [/^`([a-z_]+)`/.exec(cells[0] ?? '')?.[1] ?? '', cells] as const;
        }),
    );

    for (const tool of declaredTools()) {
      const block = blocks.find((each) => each.includes(`name: '${tool.name}',`)) ?? '';
      const [, does, runs, writes] = rows.get(tool.name) ?? [];
      expect(does, tool.name).toBeTruthy();
      expect(runs, tool.name).toBeTruthy();
      expect(writes, tool.name).toBeTruthy();
      const scripts = new Set(
        [...block.matchAll(/script: 'sandforge-([a-z]+)'/g)].map((m) => m[1] as string),
      );
      for (const script of scripts) {
        expect(runs, `${tool.name} runs sandforge ${script}`).toContain(`sandforge ${script}`);
      }
      if (/\blocal: /.test(block)) expect(runs, tool.name).toMatch(/^nothing/);
      if (tool.readOnly) expect(writes, tool.name).toMatch(/^nothing/);
      if (tool.confirms) expect(writes, tool.name).not.toMatch(/^nothing/);
    }
    // Positive control: the tools of 1.81 are rows, each naming its own line.
    expect(rows.get('clone_records')?.[2]).toContain('`sandforge clone --query');
    expect(rows.get('checkpoint_replay')?.[2]).toContain('`sandforge checkpoint replay');
    expect(rows.get('pipeline_plan')?.[2]).toContain('`sandforge pipeline plan --file');
  });

  it('says no tool runs a pipeline, pipeline_plan alone planning one, as the server runs no line but a plan', () => {
    const pipelines = section('Pipelines');

    expect(pipelines).toContain('`pipeline_plan`');
    expect(pipelines).toContain('No tool runs a pipeline');
    expect(declaredTools().filter((tool) => tool.name.startsWith('pipeline_'))).toEqual([
      { name: 'pipeline_plan', readOnly: true, destructive: false, confirms: false },
    ]);
    // The one line of the pipeline script the server runs: its plan.
    expect([...SERVER.matchAll(/script: 'sandforge-pipeline'/g)]).toHaveLength(1);
    expect(SERVER).toContain("script: 'sandforge-pipeline', args: pipelinePlanLine(args)");
    expect(PIPELINE_PLAN).toContain("    'plan',\n    '--file',\n    args.file,");
    for (const text of [SERVER, PIPELINE_PLAN]) {
      expect(text).not.toMatch(/'sandforge-pipeline'[^\n]*'run'/);
    }
    expect(PIPELINE_PLAN).not.toContain("'run'");
  });

  it('says the key of a checkpoint file reaches the server by the name of a variable, never in an argument', () => {
    const replay = section('A checkpoint replayed into another org');

    expect(replay).toContain('`keyEnv`');
    expect(replay).toContain('never the key');
    expect(SERVER).toContain("['--file', args.file, '--key-env', args.keyEnv ?? '']");
    expect(SERVER).toContain('parseArchiveKey(name) === undefined');
    expect(SERVER).not.toMatch(/\n {8}key: z/);
  });

  it('says a removal of a run still writing is refused by its script, and by the server for its own runs', () => {
    expect(section('Long calls')).toContain('(`RUN_WRITING`)');
    expect(SERVER).toContain('The script refuses that itself (RUN_WRITING)');
    expect(SERVER).not.toContain('no lock of the clone holds a journal');
  });

  it('names every code the server refuses a call with, and no other', () => {
    // The server's own refusals, before any script runs: a code the guide did
    // not name was one an agent's reader could not look up.
    const thrown = new Set([
      ...[...SERVER.matchAll(/refused\(\s*'([A-Z_]+)'/g)].map((m) => m[1] as string),
      ...[SERVER, PLAN_RUNS, RUN_OFF_DISK].flatMap((text) =>
        [...text.matchAll(/\bcode: '([A-Z_]+)'/g)].map((m) => m[1] as string),
      ),
      ...writeRefusalCodes(),
      // answer_read's own, declared beside the cut it reads.
      ...[...DIGEST.matchAll(/\bcode: '([A-Z_]+)'/g)].map((m) => m[1] as string),
      // orgs' own, each a constant named as its code.
      ...[...ORIENTATION.matchAll(/refusedAnswer\(\s*([A-Z_]+),/g)].map((m) => m[1] as string),
    ]);
    const answers = section('What a call answers');
    const listed = answers.slice(answers.indexOf('A call refused by the server'));
    const named = new Set(
      [...listed.matchAll(/`([A-Z][A-Z_]+)`/g)]
        .map((m) => m[1] as string)
        .filter((code) => code !== 'VERIFIED'),
    );

    // Positive control: the codes of the confirm rule, of a plan gone and of the orgs it writes to.
    expect(thrown).toContain('CONFIRM');
    expect(thrown).toContain('PLAN_GONE');
    expect(thrown).toContain('ORG_NOT_ALLOWED');
    expect(thrown).toContain('PATH_UNKNOWN');
    expect(thrown).toContain('ORGS_UNREAD');
    expect(ORIENTATION).toContain("export const ORGS_UNREAD = 'ORGS_UNREAD';");
    expect(named).toEqual(thrown);
  });

  it('says past which size an answer is cut, what is never cut, and that answer_read reads the rest, as the digest module holds them', () => {
    const answers = section('What a call answers');
    const cut = answers.slice(answers.indexOf("**An answer too long for an agent's context**"));
    const text = /export const TEXT_BUDGET = ([\d_]+);/.exec(DIGEST)?.[1];
    const json = /export const STRUCTURED_BUDGET = ([\d_]+);/.exec(DIGEST)?.[1];
    if (!text || !json) throw new Error('mcpAnswerDigest.ts says its budget otherwise: re-point');
    const kB = (bytes: string) => Number(bytes.replace(/_/g, '')) / 1000;
    const whole = [...digestKeys('KEPT_WHOLE'), ...digestKeys('KEPT_WHOLE_ON_TOP')];
    const never = cut.slice(cut.indexOf('Never cut'));

    expect(cut).toContain(`past ${kB(text)} kB of text or ${kB(json)} kB of JSON`);
    expect(DIGEST).toContain(
      'export const BUDGET_WORDS = `${TEXT_BUDGET / 1000} kB of text or ${STRUCTURED_BUDGET / 1000} kB of JSON`;',
    );
    // Positive control: the refusals, the question and the server's own are among them.
    expect(whole).toEqual(expect.arrayContaining(['wouldBeRefusedCodes', 'question', 'plan']));
    for (const key of whole.filter((each) => each !== 'cut')) {
      expect(never, key).toContain(`\`${key}\``);
    }
    expect(cut).toContain('`{count, first, truncated: true}`');
    // Positive control: the refusals of a removal's preview are among them.
    expect(whole).toEqual(expect.arrayContaining(['refusals', 'refusalCodes']));
    const alsoMost = /const ALSO_MOST = (\d+);/.exec(DIGEST)?.[1];
    const firstLeast = /const FIRST_LEAST = (\d+);/.exec(DIGEST)?.[1];
    if (!alsoMost || !firstLeast) throw new Error('mcpAnswerDigest.ts bounds its cut otherwise');
    expect(firstLeast).toBe('1');
    expect(cut).toContain(`kept under \`also\`, by where it is (\`at\`), ${alsoMost} at most`);
    expect(cut).toContain('each list keeps its first item');
    expect(DIGEST).toContain(
      'const PAST_WORDS = `Cut as far as it goes, it still passes ${BUDGET_WORDS}: what is never cut holds more.`;',
    );
    expect(cut).toContain('still passes the budget, and says so in its last line');
    expect(cut).toContain('only a refusal by its code and a question');
    const answerRead = section('The tools')
      .split('\n')
      .find((line) => line.startsWith('| `answer_read`'));
    expect(answerRead).toContain('`"lines/N"` the characters of its line N');
    expect(DIGEST).toContain('"lines/N" the characters of its line N');
    expect(cut).toContain('`mcp-runs/<handle>.answer.json`');
    expect(cut).toContain('kept on this machine a day at least');
    // The revision's own words, which keep both forms of an answer.
    expect(cut).toContain('both forms stay, each of them cut');
    expect(DIGEST).toContain('SHOULD also return\n * the serialized JSON in a TextContent block');
    // The model is told, and the person reading --help.
    expect(SERVER).toContain('answer_read gives the rest.');
    expect(SERVER).toContain('its whole is kept there a day at least, for\nanswer_read.');
    expect(section('What leaves this machine')).toContain(
      'the whole of each answer a call gave cut',
    );
  });

  it('says what the server leaves out of an answer, in the words the module puts in place of each value', () => {
    const leaves = section('What leaves this machine');
    const values = source('packages/extension/cli/withoutRecordValues.ts');

    for (const name of ['VALUE_LEFT_OUT', 'MESSAGE_LEFT_OUT', 'EMAIL_LEFT_OUT', 'PHONE_LEFT_OUT']) {
      const word = new RegExp(`export const ${name} = '([^']+)';`).exec(values)?.[1];
      if (!word) throw new Error(`withoutRecordValues.ts declares ${name} otherwise: re-point`);
      expect(leaves, name).toContain(`\`${word}\``);
    }
    expect(leaves).toContain('`valuesLeftOut.count`');
    expect(leaves).toContain('`valuesLeftOut.file`');
    expect(leaves).toContain('no tool reads it back unfiltered, `answer_read` included');
    expect(leaves).toContain('an agent that can open files on this machine can still read it');
    expect(leaves).toContain('not everything personal');
    // Every answer of a call passes it, whatever the tool.
    expect(SERVER).toContain(
      'return valuesLeftOut(await callTool(id, params, era), params, context);',
    );
  });

  it('says what orgs and runs_left answer, as the orientation module holds it', () => {
    const orientation = section('The orgs, and what SandForge left in one');
    const words = /export const SF_ORG_LIST_ARGS: readonly string\[\] = \[([^\]]+)\]/.exec(
      ORIENTATION,
    )?.[1];
    if (!words) throw new Error('mcpOrientation.ts lists the orgs otherwise: re-point');
    const line = `sf ${[...words.matchAll(/'([a-z-]+)'/g)].map((m) => m[1] as string).join(' ')}`;
    const kinds = /export type OrgKind = ([^;]+);/.exec(ORIENTATION)?.[1];
    const writes = /export type OrgWrites = ([^;]+);/.exec(ORIENTATION)?.[1];
    if (!kinds || !writes) throw new Error('mcpOrientation.ts types an org otherwise: re-point');

    // No org is called to list the orgs: the line says so, and the guide too.
    expect(line).toBe('sf org list --json --skip-connection-status');
    expect(orientation).toContain(`\`${line}\``);
    for (const kind of [...kinds.matchAll(/'([A-Za-z]+)'/g)].map((m) => m[1] as string)) {
      expect(orientation, kind).toContain(`\`${kind}\``);
    }
    for (const verdict of [...writes.matchAll(/'([A-Za-z]+)'/g)].map((m) => m[1] as string)) {
      expect(orientation, verdict).toContain(`\`${verdict}\``);
    }
    expect(orientation).toContain('no username, no URL, no Id');
    for (const key of ['notListed', 'barred', 'takeBack', 'preview', 'remove', 'line', 'panel']) {
      expect(orientation, key).toContain(`\`${key}\``);
      expect(ORIENTATION, key).toMatch(new RegExp(`\\b${key}\\??:`));
    }
    expect(orientation).toContain('`sandforge audit --org <org> --left --json`');
    expect(ORIENTATION).toContain("return ['--org', org, '--left', '--json'];");
    // sf drops the scratch orgs of a Dev Hub that does not answer: the answer,
    // the tool's description and the guide say so.
    const scratch = 'listed only if its Dev Hub answered and said it is active';
    expect(orientation).toContain(`A scratch org is ${scratch}`);
    expect(ORIENTATION).toContain(scratch);
    // sf lists an org by the alias given it last.
    expect(orientation).toContain('an older alias of an org it lists still names that org');
    expect(ORIENTATION).toContain('older alias of an org listed above still names that org');
    // What the person changes is said once, not once an org.
    expect(orientation).toContain('`barred`, said once for all of them');
    // Every kind of run the audit lists, those of `sandforge users` among them.
    expect(orientation).toContain('`sandforge users`');
    expect(ORIENTATION).toContain('sandforge users');
    // The model is told where the aliases are, and the person reading --help.
    expect(SERVER).toContain("'by its sf CLI alias: orgs lists them,");
    expect(SERVER).toContain('orgs reads sf org list\n--skip-connection-status');
  });

  it('says how the person holds the server to some orgs or to none, as the server reads its line and environment', () => {
    const orgs = section('The orgs it writes to');
    const flag = writeOrgsConstant('WRITE_ORGS_FLAG');
    const readOnly = writeOrgsConstant('READ_ONLY_FLAG');
    const listVariable = writeOrgsConstant('WRITE_ORGS_VARIABLE');
    const readOnlyVariable = writeOrgsConstant('READ_ONLY_VARIABLE');

    expect(orgs).toContain(
      `\`${flag} DEV,SCRATCH\` on its line, or \`${listVariable}=DEV,SCRATCH\``,
    );
    expect(orgs).toContain(`\`${readOnly}\` on its line, or \`${readOnlyVariable}=1\``);
    for (const code of writeRefusalCodes()) expect(orgs).toContain(`the code \`${code}\``);
    expect(orgs).toContain('is refused before any script runs, `confirm` or not');
    expect(orgs).toContain('Set nowhere, the server writes to any org a call confirms');
    // The strictest setting wins: a variable exported in a shell once lost to the line.
    expect(orgs).toContain(
      'The strictest setting wins, wherever it is set: read-only, on the line or in the ' +
        'environment, over any list; a list on the line and one in the environment, the orgs ' +
        'both name, and no org at all when they name none in common',
    );
    expect(orgs).toContain('stderr says as it starts what it retained and why');
    expect(orgs).not.toContain('The line decides');
    // A server before 1.89.0 ignores the variables: they fail open there, the flags closed.
    expect(orgs).toContain('The flags and the variables are read from SandForge 1.89.0 on.');
    expect(orgs).toContain('ignores the variables and writes to any org a call confirms');
    expect(orgs).toContain('`sandforge mcp: writes to …`');
    // The line it names is the one the server says, "writes to" opening every form of it.
    expect(WRITE_ORGS).toContain('`sandforge mcp: ${decided}`');
    expect(WRITE_ORGS).toContain('`writes to no org (${words})`');
    // A dry run offers no write the server refuses, and its discovery is no one else's.
    expect(orgs).toContain("A dry run's answer that would offer such a write");
    expect(orgs).toContain('`cacheScope: "private"` and `ttlMs: 0`');
    expect(SERVER).toContain("{ ttlMs: 0, cacheScope: 'private' }");
    expect(WRITE_ORGS).toContain(
      'The strictest setting\n  wins, on the line or in the environment',
    );
    expect(SERVER).toContain('${WRITE_ORGS_HELP}');
    // The line it gives adds the server as the guide's first line does, then holds it.
    expect(orgs).toContain(`claude mcp add sandforge -- npx -y sandforge mcp ${flag} DEV,SCRATCH`);
    expect(section('Add it to Claude Code')).toContain(
      '[the orgs it writes to](#the-orgs-it-writes-to)',
    );
    // The server reads both flags, says them in its help, and refuses before confirm.
    expect(APPROVES).toContain('unreadArgument(args, START_FLAGS)');
    expect(APPROVES).toContain(
      'switches: [READ_ONLY_FLAG, UNATTENDED_FLAG],\n  values: [WRITE_ORGS_FLAG],',
    );
    expect(SERVER).toContain('${WRITE_ORGS_FLAG} <aliases>');
    expect(SERVER).toContain('${READ_ONLY_VARIABLE}=1');
    const barred = SERVER.indexOf('writeRefusalOf(writeOrgs, writing, call.writesTo)');
    expect(barred).toBeGreaterThan(-1);
    expect(barred).toBeLessThan(SERVER.indexOf("refused('CONFIRM'"));
  });

  it('shows the .mcp.json entry held to some orgs, the same command as the plain one with the flag after it', () => {
    const file = section("Add it to a project's .mcp.json");
    const flag = writeOrgsConstant('WRITE_ORGS_FLAG');
    type Entry = { type: string; command: string; args: string[] };
    const entries = [...file.matchAll(/```json\n([\s\S]*?)```/g)].map(
      (m) => (JSON.parse(m[1] ?? '') as { mcpServers: Record<string, Entry> }).mcpServers.sandforge,
    );
    const held = entries.find((entry) => entry?.args.includes(flag));
    const plain = entries.find((entry) => entry !== undefined && !entry.args.includes(flag));
    if (!held || !plain) throw new Error('the guide no longer shows both entries: re-point');

    expect(held.type).toBe(plain.type);
    expect(held.command).toBe(plain.command);
    expect(held.args).toEqual([...plain.args, flag, 'DEV,SCRATCH']);
    expect(file).toContain(
      `"env": { "${writeOrgsConstant('WRITE_ORGS_VARIABLE')}": "DEV,SCRATCH" }`,
    );
    expect(file).toContain(`"${writeOrgsConstant('READ_ONLY_VARIABLE')}": "1"`);
  });

  it("gives the npm package's README the line that holds the server to some orgs, and links the guide's section", () => {
    const readme = source('packages/cli/README.md');
    const server = readme.slice(readme.indexOf('## The MCP server'), readme.indexOf('## Commands'));

    expect(server).toContain(
      `claude mcp add sandforge -- npx -y sandforge mcp ${writeOrgsConstant('WRITE_ORGS_FLAG')} DEV,SCRATCH`,
    );
    for (const code of writeRefusalCodes()) expect(server).toContain(`(\`${code}\`)`);
    expect(server).toContain('docs/mcp.md#the-orgs-it-writes-to');
    expect(server).toContain('the strictest setting wins: read-only over any list');
    expect(server).toContain(
      'The flags and the variables are read from 1.89.0 on: an older server refuses the flags',
    );
    expect(DOC).toContain('\n## The orgs it writes to\n');
  });

  it('says how a clone of the whole org goes, that it is always anonymized, and where a person copies personal data as it is', () => {
    const clone = section('A clone of the whole org');

    expect(clone).toContain('`clone_org_plan` runs the dry run of a clone of the whole org');
    expect(clone).toContain('`clone_org` takes that id and `confirm`');
    expect(clone).toContain(
      'A clone of the whole org is anonymized, always, and `anonymize: false` is refused.',
    );
    // Anonymized is not "nothing personal left": the page said every field was.
    expect(clone).toContain('Anonymized does not mean that nothing personal is left');
    expect(clone).toContain('`sandforge clone --depth all … --no-anonymize`');
    expect(clone).toContain('`accept: { realData: true }`');
    // What the server runs: --anonymize on every plan's line, and no tool
    // that hands a script --no-anonymize.
    expect(SERVER).toMatch(/\n {4}'--anonymize',\n/);
    expect(SERVER).not.toContain("? ['--no-anonymize']");
    expect(REAL_DATA).toContain(
      "accept: { realData: ' +\n  `true }, applied there with ${commandOf('env')} apply: env_apply refuses it",
    );
    expect(clone).toContain('`env_plan` and `env_apply` block such a resource');
  });

  it('says a production source cloned by clone_record or clone_records is anonymized, always, as the server runs them', () => {
    const clone = section('A clone of the whole org');
    const rows = section('The tools')
      .split('\n')
      .filter((line) => /^\| `clone_records?` /.test(line));

    expect(clone).toContain(
      'So is a clone of a production source by `clone_record` or `clone_records`',
    );
    expect(clone).toContain('neither hands the clone `--no-anonymize`, which no parameter gives');
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row).toContain('a production source anonymized, always');
    // What the server says and runs: the words in each description, a
    // refusal of anonymize: false, and no line that hands the clone the flag.
    expect(joined(REAL_DATA)).toContain(
      "'A source that is a production org, or will not say whether it is one, is anonymized, always. '",
    );
    expect(SERVER.match(/\n {6}ANONYMIZED_SOURCE_WORDS,\n/g)).toHaveLength(2);
    expect(joined(SERVER)).toContain("refuseFirst: (raw) => realDataRefusalOf('clone_record'");
    expect(joined(SERVER)).toContain("refuseFirst: (raw) => realDataRefusalOf('clone_records'");
    expect(SERVER).not.toContain("'--no-anonymize',\n");
  });

  it('says who asks for everything, what the list of the fields left leaves out, and what a server set to it refuses, as the server does', () => {
    const left = section('What a clone replaces, and what it leaves');

    // The parameter, on the three tools that start a clone, on the replay, and on no other.
    expect(left).toContain(
      'What `clone_record`, `clone_records` and `clone_org_plan` say of a clone that anonymizes',
    );
    expect(SERVER.match(/\n\s+anonymizeEverything: z\./g)).toHaveLength(4);
    expect(left).toContain('`anonymizeEverything: false` is refused');
    // What stays is named, never a value of it, and the person is asked.
    expect(left).toContain(
      'names, under `personalFieldsCopied`, the fields SandForge recognizes and would copy, by object -- their names, never a value --',
    );
    // An empty list is not "nothing personal is copied", here as in the answer.
    expect(left).toContain('an empty one, `{}`, does not say that nothing personal is copied');
    expect(REAL_DATA).toMatch(
      /an empty personalFieldsCopied does not ' \+\s+'say that nothing personal is\./,
    );
    // The mode of the dry run is not kept for the clone that follows it.
    expect(left).toContain('is given `anonymizeEverything: true` again');
    expect(REAL_DATA).toContain('`Give ${EVERYTHING_PARAMETER} again in the clone: ');
    expect(source('packages/extension/cli/sandforge-clone.ts')).toContain('personalFieldsCopied');
    expect(left).toContain('tell the agent to ask the person, before `confirm`');
    expect(REAL_DATA).toContain('Ask the person using you before you confirm');
    // The server's own environment, which no call lowers.
    expect(left).toContain('Started with `SANDFORGE_ANONYMIZATION=everything` in its environment');
    expect(left).toContain(
      'the server has `clone_record`, `clone_records`, `clone_org_plan` and `checkpoint_replay` go in `everything`',
    );
    expect(left).toContain('a plan kept from before is refused (`PLAN_GONE`)');
    expect(REAL_DATA).toContain("code: 'PLAN_GONE',");
    expect(left).toContain(
      'On any value but `everything` or `standard`, the server does not start, exit `2`',
    );
    // The ones that take it from their file are named, not left to be guessed.
    expect(left).toContain(
      "`env_plan` and `env_apply` take no such parameter: the file asks, by `anonymize: { everything: true }`, and the server's variable has every forge and replay resource go in `everything` whatever the file says",
    );
    expect(left).toContain('No other tool takes the parameter or follows the variable.');
    expect(left).toContain('`pipeline_plan` plans each Sync step as the variable has it go');
    for (const script of ['sandforge-env', 'sandforge-pipeline']) {
      expect(source('packages/extension/cli/scriptRunner.ts')).toContain(`  '${script}',\n`);
    }
    // The replay, which redacts the long texts in the mode standard too.
    expect(left).toContain(
      '`checkpoint_replay` takes `anonymizeEverything: true` as the clones do',
    );
    expect(source('packages/extension/cli/anonymizationWords.ts')).toContain(
      'The long texts are redacted.',
    );
  });

  it('says how long a call holds its script before it hands its run back, as the runs module holds it', () => {
    const long = section('Long calls');
    const runs = source('packages/extension/cli/mcpRuns.ts');
    const held = /export const HOLD_SECONDS_DEFAULT = (\d+);/.exec(runs)?.[1];
    const most = /export const HOLD_SECONDS_MOST = (\d+);/.exec(runs)?.[1];
    const waited = /export const WAIT_SECONDS_MOST = (\d+);/.exec(runs)?.[1];
    if (!held || !most || !waited) throw new Error('mcpRuns.ts says its hold otherwise: re-point');

    expect(long).toContain(`once the call has held it ${held} seconds`);
    expect(long).toContain(`\`SANDFORGE_MCP_HOLD_SECONDS\` sets the hold, 0 to ${most} seconds`);
    expect(long).toContain(`\`waitSeconds\`, ${waited} at most`);
    expect(runs).toContain("export const HOLD_SECONDS_VARIABLE = 'SANDFORGE_MCP_HOLD_SECONDS';");
  });

  it('says the extension itself gives the model no tool, and names the test that holds it', () => {
    const anchor = 'anchor: nothing shipped gives the model tools or acts on a tool call';

    expect(DOC).toContain('**The extension itself gives the model no tool**');
    expect(DOC).toContain(anchor);
    expect(source('docs/product-claims.test.mjs')).toContain(`test('${anchor}'`);
    expect(existsSync(resolve(REPO_ROOT, 'scripts/mcp-server-not-shipped.test.mjs'))).toBe(true);
  });
});

/** The line that adds the server to Claude Code, which every other way of adding it matches. */
const ADD_LINE = 'claude mcp add sandforge -- npx -y sandforge mcp';

/**
 * The command each install link of a page has its editor add, as the line
 * that adds it to Claude Code would write it: VS Code's through its
 * vscode.dev redirect, Cursor's through its install page.
 */
function installLinkLines(page: string): { vscode: string[]; cursor: string[] } {
  const links = [...page.matchAll(/\]\((https:\/\/[^)\s]+)\)/g)].map(
    (m) => new URL(m[1] as string),
  );
  const vscode = links
    .filter((link) => link.host === 'vscode.dev' && link.pathname === '/redirect')
    .map((link) => {
      const inner = link.searchParams.get('url') ?? '';
      expect(inner.startsWith('vscode:mcp/install?'), inner).toBe(true);
      const server = JSON.parse(decodeURIComponent(inner.slice('vscode:mcp/install?'.length))) as {
        name: string;
        command: string;
        args: string[];
      };
      return `claude mcp add ${server.name} -- ${[server.command, ...server.args].join(' ')}`;
    });
  const cursor = links
    .filter((link) => link.host === 'cursor.com' && link.pathname === '/install-mcp')
    .map((link) => {
      const server = JSON.parse(
        Buffer.from(link.searchParams.get('config') ?? '', 'base64').toString('utf8'),
      ) as { command: string; args: string[] };
      return `claude mcp add ${link.searchParams.get('name') ?? ''} -- ${[server.command, ...server.args].join(' ')}`;
    });
  return { vscode, cursor };
}

describe('what holds a write beyond confirm', () => {
  const approves = section('The person approves in their client');

  it('gives the rules of the person’s own settings that ask for each write of the tools not marked, and no dry run', () => {
    const listed = /also serve a dry run or a preview -- (.*?) -- are not marked/.exec(
      approves,
    )?.[1];
    const unmarked = [...(listed ?? '').matchAll(/`([a-z_]+)`/g)].map((m) => m[1]);
    const settings = /```json\n([\s\S]*?)```/.exec(approves)?.[1] ?? '{}';
    const { permissions } = JSON.parse(settings) as { permissions?: Record<string, string[]> };

    expect(unmarked).toHaveLength(6);
    // Each write names the org in confirm, which a dry run leaves out; asked
    // for, never allowed: the rules take a permission from the agent.
    expect(permissions).toEqual({
      ask: unmarked.map((tool) => `mcp__sandforge__${tool}(confirm:*)`),
    });
  });

  it('says a list of orgs holds the server alone, not an agent with a terminal or the client’s files', () => {
    for (const page of [section('The orgs it writes to'), source('packages/cli/README.md')]) {
      expect(page).not.toContain("out of the model's reach");
      expect(page).toContain('It holds this server alone');
      expect(page).toContain('a terminal');
    }
  });
});

describe('how a person adds the server', () => {
  it('opens the guide on three requests and the ways to add the server, the reference after them', () => {
    const opening = DOC.slice(0, DOC.indexOf('\n## '));
    expect(opening.match(/^- "[^"]+"$/gm)).toHaveLength(3);
    expect(opening).toContain(`\`\`\`sh\n${ADD_LINE}\n\`\`\``);
    expect(opening).toContain('(#the-orgs-it-writes-to)');
    expect(DOC.indexOf('`sandforge mcp` gives an AI agent')).toBeGreaterThan(
      DOC.indexOf('\n## What it does\n'),
    );
  });

  it('gives links in the guide and on the npm page that carry the command the line adds, no click said to be enough', () => {
    for (const page of ['docs/mcp.md', 'packages/cli/README.md']) {
      // VS Code opens the server for the person to review, who installs it.
      expect(source(page), page).not.toMatch(/\bone click\b/i);
      expect(source(page), page).toContain('**MCP: Open Remote User Configuration**');
      const { vscode, cursor } = installLinkLines(source(page));
      expect(vscode, page).toEqual([ADD_LINE]);
      expect(cursor, page).toEqual([ADD_LINE]);
    }
  });

  it('gives the skill alone for any agent, beside the plugin, in the guide and on the npm page', () => {
    const line = '```sh\nnpx skills add StephaneBerthoz/sandforge\n```';
    const plugin = section('As a Claude Code plugin, or the skill alone');
    expect(plugin).toContain('/plugin marketplace add StephaneBerthoz/sandforge');
    expect(plugin).toContain(line);
    expect(plugin).toContain('not the server');
    expect(source('packages/cli/README.md')).toContain(line);
  });

  it('tells a person coming from Salesforce’s own server what SandForge does not replace', () => {
    const coming = section('Coming from @salesforce/mcp');
    for (const words of ['SOQL', 'deploy metadata', 'Apex tests', 'create orgs', 'dry run first']) {
      expect(coming, words).toContain(words);
    }
    expect(coming).toContain('](https://github.com/forcedotcom/sf-skills)');
  });
});

describe('the pages that send a reader to docs/mcp.md', () => {
  it('the README’s checkpoint paragraph, the checkpoint guide and the FAQ’s answer on what is sent', () => {
    const readme = source('README.md');
    // Since 1.83.0 the README names the server where it says the scripts, in its
    // command-line section; the line that says what the scripts are links it.
    const scripts = readme.slice(readme.indexOf('## Test data as code, for the command line & CI'));
    const checkpoint = scripts.split('\n').find((line) => line.includes('](docs/mcp.md)'));
    const privacy = source('docs/faq.md')
      .split('\n')
      .find((line) => line.startsWith('Only to Anthropic'));

    expect(checkpoint).toContain('](docs/mcp.md)');
    expect(checkpoint).toContain('an AI agent reaches them as the tools of an [MCP server]');
    expect(source('docs/modules/checkpoint.md')).toContain('](../mcp.md)');
    expect(privacy).toContain('](mcp.md)');
  });
});
