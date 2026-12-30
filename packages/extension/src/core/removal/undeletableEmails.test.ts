import { describe, expect, it, vi } from 'vitest';
import { removalReasonWords, rowNoteWords } from '@sandforge/shared';
import {
  emailNobodyDeletes,
  emailsSaidOnce,
  refusedForAnUnknown,
  sentApart,
  undeletableEmailsOf,
} from './undeletableEmails.js';

const UNKNOWN = 'UNKNOWN_EXCEPTION: An unknown exception has occurred.';
const idOf = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const email = (n: number): string => idOf('02s', n);
const HERE = idOf('00T', 1);
const ELSEWHERE = idOf('00T', 2);

/** An org that refuses a whole call for one of the records it holds `beyond` a delete. */
function orgWith(beyond: readonly string[]) {
  const calls: string[][] = [];
  return {
    calls,
    send: async (ids: string[]): Promise<string[]> => {
      calls.push(ids);
      return ids.map(() => (ids.some((id) => beyond.includes(id)) ? UNKNOWN : 'deleted'));
    },
  };
}

/** Delete `ids` in one call, then apart; `known`, the emails a read of the org names. */
async function deleted(
  ids: readonly string[],
  beyond: readonly string[],
  known: readonly string[] = beyond,
  { most = 100, triedLater = false } = {},
) {
  const org = orgWith(beyond);
  let left = most;
  const { answers, emails } = await sentApart(ids, await org.send([...ids]), {
    unknown: refusedForAnUnknown,
    send: org.send,
    emailsOf: async (asked) =>
      new Map(asked.filter((id) => known.includes(id)).map((id) => [id, id])),
    mayCall: () => left-- > 0,
    triedLater,
  });
  return { answers, emails, calls: org.calls.slice(1) };
}

describe('sentApart', () => {
  const ids = [1, 2, 3, 4, 5].map(email);

  it('sends the others in one call, and alone the email the read names', async () => {
    const { answers, emails, calls } = await deleted(ids, [ids[1]]);

    expect(answers).toEqual(['deleted', UNKNOWN, 'deleted', 'deleted', 'deleted']);
    expect([...emails]).toEqual([[ids[1], ids[1]]]);
    expect(calls).toEqual([[ids[0], ids[2], ids[3], ids[4]], [ids[1]]]);
  });

  it('finds the one that holds the rest by halves when no read names it', async () => {
    const { answers, emails, calls } = await deleted(ids, [ids[4]], []);

    expect(answers).toEqual(['deleted', 'deleted', 'deleted', 'deleted', UNKNOWN]);
    expect(emails.size).toBe(0);
    expect(calls).toEqual([[ids[0], ids[1], ids[2]], [ids[3], ids[4]], [ids[3]], [ids[4]]]);
  });

  it('deletes one a read names by mistake: it goes on its own', async () => {
    const { answers, emails } = await deleted(ids, [ids[0]], [ids[0], ids[2]]);

    expect(answers).toEqual([UNKNOWN, 'deleted', 'deleted', 'deleted', 'deleted']);
    expect([...emails.keys()]).toEqual([ids[0]]);
  });

  it('leaves to a later try the records no email is known for', async () => {
    const unknown = await deleted(ids, [ids[4]], [], { triedLater: true });
    expect(unknown.calls).toEqual([]);

    const known = await deleted(ids, [ids[4]], [ids[4]], { triedLater: true });
    expect(known.calls).toEqual([ids.slice(0, 4), [ids[4]]]);
  });

  it('sends nothing more once it may not, and a record on its own once', async () => {
    const stopped = await deleted(ids, [ids[1]], [], { most: 1 });
    expect(stopped.calls).toEqual([[ids[0], ids[1], ids[2]]]);
    expect(stopped.answers).toEqual([UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN]);

    const alone = await deleted([ids[0]], [ids[0]]);
    expect(alone.calls).toEqual([]);
    expect([...alone.emails.keys()]).toEqual([ids[0]]);
  });

  it('asks nothing of a call no unknown exception refused', async () => {
    const emailsOf = vi.fn();
    const answers = ['deleted', 'DELETE_FAILED: associated with cases'];

    const told = await sentApart([ids[0], ids[1]], answers, {
      unknown: refusedForAnUnknown,
      send: vi.fn(),
      emailsOf,
      mayCall: () => true,
    });

    expect(told.answers).toEqual(answers);
    expect(emailsOf).not.toHaveBeenCalled();
  });
});

describe('undeletableEmailsOf', () => {
  /** An org of one task, its emails and relations answered as asked. */
  const orgOf = (answers: Record<string, Array<Record<string, unknown>>>) =>
    vi.fn(async (soql: string, options?: { scanAll?: boolean }) => {
      if (soql.includes('FROM Task ')) {
        expect(options).toEqual({ scanAll: true });
        return { records: soql.includes(HERE) ? [{ Id: HERE }] : [] };
      }
      const [, rows = []] = Object.entries(answers).find(([asked]) => soql.includes(asked)) ?? [];
      return { records: rows };
    });

  it('names the email whose task the org does not hold, and no other', async () => {
    const query = orgOf({
      'WHERE Id IN': [
        { Id: email(1), ActivityId: ELSEWHERE },
        { Id: email(2), ActivityId: HERE },
        { Id: email(3), ActivityId: null },
      ],
    });

    const found = await undeletableEmailsOf(query, 'EmailMessage', [1, 2, 3].map(email));

    expect([...found]).toEqual([[email(1), email(1)]]);
  });

  it.each([
    ['Case', '500', 'WHERE ParentId IN', (id: string) => ({ ParentId: id })],
    [
      'Account',
      '001',
      'WHERE Parent.AccountId IN',
      (id: string) => ({ Parent: { AccountId: id } }),
    ],
    [
      'Contact',
      '003',
      'WHERE Parent.ContactId IN',
      (id: string) => ({ Parent: { ContactId: id } }),
    ],
    ['Opportunity', '006', 'WHERE RelatedToId IN', (id: string) => ({ RelatedToId: id })],
  ])('names the email behind a %s', async (objectApiName, prefix, asked, on) => {
    const [held, free] = [idOf(prefix, 1), idOf(prefix, 2)];
    const query = orgOf({
      [asked]: [
        { Id: email(1), ActivityId: ELSEWHERE, ...on(held) },
        { Id: email(2), ActivityId: HERE, ...on(free) },
      ],
    });

    const found = await undeletableEmailsOf(query, objectApiName, [held, free]);

    expect([...found]).toEqual([[held, email(1)]]);
  });

  it('names the email a contact is a recipient of', async () => {
    const contact = idOf('003', 1);
    const query = orgOf({
      'FROM EmailMessageRelation': [
        { Id: idOf('0CZ', 1), EmailMessageId: email(1), RelationId: contact },
      ],
      'WHERE Id IN': [{ Id: email(1), ActivityId: ELSEWHERE }],
    });

    expect([...(await undeletableEmailsOf(query, 'Contact', [contact]))]).toEqual([
      [contact, email(1)],
    ]);
  });

  it('names none when the org would not say which tasks it holds', async () => {
    const query = vi.fn(async (soql: string) => {
      if (soql.includes('FROM Task ')) throw new Error('QUERY_TIMEOUT');
      return { records: [{ Id: email(1), ActivityId: ELSEWHERE }] };
    });

    expect((await undeletableEmailsOf(query, 'EmailMessage', [email(1)])).size).toBe(0);
  });
});

describe('what is said of them', () => {
  it('names one email, in words a page says in its own language', () => {
    const said = emailNobodyDeletes(email(1));

    expect(said).toContain(`the email ${email(1)}`);
    expect(said).toContain('Only Salesforce Support can delete it');
    expect(rowNoteWords(said)).toMatchObject({
      key: 'common.rowNote.emailNobodyDeletes',
      params: { email: email(1) },
    });
    expect(refusedForAnUnknown(said)).toBe(false);
  });

  it('says several in one reason, five named, at the place of the first', () => {
    const said = emailsSaidOnce([
      'before',
      ...[1, 2, 3, 4, 5, 6, 7].map(email).map(emailNobodyDeletes),
      'after',
    ]);

    expect(said).toHaveLength(3);
    expect([said[0], said[2]]).toEqual(['before', 'after']);
    expect(removalReasonWords(said[1])).toEqual({
      key: 'removalReasons.emailsNobodyDeletes',
      params: { count: 7, emails: `${[1, 2, 3, 4, 5].map(email).join(', ')} and 2 more` },
    });
    expect(emailsSaidOnce([emailNobodyDeletes(email(1)), 'x'])).toEqual([
      emailNobodyDeletes(email(1)),
      'x',
    ]);
  });
});
