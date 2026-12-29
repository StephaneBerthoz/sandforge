import { describe, expect, it, vi } from 'vitest';

import { OrgClock } from '../../core/common/orgClock.js';
import { id } from '../../test/rewindTestOrg.js';
import {
  NotMadeAgain,
  platformRecordsOf,
  type PlatformRecordsOrg,
} from './rewindPlatformRecords.js';
import { Recreated } from './snapshotIndex.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

/*
 * The records the platform wrote among a batch a rewind makes again; the
 * whole path, on the memory org, is in rewindOrg.platformRecords.test.ts.
 */

const RELATION = 'AccountContactRelation';
/** When the rewind began. */
const BEGUN = Date.UTC(2026, 11, 1, 12);
const account = id('001', 1);
const contact = (n: number): string => id('003', n);
const written = (n: number): string => id('07k', n);

const batch = [
  { AccountId: account, ContactId: contact(1), Roles: 'Decision Maker' },
  { AccountId: account, ContactId: contact(2), Roles: 'Influencer' },
];

/** An org that answers every query with `records`. */
const answering = (records: Array<Record<string, unknown>>) => {
  const query = vi.fn(async () => ({ done: true, records }));
  return { query, queryMore: vi.fn() } as unknown as PlatformRecordsOrg & {
    query: typeof query;
  };
};

describe('platformRecordsOf', () => {
  const direct = [{ Id: written(1), AccountId: account, ContactId: contact(1) }];

  it('asks the org nothing of an object the platform writes no record of', async () => {
    const org = answering([]);
    const theirs = await platformRecordsOf(
      org,
      'Case',
      [{ Subject: 'Help' }],
      Recreated.none,
      BEGUN,
    );

    expect(org.query).not.toHaveBeenCalled();
    expect(theirs.others(['a'])).toEqual(['a']);
  });

  it('sets the platform’s relation apart from those an insert makes, each answer at its record’s place', async () => {
    const theirs = await platformRecordsOf(
      answering(direct),
      RELATION,
      batch,
      Recreated.none,
      BEGUN,
    );

    expect(theirs.others(batch)).toEqual([batch[1]]);
    expect(theirs.among([{ success: true, id: written(2) }])).toEqual([
      { success: true, id: written(1) },
      { success: true, id: written(2) },
    ]);
    expect(theirs.holds(written(1))).toBe(true);
    expect(theirs.holds(written(2))).toBe(false);
  });

  it('gives values back to a relation whose contact the pass made, and leaves another to the pass that keeps its values first', async () => {
    const theirs = await platformRecordsOf(
      answering(direct),
      RELATION,
      batch,
      Recreated.none,
      BEGUN,
    );

    expect(theirs.values(['Roles'], () => true)).toEqual([
      { Id: written(1), Roles: 'Decision Maker' },
    ]);
    expect(theirs.values(['Roles'], () => false)).toEqual([]);
    expect(theirs.values([], () => true)).toEqual([]);
  });

  it('inserts only the records the platform did not write, the journal told of them first', async () => {
    const theirs = await platformRecordsOf(
      answering(direct),
      RELATION,
      batch,
      Recreated.none,
      BEGUN,
    );
    const told: string[][] = [];
    const wrote = vi.fn(async () => undefined);
    const writer = {
      create: vi.fn(async () => {
        expect(told).toEqual([['07k000000000099AAA']]);
        return [{ success: true, id: written(2) }];
      }),
      update: vi.fn(),
    };

    const answers = await theirs.create(writer, ['07k000000000098AAA', '07k000000000099AAA'], {
      recreating: async (_object, ids) => void told.push([...ids]),
      wrote,
    });

    expect(writer.create).toHaveBeenCalledWith(RELATION, [batch[1]]);
    // What it made is named after it: nothing more is to say.
    expect(wrote).not.toHaveBeenCalled();
    expect(answers).toEqual([
      { success: true, id: written(1) },
      { success: true, id: written(2) },
    ]);
  });

  it.each([
    ['refused every record', [{ success: false, errors: [{ message: 'refused' }] }], 1],
    ['was never reached', Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }), 1],
    ['lost its answer', Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }), 0],
  ])(
    'says the insert over once the org %s, unless it may have written',
    async (_what, answer, said) => {
      const theirs = await platformRecordsOf(
        answering([]),
        RELATION,
        [batch[1]],
        Recreated.none,
        BEGUN,
      );
      const wrote = vi.fn(async () => undefined);
      const writer = {
        create: async () => {
          if (answer instanceof Error) throw answer;
          return answer;
        },
        update: vi.fn(),
      };

      await theirs
        .create(writer, ['07k000000000099AAA'], { recreating: async () => undefined, wrote })
        .catch((err: unknown) => expect(err).toBe(answer));

      expect(wrote).toHaveBeenCalledTimes(said);
    },
  );

  it('sends no insert when the platform wrote every record of the batch', async () => {
    const both = [...direct, { Id: written(2), AccountId: account, ContactId: contact(2) }];
    const theirs = await platformRecordsOf(answering(both), RELATION, batch, Recreated.none, BEGUN);
    const writer = { create: vi.fn(), update: vi.fn() };

    const answers = await theirs.create(writer, ['a', 'b'], {
      recreating: async () => undefined,
      wrote: async () => undefined,
    });

    expect(writer.create).not.toHaveBeenCalled();
    expect(answers.map((answer) => answer?.id)).toEqual([written(1), written(2)]);
  });

  it('gives the platform’s records their values, and says what the org refused of it', async () => {
    const theirs = await platformRecordsOf(
      answering(direct),
      RELATION,
      batch,
      Recreated.none,
      BEGUN,
    );
    const query = vi.fn(async () => ({ totalSize: 0, records: [] }));
    const clock = new OrgClock({});
    const writer = {
      query,
      update: vi.fn(async () => [
        {
          success: false,
          errors: [{ statusCode: 'INVALID_FIELD', message: 'Roles is not valid' }],
        },
      ]),
    };

    expect(await theirs.giveValues(writer, ['Roles'], () => true, clock)).toEqual([
      'INVALID_FIELD: Roles is not valid',
    ]);
    expect(writer.update).toHaveBeenCalledWith(
      RELATION,
      [{ Id: written(1), Roles: 'Decision Maker' }],
      undefined,
    );
    writer.update.mockClear();
    query.mockClear();
    expect(await theirs.giveValues(writer, ['Roles'], () => false, clock)).toEqual([]);
    expect(writer.update).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
  });

  it('leaves the platform’s direct relation out of what the undo deletes, which goes with its contact', async () => {
    const theirs = await platformRecordsOf(
      answering(direct),
      RELATION,
      batch,
      Recreated.none,
      BEGUN,
    );
    const pairs = [
      { objectApiName: RELATION, from: id('07k', 8), to: written(1) },
      { objectApiName: RELATION, from: id('07k', 9), to: written(2) },
    ];

    expect(theirs.journaled(pairs)).toEqual([{ from: id('07k', 9), id: written(2) }]);
  });

  it('has the undo delete the platform’s contact role, which would hold its opportunity', async () => {
    const roles = [{ OpportunityId: id('006', 1), ContactId: contact(1), Role: 'Decision Maker' }];
    const made = Recreated.of([{ from: id('006', 9), to: id('006', 1) }]);
    // Made by the same user in the same second as its opportunity: the platform's.
    const stamped = { CreatedDate: '2026-12-01T10:00:00.000Z', CreatedById: id('005', 1) };
    const org = {
      query: vi.fn(async (soql: string) => ({
        done: true,
        records: soql.startsWith('SELECT Id, ContactId FROM Opportunity')
          ? [{ Id: id('006', 1), ContactId: contact(1) }]
          : [
              {
                Id: id('00K', 1),
                OpportunityId: id('006', 1),
                ContactId: contact(1),
                IsPrimary: true,
                ...stamped,
                Opportunity: stamped,
              },
            ],
      })),
      queryMore: vi.fn(),
    } as unknown as PlatformRecordsOrg;
    const theirs = await platformRecordsOf(org, 'OpportunityContactRole', roles, made, BEGUN);
    const pair = { objectApiName: 'OpportunityContactRole', from: id('00K', 9), to: id('00K', 1) };

    expect(theirs.holds(id('00K', 1))).toBe(true);
    expect(theirs.journaled([pair])).toEqual([{ from: id('00K', 9), id: id('00K', 1) }]);
  });

  it('leaves out a relation that already stands for a record of the checkpoint', async () => {
    const made = Recreated.of([{ from: id('07k', 9), to: written(1) }]);
    const theirs = await platformRecordsOf(answering(direct), RELATION, batch, made, BEGUN);

    expect(theirs.others(batch)).toEqual(batch);
  });

  it('has the whole batch inserted when the org would not say, with why', async () => {
    const org = answering([]);
    org.query.mockRejectedValue(new Error('No such column'));
    const theirs = await platformRecordsOf(org, RELATION, batch, Recreated.none, BEGUN);

    expect(theirs.others(batch)).toEqual(batch);
    expect(theirs.unread).toContain('No such column');
  });
});

describe('NotMadeAgain', () => {
  const event = (n: number, flags: Record<string, unknown> = {}): Record<string, unknown> => ({
    Id: id('00U', n),
    Subject: 'Visit',
    ...flags,
  });

  it('takes the copies of an event and the row of a series out of a page, and says each once', () => {
    const notes = ['said before'];
    const notMade = new NotMadeAgain(notes);
    const first = [event(1), event(2, { IsChild: true }), event(3, { IsRecurrence: true })];
    const second = [event(4, { IsChild: true }), event(5)];

    expect(notMade.takeOut('Event', first)).toBe(2);
    expect(notMade.takeOut('Event', second)).toBe(1);

    expect(first.map((row) => row.Id)).toEqual([id('00U', 1)]);
    expect(second.map((row) => row.Id)).toEqual([id('00U', 5)]);
    expect(notes[0]).toBe('said before');
    expect(notes.slice(1)).toEqual([
      expect.stringMatching(/^Event: 2 copies in invitees' calendars/),
      expect.stringMatching(/^Event: 1 series/),
    ]);
  });

  it('has an event made again go without the pattern of its series', () => {
    const rows = [event(1, { Recurrence2PatternText: 'RRULE:FREQ=DAILY;COUNT=3' })];

    expect(new NotMadeAgain([]).takeOut('Event', rows)).toBe(0);
    expect(rows).toEqual([event(1)]);
  });

  it('leaves the records of another object as they were, and says nothing', () => {
    const notes: string[] = [];
    const rows = [{ Id: id('001', 1), IsChild: true }];

    expect(new NotMadeAgain(notes).takeOut('Account', rows)).toBe(0);
    expect(rows).toEqual([{ Id: id('001', 1), IsChild: true }]);
    expect(notes).toEqual([]);
  });
});

describe('the relations of an email made again', () => {
  const EMAIL_RELATION = 'EmailMessageRelation';
  const email = id('02s', 1);
  const relationId = (n: number): string => id('0Rl', n);
  const by = (values: Record<string, unknown>): Record<string, unknown> => ({
    EmailMessageId: email,
    RelationType: 'ToAddress',
    ...values,
  });

  /** An org whose email the platform tied to `held` as it was made, and lists `listed` in its To. */
  const emailOrg = (
    held: Array<{ n: number; address: string; tiedTo?: string }>,
    listed: readonly string[] = [],
    madeAt = '2026-12-01T12:00:05.000+0000',
  ) => {
    const query = vi.fn(async (soql: string) => ({
      done: true,
      records: soql.includes(` FROM ${EMAIL_RELATION} `)
        ? held.map(({ n, address, tiedTo }) => ({
            Id: relationId(n),
            EmailMessageId: email,
            RelationType: 'ToAddress',
            RelationAddress: address,
            RelationId: tiedTo ?? null,
            CreatedDate: madeAt,
          }))
        : [{ Id: email, ToAddress: listed.join('; ') }],
    }));
    return { query, queryMore: vi.fn() } as unknown as PlatformRecordsOrg;
  };

  it.each([
    ['goes before its email as the rewind that made it is undone', '12:00:05', [relationId(1)]],
    ['stays as a rewind that found it there is undone', '11:59:00', []],
  ])('takes the one the platform wrote for an address, which %s', async (_what, time, gone) => {
    const madeAt = `2026-12-01T${time}.000+0000`;
    const org = emailOrg([{ n: 1, address: 'desk@example.com' }], [], madeAt);
    const relations = [by({ RelationAddress: 'desk@example.com' })];

    const theirs = await platformRecordsOf(org, EMAIL_RELATION, relations, Recreated.none, BEGUN);

    expect(theirs.others(relations)).toEqual([]);
    expect(theirs.holds(relationId(1))).toBe(true);
    const pair = { objectApiName: EMAIL_RELATION, from: relationId(9), to: relationId(1) };
    expect(theirs.journaled([pair])).toEqual(
      gone.map((made) => ({ from: relationId(9), id: made })),
    );
    // Nothing of a relation changes once made: no value is given back.
    expect(theirs.values(['RelationType'], () => true)).toEqual([]);
  });

  it('sends each of two contacts of one address with it, as the email holds it', async () => {
    const org = emailOrg([{ n: 1, address: 'desk@example.com' }]);
    const relations = [1, 2].map((n) =>
      by({ RelationId: contact(n), RelationAddress: 'Desk@example.com' }),
    );

    const theirs = await platformRecordsOf(org, EMAIL_RELATION, relations, Recreated.none, BEGUN);

    expect(theirs.others(relations)).toEqual(relations);
  });

  it('does not send the one of an address the email does not hold, and says why', async () => {
    const org = emailOrg([], ['grace@example.com']);
    const relations = [
      by({ RelationId: contact(1), RelationAddress: 'old@example.com' }),
      by({ RelationId: contact(2), RelationAddress: 'grace@example.com' }),
    ];
    const theirs = await platformRecordsOf(org, EMAIL_RELATION, relations, Recreated.none, BEGUN);
    const writer = {
      create: vi.fn(async (_object: string, records: unknown[]) =>
        records.map((_, at) => ({ success: true, id: relationId(50 + at) })),
      ),
      update: vi.fn(),
    };
    const told: string[][] = [];

    const answers = await theirs.create(writer, [relationId(8), relationId(9)], {
      recreating: async (_object, ids) => void told.push([...ids]),
      wrote: async () => undefined,
    });

    expect(writer.create.mock.calls).toEqual([[EMAIL_RELATION, [relations[1]]]]);
    expect(told).toEqual([[relationId(9)]]);
    expect(answers).toEqual([
      { success: false, error: CANNOT },
      { success: true, id: relationId(50) },
    ]);
  });

  const CANNOT =
    'The email in the org does not hold the address of this relation, and Salesforce takes no new ' +
    'one on an email already saved: the relation cannot be made again.';

  it('says how to have it of an email a rewind made again without an address the checkpoint holds of it, and of no other', async () => {
    const [remade, lacking] = [id('02s', 7), id('02s', 8)];
    const org = emailOrg([], []);
    const lists = (rows: string[]) => rows.map((Id) => ({ Id, ToAddress: null }));
    vi.mocked(org.query).mockImplementation(async (soql) => ({
      done: true,
      records: soql.includes(` FROM ${EMAIL_RELATION} `) ? [] : lists([email, remade, lacking]),
    }));
    const made = Recreated.of([
      { from: id('02s', 5), to: remade },
      { from: id('02s', 6), to: lacking },
    ]);
    const heldOf = vi.fn(async () => [
      { Id: remade, ToAddress: 'Old <Old@example.com>; grace@example.com' },
      { Id: lacking, ToAddress: null },
    ]);
    const relations = [email, remade, lacking].map((EmailMessageId) =>
      by({ EmailMessageId, RelationId: contact(1), RelationAddress: 'old@example.com' }),
    );
    const errorsWith = async (emails: {
      heldOf: () => Promise<Array<Record<string, unknown>>>;
    }) => {
      const theirs = await platformRecordsOf(org, EMAIL_RELATION, relations, made, BEGUN, emails);
      const never = { create: vi.fn(), update: vi.fn() };
      const journal = { recreating: async () => undefined, wrote: async () => undefined };
      const answers = await theirs.create(never, [], journal);
      expect(never.create).not.toHaveBeenCalled();
      return answers.map((answer) => answer?.error);
    };

    expect(await errorsWith({ heldOf })).toEqual([
      CANNOT,
      'The email in the org does not hold the address of this relation, and Salesforce takes no ' +
        'new one on an email already saved. A rewind made that email again without it. To have ' +
        'it, let the user who rewinds read and write the addresses of emails (FromAddress, ' +
        'ToAddress, CcAddress, BccAddress), delete that email and empty it from the recycle bin, ' +
        'then rewind again: it is made with the addresses the checkpoint holds of it. The ' +
        'content of its attachments is lost, as no checkpoint holds it.',
      CANNOT,
    ]);
    expect(heldOf).toHaveBeenCalledExactlyOnceWith([remade, lacking], made);

    // What the checkpoint holds of them not read, no email is said to be made with it.
    const unread = { heldOf: async () => Promise.reject(new Error('damaged')) };
    expect(await errorsWith(unread)).toEqual([CANNOT, CANNOT, CANNOT]);
  });

  it.each([
    ['INVALID_EMAIL_ADDRESS', 'Example does not have an accessible email address', ['ToAddress']],
    ['INVALID_OPERATION', 'operation is not allowed', []],
    ['INSUFFICIENT_ACCESS_OR_READONLY', 'Modifiable seulement en brouillon', ['ToAddress']],
  ])(
    'sends the relations refused for one of them again without it, which alone is refused: %s',
    async (statusCode, message, fields) => {
      // The email lists each address: the org alone knows which it does not take.
      const org = emailOrg([], ['desk@example.com']);
      const relations = [1, 2, 3, 4].map((n) =>
        by({ RelationId: contact(n), RelationAddress: 'desk@example.com' }),
      );
      const theirs = await platformRecordsOf(org, EMAIL_RELATION, relations, Recreated.none, BEGUN);
      const refusal = { success: false, errors: [{ statusCode, message, fields }] };
      const writer = {
        create: vi.fn(async (_object: string, records: Array<Record<string, unknown>>) =>
          records.some(({ RelationId }) => RelationId === contact(3))
            ? records.map(() => refusal)
            : records.map(({ RelationId }) => ({
                success: true,
                id: `made ${String(RelationId)}`,
              })),
        ),
        update: vi.fn(),
      };
      const wrote = vi.fn(async () => undefined);

      const answers = await theirs.create(
        writer,
        relations.map((_, at) => relationId(at + 1)),
        { recreating: async () => undefined, wrote },
      );

      // Told over by none of its calls: what they made is named after them.
      expect(wrote).not.toHaveBeenCalled();

      expect(answers.map((answer) => answer?.id)).toEqual([
        `made ${contact(1)}`,
        `made ${contact(2)}`,
        undefined,
        `made ${contact(4)}`,
      ]);
      expect(answers[2]).toMatchObject({
        success: false,
        error: `${statusCode}: ${message}`,
      });
    },
  );

  it.each([
    ['never reached the org', 'ECONNREFUSED'],
    ['lost its answer', 'ECONNRESET'],
  ])(
    'answers with the relations made before a call that %s, and with what it threw of the others',
    async (_what, code) => {
      const org = emailOrg([], ['desk@example.com']);
      const relations = [1, 2, 3, 4].map((n) =>
        by({ RelationId: contact(n), RelationAddress: 'desk@example.com' }),
      );
      const theirs = await platformRecordsOf(org, EMAIL_RELATION, relations, Recreated.none, BEGUN);
      const lost = Object.assign(new Error('the second half'), { code });
      const writer = {
        create: vi.fn(async (_object: string, records: Array<Record<string, unknown>>) => {
          if (records.length === 4) {
            return records.map(() => ({
              success: false,
              errors: [{ statusCode: 'INVALID_EMAIL_ADDRESS', message: 'no address' }],
            }));
          }
          if (records.some(({ RelationId }) => RelationId === contact(3))) throw lost;
          return records.map((_, at) => ({ success: true, id: relationId(50 + at) }));
        }),
        update: vi.fn(),
      };
      const wrote = vi.fn(async () => undefined);

      const answers = await theirs.create(
        writer,
        relations.map((_, at) => relationId(at + 1)),
        { recreating: async () => undefined, wrote },
      );

      expect(answers).toEqual([
        { success: true, id: relationId(50) },
        { success: true, id: relationId(51) },
        { success: false, error: 'the second half', lost },
        { success: false, error: 'the second half', lost },
      ]);
      // The rewind names the two it made, and that says the insert over.
      expect(wrote).not.toHaveBeenCalled();
    },
  );

  it('sends the records of another object once, whatever they are refused for', async () => {
    const theirs = await platformRecordsOf(
      answering([]),
      'Contact',
      [{ LastName: 'One' }, { LastName: 'Two' }],
      Recreated.none,
      BEGUN,
    );
    const writer = {
      create: vi.fn(async (_object: string, records: unknown[]) =>
        records.map(() => ({
          success: false,
          errors: [{ statusCode: 'INVALID_EMAIL_ADDRESS', message: 'Email: not an address' }],
        })),
      ),
      update: vi.fn(),
    };

    const answers = await theirs.create(writer, [contact(1), contact(2)], {
      recreating: async () => undefined,
      wrote: async () => undefined,
    });

    expect(writer.create).toHaveBeenCalledTimes(1);
    expect(answers.map((answer) => answer?.success)).toEqual([false, false]);
  });
});
