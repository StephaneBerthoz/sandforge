import { afterEach, describe, expect, it } from 'vitest';
import { EmailTarget } from '../../test/emailTarget.js';
import { served, type Served } from '../../test/emailTargetServed.js';
import { whatTheWriteLeft } from '../common/thrownWrite.js';
import { goesTogether, nameTheirTasks, takenTogether } from './emailsTogether.js';
import type { Answer, Request } from './seenInTheOrg.js';

/*
 * A real org was sent six emails of a case, each with the task a clone had
 * just written, and a rule of it refused one: it deleted the tasks of the five
 * others, with what was typed on them, and wrote five of its own.
 */

const TYPED = 'Called her back on Monday';
const RULE = 'No copy here';

/** What a target holds once it was sent `count` emails, each with its task, refusing those of `refused`. */
async function sent(
  org: Served,
  target: EmailTarget,
  count: number,
  refused: readonly number[] = [],
) {
  target.rule = ({ Subject }) =>
    refused.some((n) => Subject === `Email ${n}`) ? { message: RULE } : undefined;
  const places = Array.from({ length: count }, (_, at) => at + 1);
  const tasks = await org.insert(
    'Task',
    places.map((n) => ({ Subject: `Task ${n}`, Description: TYPED, Priority: 'High' })),
  );
  org.calls.length = 0;
  const answers = await org.insert(
    'EmailMessage',
    places.map((n, at) => ({ Subject: `Email ${n}`, ParentId: '500', ActivityId: tasks[at].id })),
  );
  return { answers, tasks: tasks.map(({ id }) => id) };
}

describe('emails created with the task each names', () => {
  let org: Served | undefined;
  afterEach(() => org?.close());

  it('keep the tasks of those the org takes, when it refuses another of their call', async () => {
    const target = new EmailTarget();
    org = await served(target);

    const { answers, tasks } = await sent(org, target, 6, [1]);

    expect(answers.map(({ success }) => success)).toEqual([false, true, true, true, true, true]);
    expect(answers[0].errors).toEqual([`FIELD_CUSTOM_VALIDATION_EXCEPTION: ${RULE}`]);
    expect(target.deleted).toEqual([]);
    expect(target.tables['Task'].map(({ Id }) => Id)).toEqual(tasks);
    expect(target.tables['Task'].every(({ Description }) => Description === TYPED)).toBe(true);
    // Each answer is of the email sent at its place.
    expect(target.tables['EmailMessage'].map(({ Id, ActivityId }) => [Id, ActivityId])).toEqual(
      answers.slice(1).map(({ id }, at) => [id, tasks[at + 1]]),
    );
    expect(org.calls).toEqual([
      { objectApiName: 'EmailMessage', rows: 6, allOrNone: true },
      { objectApiName: 'EmailMessage', rows: 5, allOrNone: true },
    ]);
  });

  it('go in one call when the org refuses none, and none again when it refuses all', async () => {
    const target = new EmailTarget();
    org = await served(target);

    expect((await sent(org, target, 3)).answers.every(({ success }) => success)).toBe(true);
    expect(org.calls).toHaveLength(1);

    const { answers } = await sent(org, target, 3, [1, 2, 3]);
    expect(answers.map(({ errors }) => errors[0])).toEqual(
      Array(3).fill(`FIELD_CUSTOM_VALIDATION_EXCEPTION: ${RULE}`),
    );
    expect(org.calls).toHaveLength(1);
  });

  it('are the only ones sent so: not an email alone, nor those that name no task, nor their tasks', async () => {
    const target = new EmailTarget();
    org = await served(target);
    const [task] = await org.insert('Task', [{ Subject: 'One' }, { Subject: 'Two' }]);

    await org.insert('EmailMessage', [{ Subject: 'Alone', ActivityId: task.id }]);
    await org.insert('EmailMessage', [{ Subject: 'One' }, { Subject: 'Two' }]);

    expect(org.calls.map(({ allOrNone }) => allOrNone)).toEqual([false, false, false]);
  });
});

describe('takenTogether', () => {
  const API = 'https://org/services/data/v66.0/composite/sobjects';
  const refusal = (statusCode: string) => ({ success: false, errors: [{ statusCode }] });
  const UNDONE = refusal('ALL_OR_NONE_OPERATION_ROLLED_BACK');
  const email = (n: number) => ({
    attributes: { type: 'EmailMessage' },
    Subject: `Email ${n}`,
    ActivityId: `00T00000000000${n}AAA`,
  });
  const request = (records: unknown[], over: Partial<Request> = {}): Request => ({
    method: 'POST',
    url: API,
    headers: { 'content-type': 'application/json', 'content-length': '12' },
    body: JSON.stringify({ allOrNone: false, records }),
    ...over,
  });
  const answered = (statusCode: number, body: unknown): Answer => ({
    statusCode,
    headers: {},
    body: JSON.stringify(body),
  });

  /** An org that gives `answers` in turn: what each send carried, and what the call came to. */
  async function through(records: unknown[], answers: Array<Answer | Error>) {
    const sends: Request[] = [];
    const given = await takenTogether(
      async (each) => {
        sends.push(each);
        const next = answers.shift();
        if (next === undefined || next instanceof Error)
          throw next ?? new Error('one send too many');
        return next;
      },
      request(records),
      {},
    ).catch((err: unknown) => err as Error);
    const subjects = sends.map(({ body }) =>
      (JSON.parse(String(body)) as { records: Array<{ Subject: string }> }).records.map(
        ({ Subject }) => Subject.replace('Email ', ''),
      ),
    );
    return { given, sends, subjects };
  }

  it('leaves out at each send those the org refused at the one before, and says each at its place', async () => {
    const { given, sends, subjects } = await through([1, 2, 3, 4].map(email), [
      // Some orgs answer a call undone with a status of its own.
      answered(400, [UNDONE, refusal('A_RULE'), UNDONE, UNDONE]),
      answered(200, [UNDONE, UNDONE, refusal('A_TRIGGER')]),
      answered(200, [
        { id: 'one', success: true, errors: [] },
        { id: 'three', success: true, errors: [] },
      ]),
    ]);

    expect(subjects).toEqual([
      ['1', '2', '3', '4'],
      ['1', '3', '4'],
      ['1', '3'],
    ]);
    expect((given as Answer).statusCode).toBe(200);
    expect(JSON.parse((given as Answer).body)).toEqual([
      { id: 'one', success: true, errors: [] },
      refusal('A_RULE'),
      { id: 'three', success: true, errors: [] },
      refusal('A_TRIGGER'),
    ]);
    for (const { body, headers } of sends) {
      expect(headers?.['content-length']).toBe(String(Buffer.byteLength(String(body))));
      expect(headers?.['content-type']).toBe('application/json');
    }
  });

  it('says every email refused when the org undid the call and named none of them', async () => {
    const { given, sends } = await through([1, 2].map(email), [answered(200, [UNDONE, UNDONE])]);

    expect(JSON.parse((given as Answer).body)).toEqual([UNDONE, UNDONE]);
    expect(sends).toHaveLength(1);
  });

  it('gives an error of the whole call as it came', async () => {
    const refused = answered(400, [{ errorCode: 'JSON_PARSER_ERROR' }, { errorCode: 'OTHER' }]);

    const { given } = await through([1, 2].map(email), [refused]);

    expect(given).toBe(refused);
  });

  it('throws what the last send did, which alone may have left an email in the org', async () => {
    const lost = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });

    const { given } = await through([1, 2].map(email), [
      answered(200, [UNDONE, refusal('A_RULE')]),
      lost,
    ]);

    expect(given).toBe(lost);
    expect(whatTheWriteLeft(given)).toBe('may-have-written');
  });

  it.each([
    ['created together', request([1, 2].map(email)), true],
    [
      'upserted by a key',
      request([1, 2].map(email), { method: 'PATCH', url: `${API}/EmailMessage/Key__c` }),
      true,
    ],
    ['one alone', request([email(1)]), false],
    [
      'updated by their ids',
      request(
        [1, 2].map((n) => ({ ...email(n), id: `02s00000000000${n}AAA` })),
        { method: 'PATCH' },
      ),
      false,
    ],
    [
      'of another object',
      request([1, 2].map((n) => ({ ...email(n), attributes: { type: 'Task' } }))),
      false,
    ],
    [
      'asked all or none by their sender',
      request([], { body: JSON.stringify({ allOrNone: true, records: [1, 2].map(email) }) }),
      false,
    ],
    ['read', request([1, 2].map(email), { url: `${API}/EmailMessage` }), false],
  ])('takes the emails %s: %s', (_, call, takes) => {
    expect(goesTogether(call)).toBe(takes);
  });
});

describe('nameTheirTasks', () => {
  it.each([
    ['EmailMessage', [{ Subject: 'One' }, { ActivityId: '00T000000000001AAA' }], true],
    ['emailmessage', [{ ActivityId: '00T000000000001AAA' }], true],
    ['EmailMessage', [{ Subject: 'One', ActivityId: null }, { ActivityId: '' }], false],
    ['EventRelation', [{ ActivityId: '00U000000000001AAA' }], false],
  ])('of %s %j: %s', (objectApiName, rows, does) => {
    expect(nameTheirTasks(objectApiName, rows)).toBe(does);
  });
});
