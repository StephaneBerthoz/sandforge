import { describe, expect, it } from 'vitest';
import { ORG_FLAG, ORG_WORDS, orgFlagOf, orgLine } from './orgFlags.js';
import { TOOLS, type Tool } from './sandforge.js';

describe('the one org flag -o and --target-org stand for', () => {
  it('names a way for every command of sandforge', () => {
    expect(Object.keys(ORG_FLAG).sort()).toEqual(Object.keys(TOOLS).sort());
    expect([...ORG_WORDS]).toEqual(['-o', '--target-org']);
  });

  it('reads either as the flag of the command, the line around it as typed', () => {
    expect(orgLine('seed', ['-o', 'DEV', '--dry-run'], 'sandforge')).toEqual({
      argv: ['--target', 'DEV', '--dry-run'],
    });
    expect(orgLine('env', ['plan', '--target-org', 'DEV'], 'sandforge')).toEqual({
      argv: ['plan', '--org', 'DEV'],
    });
    // A value after = is kept, for the script to refuse as it refuses any.
    expect(orgLine('monitor', ['--target-org=DEV'], 'sandforge')).toEqual({ argv: ['--org=DEV'] });
    // After --, every word is the script's own.
    expect(orgLine('monitor', ['--org', 'DEV', '--', '-o'], 'sandforge')).toEqual({
      argv: ['--org', 'DEV', '--', '-o'],
    });
  });

  it('takes the org of the step or of the removal, not of the command alone', () => {
    expect(orgFlagOf('checkpoint', ['replay'])).toEqual({ kind: 'one', flag: '--target' });
    expect(orgFlagOf('frozen', ['select'])).toEqual({ kind: 'one', flag: '--source' });
    expect(orgFlagOf('frozen', ['load'])).toEqual({ kind: 'one', flag: '--target' });
    expect(orgFlagOf('sync', ['--remove', 'run.json'])).toEqual({ kind: 'one', flag: '--target' });
    // A clone's verification reads its source too.
    expect(orgFlagOf('clone', ['--verify', 'run.json', '--remove'])).toEqual({ kind: 'two' });
  });

  it('refuses either on a command of two orgs, naming the command as it was run and the two flags', () => {
    for (const runBy of ['sandforge', 'sf sandforge']) {
      const line = orgLine('sync', ['-o', 'DEV'], runBy);
      expect(line).toEqual({
        refused:
          `-o names one org, and ${runBy} sync reaches two: name them with --source <alias> ` +
          'and --target <alias>. Nothing was run.',
      });
    }
  });

  it('refuses either where the orgs are named otherwise, saying how', () => {
    const line = orgLine('pipeline', ['plan', '--target-org', 'DEV'], 'sandforge');
    expect('refused' in line && line.refused).toMatch(
      /^--target-org names one org, and sandforge pipeline takes none so: .*--org <key>=<alias>\. Nothing was run\.$/,
    );
  });

  it('hands on a line that types neither, whatever the command', () => {
    for (const tool of Object.keys(TOOLS) as Tool[]) {
      expect(orgLine(tool, ['--dry-run'], 'sandforge')).toEqual({ argv: ['--dry-run'] });
    }
  });
});
