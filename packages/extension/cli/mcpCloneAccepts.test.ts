import { REPLAY_MAX_OBJECTS } from '@sandforge/shared';
import { describe, expect, it } from 'vitest';
import {
  acceptedOf,
  acceptSecondCopy,
  acceptUnreadClassification,
  accordLine,
  CLONE_ACCEPT_FLAGS,
  CLONE_NAMED,
  CLONE_REMOVE_WORDS,
} from './mcpCloneAccepts.js';
import { parseArgs } from './sandforge-clone';

describe('what the clone tools accept', () => {
  it('is named by flags the clone takes', () => {
    const args = parseArgs([
      'node',
      'sandforge-clone.ts',
      ...['--source', 'SRC', '--target', 'TGT', '--record', '001000000000001AAA'],
      ...Object.keys(CLONE_ACCEPT_FLAGS),
    ]);

    for (const param of Object.values(CLONE_ACCEPT_FLAGS)) expect(args[param]).toBe(true);
  });

  it('is given or not, and says the removal that leaves no second copy', () => {
    expect(acceptSecondCopy().safeParse(undefined).success).toBe(true);
    expect(acceptSecondCopy().safeParse('yes').success).toBe(false);
    expect(acceptSecondCopy().description).toContain('run_remove with module "forge"');
    expect(CLONE_REMOVE_WORDS).toContain('preview: true');
  });

  it('gives the clone the objects accepted without their classification, by name', () => {
    const objects = ['Contact', 'Dossier__c'];
    const line = accordLine({ acceptEmails: true, acceptUnreadClassification: objects });

    expect(line).toEqual([
      '--accept-emails',
      '--accept-unread-classification',
      'Contact,Dossier__c',
    ]);
    const args = parseArgs([
      'node',
      'sandforge-clone.ts',
      ...['--source', 'SRC', '--target', 'TGT', '--record', '001000000000001AAA'],
      ...line,
    ]);
    expect(args.acceptUnreadClassification).toEqual(objects);
    expect(acceptedOf({ acceptUnreadClassification: objects })).toEqual([
      'acceptUnreadClassification',
    ]);
    expect(accordLine({})).toEqual([]);
  });

  it('takes objects by API name alone, and says what stands for the flag a refusal names', () => {
    const param = acceptUnreadClassification();

    expect(param.safeParse(undefined).success).toBe(true);
    expect(param.safeParse(['Contact', 'ns__Badge__c']).success).toBe(true);
    for (const bad of [true, [], ['Contact,Case'], ['--accept-emails'], ['a b']]) {
      expect(param.safeParse(bad).success, String(bad)).toBe(false);
    }
    // As many as a replay takes objects: a refusal's list goes back whole.
    const named = (count: number) => Array.from({ length: count }, (_, i) => `Area_${i}__c`);
    expect(param.safeParse(named(REPLAY_MAX_OBJECTS)).success).toBe(true);
    expect(param.safeParse(named(REPLAY_MAX_OBJECTS + 1)).success).toBe(false);
    expect(param.description).toContain('View Setup and Configuration');
    expect(CLONE_NAMED['--accept-unread-classification']).toContain('acceptUnreadClassification');
  });
});
