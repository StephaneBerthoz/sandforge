#!/usr/bin/env tsx
/**
 * sandforge — the scripts of this folder under one command: `sandforge seed …`
 * runs `sandforge-seed` with the words after its name, as its own file would
 * have run with them.
 *
 * It is what the `sandforge` npm package starts (`npx sandforge clone …`,
 * `npx -y sandforge mcp`), and it runs from a checkout as well:
 *   pnpm exec tsx packages/extension/cli/sandforge.ts seed --help
 *
 * The script runs in this process, not in a child of it: its guards, its
 * questions, its stop signals, its exit code and its whole output stay its
 * own, and the MCP server's stdout carries nothing but its messages. A script
 * starts itself only when the file the process was started from is its own
 * (`process.argv[1]`): the line is set to the one its file would have been
 * given before the script is loaded, and nothing of it is loaded before.
 *
 * `-o` and `--target-org`, sf's words for an org, are read as the script's
 * one org flag before it is loaded (`orgFlags.ts`), as `sf sandforge` reads
 * them. `sandforge agents` prints the guide an AI agent reads first, the
 * package's `AGENTS.md`: a word of this dispatcher, which needs no npm
 * package of its own. So is `sandforge doctor`, what the machine lacks to run
 * the scripts (`doctor.ts`), loaded only when it is asked.
 */

import { readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { commandOf, doctorCommand } from './invocation.js';
import { ORG_WORDS, orgLine } from './orgFlags.js';
import { saidLine, saidThrown } from './saidLine.js';
import { holdOutputWhole } from './wholeOutput.js';

/** Every script of this folder, by the name `sandforge` takes, with what it does. */
export const TOOLS = {
  audit: "list the runs of this machine's commands that wrote to an org, and what they left",
  autopilot: 'run an Autopilot copy between two orgs',
  backup: 'take and restore DataOps snapshots',
  checkpoint: "take a checkpoint of an org's data, and rewind the org to it",
  cleanup: 'Bulk delete records you created on a sandbox in a time window',
  clone: 'clone a record, or whole tables, from one org to a sandbox, or delete what a run created',
  compare: 'compare two orgs the way the Compare page does, and deploy what differs',
  dataops: "mask an org's records and put them back, verify a masking, list templates",
  empty: 'empty objects of a sandbox, or the whole of it',
  env: 'apply a sandforge.yaml to an org, and delete what it created',
  frozen: 'build and replay a Frozen Dataset',
  mcp: 'the MCP server: these scripts as tools for an AI agent, on stdio',
  monitor: 'read an org the way the Monitor page does',
  pipeline: 'plan and run an Automation pipeline exported from VS Code',
  seed: 'fill an org from a seed template',
  sync: 'run a Sync between two orgs',
  users: 'set up the users of a sandbox after its refresh, and undo a run',
} as const;

/** A script `sandforge` runs, by the name it takes on the line. */
export type Tool = keyof typeof TOOLS;

const isTool = (word: string): word is Tool => Object.prototype.hasOwnProperty.call(TOOLS, word);

/** The word of the dispatcher that prints the guide for an AI agent. */
const AGENTS = 'agents';

/** The word of the dispatcher that says what this machine lacks to run the scripts. */
const DOCTOR = 'doctor';

/** What a line asks of `sandforge`. */
export type Dispatch =
  | { kind: 'help' }
  | { kind: 'version' }
  | { kind: 'agents' }
  | { kind: 'doctor'; json: boolean; org?: string }
  | { kind: 'doctorHelp' }
  | { kind: 'run'; tool: Tool; args: string[] }
  | { kind: 'refused'; reason: string }
  /** A line of a command it names that the command would refuse: said whole, nothing loaded. */
  | { kind: 'lineRefused'; reason: string };

/**
 * What the words after `sandforge` ask: its help, its version, the guide for
 * an agent, a script with the words after its name, or a refusal, before
 * anything is loaded. `-o` and `--target-org` are read as the script's one
 * org flag (`orgFlags.ts`), as `sf sandforge` reads them.
 *
 * @param args - The line after the program and this file.
 */
export function dispatchOf(args: readonly string[]): Dispatch {
  const [first, ...rest] = args;
  // Alone, it is the first thing typed: its help, which opens on the lines to start with.
  if (first === undefined) return { kind: 'help' };
  if (first === '--help' || first === '-h' || first === 'help') return { kind: 'help' };
  if (first === '--version' || first === '-v') return { kind: 'version' };
  // A word of the dispatcher, not a script: a command of its own would need
  // an npm package of its own name, published by hand.
  if (first === AGENTS) {
    return rest[0] === undefined
      ? { kind: 'agents' }
      : {
          kind: 'lineRefused',
          reason: `sandforge ${AGENTS} takes no word after it: "${rest[0]}" is not read. Nothing was run.`,
        };
  }
  if (first === DOCTOR) return doctorDispatchOf(rest);
  if (isTool(first)) {
    const line = orgLine(first, rest, 'sandforge');
    return 'refused' in line
      ? { kind: 'lineRefused', reason: line.refused }
      : { kind: 'run', tool: first, args: line.argv };
  }
  // `sandforge sandforge-seed …`, from a message that names the script: the
  // line to type instead, as a line runs it where this one runs.
  const named = first.replace(/^sandforge-/, '');
  if (named !== first && isTool(named)) {
    return { kind: 'refused', reason: `"${first}" is named ${named} here: ${commandOf(named)} ….` };
  }
  return {
    kind: 'refused',
    reason: first.startsWith('-')
      ? `"${first}" is not a flag sandforge reads: name a command first.`
      : `"${first}" is not a command of sandforge.`,
  };
}

/** The words after `sandforge doctor`: `--json`, `--org <alias>` and `--help`, each once. */
function doctorDispatchOf(words: readonly string[]): Dispatch {
  let json = false;
  let org: string | undefined;
  // The line as it runs here: npx puts no `sandforge` on the PATH.
  const refused = (why: string): Dispatch => ({
    kind: 'lineRefused',
    reason: `${why} Nothing was run. Run "${doctorCommand()} --help".`,
  });
  for (let at = 0; at < words.length; at++) {
    const word = words[at] ?? '';
    if (word === '--help' || word === '-h') return { kind: 'doctorHelp' };
    if (word === '--json' && !json) {
      json = true;
    } else if (word === '--org' && org === undefined) {
      const alias = words[at + 1];
      if (alias === undefined || alias.startsWith('-') || alias === '') {
        return refused('--org takes the sf alias of an org.');
      }
      org = alias;
      at++;
    } else {
      return refused(`"${word}" is not a word sandforge ${DOCTOR} reads, or is given twice.`);
    }
  }
  return { kind: 'doctor', json, ...(org !== undefined ? { org } : {}) };
}

/**
 * What `sandforge --help` prints, and `sandforge` alone. It opens on four
 * first steps, the intents of the panel's launcher, each a line to copy that
 * writes nothing: its first paragraph stays the title, which sf says of the
 * plugin. A line to run is written as every help writes one, which the npm
 * package rewrites to `npx sandforge <command>`. Six conventions follow, the
 * same in every command, the last pointing an agent at `sandforge agents`.
 */
export function helpText(): string {
  const width = Math.max(...Object.keys(TOOLS).map((name) => name.length));
  const lines = Object.entries(TOOLS).map(
    ([name, summary]) => `  ${name.padEnd(width)}  ${summary}`,
  );
  return `sandforge — SandForge's command lines, without the editor: Seed, Forge's clone, Sync,
Checkpoints, DataOps, Frozen Dataset, the emptying of a sandbox, the users of a sandbox,
sandforge.yaml environments, Automation pipelines, and the MCP server.

Start here. Each line writes nothing and says what its run would do; DEV and SRC stand for
the sf aliases of your orgs (sf alias list names them):
  Fill an empty org from a template:
    pnpm exec tsx packages/extension/cli/sandforge-seed.ts --target DEV --template prebuilt-minimal-demo --dry-run
  Clone a record, with what it needs, into a sandbox:
    pnpm exec tsx packages/extension/cli/sandforge-clone.ts --record RECORD_ID --source SRC --target DEV --dry-run
  Mask the personal fields SandForge recognizes in a sandbox:
    pnpm exec tsx packages/extension/cli/sandforge-dataops.ts anonymize --org DEV --template tpl-auto-personal --dry-run
  Apply the sandforge.yaml of this folder (env init writes a first one):
    pnpm exec tsx packages/extension/cli/sandforge-env.ts plan --org DEV
Without --dry-run, or with env apply in place of env plan, the same line does it; a first env
apply to a Developer Edition or a sandbox asks you to type its alias, or takes --accept-no-state
with --yes, as the plan says.

Conventions, in every command:
  An org is named by its sf alias: --org, --target, --source; ${ORG_WORDS.join(' or ')} after sandforge <command>, where there is one.
  --dry-run, or plan for env and pipeline, writes nothing and says what a run would do and meet; backup --restore has none. The dry runs of seed, clone, sync, autopilot, dataops anonymize, cleanup, empty, users, frozen load and checkpoint rewind, and env plan, end on the line that runs them.
  A dry run ends 1 when its run, typed with the same line, would be refused, its report whole; a pipeline's plan or dry run ends 2 when refused before its first step; env plan ends 0, its --fail-on-* options apart.
  --yes and --accept-<what> answer a question or lift a refusal ahead: the person running it decides.
  --json prints one JSON answer alone on stdout, a failure's too; every other line goes to stderr.
  Exit codes: 0 done, 1 refused or failed, 2 a bad command line, 3 partial (a copy: --fail-on-partial), 4 unstable.
  An AI agent runs sandforge ${AGENTS} first: the rules it keeps, and five recipes.

Usage:
  sandforge <command> [options]
  sandforge <command> --help      what the command does, its options and its exit codes
  sandforge ${AGENTS}                the rules and recipes for an AI agent that runs these commands
  sandforge ${DOCTOR}                what this machine lacks to run them, and the first line to run

Commands:
${lines.join('\n')}

Each org is named by its sf CLI alias: the Salesforce CLI (sf) must be installed and logged in
to it. In Claude Code:
  claude mcp add sandforge -- npx -y sandforge mcp

  --version                       the version of SandForge these scripts belong to
  --help                          this text
`;
}

/**
 * The file a script runs from: its own beside this one, with this file's
 * extension (`.ts` from a checkout, `.mjs` packaged).
 */
export function toolFile(
  tool: Tool,
  folder: string = __dirname,
  file: string = __filename,
): string {
  return join(folder, `sandforge-${tool}${extname(file)}`);
}

/** The version of the package this folder belongs to, as its `package.json` says. */
export function versionOf(folder: string = __dirname): string {
  const read = JSON.parse(readFileSync(join(folder, '..', 'package.json'), 'utf8')) as {
    version?: unknown;
  };
  return typeof read.version === 'string' ? read.version : '0.0.0';
}

/**
 * The guide for an AI agent, `AGENTS.md` of the npm package: beside the
 * package's README from a checkout, at the package's root once built
 * (`scripts/npm-package.mjs` rewrites this path, and copies the file there).
 */
export function agentsFile(folder: string = __dirname): string {
  return join(folder, '..', '..', 'cli', 'AGENTS.md');
}

/**
 * The guide as `sandforge agents` prints it: its lines to run name the
 * version that prints them, as every line the scripts print does, so that an
 * agent that copies one runs the release it read the rules of.
 */
export function agentsGuide(file: string = agentsFile(), version: string = versionOf()): string {
  return readFileSync(file, 'utf8').replaceAll('sandforge@<version>', `sandforge@${version}`);
}

/** Loads a script's file, which starts it when the line names that file. */
export type ScriptLoader = (file: string) => Promise<unknown>;

const importFile: ScriptLoader = (file) => import(pathToFileURL(file).href);

/**
 * Run what the line asks. A script is given the line its own file would
 * have been given — the runtime, its file, the words after its name — and
 * then loaded, which starts it.
 *
 * @param argv - The whole line, runtime and this file first.
 * @param load - How a script's file is loaded; the dynamic import by default.
 */
export async function main(
  argv: readonly string[] = process.argv,
  load: ScriptLoader = importFile,
): Promise<void> {
  const asked = dispatchOf(argv.slice(2));
  switch (asked.kind) {
    case 'help':
      process.stdout.write(helpText());
      return;
    case 'version':
      process.stdout.write(`${versionOf()}\n`);
      return;
    case 'agents':
      process.stdout.write(agentsGuide());
      return;
    case 'doctorHelp':
      process.stdout.write((await import('./doctor.js')).DOCTOR_HELP);
      return;
    case 'doctor': {
      const { runDoctor } = await import('./doctor.js');
      process.exitCode = await runDoctor(asked, { version: versionOf() });
      return;
    }
    case 'lineRefused':
      process.stderr.write(`${saidLine(asked.reason)}\n`);
      process.exitCode = 2;
      return;
    case 'refused':
      process.stderr.write(
        `${asked.reason} Nothing was run. The commands: ${Object.keys(TOOLS).join(', ')}. ` +
          'Run with --help.\n',
      );
      process.exitCode = 2;
      return;
    case 'run': {
      const file = toolFile(asked.tool);
      process.argv = [argv[0] ?? process.execPath, file, ...asked.args];
      await load(file);
      return;
    }
  }
}

// Only when run as a script: importing the module must start nothing.
if (/(?:^|[\\/])sandforge\.[cm]?[jt]s$/.test(process.argv[1] ?? '')) {
  // With --json, a word it does not take is answered on stdout too; the
  // script it runs is heard by the same hook, under its own name.
  holdOutputWhole();
  // A script it loads goes on once loaded, and ends the process itself.
  const { kind } = dispatchOf(process.argv.slice(2));
  main()
    .then(() => (kind === 'run' ? undefined : process.exit(process.exitCode ?? 0)))
    .catch((err: unknown) => {
      process.stderr.write(`${saidThrown(err)}\n`);
      process.exit(1);
    });
}
