import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { nodeRunJournal } from './ForgeRunJournal.js';
import {
  journalRemovalPlan,
  readEarlierRemovals,
  removalsPath,
  runKey,
} from './cloneRunRemovals.js';

/*
 * What the removals of a clone of the command line keep beside its summary or
 * its journal, read without the clone script: by what lists what this machine
 * left in an org.
 */

const ORG = '00D000000000001AAA';
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-clone-removals-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('journalRemovalPlan', () => {
  // The command's own plan of the same journal is held to this one in
  // sandforge-audit.test.ts, beside the clone script.
  it('plans every record a journal says its run created, children first, never one it linked to', async () => {
    const journals = nodeRunJournal(dir);
    const from = new Date('2026-12-02T09:00:00.000Z');
    await journals.begin('run-1', ORG, from);
    const store = journals.open('run-1');
    store.beginPart(from);
    store.setMapping('created', fakeId('001', 901), fakeId('001', 1), 'Account');
    store.setMapping('created', fakeId('003', 901), fakeId('003', 1), 'Contact');
    store.setMapping('existing', fakeId('001', 902), fakeId('001', 2), 'Account');
    store.close();
    const path = journals.pathOf('run-1');
    const read = await journals.readAt(path, 'all');
    if (!read) throw new Error('no journal');

    expect(journalRemovalPlan(read)).toEqual([
      { objectApiName: 'Contact', ids: [fakeId('003', 1)] },
      { objectApiName: 'Account', ids: [fakeId('001', 1)] },
    ]);
  });
});

describe('the removals file', () => {
  it('sits beside the summary or the journal, and is told by the records of its run', () => {
    expect(removalsPath(join(dir, 'clone.json'))).toBe(join(dir, 'clone.removals.json'));
    expect(removalsPath(join(dir, 'run-1.ndjson'))).toBe(join(dir, 'run-1.ndjson.removals.json'));
    const plan = [{ objectApiName: 'Account', ids: [fakeId('001', 1)] }];
    const file = join(dir, 'clone.removals.json');
    writeFileSync(
      file,
      JSON.stringify({
        tool: 'sandforge-clone',
        version: 1,
        run: runKey(plan),
        removalStamps: {},
        removalSpans: [],
        removalLeft: [],
      }),
    );

    expect(readEarlierRemovals(readFileSync(file, 'utf8'), runKey(plan))).toEqual({
      earlier: { removalStamps: {}, removalSpans: [], removalLeft: [] },
    });
    expect(readEarlierRemovals(readFileSync(file, 'utf8'), 'another run')).toEqual({
      otherRun: true,
    });
  });
});
