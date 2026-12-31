import { afterEach, describe, expect, it, vi } from 'vitest';

import { parseRemoveArgs } from './syncRemoveArgs.js';

afterEach(() => vi.restoreAllMocks());

const argv = (...args: string[]): string[] => ['node', 'sandforge-sync.ts', ...args];

/** Ends the command where it would leave, and keeps what it says on stderr. */
function stubExit(): { code: () => number | undefined; stderr: () => string } {
  let code: number | undefined;
  let stderr = '';
  vi.spyOn(process, 'exit').mockImplementation(((c?: number) => {
    code = c;
    throw new Error(`exit ${c}`);
  }) as never);
  vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
    stderr += chunk;
    return true;
  }) as never);
  return { code: () => code, stderr: () => stderr };
}

describe('parseRemoveArgs', () => {
  it('reads the summary, the target and the two switches', () => {
    expect(
      parseRemoveArgs(
        argv('--remove', 'run.json', '--target', 'TGT', '--include-changed', '--json'),
      ),
    ).toEqual({
      summaryPath: 'run.json',
      target: 'TGT',
      includeChanged: true,
      acceptAutomation: false,
      muteAutomation: false,
      json: true,
      sweep: false,
      sweepList: false,
      leaveUndeletable: false,
    });
    expect(
      parseRemoveArgs(argv('--remove', 'run.json', '--target', 'TGT', '--store', 'state')),
    ).toEqual({
      summaryPath: 'run.json',
      target: 'TGT',
      includeChanged: false,
      acceptAutomation: false,
      muteAutomation: false,
      json: false,
      store: 'state',
      sweep: false,
      sweepList: false,
      leaveUndeletable: false,
    });
    expect(
      parseRemoveArgs(argv('--remove', 'run.json', '--target', 'TGT', '--leave-undeletable')),
    ).toMatchObject({ leaveUndeletable: true });
    expect(
      parseRemoveArgs(argv('--remove', 'run.json', '--target', 'TGT', '--accept-automation')),
    ).toMatchObject({ acceptAutomation: true });
    expect(
      parseRemoveArgs(argv('--remove', 'run.json', '--target', 'TGT', '--sweep')),
    ).toMatchObject({ sweep: true, sweepList: false });
    expect(
      parseRemoveArgs(argv('--remove', 'run.json', '--target', 'TGT', '--sweep-list')),
    ).toMatchObject({ sweep: false, sweepList: true });
  });

  it('refuses a sweep and its listing asked together', () => {
    const exit = stubExit();
    expect(() =>
      parseRemoveArgs(argv('--remove', 'run.json', '--target', 'TGT', '--sweep', '--sweep-list')),
    ).toThrow('exit 2');
    expect(exit.stderr()).toContain('give one of them');
  });

  it('refuses a flag a removal does not read, and a line without its target', () => {
    const exit = stubExit();
    expect(() =>
      parseRemoveArgs(argv('--remove', 'run.json', '--target', 'TGT', '--object', 'Account')),
    ).toThrow('exit 2');
    expect(exit.stderr()).toContain('not "--object"');
    expect(() => parseRemoveArgs(argv('--remove', 'run.json'))).toThrow('exit 2');
    expect(() =>
      parseRemoveArgs(argv('--remove', 'a.json', '--remove', 'b.json', '--target', 'TGT')),
    ).toThrow('exit 2');
    expect(exit.stderr()).toContain('--remove is given twice');
  });
});
