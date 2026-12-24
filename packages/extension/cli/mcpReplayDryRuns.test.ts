import { describe, expect, it } from 'vitest';
import { keepReplayDryRun, lessThanItsDryRun } from './mcpReplayDryRuns.js';

const FLAG = '--anonymize-everything';
const line = (target: string, ...more: string[]) => [
  'replay',
  '--checkpoint',
  'ck-20261113-091500-k3m9',
  '--target',
  target,
  ...more,
  '--json',
];

describe('the dry run a replay follows', () => {
  it('is the last of the same checkpoint into the same org, on the same server', () => {
    const server = {};
    expect(lessThanItsDryRun(server, line('SB'))).toBe(false);
    keepReplayDryRun(server, line('SB', '--dry-run', FLAG));

    expect(lessThanItsDryRun(server, line('SB'))).toBe(true);
    expect(lessThanItsDryRun(server, line('SB', '--mask'))).toBe(true);
    expect(lessThanItsDryRun(server, line('SB', FLAG))).toBe(false);
    expect(lessThanItsDryRun(server, line('SB2'))).toBe(false);
    expect(
      lessThanItsDryRun(server, ['replay', '--file', 'a.sfcheckpoint', '--target', 'SB']),
    ).toBe(false);
    expect(lessThanItsDryRun({}, line('SB'))).toBe(false);
    expect(lessThanItsDryRun(undefined, line('SB'))).toBe(false);

    // Dry-run again without it: the replay goes as that one said.
    keepReplayDryRun(server, line('SB', '--dry-run'));
    expect(lessThanItsDryRun(server, line('SB'))).toBe(false);
  });
});
