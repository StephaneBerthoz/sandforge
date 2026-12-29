import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { doctorCommand } from './invocation.js';
import sfDoctorHook, {
  doctorBin,
  doctorHook,
  reportOf,
  type DoctorRun,
  type SfDoctor,
} from './sfDoctorHook.js';

/** What `sandforge doctor --json` answers on a machine with a line of each status. */
const ANSWER = {
  ready: false,
  sandforge: '1.96.0',
  checks: [
    { check: 'node', status: 'ok', said: 'Node.js 22.22.0 (<home>/node).' },
    { check: 'sfPath', status: 'warn', said: 'sf is found in 2 folders.', fix: 'Remove one.' },
    {
      check: 'orgs',
      status: 'fix',
      said: 'sf holds no org a command can name.',
      fix: 'sf org login web --alias DEV',
    },
  ],
  orgs: { scratch: 0, sandbox: 0, developerEdition: 0, production: 0, unknown: 0, noAlias: 0 },
  next: { line: 'sf org login web --alias DEV', said: 'Fix the lines marked fix.' },
};

/** A child that ended as `sandforge doctor --json` does: 1 with a line marked fix. */
const ended = (over: Partial<DoctorRun> = {}): DoctorRun => ({
  stdout: `${JSON.stringify(ANSWER)}\n`,
  stderr: 'sandforge doctor: what this machine lacks to run SandForge.\n',
  code: 1,
  ...over,
});

/** sf's doctor, what a plugin hands it recorded. */
function sfDoctor() {
  const doctor = {
    addDiagnosticStatus: vi.fn((_status: { testName: string; status: string }) => undefined),
    addSuggestion: vi.fn((_text: string) => undefined),
    addPluginData: vi.fn((_plugin: string, _data: unknown) => undefined),
  };
  return doctor satisfies SfDoctor;
}

type Bus = { salesforceCoreLifecycle?: unknown };

describe("sf doctor runs SandForge's checks", () => {
  afterEach(() => {
    delete (globalThis as Bus).salesforceCoreLifecycle;
  });

  it('gives sf each line of the report, what mends those that need it, and the whole answer', async () => {
    const doctor = sfDoctor();
    const run = vi.fn(async (_bin: string) => ended());
    await doctorHook({ run, bin: '/pkg/bin/sandforge.mjs' }).call(undefined, { doctor });

    expect(run).toHaveBeenCalledExactlyOnceWith('/pkg/bin/sandforge.mjs');
    expect(doctor.addDiagnosticStatus.mock.calls.map(([line]) => line)).toEqual([
      { testName: '[sandforge] Node.js 22.22.0 (<home>/node).', status: 'pass' },
      { testName: '[sandforge] sf is found in 2 folders.', status: 'warn' },
      { testName: '[sandforge] sf holds no org a command can name.', status: 'fail' },
    ]);
    expect(doctor.addSuggestion.mock.calls).toEqual([
      ['SandForge: Remove one.'],
      ['SandForge: sf org login web --alias DEV'],
    ]);
    expect(doctor.addPluginData.mock.calls).toEqual([['sandforge', ANSWER]]);
  });

  it("says its lines on sf's own bus, which prints them and is silent under --json, once each", async () => {
    const doctor = sfDoctor();
    const emit = vi.fn(async (_event: string, _data: unknown) => undefined);
    (globalThis as Bus).salesforceCoreLifecycle = { emit };
    await doctorHook({ run: async () => ended(), bin: 'b' }).call(undefined, { doctor });

    expect(emit.mock.calls[2]).toEqual([
      'Doctor:diagnostic',
      { testName: '[sandforge] sf holds no org a command can name.', status: 'fail' },
    ]);
    expect(emit).toHaveBeenCalledTimes(3);
    // sf records what it hears there: a second record would list each line twice.
    expect(doctor.addDiagnosticStatus).not.toHaveBeenCalled();
  });

  it('says why it has no answer, with the line that asks again, and fails nothing', async () => {
    const said = async (run: () => Promise<DoctorRun>) => {
      const doctor = sfDoctor();
      await doctorHook({ run, bin: 'b' }).call(undefined, { doctor });
      expect(doctor.addPluginData).not.toHaveBeenCalled();
      expect(doctor.addSuggestion.mock.calls).toEqual([
        [`SandForge: run "${doctorCommand()}" to see what it says.`],
      ]);
      expect(doctor.addDiagnosticStatus).toHaveBeenCalledTimes(1);
      expect(doctor.addDiagnosticStatus.mock.calls[0]?.[0].status).toBe('unknown');
      return doctor.addDiagnosticStatus.mock.calls[0]?.[0].testName;
    };
    // A Node older than the package's floor, refused by bin/ in its own words.
    expect(
      await said(async () =>
        ended({
          stdout: '',
          stderr: 'sandforge needs Node.js 20.19 or later, and this is 18.6.0. Nothing was run.\n',
        }),
      ),
    ).toBe(
      '[sandforge] Its checks gave no answer: sandforge needs Node.js 20.19 or later, and this is 18.6.0.',
    );
    // A stack names the folders of whoever ran it: the diagnosis is made to be pasted.
    expect(
      await said(async () =>
        ended({ stdout: '', stderr: 'Error: boom\n    at /home/jane.doe/x.mjs:1:1\n', code: 7 }),
      ),
    ).toBe('[sandforge] Its checks gave no answer: they ended with exit 7.');
    expect(await said(async () => ended({ stdout: '{"ready":', code: null }))).toBe(
      '[sandforge] Its checks gave no answer: they were stopped.',
    );
    expect(await said(async () => ended({ stdout: '', timedOut: true, code: null }))).toBe(
      '[sandforge] Its checks gave no answer: they did not end within 3 minutes.',
    );
    expect(
      await said(async () => {
        throw Object.assign(new Error('spawn /home/jane.doe/node ENOENT'), { code: 'ENOENT' });
      }),
    ).toBe('[sandforge] Its checks gave no answer: they could not be started (ENOENT).');
  });

  it('never fails sf doctor, whatever sf hands it', async () => {
    const hook = doctorHook({ run: async () => ended(), bin: 'b' });
    await expect(hook.call(undefined, {})).resolves.toBeUndefined();
    const doctor = {
      addDiagnosticStatus: () => {
        throw new Error('changed');
      },
      addSuggestion: () => undefined,
      addPluginData: () => undefined,
    };
    await expect(hook.call(undefined, { doctor })).resolves.toBeUndefined();
  });

  it('reads as a report only what the doctor answers', () => {
    expect(reportOf(JSON.stringify(ANSWER))).toEqual(ANSWER);
    expect(reportOf('null')).toBeUndefined();
    expect(reportOf('{"checks":[]}')).toBeUndefined();
    expect(reportOf('{"checks":[{"status":"ok"}]}')).toBeUndefined();
    expect(reportOf('{"checks":[{"status":"no","said":"x"}]}')).toBeUndefined();
    expect(reportOf('sf printed this')).toBeUndefined();
  });

  it('runs the bin/ of the package the bundled hook is in', () => {
    // Packaged, the hook is lib/sfDoctorHook.mjs and the command bin/sandforge.mjs.
    expect(doctorBin('/pkg/lib')).toBe(join('/pkg/lib', '..', 'bin', 'sandforge.mjs'));
    expect(typeof sfDoctorHook).toBe('function');
  });
});
