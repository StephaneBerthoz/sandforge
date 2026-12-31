import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { sentValuesDigest } from '../dataops/MaskingCheckpointStore.js';
import { MACHINE_KEY_FILE } from '../forge/machinePrintKey.js';
import { forgetCallsDone, namesOf } from './callsDone.js';
import { CallsOut, callsOutIn, type CallGoing, type CallerKind } from './callsOut.js';

const ORG = '00D000000000001EAA';
const IDS = ['003000000000001AAA', '003000000000002AAA', '003000000000003AAA'];

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-calls-done-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** The rows of an org: those in its recycle bin under `IsDeleted`. */
type Rows = Array<Record<string, unknown>>;
const orgOf = (rows: Rows) => ({
  query: vi.fn(async (_soql: string, _options?: { scanAll?: boolean }) => ({
    totalSize: rows.length,
    records: rows,
  })),
});
const inBin = IDS.map((Id) => ({ Id, IsDeleted: true }));
const live = IDS.map((Id) => ({ Id, IsDeleted: false }));

/** A call of a run that was killed while it was out. */
function left(call: Partial<CallGoing> = {}, by: CallerKind = 'removal', runId = 'run-1'): void {
  new CallsOut({ orgId: ORG, runId, by }, { dir }).noted({
    doing: 'delete',
    objectApiName: 'Contact',
    rows: IDS.length,
    ...namesOf(IDS),
    ...call,
  });
}
const still = (): number => callsOutIn(ORG, { dir }).length;
const run = { orgId: ORG, by: 'removal' } as const;

describe('a call an earlier run left without an answer', () => {
  it('is forgotten once each record it was to delete is in the recycle bin, whichever run sent it', async () => {
    left();
    left({}, 'removal', 'run-2');
    const org = orgOf(inBin);

    await forgetCallsDone(org, run, { dir });

    expect(still()).toBe(0);
    expect(org.query).toHaveBeenCalledWith(
      `SELECT Id, IsDeleted FROM Contact WHERE Id IN ('${IDS.join("', '")}')`,
      { scanAll: true },
    );
  });

  it('may still run while the org holds one of its records, or no longer says where one is', async () => {
    left();
    await forgetCallsDone(orgOf([...inBin.slice(0, 2), live[2]]), run, { dir });
    expect(still()).toBe(1);
    // Out of the session's sight, or gone from the recycle bin: nothing tells which.
    await forgetCallsDone(orgOf(inBin.slice(0, 2)), run, { dir });
    expect(still()).toBe(1);
  });

  it('is forgotten once the org holds each value it was to write', async () => {
    const sent = IDS.map((Id, at) => ({ Id, Status: 'Draft', Name: `n${at}` }));
    left({ doing: 'update', ...namesOf(sent) });

    const other = sent.map((row, at) => (at === 2 ? { ...row, Status: 'Activated' } : row));
    await forgetCallsDone(orgOf(other), run, { dir });
    expect(still()).toBe(1);

    const org = orgOf(sent);
    await forgetCallsDone(org, run, { dir });
    expect(still()).toBe(0);
    expect(org.query.mock.calls[0]?.[0]).toContain('SELECT Id, IsDeleted, Name, Status FROM');
  });

  it('is kept while the key its values were printed under is not there to tell', async () => {
    const sent = IDS.map((Id, at) => ({ Id, Email: `person${at}@example.com` }));
    left({ doing: 'update', ...namesOf(sent) });
    const key = join(process.env['SANDFORGE_JOURNAL_DIR'] ?? '', MACHINE_KEY_FILE);
    const kept = readFileSync(key, 'utf8');
    try {
      rmSync(key);
      await forgetCallsDone(orgOf(sent), run, { dir });
      expect(still()).toBe(1);
    } finally {
      writeFileSync(key, kept, { mode: 0o600 });
    }
    await forgetCallsDone(orgOf(sent), run, { dir });
    expect(still()).toBe(0);
  });

  it('is forgotten once each record it was to bring back is back', async () => {
    left({ doing: 'undelete' });
    await forgetCallsDone(orgOf(inBin), run, { dir });
    expect(still()).toBe(1);
    await forgetCallsDone(orgOf(live), run, { dir });
    expect(still()).toBe(0);
  });

  it('is not asked about when it names none of its records or some alone, is a job, or is of another kind of run', async () => {
    left({ sent: undefined });
    left(namesOf(IDS.slice(0, 2)));
    left({}, 'cleanup');
    new CallsOut({ orgId: ORG, runId: 'run-1', by: 'removal' }, { dir })
      .noted({ doing: 'delete', objectApiName: 'Contact', rows: 3, ...namesOf(IDS) })
      ?.opened('750000000000001AAA');
    const org = orgOf(inBin);

    await forgetCallsDone(org, run, { dir });

    expect(org.query).not.toHaveBeenCalled();
    expect(still()).toBe(4);
  });

  it('stops nothing when the org or the notes do not answer', async () => {
    left();
    const org = orgOf([]);
    org.query.mockRejectedValue(new Error('INVALID_FIELD'));
    await forgetCallsDone(org, run, { dir });
    expect(still()).toBe(1);

    const file = join(dir, 'not-a-folder');
    writeFileSync(file, '');
    await expect(forgetCallsDone(org, run, { dir: file })).resolves.toBeUndefined();
  });
});

describe('the records a call is noted with', () => {
  it('are named by id, with a digest of what an update writes and never a value', () => {
    expect(namesOf(IDS)).toEqual({ sent: IDS.map((id) => ({ id, fields: [], digest: '' })) });
    const { sent = [] } = namesOf([{ Id: IDS[0], Name: 'Quorvath' }]);
    expect(sent).toEqual([{ id: IDS[0], fields: ['Name'], digest: expect.any(String) }]);
    expect(JSON.stringify(sent)).not.toContain('Quorvath');
    // Nor what trying names one by one would tell it by: people typed it.
    expect(sent[0]?.digest).not.toBe(sentValuesDigest({ Name: 'Quorvath' }, ['Name']));
  });

  it('are none when one of them has no id a note takes, or they are more than it holds', () => {
    expect(namesOf(['contact-1'])).toEqual({});
    expect(namesOf([{ Id: IDS[0], Name: 'a' }, { Name: 'b' }])).toEqual({});
    expect(namesOf(Array.from({ length: 2_001 }, () => IDS[0]))).toEqual({});
  });
});
