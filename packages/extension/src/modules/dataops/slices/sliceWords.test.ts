import { MAX_SLICES_PER_SET } from '@sandforge/shared';
import { describe, expect, it } from 'vitest';

import type { BackupSet } from './backupSet.js';
import { SLICE_HALVINGS, SliceWords } from './sliceWords.js';

/*
 * What a run in slices is refused, stopped or ended with: the same thing said
 * to the page, to the command line and to a pipeline, each with a way out its
 * reader has.
 */

const commandLine = new SliceWords({
  onCommandLine: true,
  directory: '/data/backups',
  orgNameOf: () => 'UAT',
});
const panel = new SliceWords({ onCommandLine: false, orgNameOf: () => 'UAT' });

/** Contacts masked in a slice of a set, its second left. */
function openSet(over: Partial<BackupSet> = {}): BackupSet {
  return {
    setId: 'set-1',
    kind: 'masking',
    orgId: 'org-1',
    size: 100,
    state: 'open',
    startedAt: '2026-12-01T09:00:00.000Z',
    lastActivityAt: '2026-12-01T10:00:00.000Z',
    requestsSpent: 10,
    objects: [
      {
        objectApiName: 'Contact',
        done: false,
        slices: [
          {
            index: 1,
            rows: 100,
            snapshotId: 'set-1-s0001',
            state: 'masked',
            masked: 100,
            refused: 0,
            deletedSince: 0,
            nothingToMask: 0,
            sizeUsed: 100,
          },
        ],
      },
    ],
    ...over,
  };
}

describe('SliceWords', () => {
  it('names a way to go on its reader has: the line’s flags, the page’s buttons, or both to a pipeline', () => {
    expect(commandLine.ways(undefined).resume).toBe('the same line with --resume');
    expect(commandLine.ways(undefined).restore('set-1')).toContain('--restore set-1');
    expect(panel.ways('page')).toMatchObject({ resume: 'Resume', abandon: 'Abandon' });
    expect(panel.ways(undefined).resume).toBe(
      'Resume on the DataOps panel, or sandforge dataops anonymize --resume',
    );
  });

  it('names how a set still open ends by the lines of its masking, not by the restore’s own', () => {
    expect(commandLine.endsOf('set-1')).toEqual({
      resume: 'the line of that masking, with --resume',
      abandon: 'sandforge dataops anonymize --org <alias> --abandon set-1',
    });
    expect(panel.endsOf('set-1')).toMatchObject({ resume: 'Resume', abandon: 'Abandon' });
  });

  it('refuses more slices than a set holds with what makes them fewer', () => {
    const planned = {
      objects: [
        { objectApiName: 'Contact', size: 100, slices: 3000 },
        { objectApiName: 'Lead', size: 100, slices: 2 },
      ],
      tooMany: ['Contact'],
    } as unknown as Parameters<SliceWords['tooMany']>[0];

    const said = commandLine.tooMany(planned, 100);
    expect(said).toContain(
      `Nothing was masked: Contact (3000 slices) would take more than the ${MAX_SLICES_PER_SET}`,
    );
    expect(said).toContain('Give --max-records up to');
    expect(panel.tooMany(planned, 100)).toContain('sandforge.backup.maxRecordsPerObject');
  });

  it('says a disk too short where the snapshots go, before the run or between two slices', () => {
    const GB = 1024 ** 3;

    expect(commandLine.diskShort(2 * GB, GB, true)).toMatch(
      /^Nothing was masked: .* and \/data\/backups has 1\.0 GB free\. To make room, give --store/,
    );
    expect(panel.diskShort(2 * GB, GB)).toMatch(
      /^The run stopped between two slices: .* and the backups folder has .* in the Backups tab/,
    );
  });

  it('says why a slice was not taken: a read too heavy even halved, or another error', () => {
    const heavy = { failed: new Error('QUERY_TIMEOUT'), code: 'SLICE_READ_TOO_HEAVY' };

    expect(commandLine.notTaken('Contact', heavy)).toContain(
      `even halved ${SLICE_HALVINGS} times (QUERY_TIMEOUT)`,
    );
    expect(
      panel.notTaken('Contact', { failed: new Error('ENOSPC'), code: 'SNAPSHOT_NOT_TAKEN' }),
    ).toBe(
      'The snapshot of the next slice of Contact was not taken (ENOSPC): the run stopped there, ' +
        'and nothing of that slice was masked.',
    );
  });

  it('gives each stop between two slices its code, and what the panel words it with', () => {
    expect(panel.noDisk(2048, 1024)).toEqual({
      code: 'SLICE_DISK_SHORT',
      message: panel.diskShort(2048, 1024),
      params: { needed: 2048, free: 1024 },
    });
    expect(panel.grown('Task', 100)).toMatchObject({
      code: 'SLICES_EXCEEDED',
      params: { object: 'Task', most: MAX_SLICES_PER_SET, size: 100 },
    });
    const taken = { failed: new Error('ENOSPC'), code: 'SNAPSHOT_NOT_TAKEN' };
    expect(panel.stoppedAt('Contact', taken)).toEqual({
      code: 'SNAPSHOT_NOT_TAKEN',
      message: panel.notTaken('Contact', taken),
      params: { object: 'Contact', halved: SLICE_HALVINGS, why: 'ENOSPC' },
    });
  });

  it('offers no resume of a set that holds as many slices as it may, which would stop there again', () => {
    const ended = (words: SliceWords): string =>
      words.ended(openSet(), words.grown('Contact', 100), undefined, true);

    expect(ended(commandLine)).toMatch(
      /give the set up \(--abandon\), then mask again with a higher --max-records\.$/,
    );
    expect(ended(panel)).toMatch(/with sandforge\.backup\.maxRecordsPerObject raised\.$/);
    expect(ended(commandLine)).not.toContain('masks the rest');
  });

  it('has a set the org would not read a slice of given up before a lighter run, refused while it is open', () => {
    const heavy = { failed: new Error('QUERY_TIMEOUT'), code: 'SLICE_READ_TOO_HEAVY' };
    const ended = (words: SliceWords, state: BackupSet['state'], voice?: 'page'): string =>
      words.ended(openSet({ state }), words.stoppedAt('Contact', heavy), voice, true);

    expect(ended(commandLine, 'open')).toMatch(
      /The same line with --resume masks the rest, each slice backed up first\. If it stops there again, give the set up \(--abandon\), then mask again with a lower --max-records, or a --where narrowed to an indexed field, such as a range of CreatedDate\.$/,
    );
    expect(ended(panel, 'open', 'page')).toContain(
      'give the set up (Abandon), then mask again with sandforge.backup.maxRecordsPerObject lowered',
    );
    // Stopped at its first slice, the set is gone: there is none to give up.
    expect(ended(commandLine, 'abandoned')).toMatch(/ To go on, mask again with a lower --max-rec/);
    expect(ended(commandLine, 'abandoned')).not.toContain('--abandon');
  });

  it('refuses a run while a set of its template is open, and a resume whose key is gone, each with its way out', () => {
    expect(commandLine.runOpen(openSet())).toContain(
      'still open on UAT (set set-1, 1 of 1 slice(s) gone through: 100 record(s) masked, last ' +
        'moved 2026-12-01T10:00:00.000Z)',
    );
    expect(commandLine.runOpen(openSet())).toContain('Resume it (the same line with --resume)');
    expect(panel.keyLost(openSet(), 'page')).toContain('Give the set up (Abandon)');
  });

  it('refuses a run while another process masks the set by saying to wait for its end, with no way to take it from it', () => {
    const startedAt = '2026-12-01T09:30:00.000Z';
    const said = new SliceWords({
      onCommandLine: true,
      orgNameOf: () => 'UAT',
      elsewhere: ({ setId }) =>
        setId === 'set-1' ? { runId: 'run-9', startedAt, pid: 41 } : undefined,
    }).runOpen(openSet());

    expect(said).toContain('goes on on UAT (set set-1): run run-9 began at 2026-12-01T09:30');
    expect(said).toContain('in process 41 of this machine. Wait for its end.');
    expect(said).not.toContain('--resume');
  });

  it('ends a run with what stopped it, how far it went, how it goes on and how its values come back', () => {
    const said = commandLine.ended(
      openSet(),
      { message: 'Stopped between slices.' },
      undefined,
      true,
    );

    expect(said).toMatch(/^Stopped between slices\. Set set-1, up to 100 records a slice: /);
    expect(said).toContain('the same command with --restore set-1 puts its values back');
    expect(said).toMatch(
      /The same line with --resume masks the rest, each slice backed up first\.$/,
    );
  });

  it('says of a run with its last check alone left what stopped it says, and no more slices to come', () => {
    const [contacts] = openSet().objects;
    const set = openSet({ objects: [{ ...contacts, counted: 100 }] });
    const message = 'One check is left. The same line with --resume makes it.';

    const said = commandLine.ended(set, { message, lastCheck: 23 }, undefined, true);

    expect(said.startsWith(message)).toBe(true);
    expect(said).not.toMatch(/masks the rest|counts them again|could not be read/);
  });

  it('says a resume deletes the history alone, where that is all a run left', () => {
    const said = commandLine.ended(openSet(), undefined, undefined, false, { historyAlone: true });
    expect(said).toMatch(
      /The same line with --resume deletes what it left of the history and the feed, and masks nothing again\.$/,
    );
  });

  it('says the rows created late that no snapshot holds', () => {
    const [contacts] = openSet().objects;
    const set = openSet({ state: 'done', objects: [{ ...contacts, done: true, tailLeft: 3 }] });

    expect(commandLine.ended(set, undefined, undefined, false)).toContain(
      '3 record(s) were created during the run in a range a slice had masked, or past its last ' +
        'slice: no snapshot holds them, and they were not masked.',
    );
  });
});
