import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  COLLEAGUE,
  SINCE,
  T0,
  clock,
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
  RELATION,
  anEmail,
  email,
  goneForGood,
  kase,
  relation,
  sendsAnEmail,
  task,
} from '../../test/rewindEmailOrg.js';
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

type EmailTaken = Taken & { org: EmailOrg };
type Result = ReturnType<typeof resultOf>;
type Undone = Awaited<ReturnType<typeof undone>>;

/** A checkpoint of an org with an email on a case, and the clock moved on since. */
async function anEmailTaken(objects: readonly string[] = EMAIL_OBJECTS): Promise<EmailTaken> {
  const t = await taken(anEmail, new EmailOrg(), [...objects]);
  clock.now = SINCE;
  return t as EmailTaken;
}

const rewind = async (t: EmailTaken, options?: Parameters<typeof rewound>[2]): Promise<Result> =>
  resultOf(await rewound(t, (await previewed(t)).previewId, options));

const held = (org: EmailOrg) => stateOf(org, EMAIL_OBJECTS);

/** What a rewind or its undo counts of the tasks it was to delete. */
const tasksOf = (result: Pick<Undone, 'deleted'>) =>
  result.deleted.find(({ objectApiName }) => objectApiName === 'Task');

/** What an undo counts of the tasks that were to come back. */
const tasksBroughtBack = (result: Undone) =>
  result.undeleted.find(({ objectApiName }) => objectApiName === 'Task');

describe('an email and its task made since the checkpoint', () => {
  it('are both deleted by the rewind, the task with the email', async () => {
    const t = await anEmailTaken();
    sendsAnEmail(t.org);

    const result = await rewind(t);

    expect(result.status).toBe('success');
    expect(liveIds(t.org, EMAIL)).toEqual([email(1)]);
    expect(liveIds(t.org, 'Task')).toEqual([task(1), task(2)]);
    expect(tasksOf(result)).toMatchObject({ planned: 1, deleted: 1, alreadyGone: 0 });
    expect(result.wentAlong).toContainEqual({ objectApiName: 'Task', count: 1 });
  });

  it('come back together as the rewind is undone, the task counted among what it brought back', async () => {
    const t = await anEmailTaken();
    sendsAnEmail(t.org);
    const before = held(t.org);
    const { rewindId } = await rewind(t);

    const undo = await undone(t, rewindId);

    expect(undo.status).toBe('success');
    expect(held(t.org).live).toEqual(before.live);
    expect(tasksBroughtBack(undo)).toMatchObject({ planned: 1, undeleted: 1, alreadyBack: 0 });
  });

  it('are counted so whatever the date of the task, brought back since from the recycle bin', async () => {
    const t = await taken(
      (org) => {
        anEmail(org);
        sendsAnEmail(org);
        org.trash(EMAIL, email(2), COLLEAGUE);
      },
      new EmailOrg(),
      EMAIL_OBJECTS,
    );
    clock.now = SINCE;
    await t.org.undelete([email(2)]);
    expect(liveIds(t.org, 'Task')).toContain(task(3));

    const result = await rewind(t as EmailTaken, { request: { acceptNoUndo: true } });

    expect(result.status).toBe('success');
    expect(liveIds(t.org, 'Task')).toEqual([task(1), task(2)]);
    expect(tasksOf(result)).toMatchObject({ planned: 1, deleted: 1, alreadyGone: 0 });
  });

  it('stay together when a colleague changes the task once the org was read', async () => {
    const t = await anEmailTaken();
    sendsAnEmail(t.org);
    const { previewId } = await previewed(t);
    const query = t.org.query.bind(t.org);
    let typed = false;
    vi.spyOn(t.org, 'query').mockImplementation(async (soql, options) => {
      // What the removal reads last before it deletes the email.
      if (!typed && /^SELECT Id, ActivityId FROM EmailMessage WHERE Id IN/.test(soql)) {
        typed = true;
        clock.now += 60_000;
        t.org.edit('Task', task(3), { Notes__c: 'Called back' }, COLLEAGUE);
      }
      return query(soql, options);
    });

    const result = resultOf(await rewound(t, previewId));

    expect(typed).toBe(true);
    expect(liveIds(t.org, EMAIL)).toEqual([email(1), email(2)]);
    expect(t.org.all('Task').find(({ Id }) => Id === task(3))).toMatchObject({
      Notes__c: 'Called back',
    });
    expect(result.status).not.toBe('success');
    expect(result.deleted.find(({ objectApiName }) => objectApiName === EMAIL)).toMatchObject({
      deleted: 0,
      keptDependents: 1,
      heldBy: ['Task'],
    });
  });
});

describe('an email made since on a task the checkpoint holds', () => {
  it('stays for that task, which its delete would take along', async () => {
    const t = await anEmailTaken();
    t.org.add(EMAIL, {
      Id: email(2),
      Subject: 'On the same task',
      ParentId: kase(1),
      RelatedToId: kase(1),
      ActivityId: task(2),
      CreatedById: COLLEAGUE,
      LastModifiedById: COLLEAGUE,
    });

    const result = await rewind(t);

    expect(liveIds(t.org, 'Task')).toEqual([task(1), task(2)]);
    expect(liveIds(t.org, EMAIL)).toEqual([email(1), email(2)]);
    expect(result.status).toBe('failure');
    expect(result.residual).toEqual([
      expect.objectContaining({ objectApiName: EMAIL, reason: 'kept', count: 1, ids: [email(2)] }),
    ]);
  });
});

describe('a rewind of emails alone', () => {
  it('asks before it takes the tasks they name along, and counts them once it may', async () => {
    const t = await anEmailTaken();
    sendsAnEmail(t.org);
    const objects = [EMAIL, RELATION];

    const asked = await rewind(t, { request: { objects } });

    expect(liveIds(t.org, EMAIL)).toEqual([email(1), email(2)]);
    expect(asked.residual).toEqual([
      expect.objectContaining({ objectApiName: RELATION, reason: 'kept', ids: [relation(9)] }),
      expect.objectContaining({
        objectApiName: EMAIL,
        reason: 'kept',
        ids: [email(2)],
        message: expect.stringContaining('records of Task created since hang from it'),
      }),
    ]);

    clock.now += 60_000;
    const result = await rewind(t, { request: { objects, acceptOutside: true } });

    expect(result.status).toBe('success');
    expect(liveIds(t.org, 'Task')).toEqual([task(1), task(2)]);
    expect(result.wentAlong).toContainEqual({ objectApiName: 'Task', count: 1 });
  });
});

describe('a checkpoint of emails that holds no tasks', () => {
  const objects = EMAIL_OBJECTS.filter((name) => name !== 'Task');

  it('counts the task of an email made since among what goes outside it, and asks before', async () => {
    const t = await anEmailTaken(objects);
    sendsAnEmail(t.org);

    const diff = await previewed(t);
    expect(diff.objects.find(({ objectApiName }) => objectApiName === EMAIL)?.outside).toEqual([
      { objectApiName: 'Task', count: 1, parents: 1 },
    ]);
    const asked = await rewind(t);

    expect(liveIds(t.org, EMAIL)).toEqual([email(1), email(2)]);
    expect(liveIds(t.org, 'Task')).toEqual([task(1), task(2), task(3)]);
    expect(asked.residual).toContainEqual(
      expect.objectContaining({ objectApiName: EMAIL, reason: 'kept', ids: [email(2)] }),
    );

    clock.now += 60_000;
    const result = await rewind(t, { request: { acceptOutside: true } });

    expect(result.status).toBe('success');
    expect(liveIds(t.org, 'Task')).toEqual([task(1), task(2)]);
    expect(result.outsideWent).toEqual({ Task: 1 });
  });

  it('counts none of an email whose task was there before it, which keeps the email', async () => {
    const t = await anEmailTaken(objects);
    t.org.add(EMAIL, { Id: email(2), Subject: 'On the same task', ActivityId: task(2) });

    const diff = await previewed(t);
    expect(diff.objects.find(({ objectApiName }) => objectApiName === EMAIL)?.outside).toEqual([]);
    await rewind(t, { request: { acceptOutside: true } });

    expect(liveIds(t.org, EMAIL)).toEqual([email(1), email(2)]);
    expect(liveIds(t.org, 'Task')).toEqual([task(1), task(2)]);
  });
});

describe('an email and its tasks the rewind made again', () => {
  it('are all deleted by its undo, none of them gone before it', async () => {
    const t = await anEmailTaken();
    goneForGood(t, ['Task', RELATION, EMAIL]);
    const { rewindId } = await rewind(t, { request: { acceptRecreate: true } });

    const undo = await undone(t, rewindId);

    expect(undo.status).toBe('success');
    expect(tasksOf(undo)).toMatchObject({ planned: 2, deleted: 2, alreadyGone: 0 });
    expect(undo.deleted.every(({ alreadyGone }) => alreadyGone === 0)).toBe(true);
  });
});

describe('the undo of a rewind made by 1.95.1, whose journal lists the task beside its email', () => {
  /** As 1.95.1 kept it: the task sent on its own once its email was deleted, never named with it. */
  function asSentOnItsOwn(t: EmailTaken, rewindId: string): void {
    const file = join(rewindDirOf(t.folder, rewindId), 'journal.ndjson');
    const lines = readFileSync(file, 'utf8')
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const along = lines.findIndex(
      (line) => line.kind === 'goingAlong' && line.objectApiName === 'Task',
    );
    expect(lines[along]).toMatchObject({ ids: [task(3)] });
    const [{ at }] = lines.splice(along, 1);
    const email = lines.findIndex(
      (line) => line.kind === 'deleting' && line.objectApiName === EMAIL,
    );
    const { step } = lines[email];
    lines.splice(email + 1, 0, {
      ...{ kind: 'deleting', step, objectApiName: 'Task', ids: [task(3)], at },
    });
    writeFileSync(file, lines.map((line) => `${JSON.stringify(line)}\n`).join(''));
  }

  it.each([
    ['', false],
    [', where a deleted email no longer tells its task', true],
  ])('counts the task brought back, with its email%s', async (_, hidden) => {
    const t = await anEmailTaken();
    t.org.hidesTheTaskOfADeletedEmail = hidden;
    sendsAnEmail(t.org);
    const before = held(t.org);
    const { rewindId } = await rewind(t);
    asSentOnItsOwn(t, rewindId);

    const undo = await undone(t, rewindId);

    expect(undo.status).toBe('success');
    expect(held(t.org).live).toEqual(before.live);
    expect(tasksBroughtBack(undo)).toMatchObject({
      ...{ planned: 1, undeleted: 1, alreadyBack: 0, refused: 0 },
    });
    expect(undo.cameBackAlong).toContainEqual({ objectApiName: 'Task', count: 1 });
  });

  it('says a task back already of one someone had brought back with its email before', async () => {
    const t = await anEmailTaken();
    sendsAnEmail(t.org);
    const { rewindId } = await rewind(t);
    asSentOnItsOwn(t, rewindId);
    await t.org.undelete([email(2)]);

    const undo = await undone(t, rewindId);

    expect(undo.status).toBe('success');
    expect(tasksBroughtBack(undo)).toMatchObject({ planned: 1, undeleted: 0, alreadyBack: 1 });
  });
});
