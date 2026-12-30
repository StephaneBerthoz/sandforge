import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  COLLEAGUE,
  SINCE,
  T0,
  account,
  clock,
  contact,
  liveIds,
  previewed,
  removeTaken,
  resultOf,
  rewound,
  stateOf,
  taken,
  undone,
  type Taken,
} from '../../test/rewindTestOrg.js';
import {
  EMAIL,
  EMAIL_OBJECTS,
  EmailOrg,
  anEmail,
  email,
  kase,
  relation,
  task,
} from '../../test/rewindEmailOrg.js';
import { MEMORY_ORG_USER } from '../../test/memoryRemovalOrg.js';
import { rewindDirOf } from './OrgCheckpointStore.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

beforeEach(() => {
  clock.now = T0;
});

afterEach(() => {
  removeTaken();
});

/** A checkpoint of an org with an email on a case, the email deleted by hand since. */
async function emailDeleted(
  objects: readonly string[] = EMAIL_OBJECTS,
  org = new EmailOrg(),
): Promise<Taken & { org: EmailOrg }> {
  const t = await taken(anEmail, org, [...objects]);
  clock.now = SINCE;
  t.org.trash(EMAIL, email(1), COLLEAGUE);
  expect(liveIds(t.org, 'Task')).toEqual([task(2)]);
  return t as Taken & { org: EmailOrg };
}

/** What the org holds of the objects of an email, and of accounts, live and in the bin. */
const held = (org: Taken['org']) => stateOf(org, ['Account', ...EMAIL_OBJECTS]);

const back = (t: Taken, options?: Parameters<typeof rewound>[2]) =>
  previewed(t).then(async ({ previewId }) => resultOf(await rewound(t, previewId, options)));

/** The lines of a rewind's journal, rewritten by `change`. */
function journalOf(
  t: Taken,
  rewindId: string,
  change: (lines: Array<Record<string, unknown>>) => Array<Record<string, unknown>>,
): void {
  const file = join(rewindDirOf(t.folder, rewindId), 'journal.ndjson');
  const lines = readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  writeFileSync(
    file,
    change(lines)
      .map((line) => `${JSON.stringify(line)}\n`)
      .join(''),
  );
}

describe('an email deleted since the checkpoint, its task gone with it', () => {
  it('comes back with its task, both counted, and none said refused', async () => {
    const t = await emailDeleted();
    const { live: before } = held(t.org);

    const result = await back(t);

    expect(result.status).toBe('success');
    expect(liveIds(t.org, 'Task')).toEqual([task(1), task(2)]);
    expect(held(t.org).live).not.toEqual(before);
    for (const name of ['Task', EMAIL]) {
      expect(result.undeleted.find(({ objectApiName }) => objectApiName === name)).toEqual({
        objectApiName: name,
        planned: 1,
        undeleted: 1,
        alreadyBack: 0,
        goneForGood: 0,
        refused: 0,
        reasons: [],
      });
    }
    expect(result.cameBackAlong).toEqual([
      { objectApiName: 'EmailMessageRelation', count: 3 },
      { objectApiName: 'Task', count: 1 },
    ]);
    expect(result.residual).toEqual([]);
  });

  it('is counted the same where a deleted email no longer tells its task', async () => {
    const org = new EmailOrg();
    org.hidesTheTaskOfADeletedEmail = true;
    const t = await emailDeleted(EMAIL_OBJECTS, org);

    const result = await back(t);

    expect(result.status).toBe('success');
    expect(
      result.undeleted.map((each) => [each.objectApiName, each.undeleted, each.refused]),
    ).toEqual(
      expect.arrayContaining([
        [EMAIL, 1, 0],
        ['Task', 1, 0],
      ]),
    );
    expect(result.cameBackAlong).toEqual([
      { objectApiName: 'EmailMessageRelation', count: 3 },
      { objectApiName: 'Task', count: 1 },
    ]);
  });

  it('leaves its task in the recycle bin, said so, when the checkpoint holds no email', async () => {
    const t = await emailDeleted(['Contact', 'Case', 'Opportunity', 'Task']);

    const result = await back(t, { request: { acceptRecreate: true } });

    expect(t.org.creates).toEqual([]);
    expect(result.undeleted).toEqual([]);
    expect(result.residual).toEqual([
      {
        objectApiName: 'Task',
        reason: 'kept',
        count: 1,
        ids: [task(1)],
        message: expect.stringContaining('it comes back with that record only'),
      },
    ]);
    expect(liveIds(t.org, 'Task')).toEqual([task(2)]);
  });

  it('is not made again beside the one that came back, once making records again was accepted', async () => {
    const t = await emailDeleted();

    const result = await back(t, { request: { acceptRecreate: true } });

    expect(t.org.creates).toEqual([]);
    expect(result.status).toBe('success');
    expect(liveIds(t.org, 'Task')).toEqual([task(1), task(2)]);
  });

  it.each([
    ['with the tasks in the checkpoint', EMAIL_OBJECTS, false],
    ['without them', EMAIL_OBJECTS.filter((name) => name !== 'Task'), false],
    ['where a deleted email no longer tells its task', EMAIL_OBJECTS, true],
    [
      'where it no longer tells it, and the checkpoint holds no task',
      EMAIL_OBJECTS.filter((name) => name !== 'Task'),
      true,
    ],
  ])(
    'goes back to the recycle bin with its task as the rewind is undone, %s',
    async (_, objects, hidden) => {
      const org = new EmailOrg();
      org.hidesTheTaskOfADeletedEmail = hidden;
      const t = await emailDeleted(objects, org);
      const before = held(t.org);
      const { rewindId } = await back(t);
      expect(liveIds(t.org, 'Task')).toEqual([task(1), task(2)]);

      const undo = await undone(t, rewindId);

      expect(undo.status).toBe('success');
      expect(liveIds(t.org, EMAIL)).toEqual([]);
      expect(liveIds(t.org, 'Task')).toEqual([task(2)]);
      expect(held(t.org).bin).toEqual(before.bin);
      const gone = Object.fromEntries(
        undo.deleted.map((object) => [
          object.objectApiName,
          [object.deleted, object.keptDependents, object.refused],
        ]),
      );
      expect(gone).toMatchObject({ [EMAIL]: [1, 0, 0], Task: [1, 0, 0] });
    },
  );

  it('is undone right from the journal of a rewind that took its task for refused', async () => {
    const t = await emailDeleted();
    const { rewindId } = await back(t);
    // As a version before kept it: the task sent first, refused, and never
    // named beside the email it came back with.
    journalOf(t, rewindId, (lines) => {
      const at = lines.findIndex((line) => line.kind === 'bringingBack');
      const kept = lines.filter(
        (line) => !(line.kind === 'withParent' && line.objectApiName === 'Task'),
      );
      kept.splice(
        at,
        0,
        { kind: 'bringingBack', objectApiName: 'Task', ids: [task(1)], at: lines[at].at },
        { kind: 'bringBackLeft', objectApiName: 'Task', ids: [task(1)], at: lines[at].at },
      );
      return kept;
    });

    const undo = await undone(t, rewindId);

    expect(undo.status).toBe('success');
    expect(liveIds(t.org, EMAIL)).toEqual([]);
    expect(liveIds(t.org, 'Task')).toEqual([task(2)]);
    expect(undo.deleted.map((object) => [object.objectApiName, object.deleted])).toEqual(
      expect.arrayContaining([
        [EMAIL, 1],
        ['Task', 1],
      ]),
    );
  });

  it('stays with its task when someone changed that task since the rewind', async () => {
    const t = await emailDeleted();
    const { rewindId } = await back(t);
    clock.now += 60_000;
    t.org.edit('Task', task(1), { Notes__c: 'Called back' }, COLLEAGUE);

    const undo = await undone(t, rewindId);

    expect(undo.status).toBe('failure');
    expect(liveIds(t.org, EMAIL)).toEqual([email(1)]);
    expect(liveIds(t.org, 'Task')).toEqual([task(1), task(2)]);
    expect(undo.deleted.find(({ objectApiName }) => objectApiName === EMAIL)).toMatchObject({
      deleted: 0,
      keptDependents: 1,
      heldBy: ['Task'],
    });
  });
});

describe('a case deleted since the checkpoint, with its email and that email’s task', () => {
  /** An email on a case, the task it names of a contact alone: only the email takes it along. */
  const emailOnACase = (org: Taken['org']): void => {
    anEmail(org);
    org.edit('Task', task(1), { WhatId: null }, MEMORY_ORG_USER);
  };

  /** That case deleted by hand, with all it takes. */
  async function caseDeleted(): Promise<Taken> {
    const t = await taken(emailOnACase, new EmailOrg(), EMAIL_OBJECTS);
    clock.now = SINCE;
    t.org.trash('Case', kase(1), COLLEAGUE);
    expect(liveIds(t.org, 'Task')).toEqual([]);
    return t;
  }

  const tasksGone = (undo: Awaited<ReturnType<typeof undone>>) =>
    undo.deleted.find(({ objectApiName }) => objectApiName === 'Task');

  it('comes back with both, and goes back with both as the rewind is undone', async () => {
    const t = await taken(emailOnACase, new EmailOrg(), EMAIL_OBJECTS);
    const { live } = held(t.org);
    clock.now = SINCE;
    t.org.trash('Case', kase(1), COLLEAGUE);
    const before = held(t.org);
    const { rewindId, status } = await back(t);
    expect(status).toBe('success');
    expect(held(t.org).live).toEqual(live);
    expect(t.org.all('EmailMessageRelation').map(({ Id }) => Id)).toContain(relation(1));

    const undo = await undone(t, rewindId);

    expect(undo.status).toBe('success');
    expect(held(t.org).bin).toEqual(before.bin);
    expect(tasksGone(undo)).toMatchObject({ planned: 2, deleted: 2 });
  });

  it('stays with both when someone changed that task since the rewind', async () => {
    const t = await caseDeleted();
    const { rewindId } = await back(t);
    clock.now += 60_000;
    t.org.edit('Task', task(1), { Notes__c: 'Called back' }, COLLEAGUE);

    const undo = await undone(t, rewindId);

    expect(t.org.all('Task').find(({ Id }) => Id === task(1))).toMatchObject({
      Notes__c: 'Called back',
    });
    expect(liveIds(t.org, EMAIL)).toEqual([email(1)]);
    expect(liveIds(t.org, 'Case')).toEqual([kase(1)]);
    expect(undo.status).toBe('failure');
    expect(undo.deleted.find(({ objectApiName }) => objectApiName === 'Case')).toMatchObject({
      deleted: 0,
      keptDependents: 1,
      heldBy: [EMAIL, 'Task'],
    });
    expect(undo.held).toEqual([
      expect.objectContaining({ objectApiName: 'Case', count: 1, ids: [kase(1)] }),
    ]);
    expect(tasksGone(undo)).toBeUndefined();
  });

  it('goes back with both, the task counted, from a journal that never named it', async () => {
    const t = await caseDeleted();
    const { rewindId } = await back(t);
    // As a version before kept it: what came back with the case, but for the
    // task its email took along, which no relationship lists.
    journalOf(t, rewindId, (lines) =>
      lines.flatMap((line) => {
        if (line.kind !== 'withParent' || line.objectApiName !== 'Task') return [line];
        const [ids, parents] = [line.ids as string[], line.parents as string[]];
        const kept = ids.flatMap((id, at) => (id === task(1) ? [] : [[id, parents[at]]]));
        expect(kept).toHaveLength(ids.length - 1);
        return kept.length === 0
          ? []
          : [{ ...line, ids: kept.map(([id]) => id), parents: kept.map(([, parent]) => parent) }];
      }),
    );

    const undo = await undone(t, rewindId);

    expect(undo.status).toBe('success');
    expect(liveIds(t.org, 'Task')).toEqual([]);
    expect(tasksGone(undo)).toMatchObject({ planned: 2, deleted: 2 });
    expect(undo.wentAlong).toContainEqual({ objectApiName: 'Task', count: 2 });
  });
});

describe('a contact deleted with its account', () => {
  it('is counted back with the account, and goes back with it as the rewind is undone', async () => {
    const t = await taken((org) => {
      org.add('Account', { Id: account(1), Name: 'One' });
      org.add('Contact', { Id: contact(1), LastName: 'Of one', AccountId: account(1) });
    });
    clock.now = SINCE;
    t.org.trash('Account', account(1), COLLEAGUE);
    const before = held(t.org);
    const { previewId } = await previewed(t);

    const result = resultOf(await rewound(t, previewId, { request: { acceptRecreate: true } }));

    expect(result.status).toBe('success');
    expect(t.org.creates).toEqual([]);
    expect(
      result.undeleted.map((each) => [each.objectApiName, each.planned, each.undeleted]),
    ).toEqual([
      ['Contact', 1, 1],
      ['Account', 1, 1],
    ]);
    expect(result.cameBackAlong).toEqual([{ objectApiName: 'Contact', count: 1 }]);
    const undo = await undone(t, result.rewindId);
    expect(undo.status).toBe('success');
    expect(held(t.org).bin).toEqual(before.bin);
  });
});
