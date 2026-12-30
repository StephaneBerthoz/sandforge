import { describe, expect, it, vi } from 'vitest';
import type { SyncObjectResult } from '@sandforge/shared';
import { emailRelationUntied } from '../../core/common/emailRelations.js';
import { EmailsAsSent } from '../../core/common/emailsAsSent.js';
import { RowsLeftToThePlatform, leftToThePlatformNote } from '../../core/common/platformRecords.js';
import {
  emailRelationNotes,
  leavesOutTheirAddress,
  tieEmailRelations,
  withEmailRelations,
  writesEmailRelations,
} from './syncEmailRelations.js';
import { SyncRunLinks } from './syncRowPreparation.js';

const INSERT = { objectApiName: 'EmailMessageRelation', operation: 'insert' as const };
const EMAIL = '02s000000000001AAA';
const EMAIL_COPY = '02s000000000901AAA';
const KIM = '003000000000001AAA';
const KIM_COPY = '003000000000901AAA';

type Row = Record<string, unknown>;

const row = (n: number, over: Row = {}): Row => ({
  Id: `0CZ00000000000${n}AAA`,
  EmailMessageId: EMAIL,
  RelationId: KIM,
  RelationType: 'ToAddress',
  RelationAddress: 'kim@example.com',
  ...over,
});

/** The relation the platform wrote with the email's copy for the address of {@link row}. */
const heldBy = (n: number, over: Row = {}): Row =>
  row(n, { Id: `0CZTGT00000000${n}AAA`, EmailMessageId: EMAIL_COPY, RelationId: null, ...over });

const preparedOf = (...rows: Row[]) => ({
  records: rows,
  sourceIds: rows.map(({ Id }) => String(Id)),
  sources: rows,
  unsettled: [],
});

/** The links of a run that wrote the email and its contact. */
function linksOf(...pairs: Array<[string, string]>): SyncRunLinks {
  const links = new SyncRunLinks();
  for (const [source, copy] of pairs) links.noteWritten(source, copy);
  return links;
}
const BOTH: Array<[string, string]> = [
  [EMAIL, EMAIL_COPY],
  [KIM, KIM_COPY],
];

describe('writesEmailRelations', () => {
  it('is for the writes that create one', () => {
    expect(writesEmailRelations(INSERT)).toBe(true);
    expect(writesEmailRelations({ ...INSERT, operation: 'upsert' })).toBe(true);
    expect(writesEmailRelations({ ...INSERT, operation: 'update' })).toBe(false);
    expect(writesEmailRelations({ ...INSERT, objectApiName: 'TaskRelation' })).toBe(false);
  });
});

describe('leavesOutTheirAddress', () => {
  it('is for the writes that create them without the field, the user having left it out', () => {
    const without = { ...INSERT, excludedFields: ['RelationAddress'] };
    expect(leavesOutTheirAddress(without)).toBe(true);
    expect(leavesOutTheirAddress({ ...without, excludedFields: ['RelationType'] })).toBe(false);
    expect(leavesOutTheirAddress({ ...without, operation: 'update' })).toBe(false);
    expect(leavesOutTheirAddress({ ...without, objectApiName: 'EmailMessage' })).toBe(false);
  });
});

describe('tieEmailRelations', () => {
  it('asks the target nothing of a contact the run wrote, but the relations of its email', async () => {
    const query = vi.fn(async (_soql: string) => [heldBy(1)]);
    const leftOut = new RowsLeftToThePlatform();

    const { prepared, said } = await tieEmailRelations({
      config: INSERT,
      prepared: preparedOf(row(1)),
      links: linksOf(...BOTH),
      leftOut,
      query,
    });

    expect(query.mock.calls.map(([soql]) => soql)).toEqual([
      expect.stringContaining(`EmailMessageId IN ('${EMAIL_COPY}')`),
    ]);
    // Its lookups are left as read: the write names the copies itself.
    expect(prepared.records).toEqual([row(1)]);
    expect(said).toBeUndefined();
    expect(leftOut.counts()).toEqual([]);
  });

  it('links to the relation the target ties already, and keeps the pair', async () => {
    const links = linksOf(...BOTH);

    const { prepared, linked, said } = await tieEmailRelations({
      config: INSERT,
      prepared: preparedOf(row(1), row(2, { RelationType: 'CcAddress' })),
      links,
      leftOut: new RowsLeftToThePlatform(),
      query: async () => [
        row(1, { Id: '0CZTGT000000001AAA', EmailMessageId: EMAIL_COPY, RelationId: KIM_COPY }),
        heldBy(2, { RelationType: 'CcAddress' }),
      ],
    });

    expect(prepared.records.map(({ RelationType }) => RelationType)).toEqual(['CcAddress']);
    expect([...linked]).toEqual([['0CZ000000000001AAA', '0CZTGT000000001AAA']]);
    expect(links.targetOf('0CZ000000000001AAA')).toBe('0CZTGT000000001AAA');
    expect(said).toEqual({ linked: 1 });
  });

  it('leaves to the platform the one of an address its email does not hold, in the target or as a simulation would send it', async () => {
    const tied = async (asSent?: EmailsAsSent) => {
      const leftOut = new RowsLeftToThePlatform();
      const { prepared } = await tieEmailRelations({
        config: INSERT,
        prepared: preparedOf(row(1)),
        links: linksOf(...BOTH),
        leftOut,
        query: async (soql) =>
          soql.includes('FROM EmailMessage ')
            ? [{ Id: EMAIL_COPY, ToAddress: 'x@example.com' }]
            : [],
        ...(asSent ? { asSent } : {}),
      });
      return { sent: prepared.records.length, left: leftOut.counts() };
    };

    const left = {
      sent: 0,
      left: [expect.objectContaining({ why: emailRelationUntied('address'), count: 1 })],
    };
    expect(await tied()).toEqual(left);
    expect(await tied(new EmailsAsSent())).toEqual(left);
    const sent = new EmailsAsSent();
    sent.note('EmailMessage', EMAIL_COPY, { Subject: 'Without its recipients' });
    expect(await tied(sent)).toEqual(left);
    sent.note('EmailMessage', EMAIL_COPY, { ToAddress: 'kim@example.com' });
    expect(await tied(sent)).toEqual({ sent: 1, left: [] });
  });

  it('leaves to an upsert the relation it finds by its own id', async () => {
    const { prepared, linked } = await tieEmailRelations({
      config: { ...INSERT, operation: 'upsert' },
      prepared: preparedOf(row(1)),
      links: linksOf(),
      leftOut: new RowsLeftToThePlatform(),
      query: async (soql) => (soql.includes('FROM Contact ') ? [{ Id: KIM }] : [row(1)]),
    });

    expect(prepared.records).toHaveLength(1);
    expect(linked.size).toBe(0);
  });

  it('sends the relations as read, and says so, when the target will not list its own', async () => {
    const { prepared, said } = await tieEmailRelations({
      config: INSERT,
      prepared: preparedOf(row(1)),
      links: linksOf(...BOTH),
      leftOut: new RowsLeftToThePlatform(),
      query: async () => {
        throw new Error('QUERY_TIMEOUT');
      },
    });

    expect(prepared.records).toEqual([row(1)]);
    expect(emailRelationNotes(said)).toEqual([expect.stringContaining('QUERY_TIMEOUT')]);
  });

  it('leaves to the platform those the target does not let be tied', async () => {
    const leftOut = new RowsLeftToThePlatform();
    const query = vi.fn(async () => []);

    const { prepared } = await tieEmailRelations({
      config: INSERT,
      prepared: preparedOf(row(1)),
      links: linksOf(...BOTH),
      leftOut,
      target: { creatable: new Set(['EmailMessageId', 'RelationType']), fields: [] },
      query,
    });

    expect(prepared.records).toEqual([]);
    expect(leftOut.counts().map(({ why, count }) => leftToThePlatformNote(count, why))).toEqual([
      "1 email relation left out: the platform writes them itself, from the email's addresses",
    ]);
    expect(query).not.toHaveBeenCalled();
  });

  it('leaves the rows of another object as they are', async () => {
    const prepared = preparedOf(row(1));
    const tied = await tieEmailRelations({
      config: { ...INSERT, objectApiName: 'TaskRelation' },
      prepared,
      links: linksOf(),
      leftOut: new RowsLeftToThePlatform(),
    });
    expect(tied.prepared).toBe(prepared);
  });
});

describe('what is said of them', () => {
  const result: SyncObjectResult = {
    objectApiName: 'EmailMessageRelation',
    operation: 'insert',
    processed: 1,
    success: 1,
    failed: 0,
    skipped: 1,
    conflictCount: 0,
    errors: ['a note'],
  };

  it('counts those linked among the records left as they are', () => {
    expect(withEmailRelations(result, { linked: 2 })).toMatchObject({
      skipped: 3,
      errors: ['a note', '2 email relations the target ties already, linked to it and not sent'],
    });
    expect(withEmailRelations(result, undefined)).toBe(result);
  });
});
