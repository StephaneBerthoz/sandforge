/**
 * What someone changes in the org once a sweep has read what it takes: while
 * its question waits for an answer, between two of its deletes, or while the
 * removal it goes with deletes the run's records.
 */

import { describe, expect, it } from 'vitest';
import type { ForgeSweepObjectResult } from '@sandforge/shared';

import { sweepOrgOf } from '../../bridge/handlers/removalSweep.js';
import { tiedTargetOrg, type TiedTargetOrg } from '../../test/tiedTargetOrg.js';
import { removeRunRecords } from './ForgeRunRemoval.js';
import { sweepParts, type SweepInput, type SweepOptions } from './ForgeRunSweep.js';

const RUN_USER = '005000000000001AAA';
const COLLEAGUE = '005000000000002AAA';
const AUTOMATED = '005000000000003AAA';
const CONTACT = '003000000000001AAA';
/** Made for the run's contact, with no link the org deletes along with it. */
const MADE_CONTACT = '003000000000002AAA';
const TASK = '00T000000000001AAA';
const OTHER_TASK = '00T000000000002AAA';

const FIRST = '2026-09-20T10:00:00.000Z';
const LAST = '2026-09-20T10:05:00.000Z';
const IN_THE_RUN = '2026-09-20T10:04:59.000+0000';
/** A minute after the run: the sweep was asked for by then. */
const MEANWHILE = '2026-09-20T10:06:00.000+0000';

const made = (Id: string, lookups: Record<string, string> = {}) => ({
  Id,
  Name: Id,
  CreatedById: RUN_USER,
  CreatedDate: IN_THE_RUN,
  LastModifiedDate: IN_THE_RUN,
  LastModifiedById: RUN_USER,
  SystemModstamp: IN_THE_RUN,
  ...lookups,
});

/**
 * A contact of the run; the contact its flow made for it, that a task hangs
 * from in cascade; and a second task under the run's own contact, which goes
 * along with it.
 */
function orgOfTheRun(): TiedTargetOrg {
  const org = tiedTargetOrg(RUN_USER);
  org.shape('Contact', {
    references: { ReportsToId: ['Contact'] },
    children: [
      { childSObject: 'Task', field: 'WhoId', cascadeDelete: true },
      { childSObject: 'Contact', field: 'ReportsToId' },
    ],
  });
  org.shape('Task', { references: { WhoId: ['Contact'] } });
  org.shape('User', { fields: ['Id', 'Name', 'UserType'] });
  org.add('User', { Id: COLLEAGUE, Name: 'Colleague', UserType: 'Standard' });
  org.add('User', { Id: AUTOMATED, Name: 'Automated Process', UserType: 'AutomatedProcess' });
  org.add('Contact', made(CONTACT), made(MADE_CONTACT, { ReportsToId: CONTACT }));
  org.add('Task', made(TASK, { WhoId: MADE_CONTACT }), made(OTHER_TASK, { WhoId: CONTACT }));
  return org;
}

const run: SweepInput = {
  writtenBetween: { first: FIRST, last: LAST },
  created: [{ objectApiName: 'Contact', ids: [CONTACT] }],
  remap: new Set([CONTACT.slice(0, 15)]),
  automation: { creates: [] },
  runUserId: RUN_USER,
  ties: {},
};

const sweptIn = (org: TiedTargetOrg, options: Partial<SweepOptions> = {}) =>
  sweepParts(sweepOrgOf(org.conn as never, 'test'), run, {
    includeChanged: false,
    removalSpans: [],
    ...options,
  });

const changes = (org: TiedTargetOrg, id: string, by = COLLEAGUE, at = MEANWHILE): void => {
  Object.assign(org.row(id.startsWith('00T') ? 'Task' : 'Contact', id) ?? {}, {
    Name: 'Edited',
    LastModifiedDate: at,
    LastModifiedById: by,
    SystemModstamp: at,
  });
};

const of = (
  parts: ReturnType<typeof sweepParts>,
  objectApiName: string,
): ForgeSweepObjectResult | undefined =>
  parts.result().objects.find((object) => object.objectApiName === objectApiName);

describe('what someone changes while a sweep waits for its answer', () => {
  it('stays, kept as changed since, and what it hangs from stays with it', async () => {
    const org = orgOfTheRun();
    const parts = sweptIn(org, {
      approve: async () => {
        changes(org, TASK);
        return undefined;
      },
    });

    await parts.first();
    await parts.afterRemoval();

    expect(org.ids('Task')).toContain(TASK);
    expect(org.ids('Contact')).toContain(MADE_CONTACT);
    expect(of(parts, 'Task')).toMatchObject({ keptChanged: 1, refused: 0, reasons: [] });
    expect(of(parts, 'Contact')).toMatchObject({
      deleted: 0,
      keptDependents: 1,
      heldBy: ['Task'],
    });
    expect(parts.result().status).toBe('partial');
  });

  it('goes when what changed since is asked for, nothing read again', async () => {
    const org = orgOfTheRun();
    const parts = sweptIn(org, {
      includeChanged: true,
      approve: async () => {
        changes(org, TASK);
        return undefined;
      },
    });
    await parts.ask();
    const reads = org.queries.length;

    await parts.first();

    expect(org.ids('Task')).not.toContain(TASK);
    expect(org.queries).toHaveLength(reads);
  });

  it('goes when a user the platform works as dated it anew, and nobody changed it', async () => {
    const org = orgOfTheRun();
    const parts = sweptIn(org, {
      approve: async () => {
        changes(org, TASK, AUTOMATED);
        return undefined;
      },
    });

    await parts.first();

    expect(org.ids('Task')).not.toContain(TASK);
  });
});

describe('what someone changes under a record of the run, once the sweep left it to go with it', () => {
  const removed = (
    org: TiedTargetOrg,
    parts: ReturnType<typeof sweepParts>,
    meanwhile: () => void,
    includeChanged = false,
  ) =>
    removeRunRecords(
      sweepOrgOf(org.conn as never, 'test'),
      [{ objectApiName: 'Contact', ids: [CONTACT] }],
      {
        runStartedAt: new Date(FIRST),
        runEndedAt: new Date(LAST),
        runUserId: RUN_USER,
        includeChanged,
        sweep: async (splitting) => {
          const deleted = await parts.first(splitting);
          meanwhile();
          return deleted;
        },
        automationMade: parts.automationMade,
        afterRemoval: (splitting) => parts.afterRemoval(splitting),
      },
    );

  it('stays, and keeps the record of the run it hangs from', async () => {
    const org = orgOfTheRun();
    const parts = sweptIn(org);

    const outcome = await removed(org, parts, () => changes(org, OTHER_TASK));

    expect(org.ids('Task')).toEqual([OTHER_TASK]);
    expect(org.ids('Contact')).toContain(CONTACT);
    expect(outcome.objects[0]).toMatchObject({ deleted: 0, keptDependents: 1 });
    expect(of(parts, 'Task')).toMatchObject({ keptChanged: 1 });
  });

  it.each([
    ['nobody touched it', () => undefined, false],
    [
      'the deletes of the removal dated it anew',
      (org: TiedTargetOrg) => changes(org, OTHER_TASK, RUN_USER),
      false,
    ],
    [
      'a user the platform works as dated it anew',
      (org: TiedTargetOrg) => changes(org, OTHER_TASK, AUTOMATED),
      false,
    ],
    ['what changed since is asked for', (org: TiedTargetOrg) => changes(org, OTHER_TASK), true],
  ])('goes with it when %s', async (_, meanwhile, includeChanged) => {
    const org = orgOfTheRun();
    const parts = sweptIn(org, { includeChanged });

    const outcome = await removed(org, parts, () => meanwhile(org), includeChanged);

    expect(org.ids('Task')).toEqual([]);
    expect(org.ids('Contact')).not.toContain(CONTACT);
    expect(outcome.objects[0]).toMatchObject({ deleted: 1, keptDependents: 0 });
  });
});
