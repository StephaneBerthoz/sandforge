import { describe, expect, it, vi } from 'vitest';
import { BYTES_PER_MB } from '@sandforge/shared';
import { describeOf } from '../../test/largeOrg';
import { fitOrg } from '../../test/fitOrg';
import { paced } from '../../test/runnerPace.js';
import { chooseFitRecords, fitLookupsOf, type FitRecordsInput } from './autopilotFit.js';
import {
  SchemaScanner,
  type AutopilotConnection,
  type FitRow,
  type ObjectDescribeResult,
} from './SchemaScanner.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * A plan of a million records drawn to fit its target: what
 * `sandforge.forge.maxRecordsPerObject` lets a person copy of one object, and
 * no test org holds. The rows are read from a cursor of pages of 2,000, as an
 * org answers one, and drawn whole: how many requests they cost, which are
 * kept, and for how long the draw holds the process, which answers nothing
 * else meanwhile — no stop, no other panel.
 */

const RECORDS = 1_000_000;
const ACCOUNTS = RECORDS / 5;
const PAGE = 2_000;
/** What Salesforce counts a record of either object as. */
const RECORD_BYTES = 2 * 1024;

const account = (n: number): string => `001${String(n + 1).padStart(12, '0')}AAA`;
const contact = (n: number): string => `003${String(n + 1).padStart(12, '0')}AAA`;

/** An org of 200,000 accounts and a million contacts, five of each account far apart in the order of the ids. */
function millionOrg(): { conn: AutopilotConnection; queries: string[]; pages: () => number } {
  const tables: Record<string, { rows: number; row: (n: number) => FitRow }> = {
    Account: { rows: ACCOUNTS, row: (n) => ({ Id: account(n) }) },
    Contact: { rows: RECORDS, row: (n) => ({ Id: contact(n), AccountId: account(n % ACCOUNTS) }) },
  };
  const queries: string[] = [];
  let pages = 0;
  const page = (name: string, from: number) => {
    pages++;
    const { rows, row } = tables[name];
    const to = Math.min(rows, from + PAGE);
    return {
      totalSize: rows,
      done: to === rows,
      ...(to < rows ? { nextRecordsUrl: `${name}-${to}` } : {}),
      records: Array.from({ length: to - from }, (_, i) => row(from + i)),
    };
  };
  const conn = {
    query: async (soql: string) => {
      queries.push(soql);
      return page(/ FROM (\w+)/.exec(soql)?.[1] ?? '', 0);
    },
    queryMore: async (url: string) => page(url.split('-')[0], Number(url.split('-')[1])),
  };
  return { conn: conn as unknown as AutopilotConnection, queries, pages: () => pages };
}

const OBJECTS = ['Account', 'Contact'];

/** The describes of the two objects, their only lookup at each other the contact's account. */
function describes(): Map<string, ObjectDescribeResult> {
  const org = fitOrg({});
  return new Map(
    OBJECTS.map((name) => {
      const described = describeOf(org, name) as ObjectDescribeResult;
      const lookups = described.fields.filter(
        ({ name: field, referenceTo = [] }) => referenceTo.length === 0 || field === 'AccountId',
      );
      return [name, { ...described, fields: lookups }];
    }),
  );
}

/** The most the event loop waits while `run` runs, and how long it takes, in milliseconds. */
async function heldWhile<T>(
  run: () => Promise<T>,
): Promise<{ result: T; held: number; took: number }> {
  const began = performance.now();
  let last = began;
  let held = 0;
  const beat = (): void => {
    const now = performance.now();
    held = Math.max(held, now - last);
    last = now;
  };
  const beating = setInterval(beat, 5);
  try {
    const result = await run();
    beat();
    return { result, held, took: performance.now() - began };
  } finally {
    clearInterval(beating);
  }
}

/**
 * Run as the extension ships, never under Stryker, whose workers it names
 * (STRYKER_MUTATOR_WORKER): instrumented, a million records through counted
 * code take past the time Stryker gives its initial test run.
 */
const describeShipped =
  process.env['STRYKER_MUTATOR_WORKER'] === undefined ? describe : describe.skip;

describeShipped('a plan of a million records drawn to fit its target', () => {
  it(
    'reads each of them once, a page at a time, and keeps the share that fits: spread over the whole order of the ids, none twice, each contact with its account, and the process never held for long',
    async () => {
      const { conn, queries, pages } = millionOrg();
      const objectDescribes = describes();
      const planned = new Map([
        ['Account', ACCOUNTS],
        ['Contact', RECORDS],
      ]);

      const rows = await new SchemaScanner().readFitRows(conn, {
        objectDescribes,
        recordCounts: planned,
        scope: { selected: OBJECTS },
      } as unknown as Parameters<SchemaScanner['readFitRows']>[1]);

      // Their counts alone: a failure would print every row.
      expect(rows.get('Contact')?.length).toBe(RECORDS);
      expect(rows.get('Account')?.length).toBe(ACCOUNTS);
      expect(queries).toHaveLength(2);
      expect(pages()).toBe((RECORDS + ACCOUNTS) / PAGE);

      // Room for three records in ten: an account and its five contacts at a time.
      const room = Math.round((RECORDS + ACCOUNTS) * 0.3);
      const input: FitRecordsInput = {
        order: OBJECTS,
        rows,
        planned,
        lookups: fitLookupsOf(objectDescribes, OBJECTS, OBJECTS),
        parents: new Map(),
        budget: {
          bytes: room * RECORD_BYTES,
          terms: {
            remainingMB: (room * RECORD_BYTES) / BYTES_PER_MB,
            maxMB: 5_000,
            share: 0.8,
            roundingMB: 0.5,
            limitedBy: 'storage',
          },
        },
        room: { perRecord: [], notCounted: [] },
        mode: { share: true },
        walk: async () => {
          throw new Error('A plan with no parent reads none.');
        },
      };
      const { result: chosen, held, took } = await heldWhile(() => chooseFitRecords(input));

      const accounts = chosen.kept.get('Account') ?? [];
      const contacts = chosen.kept.get('Contact') ?? [];
      expect(accounts.length).toBe(room / 6);
      expect(contacts.length).toBe((room / 6) * 5);
      expect(chosen.heldBy).toBe('storage');
      // None twice, each with its account.
      const ids = new Set(accounts.map((row) => row.Id));
      expect(ids.size).toBe(accounts.length);
      expect(new Set(contacts.map((row) => row.Id)).size).toBe(contacts.length);
      expect(contacts.every((row) => ids.has(String(row['AccountId'])))).toBe(true);
      // Spread: as many of each tenth of the ids, not the oldest first.
      const inTenth = Array.from({ length: 10 }, () => 0);
      for (const row of accounts)
        inTenth[Math.floor((Number(row.Id.slice(3, 15)) - 1) / (ACCOUNTS / 10))]++;
      for (const kept of inTenth)
        expect(Math.abs(kept - accounts.length / 10)).toBeLessThanOrEqual(1);
      expect(took).toBeLessThan(paced(30_000));
      expect(held).toBeLessThan(paced(3_000));
    },
    paced(240_000),
  );
});
