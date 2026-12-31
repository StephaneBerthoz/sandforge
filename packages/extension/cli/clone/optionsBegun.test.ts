import { describe, expect, it } from 'vitest';
import { cliRunSetup, parseArgs } from '../sandforge-clone';
import { configOtherwise, optionsBegun, optionsDiffer, optionsOtherwise } from './optionsBegun.js';

const setupOf = (...words: string[]): Record<string, unknown> =>
  cliRunSetup(
    parseArgs([
      'node',
      'sandforge-clone.ts',
      ...['--source', 'SRC', '--target', 'TGT', '--record', '001000000000001AAA'],
      ...words,
    ]),
    '00D000000000002AAA',
  );

describe('the options a clone began with, as its journal keeps them', () => {
  it('names the one that is another now, and no other', () => {
    const begun = optionsBegun(setupOf());
    expect(optionsOtherwise(begun, setupOf())).toEqual([]);
    for (const [option, words] of [
      ['--upsert', ['--upsert']],
      ['--max-nodes', ['--max-nodes', '80']],
      ['--exclude-object', ['--exclude-object', 'Task']],
      ['--exclude', ['--exclude', 'Account.Fax']],
      ['--keep-contact-points', ['--keep-contact-points']],
      ['--files, --max-file-size or --files-as-is', ['--files']],
    ] as Array<[string, string[]]>) {
      expect(optionsOtherwise(begun, setupOf(...words)), option).toEqual([option]);
      // One the run was given and the line no longer gives is named too.
      expect(optionsOtherwise(optionsBegun(setupOf(...words)), setupOf()), option).toEqual([
        option,
      ]);
    }
  });

  it('gives each key of a clone’s setup the words it is typed by', () => {
    const none = optionsOtherwise({}, setupOf('--expand-orphans', '--max-orphans', '5'));
    for (const word of none) expect(word).toMatch(/--/);
    expect(none).toContain('--max-orphans');
  });

  it('says that they differ, one or several, as the words that name them ask', () => {
    expect(optionsDiffer(['--upsert'])).toBe('--upsert differs');
    expect(optionsDiffer(['--filter or --where'])).toBe('--filter or --where differs');
    expect(optionsDiffer(['--depth', '--max'])).toBe('--depth, --max differ');
    expect(optionsDiffer(['--fit and its --fit-* flags'])).toMatch(/ differ$/);
    expect(optionsDiffer(['the decisions of --config or --template'])).toMatch(/ differ$/);
  });

  it('holds no value of an option, nor the ids of the orgs', () => {
    const kept = optionsBegun(setupOf('--filter', "Account=Name = 'Jeanne Martin'"));
    expect(JSON.stringify(kept)).not.toMatch(/Jeanne|001000000000001|00D/);
    expect(kept).toHaveProperty('objectSoqlFilters');
    expect(kept).not.toHaveProperty('targetOrgId');
  });

  it('tells nothing of a journal that keeps none', () => {
    expect(optionsOtherwise(undefined, setupOf('--upsert'))).toEqual([]);
  });
});

describe('the options a journal of an earlier version tells by its config', () => {
  it('names those whose value is another, and neither the record nor what is no choice', () => {
    const then = { recordId: '001000000000001AAA', depth: 'full', batchSize: 'auto' } as const;
    const now = { recordId: '001000000000002AAA', depth: 'direct', owners: 'same' } as const;
    expect(configOtherwise(then, now)).toEqual(['--depth', '--owners']);
    expect(configOtherwise(then, then)).toEqual([]);
    expect(configOtherwise(undefined, now)).toEqual([]);
  });

  it('names no choice of the line against a clone from records, whose journal kept none', () => {
    const then = { inputMode: 'record', depth: 'full' } as const;
    const choices = { fieldExclusions: { Contact: ['AccountId'] }, owners: 'me' } as const;
    const now = { ...then, ...choices, fieldExclusions: { Contact: ['AccountId'] } };
    expect(configOtherwise(then, now)).toEqual([]);
    expect(configOtherwise(then, { ...now, depth: 'direct' })).toEqual(['--depth']);
    expect(configOtherwise({ ...then, inputMode: 'soql' }, now)).toEqual(['--exclude', '--owners']);
  });
});
