import type { Connection } from 'jsforce';
import { describe, expect, it, vi } from 'vitest';

import { followInFeed, type FollowedOptions } from '../../test/followedOrg.js';
import { updatesOutOfFeed } from './maskingFeed.js';
import { idOf } from './maskingHistory.fixtures.js';

const [C1, C2] = [idOf('003', 1), idOf('003', 2)];
/** A write held to the date its record was read at, which goes through REST. */
const HELD = { condition: { unmodifiedSince: Date.UTC(2027, 0, 1) } };

/** Two contacts, the org following `fields` in their feed, and what a run of it logs. */
function run(options: Partial<FollowedOptions> = {}) {
  const contacts = new Map(
    [C1, C2].map((Id) => [
      Id,
      { Id, LastName: 'Hale', Title: 'Buyer', Phone: '1' } as Record<string, unknown>,
    ]),
  );
  const conn = {
    describe: vi.fn(async (name: string) => ({
      name,
      fields: [
        { name: 'LastName', type: 'string', compoundFieldName: 'Name' },
        { name: 'Title', type: 'string', compoundFieldName: null },
        { name: 'Phone', type: 'phone', compoundFieldName: null },
      ],
    })),
    query: vi.fn(async () => ({ totalSize: 0, done: true, records: [] })),
    destroy: vi.fn(async () => []),
    sobject: () => ({
      update: async (rows: Array<Record<string, unknown>>) =>
        rows.map((sent) => {
          Object.assign(contacts.get(String(sent.Id)) ?? {}, sent);
          return { id: sent.Id, success: true, errors: [] };
        }),
    }),
  };
  const followed = followInFeed(conn, {
    ...{ objectApiName: 'Contact', fields: ['LastName'], recordOf: (id) => contacts.get(id) },
    ...options,
  });
  const logged: string[] = [];
  const updates = updatesOutOfFeed(conn as unknown as Connection, conn.describe, (line) =>
    logged.push(line),
  );
  return { updates, followed, logged };
}

const sent = (values: Record<string, unknown>) => [C1, C2].map((Id) => ({ Id, ...values }));

describe('what the log says of the posts REST makes as a run writes', () => {
  it('is nothing when the org follows the object, and no field that went so', async () => {
    const { updates, followed, logged } = run();
    await updates.update('Contact', sent({ Title: 'Clerk', Phone: '2' }), HELD);
    expect(followed.posts).toEqual([]);
    expect(logged).toEqual([]);
  });

  it('is the fields the posts say, of those that went so', async () => {
    const { updates, followed, logged } = run({ fields: ['LastName', 'Title'] });
    await updates.update('Contact', sent({ Title: 'Clerk', Phone: '2' }), HELD);
    expect(followed.posts).toHaveLength(2);
    expect(logged).toEqual([
      '[WARN] 2 record(s) of Contact updated through REST, which makes a post in their feed of ' +
        'each followed field it changes (Title): a value of theirs is written only if nobody ' +
        'changed them since it was read, which REST alone checks.',
    ]);
  });

  it('is nothing of a post that was there, about a field the run did not send', async () => {
    const { updates, followed, logged } = run();
    const changes = [{ FieldName: 'Contact.LastName', OldValue: 'Roy', NewValue: 'Hale' }];
    followed.post({ ParentId: C1, changes });
    await updates.update('Contact', sent({ Phone: '2' }), HELD);
    expect(logged).toEqual([]);
  });

  it('is looked for again once ten times as many records went so, then said each time they are twice as many', async () => {
    const { updates, followed, logged } = run({ fields: ['Title'] });
    for (let call = 0; call < 9; call++) {
      await updates.update('Contact', sent({ Phone: String(call) }), HELD);
    }
    expect(followed.statements).toHaveLength(1);
    for (let call = 0; call < 11; call++) {
      await updates.update('Contact', sent({ Title: String(call) }), HELD);
    }
    expect(followed.statements).toHaveLength(2);
    expect(logged).toEqual([
      expect.stringMatching(/^\[WARN\] 20 record\(s\) of Contact updated .*\(Title\)/),
      expect.stringMatching(/^\[WARN\] 40 record\(s\) of Contact so far updated .*\(Title\)/),
    ]);
  });

  it('says it may have made some when their feed is not read', async () => {
    const { updates, logged } = run({ readRefused: () => 'INSUFFICIENT_ACCESS: FeedItem' });
    await updates.update('Contact', sent({ Title: 'Clerk' }), HELD);
    expect(logged).toEqual([
      expect.stringContaining(
        'each followed field it changes (which ones it follows was not read: ' +
          'INSUFFICIENT_ACCESS: FeedItem): a value of theirs',
      ),
    ]);
  });
});
