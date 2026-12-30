/**
 * The writes of a sync that anonymizes, of an object the target follows in
 * the feed of its records: they go through the SOAP API, which is asked for no
 * post, and leave what the same rows leave through REST.
 */
import { describe, expect, it, vi } from 'vitest';

import { restAndSoapOrg } from '../../test/restAndSoapOrg.js';
import { updatesOutOfFeed } from '../dataops/maskingFeed.js';
import { BulkDataWriter } from './BulkDataWriter.js';

const HELD = '006000000000901AAA';
const CONTACT = '003000000000001AAA';

/** An org that holds one opportunity, and the writer of a run into it; `quiet`, one that anonymizes. */
async function run(quiet: boolean) {
  const org = await restAndSoapOrg({
    objectApiName: 'Opportunity',
    fields: [
      { name: 'Name', nillable: false },
      { name: 'ContactId', type: 'reference', updateable: false },
      { name: 'NextStep' },
    ],
    records: [{ Id: HELD, Name: 'Held', ContactId: CONTACT, NextStep: 'Call' }],
  });
  const log = vi.fn();
  const writer = new BulkDataWriter({
    connection: org.conn,
    bulkExecutor: { shouldUseBulkApi: () => false },
    retryConfig: { maxRetries: 0, initialDelay: 0, jitter: false },
    onProgress: vi.fn(),
    log,
    ...(quiet ? { outOfFeed: updatesOutOfFeed(org.conn, org.describe, log) } : {}),
  } as never);
  return { ...org, writer };
}

const ROWS = [
  { Name: 'Without a contact', ContactId: null, NextStep: 'Meet' },
  { Name: 'With one', ContactId: CONTACT, NextStep: null },
  { Name: 'Held', ContactId: null, NextStep: null },
];

describe('the upsert of a run that anonymizes, of a followed object', () => {
  it('creates the opportunities without a primary contact, and empties the one the target holds', async () => {
    const quiet = await run(true);
    const outcomes = await quiet.writer.upsert('Opportunity', 'Name', ROWS, 200);
    expect(outcomes).toMatchObject([
      { success: true, created: true },
      { success: true, created: true },
      { id: HELD, success: true },
    ]);
    expect(quiet.calls).toEqual(['query', 'soap upsert 3']);
    expect(quiet.posts).toEqual([]);

    const standard = await run(false);
    await standard.writer.upsert('Opportunity', 'Name', ROWS, 200);
    expect(standard.calls).toEqual(['rest upsert 3']);
    const holding = (org: typeof quiet) =>
      [...org.held.values()].map(({ Name, ContactId, NextStep }) => [
        ...[Name, ContactId ?? null, NextStep],
      ]);
    expect(holding(quiet)).toEqual(holding(standard));
    expect(holding(quiet)).toEqual([
      ['Held', null, null],
      ['Without a contact', null, 'Meet'],
      ['With one', CONTACT, null],
    ]);
  });
});
