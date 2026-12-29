/**
 * The `sf-doctor-sandforge` hook of the `sandforge` plugin of the Salesforce
 * CLI: `sf doctor` runs SandForge's checks beside its own, `sf doctor --plugin
 * sandforge` those alone, and what they say is what `sandforge doctor` says.
 *
 * It runs the package's own `bin/sandforge.mjs doctor --json` as a child and
 * hands its answer to sf's doctor: each line as a test of sf's, what mends it
 * among the suggestions, the whole answer in the diagnosis sf writes. The
 * `--json` answer because that file, and the issue `--create-issue` opens, are
 * made to be read by others: it names no alias, username, URL or Organization
 * Id. A child because nothing of it may end sf doctor: not a Node older than
 * the package's, which bin/ refuses in its own words, not a fault, not an exit
 * code of 1 for a line to mend.
 */

import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { doctorCommand } from './invocation.js';
import { saidLine } from './saidLine.js';

const PLUGIN = 'sandforge';

/** Past the limits the doctor sets on each run of sf it waits for, one after the other. */
const LIMIT_MINUTES = 3;

/** What sf's doctor takes from a plugin (`SfDoctor` of `@salesforce/plugin-info`). */
export interface SfDoctor {
  addDiagnosticStatus(status: DiagnosticStatus): void;
  addSuggestion(suggestion: string): void;
  addPluginData(pluginName: string, data: unknown): void;
}

/** A test as sf's doctor lists it. */
interface DiagnosticStatus {
  testName: string;
  status: 'pass' | 'fail' | 'warn' | 'unknown';
}

/** A line of the answer of `sandforge doctor --json`, as far as sf is told of it. */
interface ReportLine {
  status: keyof typeof SF_STATUS;
  said: string;
  fix?: string;
}

/** How `sandforge doctor --json` ended. */
export interface DoctorRun {
  stdout: string;
  stderr: string;
  /** Null when it was ended before it answered. */
  code: number | null;
  timedOut?: boolean;
}

/** How the hook runs bin/. */
export interface DoctorHookIo {
  run: (bin: string) => Promise<DoctorRun>;
  bin: string;
}

/** Each status of a line, as sf's doctor names it. */
const SF_STATUS = { ok: 'pass', warn: 'warn', fix: 'fail' } as const;

/** The answer of `sandforge doctor --json`, or undefined for anything else. */
export function reportOf(stdout: string): { checks: ReportLine[] } | undefined {
  let answer: unknown;
  try {
    answer = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  const checks = (answer as { checks?: unknown } | null)?.checks;
  if (!Array.isArray(checks) || checks.length === 0) return undefined;
  const lines = checks.every(
    (line: Partial<ReportLine> | null) =>
      typeof line?.said === 'string' &&
      typeof line.status === 'string' &&
      Object.hasOwn(SF_STATUS, line.status) &&
      (line.fix === undefined || typeof line.fix === 'string'),
  );
  return lines ? (answer as { checks: ReportLine[] }) : undefined;
}

/**
 * Why there is no answer, with nothing of what the child printed but the
 * refusal of a Node too old: a stack names folders, and a folder names a person.
 */
function whyNone(run: DoctorRun): string {
  if (run.timedOut === true) return `they did not end within ${LIMIT_MINUTES} minutes`;
  const refused = /^(sandforge needs Node\.js \S+ or later, and this is \S+)\. /m.exec(run.stderr);
  if (refused?.[1] !== undefined) return refused[1];
  return run.code === null ? 'they were stopped' : `they ended with exit ${run.code}`;
}

/** Why the child did not start, by its code alone: the message of Node holds a path. */
function whyNotStarted(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  return `they could not be started${typeof code === 'string' ? ` (${code})` : ''}`;
}

/**
 * Tell sf's doctor of a test. sf listens for it on the bus its core keeps on
 * the global object, so that a plugin with another copy of the core, or none
 * as here, is heard: it prints the line, stays silent under `--json`, and
 * records it. With no such bus the test is recorded all the same.
 */
async function tell(doctor: SfDoctor, status: DiagnosticStatus): Promise<void> {
  const bus = (
    globalThis as {
      salesforceCoreLifecycle?: { emit?: (event: string, data: unknown) => Promise<void> };
    }
  ).salesforceCoreLifecycle;
  if (typeof bus?.emit === 'function') await bus.emit('Doctor:diagnostic', status);
  else doctor.addDiagnosticStatus(status);
}

/** The hook, with how it runs bin/ given. */
export function doctorHook(io: DoctorHookIo) {
  return async function sandforgeDoctor(
    this: unknown,
    options: { doctor?: SfDoctor },
  ): Promise<void> {
    const { doctor } = options;
    if (doctor === undefined) return;
    try {
      const ran = await io.run(io.bin).then(
        (run) => ({ report: reportOf(run.stdout), why: whyNone(run) }),
        (err: unknown) => ({ report: undefined, why: whyNotStarted(err) }),
      );
      if (ran.report === undefined) {
        doctor.addSuggestion(`SandForge: run "${doctorCommand()}" to see what it says.`);
        await tell(doctor, {
          testName: `[${PLUGIN}] Its checks gave no answer: ${ran.why}.`,
          status: 'unknown',
        });
        return;
      }
      doctor.addPluginData(PLUGIN, ran.report);
      for (const { status, said, fix } of ran.report.checks) {
        if (fix !== undefined) doctor.addSuggestion(`SandForge: ${saidLine(fix)}`);
        await tell(doctor, {
          testName: `[${PLUGIN}] ${saidLine(said)}`,
          status: SF_STATUS[status],
        });
      }
    } catch {
      // An sf whose doctor takes something else: its own tests go on without these.
    }
  };
}

/**
 * The package's `bin/sandforge.mjs`, from the folder of the bundled hook
 * (`lib/`). Not the help hook's own function: a module shared with it would be
 * one more file for every sf command to load.
 */
export function doctorBin(folder: string = __dirname): string {
  return join(folder, '..', 'bin', 'sandforge.mjs');
}

/** Run `bin/sandforge.mjs doctor --json`, whatever code it ends on. */
function runDoctor(bin: string): Promise<DoctorRun> {
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [bin, 'doctor', '--json'],
      { timeout: LIMIT_MINUTES * 60_000, windowsHide: true },
      (error, stdout, stderr) => {
        // A string is a code of the system's: nothing was started.
        if (typeof error?.code === 'string') return reject(error);
        resolve({
          stdout,
          stderr,
          code: error === null ? 0 : (error.code ?? null),
          ...(error?.killed === true ? { timedOut: true } : {}),
        });
      },
    );
  });
}

export default doctorHook({ run: runDoctor, bin: doctorBin() });
