import { describe, expect, it } from 'vitest';
import { ANOTHER_PID } from '../../test/otherProcesses.js';
import {
  COMMAND_WAY_OUT,
  FROZEN_EARLIER_LOAD_OPEN,
  FrozenEarlierLoadOpenError,
  earlierLoadOpenBefore,
  earlierLoadOpenRefusal,
  earlierLoadsOpen,
  refuseOnEarlierLoadOpen,
} from './earlierLoadOpen.js';
import type { LoadJobRead } from './loadJobs.js';
import type { StoppedCall } from './SasReferenceIdMappingStore.js';

/** A load killed during its call of 150 contacts, its account named. */
const NAMED: StoppedCall = {
  call: { objectApiName: 'Contact', rows: 150, at: '2026-12-13T10:00:09.000Z' },
  startedAt: '2026-12-13T10:00:00.000Z',
  loadedAt: '2026-12-13T10:00:09.000Z',
  namesRecords: true,
};

/** A load killed during its first call, which named no record. */
const UNNAMED: StoppedCall = {
  call: { objectApiName: 'Account', rows: 1, at: '2026-12-12T09:00:01.000Z' },
  startedAt: '2026-12-12T09:00:00.000Z',
  journal: '/sas/referenceid-mapping.org.load-1.ndjson',
};

const JOB = '750000000000001AAA';

/** A Bulk API job a load named before it closed it. */
const IN_A_JOB: StoppedCall = {
  ...NAMED,
  call: { ...NAMED.call, rows: 900, job: JOB, jobsNamed: true },
};

/** What reading that job back came to. */
const jobRead = (read: LoadJobRead['read'], over: Partial<LoadJobRead> = {}): LoadJobRead => ({
  job: JOB,
  objectApiName: 'Contact',
  rows: 900,
  at: IN_A_JOB.call.at,
  startedAt: IN_A_JOB.startedAt,
  loadedAt: IN_A_JOB.loadedAt!,
  read,
  answered: read.state === 'ended' || read.state === 'never-closed',
  ...over,
});

/** The store holding the job open until it is answered, and the read of it. */
function holdingTheJob(read: LoadJobRead) {
  let answered = false;
  return {
    store: () => ({
      openCalls: async () => ({ stopped: answered ? [] : [IN_A_JOB], elsewhere: [] }),
    }),
    read: async () => {
      answered = read.answered;
      return [read];
    },
  };
}

describe('earlierLoadOpen', () => {
  it('names each load, the object and the rows of its call, when it went, and the way out', () => {
    const refusal = earlierLoadOpenRefusal({ open: [NAMED, UNNAMED] }, 'TGT', () => 'do this');

    expect(refusal).toBe(
      'An earlier load of this sas into TGT stopped during a call: the load of ' +
        '2026-12-13T10:00:09.000Z stopped during a call of 150 Contact row(s), sent at ' +
        '2026-12-13T10:00:09.000Z; a load begun at 2026-12-12T09:00:00.000Z, before it named a ' +
        'record it created, stopped during a call of 1 Account row(s), sent at ' +
        '2026-12-12T09:00:01.000Z. TGT may hold records of it whose ids never came back, in no ' +
        'file: this load would write them a second time. Nothing was written. Do this.',
    );
  });

  it('names the command line’s removal when the caller words no way out', () => {
    expect(earlierLoadOpenRefusal({ open: [NAMED] }, 'TGT')).toContain(
      `Nothing was written. L${COMMAND_WAY_OUT([NAMED]).slice(1)}.`,
    );
  });

  it('names the word, the load taken back first, for a call that may have gone as a Bulk API job', () => {
    const job = { ...NAMED, call: { ...NAMED.call, rows: 5_000 } };

    expect(COMMAND_WAY_OUT([job])).toBe(
      '5000 row(s) may have gone as a Bulk API job, which the org runs on to its end whatever ' +
        'stopped the load, and which nothing names by its id: no sweep can tell what it wrote, ' +
        'nor that it ended; once you have dealt with what it left, delete all the load created — ' +
        '`sandforge frozen remove …` --yes, with --include-changed if a record changed since —, ' +
        'then `sandforge frozen remove …` --accept-unread-call Contact@2026-12-13T10:00:09.000Z ' +
        'settles it at your word, deleting nothing',
    );
  });

  it('names the sweep for a call whose load still dates its window, the word for one whose load does not', () => {
    const wayOut = COMMAND_WAY_OUT([NAMED, UNNAMED]);

    expect(wayOut).toBe(
      'list what that load left with `sandforge frozen remove … --sweep-list`, then delete it ' +
        'with `--sweep`: the call is settled once the sweep finds nothing of it left in the ' +
        "call's window, which reaches a minute past the call while the load's records date it; a " +
        "window the org's clock could not be read for stops a minute past the load's last " +
        'record: delete all the load created (`remove`, with `--include-changed` if it keeps ' +
        'records changed since), then `sandforge frozen remove … --accept-unread-call ' +
        'Contact@2026-12-13T10:00:09.000Z` settles it at your word, deleting nothing; nothing of ' +
        'the load that sent the call of Account@2026-12-12T09:00:01.000Z is left in the org to ' +
        'set the call in its window by, and no sweep settles it: `sandforge frozen remove … ' +
        '--accept-unread-call Account@2026-12-12T09:00:01.000Z` settles it at your word, ' +
        'deleting nothing',
    );
    expect(COMMAND_WAY_OUT([UNNAMED])).not.toContain('--sweep-list');
  });

  it('says a call that broke once it was out, which the load did not stop during', () => {
    const broke = { ...NAMED, call: { ...NAMED.call, broke: true as const } };

    expect(earlierLoadOpenRefusal({ open: [broke] }, 'TGT', () => 'do this')).toBe(
      'An earlier load of this sas into TGT left a call no answer came back for: the load of ' +
        '2026-12-13T10:00:09.000Z sent a call that broke once it was out, of 150 Contact ' +
        'row(s), sent at 2026-12-13T10:00:09.000Z. TGT may hold records of it whose ids never ' +
        'came back, in no file: this load would write them a second time. Nothing was written. ' +
        'Do this.',
    );
  });

  it.each<[string, LoadJobRead['read'], string]>([
    ['runs on', { state: 'running' }, 'is still running in the org: load again once it has ended'],
    [
      'cannot be asked about',
      { state: 'unread', reason: 'NOT_FOUND' },
      `could not be read back (NOT_FOUND): load again later; an org keeps a job seven days, and ` +
        'past them, once you are sure nothing it wrote is left, `sandforge frozen remove …` ' +
        `--accept-unread-job ${JOB} settles it at your word, deleting nothing`,
    ],
  ])('refuses the load while a Bulk API job %s, naming the job', async (_name, read, words) => {
    const { store, read: readJobs } = holdingTheJob(jobRead(read));
    const refused = await earlierLoadOpenBefore(store, 'TGT', { read: readJobs, reload: false });

    expect(refused?.error.message).toContain(`sent Bulk API job ${JOB} of 900 Contact row(s)`);
    expect(refused?.error.message).toContain(`Bulk API job ${JOB} ${words}`);
  });

  it('lets a load go once its job is read back, and stops a reload once at the records it joined', async () => {
    const joined = jobRead({ state: 'ended', created: ['003000000000001AAA'] });
    const plain = holdingTheJob(joined);
    await expect(
      earlierLoadOpenBefore(plain.store, 'TGT', { read: plain.read, reload: false }),
    ).resolves.toBeUndefined();

    const purging = holdingTheJob(joined);
    const jobs = { read: purging.read, reload: true };
    const refused = await earlierLoadOpenBefore(purging.store, 'TGT', jobs);
    expect(refused).toMatchObject({ code: FROZEN_EARLIER_LOAD_OPEN, retryable: false });
    expect(refused?.error.message).toBe(
      `Bulk API job ${JOB} ended in the org: the 1 Contact record(s) it created are now named ` +
        'with the load of 2026-12-13T10:00:09.000Z, which this reload deletes with the rest. ' +
        'Nothing was written: load again to go on.',
    );
    // Asked again, nothing is open any more.
    await expect(earlierLoadOpenBefore(purging.store, 'TGT', jobs)).resolves.toBeUndefined();
  });

  it('refuses a load while another process writes a load of the sas, saying it may be one killed whose id was taken', () => {
    const refusal = earlierLoadOpenRefusal(
      {
        open: [],
        elsewhere: [
          {
            journal: '/sas/referenceid-mapping.org.load-1.ndjson',
            pid: ANOTHER_PID,
            startedAt: '2026-12-13T10:00:00.000Z',
          },
        ],
      },
      'TGT',
    );

    expect(refusal).toBe(
      'A load of this sas into TGT is under way elsewhere, or its process ended and another ' +
        `took its id: process ${ANOTHER_PID}, its journal /sas/referenceid-mapping.org.load-1.ndjson, ` +
        'begun at 2026-12-13T10:00:00.000Z. What it sends cannot be told while that process ' +
        'runs. Nothing was written. Load again once that load has ended. If no window or command ' +
        'line of yours runs it, that process is another program that took its id: restart this ' +
        'machine, end that program, or wait: once its journal has had no new line for 24 hours, ' +
        'the load is read as one that stopped, and named, whatever runs under that id.',
    );
  });

  it('lets a load go when no earlier load holds a call open', async () => {
    expect(earlierLoadOpenRefusal({ open: [] }, 'TGT')).toBeUndefined();
    await expect(
      refuseOnEarlierLoadOpen({ openCalls: async () => ({ stopped: [], elsewhere: [] }) }, 'TGT'),
    ).resolves.toBeUndefined();
  });

  it('reads a read that failed as calls unread, never as none', async () => {
    const read = await earlierLoadsOpen({
      openCalls: async () => {
        throw new Error('EACCES: permission denied');
      },
    });

    expect(read).toEqual({ unread: 'EACCES: permission denied' });
    expect(earlierLoadOpenRefusal(read, 'TGT')).toBe(
      'The calls the earlier loads of this sas into TGT were under way when they stopped could ' +
        'not be read (EACCES: permission denied): one of them may have left records in TGT that ' +
        'no file names, which this load would write a second time. Nothing was written.',
    );
  });

  it('refuses under its code, with the calls open, or none when they could not be read', async () => {
    const open = await refuseOnEarlierLoadOpen(
      { openCalls: async () => ({ stopped: [NAMED], elsewhere: [] }) },
      'TGT',
    ).catch((err: unknown) => err);
    const unread = await refuseOnEarlierLoadOpen(
      {
        openCalls: async () => {
          throw new Error('Unexpected end of JSON input');
        },
      },
      'TGT',
    ).catch((err: unknown) => err);

    expect(open).toBeInstanceOf(FrozenEarlierLoadOpenError);
    expect(open).toMatchObject({ code: FROZEN_EARLIER_LOAD_OPEN, open: [NAMED] });
    expect(unread).toBeInstanceOf(FrozenEarlierLoadOpenError);
    expect(unread).toMatchObject({ code: FROZEN_EARLIER_LOAD_OPEN, open: [] });
    expect((unread as Error).message).toContain('could not be read (Unexpected end of JSON input)');
  });

  describe('before anything of the load is read', () => {
    it('gives the refusal of a call open, and of calls unread, as a refusal of its own checks', async () => {
      const open = await earlierLoadOpenBefore(
        () => ({ openCalls: async () => ({ stopped: [NAMED], elsewhere: [] }) }),
        'TGT',
      );
      const unread = await earlierLoadOpenBefore(
        () => ({
          openCalls: async () => {
            throw new Error('EBUSY: resource busy');
          },
        }),
        'TGT',
      );

      expect(open).toMatchObject({ code: FROZEN_EARLIER_LOAD_OPEN, retryable: false });
      expect(open?.error).toBeInstanceOf(FrozenEarlierLoadOpenError);
      expect(open?.error.open).toEqual([NAMED]);
      expect(unread?.error.message).toContain('could not be read (EBUSY: resource busy)');
    });

    it('lets the load go on to meet a store that cannot be made in its own steps', async () => {
      // A sas inside the repository, or a folder no repository holds: thrown
      // out of the check, the panel was answered nothing.
      await expect(
        earlierLoadOpenBefore(() => {
          throw new Error('Refusing output path inside the repository: /repo/sas');
        }, 'TGT'),
      ).resolves.toBeUndefined();
      await expect(
        earlierLoadOpenBefore(
          () => ({ openCalls: async () => ({ stopped: [], elsewhere: [] }) }),
          'TGT',
        ),
      ).resolves.toBeUndefined();
    });
  });
});
