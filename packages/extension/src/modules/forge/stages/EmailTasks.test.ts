import { describe, expect, it, vi } from 'vitest';
import { EmailTasks, type EmailsOfTheRun, type TasksLinked } from './EmailTasks.js';
import { WrittenBefore } from './ForgeStageConfig.js';
import type { CleanedRecord } from './RecordCleaner.js';
import type { FieldInfo } from '../ForgeExecutor.js';
import { IdRemapper } from '../IdRemapper.js';
import { selectRows, type FakeRow } from '../../../test/fakeSoql.js';
import { EmailTarget } from '../../../test/emailTarget.js';
import {
  CASE,
  EMAIL,
  KIM,
  LEE,
  TASK_OF_KIM,
  TASK_OF_LEE,
  tiedEmail,
} from '../../../test/tiedEmail.js';

vi.mock('../../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const field = (name: string, over: Partial<FieldInfo> = {}): FieldInfo => ({
  name,
  queryable: true,
  createable: true,
  updateable: true,
  isReference: false,
  ...over,
});
const EMAIL_FIELDS = [field('ParentId'), field('ActivityId', { updateable: false })];
const TASK_FIELDS = ['TaskSubtype', 'Subject', 'Description', 'Status', 'WhoId', 'WhatId'].map(
  (name) => field(name),
);
const COPY_OF_THE_CASE = '500TGT000000009AAA';

/** What the run retried wrote. */
const before = (pairs: Array<[string, string]>): WrittenBefore => new WrittenBefore(new Map(pairs));

const cleanedOf = (source: Record<string, unknown>): CleanedRecord => ({
  source,
  cleaned: { ...source },
  nullifiedFks: [],
});

/** A run that has written the case, the contacts and the email of `tables`, tied as they say. */
function writing(
  over: {
    tables?: Record<string, FakeRow[]>;
    pages?: boolean;
    /** Whether the relations went in. */
    tied?: boolean;
    objects?: string[];
  } = {},
) {
  const { tables = tiedEmail(), pages = false, tied = true } = over;
  const target = new EmailTarget();
  const remapper = new IdRemapper();
  const write = (object: string, source: FakeRow, row: Record<string, unknown>): string => {
    const [{ id }] = target.insert(object, [row]);
    remapper.add(String(source['Id']), id, object);
    return id;
  };
  remapper.add(CASE, COPY_OF_THE_CASE, 'Case');
  for (const row of tables['Contact']) {
    write('Contact', row, { LastName: row['LastName'], Email: row['Email'] });
  }
  const began = new Date();
  const sourceEmail = tables['EmailMessage'][0];
  const email = write('EmailMessage', sourceEmail, {
    Subject: sourceEmail['Subject'],
    ParentId: COPY_OF_THE_CASE,
    ToAddress: sourceEmail['ToAddress'],
    CcAddress: sourceEmail['CcAddress'],
  });
  const relations = tables['EmailMessageRelation'].filter((row) => row['RelationId']);
  if (tied) {
    target.insert(
      'EmailMessageRelation',
      relations.map((row) => ({
        EmailMessageId: email,
        RelationId: remapper.get(String(row['RelationId'])),
        RelationType: row['RelationType'],
        RelationAddress: row['RelationAddress'],
      })),
    );
  }
  const objects = over.objects ?? ['Contact', 'EmailMessage', 'EmailMessageRelation', 'Task'];
  const run: EmailsOfTheRun = {
    graph: { nodes: objects.map((objectApiName) => ({ included: true, objectApiName })) },
    config: {
      fieldExclusions: {},
      ownerMappings: {},
      writtenBefore: { byTheRunRetried: () => false },
    },
    readsEverythingFirst: !pages,
    preread: new Map(
      pages ? [] : Object.entries(tables).map(([name, records]) => [name, { records }]),
    ),
    remapper,
    idsRead: new Set(Object.values(tables).flatMap((rows) => rows.map(({ Id }) => String(Id)))),
    simulated: null,
  };
  const source = vi.fn(async (soql: string) => selectRows(tables, soql));
  const reads = vi.fn(async (soql: string) => target.query(soql));
  const stage = new EmailTasks(
    {
      source,
      target: reads,
      emailFields: async () => EMAIL_FIELDS,
      taskFields: async () => TASK_FIELDS,
    },
    began,
  );
  const owed: unknown[] = [];
  const withItsEmail = vi.fn();
  const to: TasksLinked = {
    withItsEmail,
    owe: (updates) => owed.push(...updates),
    update: async (rows) => target.update('Task', rows),
    gave: vi.fn(),
    stopped: () => false,
  };
  const link = async (rows = tables['Task']) => {
    const cleaned = rows.map(cleanedOf);
    const payloads = rows.map(({ Id: _id, ...row }): Record<string, unknown> => ({
      ...row,
      WhoId: remapper.get(String(row['WhoId'])),
      WhatId: COPY_OF_THE_CASE,
    }));
    const said = await stage.link(run, cleaned, payloads, { fields: TASK_FIELDS }, to);
    return { said, left: cleaned.map(({ source: row }) => row['Id']), payloads };
  };
  return { target, remapper, run, stage, source, reads, link, owed, withItsEmail, email, tables };
}

describe('EmailTasks', () => {
  describe('which emails wait for no task', () => {
    it('are those tied to a contact with a copy, read from the rows in hand', async () => {
      const { stage, run, source, tables } = writing();

      expect([...(await stage.tiedAmong(run, tables['EmailMessage']))]).toEqual([EMAIL]);
      expect(source).not.toHaveBeenCalled();
    });

    it('are asked of the source by a run that reads page by page: all when it does not answer, none of those that waited', async () => {
      const { stage, run, source, tables } = writing({ pages: true });

      expect([...(await stage.tiedAmong(run, tables['EmailMessage']))]).toEqual([EMAIL]);
      expect(source).toHaveBeenCalledTimes(1);
      source.mockRejectedValue(new Error('ECONNRESET'));
      expect((await stage.tiedAmong(run, tables['EmailMessage'])).size).toBe(1);
      expect((await stage.tiedAmong(run, tables['EmailMessage'], 'untied')).size).toBe(0);
    });

    it('are those of a user alone, whom the run names or finds in the target', async () => {
      const tables = tiedEmail();
      const AGENT = '005SRC000000001AAA';
      tables['EmailMessageRelation'] = [
        { ...tables['EmailMessageRelation'][0], RelationId: AGENT },
      ];
      const { stage, run } = writing({ tables });
      const among = async (over: Partial<EmailsOfTheRun> = {}): Promise<number> =>
        (await stage.tiedAmong({ ...run, ...over }, tables['EmailMessage'])).size;
      const learn = vi.fn(async () => undefined);

      expect(await among()).toBe(0);
      expect(await among({ sameOwners: { learn, userId: () => '005TGT000000001AAA' } })).toBe(1);
      expect(learn).toHaveBeenCalledWith(new Set([AGENT]));
      const ownerMappings = { [AGENT]: '005TGT000000001AAA' };
      expect(await among({ config: { ...run.config, ownerMappings } })).toBe(1);
    });

    it('are none of a run that writes no relation, or leaves out whom they name', async () => {
      const without = writing({ objects: ['EmailMessage', 'Task'] });
      expect((await without.stage.tiedAmong(without.run, tiedEmail()['EmailMessage'])).size).toBe(
        0,
      );

      const { stage, run } = writing();
      const excluding = {
        ...run,
        config: { ...run.config, fieldExclusions: { EmailMessageRelation: ['RelationId'] } },
      };
      expect((await stage.tiedAmong(excluding, tiedEmail()['EmailMessage'])).size).toBe(0);
    });

    it('are not asked about when they name no task, or are on no case', async () => {
      const { stage, run, source } = writing({ pages: true });
      const [email] = tiedEmail()['EmailMessage'];

      const tied = await stage.tiedAmong(run, [
        { ...email, ActivityId: null },
        { ...email, ParentId: null, RelatedToId: '001SRC000000001AAA' },
      ]);

      expect(tied.size).toBe(0);
      expect(source).not.toHaveBeenCalled();
    });
  });

  it('links each task to Salesforce’s of its contact, gives it its fields, and leaves none to send', async () => {
    const { link, remapper, target, withItsEmail, email } = writing();

    const { said, left, payloads } = await link();

    // Salesforce fills Lee's in from the email as the source did: she typed nothing on it.
    expect(said).toEqual({ linked: 2, given: 1, errors: [] });
    expect([left, payloads]).toEqual([[], []]);
    const ofKim = target.tables['Task'].find(({ WhoId }) => WhoId === remapper.get(KIM));
    const ofLee = target.tables['Task'].find(({ WhoId }) => WhoId === remapper.get(LEE));
    expect(remapper.get(TASK_OF_KIM)).toBe(ofKim?.['Id']);
    expect(remapper.get(TASK_OF_LEE)).toBe(ofLee?.['Id']);
    expect(ofKim?.['Status']).toBe('In Progress');
    expect(target.tables['EmailMessage'].find(({ Id }) => Id === email)?.['ActivityId']).toBe(
      ofKim?.['Id'],
    );
    expect(withItsEmail.mock.calls.flat()).toEqual([TASK_OF_KIM, TASK_OF_LEE]);
    // The run's, which its removal deletes, and which the files of the source's hang on.
    expect([TASK_OF_KIM, TASK_OF_LEE].map((id) => remapper.wasCreated(id))).toEqual([true, true]);
  });

  it('asks the source which email names each task, of a run that reads page by page', async () => {
    const { link, source } = writing({ pages: true });

    expect((await link()).said.linked).toBe(2);
    expect(source).toHaveBeenCalledWith(
      `SELECT Id, ActivityId, ParentId FROM EmailMessage WHERE ActivityId IN ('${TASK_OF_KIM}', '${TASK_OF_LEE}')`,
    );
  });

  it('owes the email its task when its relations were refused, said as set by an insert alone', async () => {
    const { link, owed, email } = writing({ tied: false });

    const { said, left } = await link();

    expect(said.linked).toBe(0);
    expect(left).toEqual([TASK_OF_KIM, TASK_OF_LEE]);
    expect(owed).toEqual([
      {
        objectApiName: 'EmailMessage',
        newId: email,
        sourceId: EMAIL,
        fieldName: 'ActivityId',
        sourceRefId: TASK_OF_KIM,
        insertOnly: true,
      },
    ]);
  });

  it('links none twice, nor those an earlier part of the run linked', async () => {
    const { link, target, stage } = writing();
    const [ofKim] = target.tables['Task'];
    stage.goOnFrom({ writtenBefore: before([[TASK_OF_KIM, String(ofKim['Id'])]]) });

    const { said, left } = await link([tiedEmail()['Task'][1]]);
    expect([said.linked, left]).toEqual([1, []]);
    expect((await link()).left).toEqual([TASK_OF_KIM, TASK_OF_LEE]);
  });

  it('looks no further back than the run began, or the parts it goes on from', async () => {
    const { link, target, stage, tables } = writing();
    for (const task of target.tables['Task']) task['CreatedDate'] = '2026-01-02T00:00:00.000+0000';
    // Lee's: the email names Kim's, which is found by its id whenever it was made.
    const ofLee = [tables['Task'][1]];
    expect((await link(ofLee)).said.linked).toBe(0);

    stage.goOnFrom({
      writtenBefore: before([]),
      store: { resumes: true, firstBegan: '2026-01-01T00:00:00.000Z', mappings: function* () {} },
    });
    expect((await link(ofLee)).said.linked).toBe(1);
  });

  it('says once that the tasks could not be looked up, and leaves them to send', async () => {
    const { link, reads } = writing();
    reads.mockRejectedValue(new Error('INVALID_FIELD: No such column'));

    const first = await link();
    const second = await link();

    expect(first.left).toHaveLength(2);
    expect(first.said.errors).toHaveLength(1);
    expect(first.said.errors[0].samples[0].messages[0]).toContain('No such column');
    expect(second.said.errors).toEqual([]);
  });
});
