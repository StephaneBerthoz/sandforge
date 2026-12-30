import { describe, expect, it, vi } from 'vitest';

import { updateEnvelope } from '../core/connection/updateWithoutPost.js';
import { followInFeed, rowsOfCall, type FollowedOptions } from './followedOrg.js';

const ID = '003000000000001AAA';

/** A contact, and a fake connection that holds it. */
function org(options: Partial<FollowedOptions> = {}) {
  const row: Record<string, unknown> = { Id: ID, FirstName: 'Ada', Phone: '1' };
  const conn: Record<string, unknown> = {
    describe: vi.fn(async (name: string) => ({ name, fields: [] })),
    query: vi.fn(async () => ({ totalSize: 0, done: true, records: [] })),
    destroy: vi.fn(async () => []),
    sobject: () => ({
      update: async (rows: Array<Record<string, unknown>>) =>
        rows.map((sent) => {
          Object.assign(row, sent);
          return { id: sent.Id, success: true, errors: [] };
        }),
    }),
  };
  const followed = followInFeed(conn, {
    ...{ objectApiName: 'Contact', fields: ['FirstName'], recordOf: () => row },
    ...options,
  });
  return {
    row,
    conn: conn as never as Record<string, (...args: never[]) => Promise<never>>,
    followed,
  };
}

describe('followInFeed', () => {
  it('makes a post of what an update changes in a followed field, and answers the reads of it', async () => {
    const { conn, followed } = org();
    const contact = (conn.sobject as never as (name: string) => typeof conn)('Contact');
    await contact.update([{ Id: ID, FirstName: 'Lee', Phone: '2' }] as never);
    await contact.update([{ Id: ID, Phone: '3' }] as never);
    expect(followed.posts).toHaveLength(1);
    const read = await conn.query(
      ('SELECT Id, CommentCount, (SELECT FieldName FROM FeedTrackedChanges) FROM FeedItem ' +
        `WHERE Type = 'TrackedChange' AND ParentId IN ('${ID}') ORDER BY Id LIMIT 1000`) as never,
    );
    expect(read).toMatchObject({
      records: [
        {
          FeedTrackedChanges: {
            records: [{ FieldName: 'Contact.FirstName', OldValue: 'Ada', NewValue: 'Lee' }],
          },
        },
      ],
    });
    expect(await conn.describe('Contact' as never)).toMatchObject({ feedEnabled: true });
    await conn.destroy('FeedItem' as never, [followed.posts[0].Id] as never);
    expect(followed.posts).toEqual([]);
  });

  it('makes none of what a SOAP call that asks for none writes', async () => {
    const { conn, followed, row } = org();
    const call = (body: string): Promise<unknown> =>
      (
        conn as never as {
          _transport: { httpRequest: (request: { body: string }) => Promise<unknown> };
        }
      )._transport.httpRequest({ body });
    const quiet = updateEnvelope('Contact', [{ Id: ID, FirstName: 'A & B', Phone: null }], {
      accessToken: 't',
    });
    expect(rowsOfCall(quiet)).toEqual({
      type: 'Contact',
      rows: [{ Id: ID, FirstName: 'A & B', Phone: null }],
    });
    expect(await call(quiet)).toMatchObject({ statusCode: 200 });
    expect(row).toMatchObject({ FirstName: 'A & B', Phone: null });
    expect(followed.posts).toEqual([]);
    await call(
      quiet.replace('A &amp; B', 'C').replace(/<m:DisableFeed.*?FeedTrackingHeader>/s, ''),
    );
    expect(followed.posts).toHaveLength(1);
  });

  it('refuses a record to be created that names empty a field every record has, or set as it is created', async () => {
    const upsert = vi.fn(async (rows: unknown[]) => rows.map(() => ({ id: ID, success: true })));
    const conn = {
      ...{ describe: vi.fn(), query: vi.fn(), destroy: vi.fn() },
      sobject: () => ({ upsert }),
    };
    followInFeed(conn, {
      ...{ objectApiName: 'Opportunity', fields: ['Name'] },
      recordOf: (id) => (id === ID ? { Id: ID } : undefined),
      idByKey: ({ Name }) => (Name === 'Held' ? ID : undefined),
    });
    const row = { Name: 'New', ContactId: null, OwnerId: null, NextStep: null };
    const transport = (
      conn as never as { _transport: { httpRequest: (r: object) => Promise<{ body: string }> } }
    )._transport;
    const soap = async (sent: object): Promise<string> => {
      const shape = { externalIdField: 'Name' };
      const body = updateEnvelope('Opportunity', [sent as never], { accessToken: 't' }, shape);
      return (await transport.httpRequest({ body })).body;
    };
    expect(await soap(row)).toContain('Required fields are missing: [ContactId, OwnerId]');
    expect(await soap({ ...row, Name: 'Held', ContactId: undefined })).toContain('true</success>');
    // Through REST, the same record is taken.
    const rest = conn.sobject as never as (name: string) => { upsert: typeof upsert };
    expect(await rest('Opportunity').upsert([row])).toMatchObject([{ success: true }]);
  });

  it('refuses the call where the org takes no SOAP call', async () => {
    const { conn, followed } = org({ soap: false });
    const transport = (
      conn as never as { _transport: { httpRequest: (r: object) => Promise<never> } }
    )._transport;
    expect(await transport.httpRequest({ body: '' })).toMatchObject({ statusCode: 500 });
    expect(followed.soapCalls).toHaveLength(1);
  });

  it('refuses one call, or cuts its answer, and a row its own rule does not take', async () => {
    const says = ['SERVER_UNAVAILABLE', 'unread', undefined];
    const { conn, row } = org({
      soapSays: (call) => says[call - 1],
      invalid: ({ FirstName }) => (FirstName === 'Lee' ? 'Not this one' : undefined),
    });
    const transport = (
      conn as never as { _transport: { httpRequest: (r: object) => Promise<{ body: string }> } }
    )._transport;
    const body = updateEnvelope('Contact', [{ Id: ID, FirstName: 'Lee' }], { accessToken: 't' });
    expect((await transport.httpRequest({ body })).body).toContain('sf:SERVER_UNAVAILABLE');
    expect((await transport.httpRequest({ body })).body).toContain('<updateResponse/>');
    expect((await transport.httpRequest({ body })).body).toContain(
      '<message>Not this one</message><statusCode>FIELD_CUSTOM_VALIDATION_EXCEPTION',
    );
    expect(row.FirstName).toBe('Ada');
  });
});
