import { describe, it, expect } from 'vitest';
import { BulkApiManager } from '../core/engine/BulkApiManager.js';
import {
  CURSOR_PAGE,
  graphOfAccounts,
  heapMeter,
  idOf,
  INVOICE_FIELDS,
  invoicesOf,
  ROWS,
  wholeOrgDeps,
} from './forgeMillionRows.js';

const COUNT = CURSOR_PAGE + 3;

/** Every page of a statement, as the source of `count` invoices gives them. */
async function read(count: number, soql: string): Promise<Array<Record<string, unknown>>[]> {
  const pages: Array<Record<string, unknown>>[] = [];
  const { deps } = wholeOrgDeps(count, () => 0);
  for await (const page of deps.queryPages!('src', soql)) pages.push(page);
  return pages;
}

describe('forgeMillionRows', () => {
  it('counts a million accounts in one table', () => {
    const graph = graphOfAccounts();

    expect(graph.nodes.map((node) => [node.objectApiName, node.recordCount])).toEqual([
      ['Account', ROWS],
    ]);
    expect(invoicesOf(COUNT).nodes[0]?.recordCount).toBe(COUNT);
  });

  it('gives the table a page at a time, in the order of the ids, each invoice naming the next', async () => {
    const pages = await read(COUNT, 'SELECT Id, Name, Next__c FROM Invoice__c ORDER BY Id');

    expect(pages.map((page) => page.length)).toEqual([CURSOR_PAGE, 3]);
    const rows = pages.flat();
    expect(rows.map((row) => row['Id'])).toEqual(
      Array.from({ length: COUNT }, (_, n) => idOf('a0S', n)),
    );
    expect(rows.slice(0, -1).every((row, n) => row['Next__c'] === rows[n + 1]?.['Id'])).toBe(true);
    expect(rows.at(-1)?.['Next__c']).toBeNull();
    expect(Object.keys(rows[0]!)).toEqual(INVOICE_FIELDS.map((field) => field.name));
  });

  it('reads on after the id a statement names', async () => {
    const soql = `SELECT Id FROM Invoice__c WHERE Id > '${idOf('a0S', COUNT - 3)}' ORDER BY Id`;

    expect((await read(COUNT, soql)).flat().map((row) => row['Id'])).toEqual([
      idOf('a0S', COUNT - 2),
      idOf('a0S', COUNT - 1),
    ]);
  });

  it('counts what each job wrote, and samples the heap every hundred thousand rows of them', async () => {
    let measures = 0;
    const { deps, sampled } = wholeOrgDeps(ROWS, () => ++measures, { firstId: 5 });
    const options = { bulkManager: new BulkApiManager() };
    const job = Array.from({ length: 60_000 }, (_, n) => ({ Id: idOf('a0T', n) }));

    const first = await deps.bulkWriteRecords!('tgt', 'Invoice__c', 'insert', job, options);
    const second = await deps.bulkWriteRecords!('tgt', 'Invoice__c', 'update', job, options);

    expect(first.answers[0]?.id).toBe(idOf('a0T', 5));
    expect(second.answers[1]?.id).toBe(idOf('a0T', 1));
    expect(sampled).toMatchObject({ inserted: 60_000, updated: 60_000, jobs: 2, rest: 0 });
    expect([sampled.samples, measures]).toEqual([1, 1]);
  });

  it('measures what the heap holds, not what was let go', () => {
    const heapNow = heapMeter();
    const before = heapNow();
    const held = new Float64Array(4 * 1024 * 1024);
    const during = heapNow();

    // 32 MB of numbers held, less the little the measure itself may free.
    expect(during - before).toBeGreaterThan(held.byteLength * 0.9);
  });
});
