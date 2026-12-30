import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  COLLEAGUE,
  SINCE,
  T0,
  clock,
  contact,
  opportunity,
  previewed,
  removeTaken,
  resultOf,
  rewound,
  taken,
  undone,
  type Taken,
} from '../../test/rewindTestOrg.js';
import {
  EMAIL,
  EMAIL_OBJECTS,
  RELATION,
  EmailOrg,
  anEmail,
  email,
  goneForGood,
  kase,
  relation,
  relationsOf,
  tasksOf,
} from '../../test/rewindEmailOrg.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const RECREATE = { request: { acceptRecreate: true } };

beforeEach(() => {
  clock.now = T0;
});

afterEach(() => {
  removeTaken();
});

type EmailTaken = Taken & { org: EmailOrg };

/** A checkpoint of the org with `given`'s email, deleted since with its relations and its tasks, and purged. */
async function emailLost(given: Parameters<typeof anEmail>[1] = {}): Promise<EmailTaken> {
  const t = await taken((org) => anEmail(org, given), new EmailOrg(), EMAIL_OBJECTS);
  clock.now = SINCE;
  goneForGood(t, ['Task', RELATION, EMAIL]);
  return t as EmailTaken;
}

/** The rewind of `t` that makes again what is gone, once previewed. */
const remade = async (t: EmailTaken, options: Parameters<typeof rewound>[2] = RECREATE) =>
  resultOf(await rewound(t, (await previewed(t)).previewId, options));

const TYPED = [
  [contact(1), kase(1), 'Typed on 1', 'Note 1'],
  [contact(2), kase(1), 'Typed on 2', 'Note 2'],
];

const TIED = [
  ['desk@example.com', null],
  ['one@example.com', contact(1)],
  ['two@example.com', contact(2)],
];

/** The tasks the rewind inserted itself that Salesforce deleted: a real loss, whatever came back after. */
const ownLost = (org: EmailOrg): string[] => org.lost.filter((id) => !id.startsWith('00TP'));

/** What a second rewind to the same checkpoint makes, writes and deletes: nothing, once the first is through. */
async function rewoundAgain(t: EmailTaken) {
  clock.now += 60_000;
  const [creates, updates, deletes] = [t.org.creates, t.org.updates, t.org.deletes];
  creates.length = updates.length = deletes.length = 0;
  const { status } = await remade(t);
  return { status, written: [...creates, ...updates, ...deletes] };
}

describe('an email tied to its contacts, made again', () => {
  it.each(['first', 'last'] as const)(
    'has the task of each contact once, with what was typed on it, the email naming the %s',
    async (names) => {
      const t = await emailLost();
      t.org.names = names;

      const result = await remade(t);

      expect(tasksOf(t.org)).toEqual(TYPED);
      expect(ownLost(t.org)).toEqual([]);
      expect(relationsOf(t.org)).toEqual(TIED);
      expect(result.recreated).toEqual([
        expect.objectContaining({ objectApiName: EMAIL, planned: 1, created: 1, refused: 0 }),
        expect.objectContaining({ objectApiName: RELATION, planned: 3, created: 3, refused: 0 }),
        expect.objectContaining({ objectApiName: 'Task', planned: 2, created: 2, refused: 0 }),
      ]);
      expect(result.deleted).toEqual([]);
      expect(result.status).toBe('success');
      const [made] = t.org.all(EMAIL);
      expect(t.org.all('Task').map((row) => row.Id)).toContain(made.ActivityId);
      expect(await rewoundAgain(t)).toEqual({ status: 'success', written: [] });
    },
  );

  it('is so on another record than a case, where Salesforce takes no task from a copy', async () => {
    const t = await emailLost({ on: opportunity(1) });

    const result = await remade(t);

    expect(result.status).toBe('success');
    expect(tasksOf(t.org)).toEqual(
      TYPED.map(([who, , ...typed]) => [who, opportunity(1), ...typed]),
    );
    expect(relationsOf(t.org)).toEqual(TIED);
    expect(ownLost(t.org)).toEqual([]);
  });

  it('is tied to two contacts of one address, each by a relation of its own', async () => {
    const t = (await taken(
      (org) => {
        anEmail(org);
        org.edit(RELATION, relation(2), { RelationAddress: 'one@example.com' });
        org.edit(EMAIL, email(1), { ToAddress: 'one@example.com; desk@example.com' });
      },
      new EmailOrg(),
      EMAIL_OBJECTS,
    )) as EmailTaken;
    clock.now = SINCE;
    goneForGood(t, ['Task', RELATION, EMAIL]);

    const result = await remade(t);

    expect(relationsOf(t.org).filter(([, to]) => to !== null)).toEqual([
      ['one@example.com', contact(1)],
      ['one@example.com', contact(2)],
    ]);
    expect(tasksOf(t.org)).toEqual(TYPED);
    expect(result.status).toBe('success');
  });

  describe('without an address the user of the rewind could not write', () => {
    /** The rewind of an email two people were sent, by a user who may set no `ToAddress`. */
    async function madeWithoutItsAddresses() {
      const t = await emailLost();
      const { refuseCreate } = t.org;
      t.org.refuseCreate = (objectApiName, record) =>
        objectApiName === EMAIL && 'ToAddress' in record
          ? UNWRITABLE
          : refuseCreate?.(objectApiName, record);
      return { t, first: await remade(t), given: () => (t.org.refuseCreate = refuseCreate) };
    }
    const UNWRITABLE = {
      statusCode: 'INVALID_FIELD_FOR_INSERT_UPDATE',
      message: 'Unable to create/update fields: ToAddress.',
      fields: ['ToAddress'],
    };
    const relationsMade = (result: Awaited<ReturnType<typeof remade>>) =>
      result.recreated?.find(({ objectApiName }) => objectApiName === RELATION);

    it('is tied to none of an address it does not hold, and says how to have it tied', async () => {
      const { t, first, given } = await madeWithoutItsAddresses();

      expect(relationsMade(first)).toMatchObject({
        planned: 3,
        created: 0,
        refused: 3,
        // That of nobody by name too, which no org is sent.
        reasons: [
          expect.stringMatching(
            /delete that email and empty it from the recycle bin.*The content of its attachments is lost/,
          ),
        ],
      });
      expect(relationsOf(t.org).filter(([, to]) => to !== null)).toEqual([]);

      // The way out it names.
      given();
      clock.now += 60_000;
      goneForGood(t, ['Task', RELATION, EMAIL]);
      const again = await remade(t);

      expect(relationsOf(t.org)).toEqual(TIED);
      expect(tasksOf(t.org)).toEqual(TYPED);
      expect(again.status).toBe('success');
    });
  });

  it('goes back to the recycle bin with its relations and its tasks as the rewind is undone', async () => {
    const t = await emailLost();
    const { rewindId } = await remade(t);

    const undo = await undone(t, rewindId);

    expect(undo.status).toBe('success');
    for (const name of ['Task', EMAIL, RELATION]) expect(t.org.all(name)).toEqual([]);
  });

  it('names no task of the checkpoint that stands, and keeps that task, which the rewind says', async () => {
    const t = await taken((org) => anEmail(org), new EmailOrg(), EMAIL_OBJECTS);
    clock.now = SINCE;
    // The email named the task no more as it was deleted, which left the task there.
    t.org.edit(EMAIL, email(1), { ActivityId: null });
    goneForGood(t, [RELATION, EMAIL]);
    const before = t.org.all('Task').map((row) => row.Id);

    const outcome = await rewound(t, (await previewed(t)).previewId, RECREATE);

    expect(resultOf(outcome).status).toBe('success');
    expect(tasksOf(t.org)).toEqual(TYPED);
    expect(t.org.all('Task').map((row) => row.Id)).toEqual(before);
    expect((t.org as EmailOrg).lost).toEqual([]);
    expect(outcome).toMatchObject({
      notes: [expect.stringMatching(/^1 email\(s\) made again do not name the task they named/)],
    });
  });

  it('makes the tasks as the checkpoint holds them, and says why, when the org would not say which it wrote', async () => {
    const t = await emailLost();
    const query = t.org.query.bind(t.org);
    vi.spyOn(t.org, 'query').mockImplementation(async (soql, options) => {
      if (/ FROM Task WHERE TaskSubtype = 'Email'/.test(soql)) throw new Error('No such column');
      return query(soql, options);
    });

    const result = await remade(t);

    const tasks = result.recreated?.find(({ objectApiName }) => objectApiName === 'Task');
    expect(tasks?.reasons.join(' ')).toContain('No such column');
    // Salesforce's, which the checkpoint does not hold, went to the bin.
    expect(tasksOf(t.org)).toEqual(TYPED);
  });

  it('says the field of a task the org would not take, and gives it the others', async () => {
    const t = await emailLost();
    const update = t.org.update.bind(t.org);
    vi.spyOn(t.org, 'update').mockImplementation(async (objectApiName, records) => {
      const [statusCode, message] = ['FIELD_CUSTOM_VALIDATION_EXCEPTION', 'Not that note'];
      const kept = records.filter((record) => record.Notes__c !== 'Note 1');
      const answers = (await update(objectApiName, kept)) as unknown[];
      return records.map((record) =>
        kept.includes(record)
          ? answers.shift()
          : { success: false, errors: [{ statusCode, message, fields: ['Notes__c'] }] },
      );
    });

    const result = await remade(t);

    expect(tasksOf(t.org)).toEqual([[contact(1), kase(1), 'Typed on 1', null], TYPED[1]]);
    const tasks = result.recreated?.find(({ objectApiName }) => objectApiName === 'Task');
    expect(tasks?.reasons).toEqual([
      '1 written by Salesforce with an email went without Notes__c: ' +
        'FIELD_CUSTOM_VALIDATION_EXCEPTION: Not that note [Notes__c]',
    ]);
    expect(result.status).toBe('partial');
  });
});

describe('a task Salesforce wrote with an email made again', () => {
  it('keeps what a colleague types on it as the rewind is about to give it its own, and is said so', async () => {
    const t = await emailLost();
    const update = t.org.update.bind(t.org);
    let typed: string | undefined;
    vi.spyOn(t.org, 'update').mockImplementation(async (objectApiName, records, condition) => {
      const first = records[0]?.Id as string;
      if (typed === undefined && objectApiName === 'Task') {
        typed = first;
        t.org.edit('Task', first, { Notes__c: 'By hand' }, COLLEAGUE);
      }
      return update(objectApiName, records, condition);
    });

    const result = await remade(t);

    expect(typed).toBeDefined();
    const notes = t.org.all('Task').map(({ Id, Notes__c }) => [Id === typed, Notes__c]);
    expect(notes).toContainEqual([true, 'By hand']);
    expect(notes).toContainEqual([false, expect.stringMatching(/^Note \d$/)]);
    const tasks = result.recreated?.find(({ objectApiName }) => objectApiName === 'Task');
    expect(tasks?.reasons.join(' ')).toContain('changed by someone before the rewind gave it');
    expect(result.residual).toContainEqual(
      expect.objectContaining({ objectApiName: 'Task', reason: 'changedDuringRewind' }),
    );
    expect(result.status).toBe('unstable');
  });
});

describe('an email tied to nobody, made again', () => {
  it('names its own task on a case, which goes in before it', async () => {
    const t = await emailLost({ people: 0 });

    const result = await remade(t);

    expect(result.status).toBe('success');
    const [held] = t.org.all('Task');
    expect(tasksOf(t.org)).toEqual([[null, kase(1), 'Typed on 1', 'Note 1']]);
    expect(t.org.all(EMAIL).map((row) => row.ActivityId)).toEqual([held.Id]);
    expect(t.org.lost).toEqual([]);
  });

  describe('whose task is gone from the org, of a checkpoint that holds no tasks', () => {
    /** Its email deleted since and purged, its task with it or not. */
    async function lostWithoutTasks(gone: string[]): Promise<EmailTaken> {
      const t = await taken(
        (org) => anEmail(org, { people: 0 }),
        new EmailOrg(),
        EMAIL_OBJECTS.filter((name) => name !== 'Task'),
      );
      clock.now = SINCE;
      // An email takes the task it names with it: the task stays of one that named it no more.
      if (!gone.includes('Task')) t.org.edit(EMAIL, email(1), { ActivityId: null });
      goneForGood(t, [RELATION, EMAIL, ...gone]);
      return t as EmailTaken;
    }
    const named = (t: EmailTaken) => t.org.all(EMAIL).map((row) => row.ActivityId ?? null);
    const WITHOUT = /^1 email\(s\) made again go without ActivityId: .*nobody can then delete/;

    it('names none, and the rewind says so: nobody could delete it with the task that is gone', async () => {
      const t = await lostWithoutTasks(['Task']);

      const outcome = await rewound(t, (await previewed(t)).previewId, RECREATE);

      expect(t.org.all(EMAIL)).toHaveLength(1);
      expect(named(t)).toEqual([null]);
      expect(outcome).toMatchObject({ notes: [expect.stringMatching(WITHOUT)] });
    });

    it('names it still when the org holds it', async () => {
      const t = await lostWithoutTasks([]);
      const [{ Id: held }] = t.org.all('Task');

      const outcome = await rewound(t, (await previewed(t)).previewId, RECREATE);

      expect(named(t)).toEqual([held]);
      expect(JSON.stringify(outcome)).not.toContain('go without ActivityId');
    });
  });

  it('is given its task by Salesforce on another record, with what was typed on it', async () => {
    const t = await emailLost({ on: opportunity(1), people: 0 });

    const result = await remade(t);

    expect(result.status).toBe('success');
    const [held] = t.org.all('Task');
    expect(tasksOf(t.org)).toEqual([[null, opportunity(1), 'Typed on 1', 'Note 1']]);
    expect(t.org.all(EMAIL).map((row) => row.ActivityId)).toEqual([held.Id]);
  });
});

describe('a second rewind, once the org takes the relations it refused to the first', () => {
  it('leaves the task of each contact once, with what was typed on it', async () => {
    const t = await emailLost();
    const create = t.org.create.bind(t.org);
    const refusing = vi
      .spyOn(t.org, 'create')
      .mockImplementation(async (name, records) =>
        name === RELATION
          ? records.map(() => ({ success: false, errors: [{ message: 'Not now' }] }))
          : create(name, records),
      );
    expect((await remade(t)).status).toBe('partial');
    expect(tasksOf(t.org)).toEqual(TYPED);
    refusing.mockRestore();
    clock.now += 60_000;

    // Salesforce brings none of the relations it wrote back but with their email.
    const result = await remade(t, { request: { acceptRecreate: true, acceptNoUndo: true } });

    expect(result.status).toBe('success');
    expect(tasksOf(t.org)).toEqual(TYPED);
    expect(relationsOf(t.org)).toEqual(TIED);

    // Its undo leaves in the recycle bin the tasks Salesforce wrote beside those.
    await undone(t, result.rewindId);
    expect(tasksOf(t.org)).toEqual(TYPED);
  });
});

describe('a rewind stopped once an email was tied to its contacts, then taken up', () => {
  it.each([EMAIL, RELATION])(
    'gives each contact its task once, stopped as the insert of the %s answered',
    async (last) => {
      const t = await emailLost();
      const controller = new AbortController();
      const create = t.org.create.bind(t.org);
      const stopping = vi.spyOn(t.org, 'create').mockImplementation(async (name, records) => {
        const answers = await create(name, records);
        if (name === last) controller.abort();
        return answers;
      });
      const stopped = await remade(t, { ...RECREATE, deps: { signal: controller.signal } });
      expect(stopped.status).toBe('cancelled');
      stopping.mockRestore();
      clock.now += 60_000;

      const result = await remade(t);

      expect(result.status).toBe('success');
      expect(tasksOf(t.org)).toEqual(TYPED);
      expect(relationsOf(t.org)).toEqual(TIED);
      expect(ownLost(t.org)).toEqual([]);
      expect(await rewoundAgain(t)).toEqual({ status: 'success', written: [] });
    },
  );
});
