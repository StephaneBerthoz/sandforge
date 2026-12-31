import { describe, it, expect, vi } from 'vitest';
import { canonicalRecordId } from '../../core/common/existingRecordMatch.js';
import {
  IN_FLIGHT_LEAD_MS,
  IN_FLIGHT_TRAIL_MS,
  callsInFlight,
  externalIdKey,
  fingerprintFields,
  heardAnswersOf,
  inFlightLines,
  inFlightTargetOf,
  openCallsOf,
  rowsUnansweredIn,
  rowsSentIn,
  reconcileInFlight,
  rowFingerprint,
  uncertainRows,
  unnamedUncertainRows,
  unreachableAfter,
  type InFlightTarget,
} from './ForgeInFlight.js';
import { CUT_OFF_TAG, ForgeRunStore, memoryRunFile } from './ForgeRunStore.js';
import { insertCallsIn } from './insertCallJournal.js';
import { buildBulkCsv } from '../../core/engine/bulkCsv.js';
import { tellOneMoreSend } from '../../core/engine/sameSentTwice.js';
import type { JobResultsRead } from '../../core/engine/ingestJobRead.js';
import type { JsforceIngestJobResults } from '../../core/engine/BulkApiExecutor.js';
import type { Connection } from 'jsforce';
import { clockLine } from './journalClock.js';
import { JournalPart } from './journalRecords.js';
import type { OtherRun } from './runsBesideCalls.js';
import { memoryJournalKey } from './journalKey.js';

/** An id of `prefix`, the `n`-th, its checksum right. */
function idOf(prefix: string, n: number): string {
  const id = canonicalRecordId(`${prefix}${String(n).padStart(11, '0')}`);
  if (!id) throw new Error('no id');
  return id;
}
const source = (n: number): string => idOf('003S', n);
const target = (n: number): string => idOf('003T', n);
/** The key of the journals held in memory: what a run of this version prints its rows under. */
const KEY = memoryJournalKey().read();
const USER = idOf('005U', 1);

const SENT_AT = '2026-10-20T10:00:00.000Z';
/** The head of a run's journal that read no clock of the org. */
const UNDATED = `${JSON.stringify({ run: { journalId: 'j', targetOrgId: 'org', startedAt: SENT_AT } })}\n`;
/** The head of a run's journal, with the org's clock as the run read it: this machine's. */
const HEAD = `${UNDATED}${JSON.stringify(['q', SENT_AT, 0])}\n`;

/** A contact as a call sends it, and as the target holds it once written. */
function contact(n: number): Record<string, unknown> {
  return {
    LastName: `Marked ${n}`,
    Email: `person${n}@example.com.invalid`,
    AccountId: idOf('001T', n % 3),
    HasOptedOutOfEmail: false,
  };
}

/**
 * A journal whose run wrote `written` contacts in a call that was answered,
 * then sent `inFlight` more in a call the journal names no answer of — the
 * process killed while it was under way.
 */
function journalOf(
  written: number[],
  inFlight: number[],
  {
    answered = false,
    head = HEAD,
    key = KEY,
  }: { answered?: boolean; head?: string; key?: string | 'none' } = {},
): string {
  const disk = memoryRunFile(head);
  const store = ForgeRunStore.open(disk);
  store.beginPart(new Date(SENT_AT));
  const sendCall = (rows: number[]): string => {
    const payloads = rows.map(contact);
    const fields = fingerprintFields(payloads);
    return store.sent(
      'Contact',
      fields,
      rows.map((n, i) => ({
        sourceId: source(n),
        fingerprint: rowFingerprint(payloads[i], fields, key === 'none' ? undefined : key),
      })),
      new Date(SENT_AT),
    );
  };
  if (written.length > 0) {
    const first = sendCall(written);
    for (const n of written) store.setMapping('created', source(n), target(n), 'Contact');
    store.answered(first);
  }
  const second = sendCall(inFlight);
  if (answered) store.answered(second);
  store.flush();
  return disk.text();
}

/** When the org saved the records of the call: one save, two seconds after it went. */
const SAVED = {
  CreatedDate: '2026-10-20T10:00:02.000+0000',
  SystemModstamp: '2026-10-20T10:00:02.000+0000',
};

/**
 * A target holding `records`, each created by the run's user, in the save of
 * the call unless one says otherwise, answering a query in one page.
 */
function targetHolding(
  records: Array<Record<string, unknown>>,
  options: { fails?: string; serverTime?: string } = {},
): InFlightTarget & { queries: string[] } {
  const queries: string[] = [];
  return {
    queries,
    queryPages: (soql: string) =>
      (async function* page() {
        queries.push(soql);
        if (options.fails) throw new Error(options.fails);
        yield records.map((record) => ({ ...SAVED, ...record }));
      })(),
    userId: vi.fn(async () => USER),
    fieldsOf: async () => [{ name: 'LastName', type: 'string' }],
    ...(options.serverTime ? { serverTime: async () => options.serverTime as string } : {}),
  };
}

/** A record the target holds: the contact as read back, under its id there. */
function held(n: number, id = target(n)): Record<string, unknown> {
  const sent = contact(n);
  return {
    Id: id,
    // Read back as the org gives them: the lookup in 18 characters, the email
    // as it was written.
    ...sent,
    AccountId: String(sent['AccountId']),
  };
}

/** The lines a reconciliation added to the journal `before`, now `after`. */
function added(before: string, after: string): unknown[][] {
  return after
    .slice(before.length)
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as unknown[]);
}

describe('the fingerprint of the rows of an insert call', () => {
  it('takes the fields every row sends a plain value in, sorted, and leaves out the rest', () => {
    const fields = fingerprintFields([
      {
        Id: 'x',
        LastName: 'One',
        Title: 'Head',
        Description: 'y'.repeat(300),
        Birthdate: null,
        MailingAddress: { city: 'X' },
        HasOptedOutOfEmail: false,
      },
      {
        Id: 'y',
        LastName: 'Two',
        Title: '',
        Description: 'short',
        Birthdate: '2000-01-01',
        MailingAddress: { city: 'Y' },
        HasOptedOutOfEmail: true,
      },
    ]);

    expect(fields).toEqual(['HasOptedOutOfEmail', 'LastName']);
  });

  it('reads a record back as the call wrote it: an id in 15 or 18 characters, a date and time in either form, a text in another case or spacing', () => {
    const fields = ['AccountId', 'Email', 'LastName', 'Started__c', 'Amount'];
    const sent = {
      AccountId: idOf('001T', 4).slice(0, 15),
      Email: 'Person@Example.com.invalid',
      LastName: 'Marked  One ',
      Started__c: '2026-10-20T10:00:00.000+0000',
      Amount: 12.5,
    };
    const readBack = {
      AccountId: idOf('001T', 4),
      Email: 'person@example.com.invalid',
      LastName: 'Marked One',
      Started__c: '2026-10-20T10:00:00.000Z',
      Amount: 12.5,
    };

    expect(rowFingerprint(readBack, fields, KEY)).toBe(rowFingerprint(sent, fields, KEY));
    expect(rowFingerprint({ ...readBack, LastName: 'Marked Two' }, fields, KEY)).not.toBe(
      rowFingerprint(sent, fields, KEY),
    );
  });

  it('holds no value of the row it fingerprints', () => {
    const fingerprint = rowFingerprint(contact(7), fingerprintFields([contact(7)]), KEY);

    expect(fingerprint).toMatch(/^k[\w-]{13}$/);
    expect(fingerprint).not.toMatch(/marked|example|invalid/i);
  });
});

describe('the insert calls a journal names no answer of, looked for in the target', () => {
  it('reads nothing of the target for a journal whose calls were all answered, or one kept before calls were', async () => {
    const answered = journalOf([1, 2], [3, 4], { answered: true });
    const old =
      HEAD +
      `${JSON.stringify({ part: { n: 0, startedAt: SENT_AT } })}\n` +
      `${JSON.stringify(['c', source(1), target(1), 'Contact', 'found'])}\n`;

    for (const text of [answered, old]) {
      const file = memoryRunFile(text);
      const org = targetHolding([held(3)]);
      const outcome = await reconcileInFlight(file, org);

      expect(outcome.calls).toBe(0);
      expect(org.queries).toEqual([]);
      expect(file.text()).toBe(text);
    }
  });

  it('keeps the rows it finds as written by the run, in the order the call sent them, and closes the call', async () => {
    const text = journalOf([1, 2], [3, 4, 5]);
    const file = memoryRunFile(text);
    // The target holds what the answered call created, which the journal
    // names, and what the call under way created, which it does not.
    const org = targetHolding([held(1), held(2), held(3), held(4), held(5)]);

    const outcome = await reconcileInFlight(file, org);

    expect(outcome).toEqual({
      calls: 1,
      found: [{ objectApiName: 'Contact', rows: 3 }],
      notFound: [],
      uncertain: [],
      unread: [],
      lookedFor: new Set([source(3), source(4), source(5)]),
    });
    const lines = added(text, file.text());
    expect(lines.filter(([tag]) => tag === 'c')).toEqual([
      ['c', source(3), target(3), 'Contact', 'found-owed'],
      ['c', source(4), target(4), 'Contact', 'found-owed'],
      ['c', source(5), target(5), 'Contact', 'found-owed'],
    ]);
    expect(lines.at(-1)?.[0]).toBe('a');
    // Taken up again, nothing is left open.
    const again = await reconcileInFlight(file, org);
    expect(again.calls).toBe(0);
  });

  it('matches rows whose values are the same by the order the org created them in', async () => {
    const twins = (n: number): Record<string, unknown> => ({ LastName: 'Same', Index__c: n % 1 });
    const disk = memoryRunFile(HEAD);
    const store = ForgeRunStore.open(disk);
    store.beginPart(new Date(SENT_AT));
    const fields = fingerprintFields([twins(1), twins(2)]);
    store.sent(
      'Contact',
      fields,
      [1, 2].map((n) => ({
        sourceId: source(n),
        fingerprint: rowFingerprint(twins(n), fields, KEY),
      })),
      new Date(SENT_AT),
    );
    store.flush();
    const file = memoryRunFile(disk.text());
    const org = targetHolding([
      { Id: target(9), ...twins(2) },
      { Id: target(8), ...twins(1) },
    ]);

    const outcome = await reconcileInFlight(file, org);

    expect(outcome.found).toEqual([{ objectApiName: 'Contact', rows: 2 }]);
    expect(file.text()).toContain(
      JSON.stringify(['c', source(1), target(8), 'Contact', 'found-owed']),
    );
    expect(file.text()).toContain(
      JSON.stringify(['c', source(2), target(9), 'Contact', 'found-owed']),
    );
  });

  it('leaves to the resume the rows the target does not hold, and closes the call', async () => {
    const text = journalOf([1], [2, 3]);
    const file = memoryRunFile(text);

    const outcome = await reconcileInFlight(file, targetHolding([held(1)]));

    expect(outcome.found).toEqual([]);
    expect(outcome.notFound).toEqual([{ objectApiName: 'Contact', rows: 2 }]);
    expect(uncertainRows(outcome)).toBe(0);
    expect(added(text, file.text())).toEqual([['a', expect.any(String)]]);
  });

  it('leaves the rows waiting to go again in smaller calls to the resume, which writes each of them once', async () => {
    // The target's automation refused a call of four for a Salesforce limit:
    // the call is closed, nothing of it created, and its rows go again two at
    // a time. The process is killed while the first of the two is under way,
    // the second still waiting.
    const disk = memoryRunFile(HEAD);
    const store = ForgeRunStore.open(disk);
    store.beginPart(new Date(SENT_AT));
    const sendCall = (rows: number[]): string => {
      const payloads = rows.map(contact);
      const fields = fingerprintFields(payloads);
      return store.sent(
        'Contact',
        fields,
        rows.map((n, i) => ({
          sourceId: source(n),
          fingerprint: rowFingerprint(payloads[i], fields, KEY),
        })),
        new Date(SENT_AT),
      );
    };
    store.answered(sendCall([1, 2, 3, 4]));
    sendCall([1, 2]);
    store.flush();
    const text = disk.text();
    const file = memoryRunFile(text);
    const org = targetHolding([held(1), held(2)]);

    const outcome = await reconcileInFlight(file, org);

    // The half under way is found and kept as written; the half waiting was
    // in no call left open, and nothing of it is looked for.
    expect(outcome).toMatchObject({
      calls: 1,
      found: [{ objectApiName: 'Contact', rows: 2 }],
      notFound: [],
      uncertain: [],
      lookedFor: new Set([source(1), source(2)]),
    });
    expect(added(text, file.text()).filter(([tag]) => tag === 'c')).toEqual([
      ['c', source(1), target(1), 'Contact', 'found-owed'],
      ['c', source(2), target(2), 'Contact', 'found-owed'],
    ]);
    // Taken up, the run writes what the journal maps to nothing: the half
    // that waited, once, and not the half the target holds.
    const resumed = ForgeRunStore.open(memoryRunFile(file.text()));
    expect([1, 2, 3, 4].filter((n) => resumed.mapping(source(n)) === undefined)).toEqual([3, 4]);
    expect((await reconcileInFlight(file, org)).calls).toBe(0);
  });

  it('says a row may be in the target when more records than rows share its fingerprint, and leaves its call open', async () => {
    const text = journalOf([], [2, 3]);
    const file = memoryRunFile(text);
    // Two records of row 2: the call's, and another made the same since.
    const org = targetHolding([held(2), held(2, target(20)), held(3)]);

    const outcome = await reconcileInFlight(file, org);

    expect(outcome.uncertain).toEqual([{ objectApiName: 'Contact', rows: 1 }]);
    expect(outcome.found).toEqual([{ objectApiName: 'Contact', rows: 1 }]);
    expect(added(text, file.text()).some(([tag]) => tag === 'a')).toBe(false);
    expect(inFlightLines(outcome, 'TGT')).toContain('  may already be in TGT: 1 Contact');
  });

  it('says a row may be in the target when a record of the window matched no row: the target may have changed it as it saved it', async () => {
    const text = journalOf([], [2, 3]);
    const file = memoryRunFile(text);
    const changed = { ...held(3), LastName: 'Marked 3 (renamed by a flow)' };

    const outcome = await reconcileInFlight(file, targetHolding([held(2), changed]));

    expect(outcome.found).toEqual([{ objectApiName: 'Contact', rows: 1 }]);
    expect(outcome.uncertain).toEqual([{ objectApiName: 'Contact', rows: 1 }]);
    expect(outcome.notFound).toEqual([]);
  });

  it('leaves out the rows the journal mapped already, whose answer came in before the call was closed', async () => {
    const disk = memoryRunFile(HEAD);
    const store = ForgeRunStore.open(disk);
    store.beginPart(new Date(SENT_AT));
    const payloads = [2, 3].map(contact);
    const fields = fingerprintFields(payloads);
    store.sent(
      'Contact',
      fields,
      [2, 3].map((n, i) => ({
        sourceId: source(n),
        fingerprint: rowFingerprint(payloads[i], fields, KEY),
      })),
      new Date(SENT_AT),
    );
    store.setMapping('created', source(2), target(2), 'Contact');
    store.flush();
    const text = disk.text();
    const file = memoryRunFile(text);

    const outcome = await reconcileInFlight(file, targetHolding([held(2), held(3)]));

    expect(outcome.found).toEqual([{ objectApiName: 'Contact', rows: 1 }]);
    expect(added(text, file.text()).filter(([tag]) => tag === 'c')).toEqual([
      ['c', source(3), target(3), 'Contact', 'found-owed'],
    ]);
  });

  it('says every row of an object it could not read may be in the target, and why', async () => {
    const text = journalOf([], [2, 3]);
    const file = memoryRunFile(text);

    const outcome = await reconcileInFlight(
      file,
      targetHolding([], { fails: 'INVALID_FIELD: No such column' }),
    );

    expect(outcome.uncertain).toEqual([{ objectApiName: 'Contact', rows: 2 }]);
    expect(outcome.unread).toEqual([
      { objectApiName: 'Contact', reason: 'INVALID_FIELD: No such column' },
    ]);
    expect(file.text()).toBe(text);
  });

  it("reads the records the run's user created from just before the call to well after the journal's last line, on the org's clock", async () => {
    const text = journalOf([], [2], { head: UNDATED });
    // The org's clock is an hour ahead of this machine's.
    const now = new Date('2026-10-20T12:00:00.000Z');
    const org = targetHolding([held(2)], { serverTime: '2026-10-20T13:00:00.000Z' });

    await reconcileInFlight(memoryRunFile(text), org, () => now);

    const sent = Date.parse(SENT_AT) + 3_600_000;
    const from = new Date(sent - IN_FLIGHT_LEAD_MS).toISOString().replace('.000Z', 'Z');
    const to = new Date(sent + IN_FLIGHT_TRAIL_MS).toISOString().replace('.000Z', 'Z');
    expect(org.queries).toEqual([
      `SELECT Id, CreatedDate, AccountId, Email, HasOptedOutOfEmail, LastName, IsPersonAccount FROM Contact WHERE CreatedById = '${USER}' ` +
        `AND CreatedDate >= ${from} AND CreatedDate <= ${to} ORDER BY Id`,
    ]);
  });

  it('looks for the call by the clock the run kept, the machine having been set right since', async () => {
    const hour = 3_600_000;
    const text = `${journalOf([], [2], { head: UNDATED })}${clockLine({ at: SENT_AT, ahead: hour })}\n`;
    const org = targetHolding([{ ...held(2), CreatedDate: '2026-10-20T11:00:02.000+0000' }], {
      serverTime: '2026-10-20T12:00:00.000Z',
    });
    const asked = vi.spyOn(org, 'serverTime');

    const outcome = await reconcileInFlight(
      memoryRunFile(text),
      org,
      () => new Date('2026-10-20T12:00:00.000Z'),
    );

    expect(outcome.found).toEqual([{ objectApiName: 'Contact', rows: 1 }]);
    const from = new Date(Date.parse(SENT_AT) + hour - IN_FLIGHT_LEAD_MS);
    expect(org.queries).toEqual([
      expect.stringContaining(`CreatedDate >= ${from.toISOString().replace('.000Z', 'Z')} `),
    ]);
    // Asked for one thing: whether the call may still be running.
    expect(asked).toHaveBeenCalledTimes(1);
  });

  describe('a record that holds the values of a row, and may be a person’s', () => {
    /** Created `ms` after the call left, as the org dates it. */
    const created = (ms: number): { CreatedDate: string } => ({
      CreatedDate: new Date(Date.parse(SENT_AT) + ms).toISOString(),
    });
    const MINUTE = 60_000;
    /** A clone's call of one row, killed before the org had it; who ran it types the row in. */
    const typedIn = { ...held(2, target(20)), ...created(3 * MINUTE) };

    it('stays theirs, minutes after a call that never reached the org: named by no line of the journal, and its row said', async () => {
      const text = journalOf([1], [2]);
      const file = memoryRunFile(text);

      const outcome = await reconcileInFlight(file, targetHolding([held(1), typedIn]));

      expect(outcome.found).toEqual([]);
      expect(outcome.uncertain).toEqual([{ objectApiName: 'Contact', rows: 1 }]);
      expect(outcome.alike).toEqual([{ objectApiName: 'Contact', ids: [target(20)] }]);
      expect(file.text()).toBe(text);
      expect(inFlightLines(outcome, 'TGT', 'removal').join('\n')).toContain(
        'nothing says that the call wrote them and not someone, by hand or with another tool: ' +
          `kept as no record of the run, ${target(20)}`,
      );
    });

    it('is the call’s when it was created alone as the call went, and not by a clock the run did not keep', async () => {
      const landed = { ...held(2), ...created(4_000) };
      const dated = await reconcileInFlight(
        memoryRunFile(journalOf([], [2])),
        targetHolding([landed]),
      );
      expect(dated.found).toEqual([{ objectApiName: 'Contact', rows: 1 }]);
      expect(dated.alike).toBeUndefined();

      const undated = await reconcileInFlight(
        memoryRunFile(journalOf([], [2], { head: UNDATED })),
        targetHolding([landed], { serverTime: SENT_AT }),
        () => new Date(SENT_AT),
      );
      expect(undated.found).toEqual([]);
      expect(undated.alike).toEqual([{ objectApiName: 'Contact', ids: [target(2)] }]);
    });

    it('stays beside the records of the call, which are all of one save', async () => {
      const file = memoryRunFile(journalOf([], [2, 3, 4]));
      const landed = [2, 3].map((n) => ({ ...held(n), ...created(45_000) }));

      const outcome = await reconcileInFlight(
        file,
        targetHolding([...landed, { ...held(4, target(40)), ...created(3 * MINUTE) }]),
      );

      expect(outcome.found).toEqual([{ objectApiName: 'Contact', rows: 2 }]);
      expect(outcome.alike).toEqual([{ objectApiName: 'Contact', ids: [target(40)] }]);
      expect(outcome.uncertain).toEqual([{ objectApiName: 'Contact', rows: 1 }]);
      expect(callsInFlight(file)).toBe(1);
    });

    it('is no record of the run where what was compared is what any record holds', async () => {
      // Of three cases, the fields every row fills are a status and an origin:
      // two cases another tool wrote at once, as the same user, hold them.
      const disk = memoryRunFile(HEAD);
      const store = ForgeRunStore.open(disk);
      store.beginPart(new Date(SENT_AT));
      const sent = { Status: 'New', Origin: 'Phone' };
      const fields = fingerprintFields([sent, sent, sent]);
      const caseIds = [1, 2, 3].map((n) => idOf('500S', n));
      const fingerprint = rowFingerprint(sent, fields, KEY);
      store.sent(
        'Case',
        fields,
        caseIds.map((sourceId) => ({ sourceId, fingerprint })),
        new Date(SENT_AT),
      );
      store.flush();
      const cases = (count: number): InFlightTarget => ({
        ...targetHolding(
          Array.from({ length: count }, (_, n) => ({
            Id: idOf('500T', n),
            ...sent,
            ...created(MINUTE),
          })),
        ),
        fieldsOf: async () => [
          { name: 'Status', type: 'picklist' },
          { name: 'Origin', type: 'picklist' },
        ],
      });

      const two = await reconcileInFlight(memoryRunFile(disk.text()), cases(2));
      expect(two.found).toEqual([]);
      expect(two.alike?.[0].ids).toHaveLength(2);

      // All three of one save are the call's: nothing else writes three at once with its values.
      const three = await reconcileInFlight(memoryRunFile(disk.text()), cases(3));
      expect(three.found).toEqual([{ objectApiName: 'Case', rows: 3 }]);
    });
  });

  describe('a record another run of this machine may have written', () => {
    const MINUTE = 60_000;
    const sent = Date.parse(SENT_AT);
    /** The same two rows, written again in one save three minutes after a call that never reached the org. */
    const again = [2, 3].map((n): Record<string, unknown> => ({
      ...held(n, target(n + 20)),
      CreatedDate: new Date(sent + 3 * MINUTE).toISOString(),
    }));
    const ids = again.map(({ Id }) => String(Id));
    /** The target holding them, and `runs` beside the one read back, asked for by the time of its calls. */
    const beside = (...runs: OtherRun[]) => ({
      ...targetHolding(again),
      otherRuns: vi.fn(async () => runs),
    });

    it('is that run’s when it names it: the call is over, and wrote none of its rows', async () => {
      const text = journalOf([1], [2, 3]);
      const file = memoryRunFile(text);
      const org = beside({ ids });

      const outcome = await reconcileInFlight(file, org);

      expect(outcome).toMatchObject({
        found: [],
        uncertain: [],
        notFound: [{ objectApiName: 'Contact', rows: 2 }],
      });
      expect(outcome.alike).toBeUndefined();
      expect(callsInFlight(file)).toBe(0);
      expect(file.text()).not.toContain(ids[0]);
      expect(org.otherRuns).toHaveBeenCalledExactlyOnceWith({ from: sent, to: sent + 10 * MINUTE });
    });

    it('is the call’s still when that run only wrote over it', async () => {
      const outcome = await reconcileInFlight(
        memoryRunFile(journalOf([], [2, 3])),
        beside({ ids, wroteOver: ids }),
      );

      expect(outcome.found).toEqual([{ objectApiName: 'Contact', rows: 2 }]);
    });

    it('is nobody’s to say when that run names none: kept, said with the run, its row one the target may hold', async () => {
      const text = journalOf([1], [2, 3]);
      const file = memoryRunFile(text);
      const from = sent + 2 * MINUTE;

      const outcome = await reconcileInFlight(
        file,
        beside(
          { ids: [], idsUntold: true, action: 'forge_execute', from, to: from + 2 * MINUTE },
          // An hour before the call: not in its way.
          { ids: [], idsUntold: true, from: sent - 70 * MINUTE, to: sent - 60 * MINUTE },
        ),
      );

      expect(outcome.found).toEqual([]);
      expect(outcome.uncertain).toEqual([{ objectApiName: 'Contact', rows: 2 }]);
      const runs = [
        {
          action: 'forge_execute',
          from: new Date(from).toISOString(),
          to: new Date(from + 2 * MINUTE).toISOString(),
        },
      ];
      expect(outcome.alike).toEqual([{ objectApiName: 'Contact', ids, runs }]);
      expect(file.text()).toBe(text);
      expect(inFlightLines(outcome, 'TGT', 'removal')).toContain(
        '  Contact: 2 record(s) in TGT hold the values of a row of the call, and another run of ' +
          'this machine may have written them: a clone, from 2026-10-20 10:02 UTC to ' +
          `2026-10-20 10:04 UTC: kept as no record of this run, ${ids.join(', ')}`,
      );
    });

    describe('made in the second the call went', () => {
      /** One row, whose answer was lost: its record alone, as the call went. */
      const itsOwn = { ...held(2), CreatedDate: new Date(sent + 1_000).toISOString() };
      const lost = (rows: Array<Record<string, unknown>>, ...runs: OtherRun[]) =>
        reconcileInFlight(memoryRunFile(journalOf([], [2])), {
          ...targetHolding(rows),
          otherRuns: async () => runs,
        });
      const untold = { ids: [], idsUntold: true as const };

      it('is the call’s when the runs beside it began since, whatever they wrote', async () => {
        const outcome = await lost(
          [itsOwn],
          {
            ...untold,
            action: 'checkpoint_rewind',
            from: sent + 2 * MINUTE,
            to: sent + 3 * MINUTE,
          },
          { ...untold, action: 'frozen_load', from: sent + 4 * MINUTE, to: sent + 5 * MINUTE },
        );

        expect(outcome.found).toEqual([{ objectApiName: 'Contact', rows: 1 }]);
        expect(outcome.uncertain).toEqual([]);
        expect(outcome.alike).toBeUndefined();
      });

      it('is the call’s when the run that went on then says it wrote other objects', async () => {
        const meanwhile = { ...untold, action: 'frozen_load', from: sent - MINUTE, to: sent };

        const other = await lost([itsOwn], { ...meanwhile, objects: ['Case', 'EmailMessage'] });
        expect(other.found).toEqual([{ objectApiName: 'Contact', rows: 1 }]);

        for (const objects of [['Contact'], undefined]) {
          const same = await lost([itsOwn], { ...meanwhile, ...(objects ? { objects } : {}) });
          expect(same.found).toEqual([]);
          expect(same.alike).toMatchObject([
            { ids: [target(2)], runs: [{ action: 'frozen_load' }] },
          ]);
        }
      });

      it('is nobody’s to say when only its last change is dated, a run having begun before that', async () => {
        const disk = memoryRunFile(HEAD);
        const store = ForgeRunStore.open(disk);
        store.beginPart(new Date(SENT_AT));
        const audited = { ...contact(2), CreatedDate: '2020-01-01T00:00:00.000Z' };
        const fields = fingerprintFields([audited]);
        const fingerprint = rowFingerprint(audited, fields, KEY);
        store.sent('Contact', fields, [{ sourceId: source(2), fingerprint }], new Date(SENT_AT));
        store.flush();
        const changed = {
          ...audited,
          Id: target(2),
          SystemModstamp: new Date(sent + 5 * MINUTE).toISOString(),
        };

        const outcome = await reconcileInFlight(memoryRunFile(disk.text()), {
          ...targetHolding([changed]),
          otherRuns: async () => [{ ...untold, from: sent + MINUTE, to: sent + 2 * MINUTE }],
        });

        expect(outcome.found).toEqual([]);
        expect(outcome.alike).toMatchObject([{ ids: [target(2)], runs: [{}] }]);
      });
    });

    it('is told from the call’s own, record by record', async () => {
      // The call's two of one save; a third row's, once another run had begun.
      const landed = [2, 3].map((n) => held(n));
      const late = {
        ...held(4, target(40)),
        CreatedDate: new Date(sent + 3 * MINUTE).toISOString(),
      };
      const from = sent + 2 * MINUTE;

      const outcome = await reconcileInFlight(memoryRunFile(journalOf([], [2, 3, 4])), {
        ...targetHolding([...landed, late]),
        otherRuns: async () => [{ ids: [], idsUntold: true, from, to: from + 2 * MINUTE }],
      });

      expect(outcome.found).toEqual([{ objectApiName: 'Contact', rows: 2 }]);
      expect(outcome.uncertain).toEqual([{ objectApiName: 'Contact', rows: 1 }]);
      expect(outcome.alike).toMatchObject([{ ids: [target(40)], runs: [{}] }]);
    });

    it('asks for no run when no call is looked for by its records', async () => {
      const org = beside({ ids });

      await reconcileInFlight(memoryRunFile(journalOf([1, 2], [3], { answered: true })), org);

      expect(org.otherRuns).not.toHaveBeenCalled();
    });
  });

  describe('a call the org may still be running', () => {
    /** The time `ms` after the call left, as either clock writes it. */
    const after = (ms: number): string => new Date(Date.parse(SENT_AT) + ms).toISOString();
    const MINUTE = 60_000;

    it('leaves its rows uncertain and the call open, whatever is not there yet, until the ten minutes a transaction may last have passed', async () => {
      const text = journalOf([1], [2, 3]);
      const file = memoryRunFile(text);
      const org = targetHolding([held(1)], { serverTime: after(31_000) });

      const early = await reconcileInFlight(file, org, () => new Date(after(31_000)));

      // Killed one second after it sent them, a run was taken up at once: the
      // org was still holding the call, wrote its records 45 seconds later,
      // and the run taken up had written them too.
      expect(early).toMatchObject({
        calls: 1,
        found: [],
        notFound: [],
        uncertain: [{ objectApiName: 'Contact', rows: 2 }],
        callsUnderway: [
          {
            objectApiName: 'Contact',
            rows: 2,
            sentAt: SENT_AT,
            until: '2026-10-20T10:10:00Z',
            leftMs: 10 * MINUTE - 31_000,
          },
        ],
      });
      expect(file.text()).toBe(text);
      expect(callsInFlight(file)).toBe(1);

      // The org committed them since: looked for again, they are the run's.
      const late = await reconcileInFlight(
        file,
        targetHolding([held(1), held(2), held(3)], { serverTime: after(76_000) }),
        () => new Date(after(76_000)),
      );
      expect(late.found).toEqual([{ objectApiName: 'Contact', rows: 2 }]);
      expect(late.callsUnderway).toBeUndefined();
      expect(callsInFlight(file)).toBe(0);
    });

    it('says rows are not there once they have passed, and closes the call', async () => {
      const file = memoryRunFile(journalOf([1], [2, 3]));
      const org = targetHolding([held(1)], { serverTime: after(10 * MINUTE) });

      const outcome = await reconcileInFlight(file, org, () => new Date(after(10 * MINUTE)));

      expect(outcome.notFound).toEqual([{ objectApiName: 'Contact', rows: 2 }]);
      expect(outcome.uncertain).toEqual([]);
      expect(outcome.callsUnderway).toBeUndefined();
      expect(callsInFlight(file)).toBe(0);
    });

    it("counts them on the org's clock, whatever this machine's says", async () => {
      // This machine's clock an hour behind the org's as the run wrote, and
      // set right since: by it the call left an hour ago, by the org's now.
      const text = `${journalOf([], [2], { head: UNDATED })}${clockLine({ at: SENT_AT, ahead: 60 * MINUTE })}\n`;
      const justLeft = await reconcileInFlight(
        memoryRunFile(text),
        targetHolding([], { serverTime: after(61 * MINUTE) }),
        () => new Date(after(61 * MINUTE)),
      );
      expect(justLeft.callsUnderway).toEqual([
        expect.objectContaining({
          leftMs: 9 * MINUTE,
          // Said by the clock of who reads it.
          until: '2026-10-20T11:10:00Z',
        }),
      ]);

      // And the other way: this machine's two hours late since.
      const over = await reconcileInFlight(
        memoryRunFile(journalOf([], [2], { head: UNDATED })),
        targetHolding([], { serverTime: after(30 * MINUTE) }),
        () => new Date(after(30 * MINUTE)),
      );
      expect(over.callsUnderway).toBeUndefined();
    });

    it("counts them on this machine's clock when the org does not say its own", async () => {
      const org = targetHolding([]);
      org.serverTime = async () => {
        throw new Error('UNKNOWN_EXCEPTION');
      };

      const early = await reconcileInFlight(
        memoryRunFile(journalOf([], [2])),
        org,
        () => new Date(after(MINUTE)),
      );
      const late = await reconcileInFlight(
        memoryRunFile(journalOf([], [2])),
        org,
        () => new Date(after(11 * MINUTE)),
      );

      expect(early.callsUnderway).toEqual([expect.objectContaining({ leftMs: 9 * MINUTE })]);
      expect(late.notFound).toEqual([{ objectApiName: 'Contact', rows: 1 }]);
    });

    it('reads the time before the records: a call that ends as they are read is looked for again', async () => {
      const read: string[] = [];
      const org = targetHolding([], { serverTime: after(31_000) });
      const said = org.serverTime?.bind(org);
      org.serverTime = async () => {
        read.push('time');
        return (await said?.()) ?? '';
      };
      const pages = org.queryPages.bind(org);
      org.queryPages = (soql) => {
        read.push('records');
        return pages(soql);
      };

      await reconcileInFlight(
        memoryRunFile(journalOf([], [2])),
        org,
        () => new Date(after(31_000)),
      );

      expect(read).toEqual(['time', 'records']);
    });

    it('keeps the rows it finds, and leaves the call open for those it does not', async () => {
      const text = journalOf([], [2, 3]);
      const file = memoryRunFile(text);
      const org = targetHolding([held(2)], { serverTime: after(31_000) });

      const outcome = await reconcileInFlight(file, org, () => new Date(after(31_000)));

      expect(outcome.found).toEqual([{ objectApiName: 'Contact', rows: 1 }]);
      expect(outcome.callsUnderway).toEqual([expect.objectContaining({ rows: 1 })]);
      expect(added(text, file.text())).toEqual([
        ['c', source(2), target(2), 'Contact', 'found-owed'],
      ]);
    });

    it('says when it was sent, and from when what it wrote is known', async () => {
      const outcome = await reconcileInFlight(
        memoryRunFile(journalOf([], [2, 3])),
        targetHolding([], { serverTime: after(MINUTE) }),
        () => new Date(after(MINUTE)),
      );
      const sent =
        '  Contact: 2 row(s) went in a call sent at 2026-10-20T10:00:00.000Z, which TGT may ' +
        'still be running: ';

      expect(inFlightLines(outcome, 'TGT')).toContain(
        `${sent}a resume from 2026-10-20T10:10:00Z, in about 9 minute(s), knows what it wrote`,
      );
      for (const before of ['removal', 'preview'] as const) {
        expect(inFlightLines(outcome, 'TGT', before)).toContain(
          `${sent}a removal from 2026-10-20T10:10:00Z, in about 9 minute(s), deletes what it wrote`,
        );
      }
    });

    it('names it for the rows it cannot tell from other records too, and for those of an object it could not read', async () => {
      const early = (): Date => new Date(after(31_000));
      const twice = await reconcileInFlight(
        memoryRunFile(journalOf([], [2])),
        targetHolding([held(2), held(2, target(20))], { serverTime: after(31_000) }),
        early,
      );
      const unread = await reconcileInFlight(
        memoryRunFile(journalOf([], [2])),
        targetHolding([], { serverTime: after(31_000), fails: 'INVALID_FIELD' }),
        early,
      );

      for (const outcome of [twice, unread]) {
        expect(outcome.uncertain).toEqual([{ objectApiName: 'Contact', rows: 1 }]);
        expect(outcome.callsUnderway).toEqual([expect.objectContaining({ rows: 1 })]);
      }
      expect(unread.unread).toHaveLength(1);
    });
  });

  it('adds lines the readers of a journal take as the records its part created', async () => {
    const text = journalOf([1], [2]);
    const file = memoryRunFile(text);
    await reconcileInFlight(file, targetHolding([held(1), held(2)]));

    const part = JournalPart.read(file, 0);
    const records = part?.runRecords();
    const ids: string[] = [];
    for await (const page of records?.pages('Contact') ?? []) ids.push(...page);
    expect(ids.sort()).toEqual([target(1), target(2)].sort());
    // And the store of a part that takes the run up finds them, written before it.
    const store = ForgeRunStore.open(file);
    store.beginPart(new Date());
    expect(store.mapping(source(2))).toMatchObject({ kind: 'created', earlier: true });
  });

  describe('what a row found owes the second pass', () => {
    /** The contact the call sent second went in without the one it reports to, not written yet. */
    const REPORTS_TO = idOf('003S', 40);

    function journalOwing(): string {
      const disk = memoryRunFile(HEAD);
      const store = ForgeRunStore.open(disk);
      store.beginPart(new Date(SENT_AT));
      const payloads = [3, 4].map(contact);
      const fields = fingerprintFields(payloads);
      store.sent(
        'Contact',
        fields,
        [
          { sourceId: source(3), fingerprint: rowFingerprint(payloads[0], fields, KEY), owes: [] },
          {
            sourceId: source(4),
            fingerprint: rowFingerprint(payloads[1], fields, KEY),
            owes: [
              { field: 'ReportsToId', sourceRefId: REPORTS_TO },
              { field: 'MasterRecordId', sourceRefId: REPORTS_TO, insertOnly: true },
            ],
          },
        ],
        new Date(SENT_AT),
      );
      store.flush();
      return disk.text();
    }

    it('owes a row it finds the lookups its call says it went in without, and no other', async () => {
      const text = journalOwing();
      const file = memoryRunFile(text);

      await reconcileInFlight(file, targetHolding([held(3), held(4)]));

      const lines = added(text, file.text());
      expect(lines.filter(([tag]) => tag === 'c')).toEqual([
        ['c', source(3), target(3), 'Contact', 'found-owed'],
        ['c', source(4), target(4), 'Contact', 'found-owed'],
      ]);
      // As the call's answer would have owed them (`ForgeRunStore.owe`): its
      // account, set as it went in, is owed nothing.
      expect(lines.filter(([tag]) => tag === 'o' || tag === 'w')).toEqual([
        ['o', 'Contact', target(4), source(4), 'ReportsToId', REPORTS_TO, 0],
        ['o', 'Contact', target(4), source(4), 'MasterRecordId', REPORTS_TO, 1],
      ]);
      const store = ForgeRunStore.open(file);
      expect(store.owed).toBe(2);
      expect(store.wasFoundAfterStop(source(4))).toBe(true);
      expect(store.owesUntold(source(4))).toBe(false);
    });

    /*
     * Each row's own line goes before what it owes, and the disk can fill up,
     * or the process be killed, between the two: named by the journal, the
     * row was looked for no more, and its lookups stayed empty with no word.
     */
    it.each([
      { cut: 'before any of its lookups', kept: 0 },
      { cut: 'between two of its lookups', kept: 1 },
    ])(
      'owes the row the journal stops at what it lacks, the journal cut $cut',
      async ({ kept }) => {
        const owed = ['ReportsToId', 'MasterRecordId'].map((field, n) =>
          JSON.stringify(['o', 'Contact', target(4), source(4), field, REPORTS_TO, n]),
        );
        const text = [
          journalOwing().trimEnd(),
          JSON.stringify(['c', source(3), target(3), 'Contact']),
          JSON.stringify(['c', source(4), target(4), 'Contact']),
          ...owed.slice(0, kept),
          '',
        ].join('\n');
        const file = memoryRunFile(text);

        await reconcileInFlight(file, targetHolding([held(3), held(4)]));

        const lines = added(text, file.text());
        expect(lines.filter(([tag]) => tag === 'c')).toEqual([]);
        expect(lines.filter(([tag]) => tag === 'o').map((line) => JSON.stringify(line))).toEqual(
          owed.slice(kept),
        );
        const store = ForgeRunStore.open(file);
        expect(store.owed).toBe(2);
        // And its status, were it written as a draft: nothing says it was owed.
        expect([3, 4].map((n) => store.wasFoundAfterStop(source(n)))).toEqual([false, true]);
        expect(store.owesUntold(source(4))).toBe(false);
        expect(callsInFlight(file)).toBe(0);
      },
    );

    it('says so once of a row whose call stays open', async () => {
      const text = [
        journalOwing().trimEnd(),
        JSON.stringify(['c', source(4), target(4), 'Contact']),
        '',
      ].join('\n');
      const file = memoryRunFile(text);
      // The first contact is changed since: whether it is there cannot be told.
      const changed = targetHolding([{ ...held(3), LastName: 'Renamed' }, held(4)]);

      await reconcileInFlight(file, changed);
      const once = file.text();
      await reconcileInFlight(file, changed);

      expect(added(text, once).map(([tag]) => tag)).toEqual(['o', 'o', CUT_OFF_TAG]);
      expect(file.text()).toBe(once);
    });

    it('takes a call a journal of 1.61 kept, which says nothing of what its rows went in without, as one whose rows owe what they name', async () => {
      const payloads = [3].map(contact);
      const fields = fingerprintFields(payloads);
      const text =
        HEAD +
        `${JSON.stringify({ part: { n: 0, startedAt: SENT_AT } })}\n` +
        `${JSON.stringify(['x', '0.1', 'Contact', SENT_AT, fields, [[source(3), rowFingerprint(payloads[0], fields, KEY)]]])}\n`;
      const file = memoryRunFile(text);

      const outcome = await reconcileInFlight(file, targetHolding([held(3)]));

      expect(outcome.found).toEqual([{ objectApiName: 'Contact', rows: 1 }]);
      const lines = added(text, file.text());
      expect(lines.filter(([tag]) => tag === 'c')).toEqual([
        ['c', source(3), target(3), 'Contact', 'found'],
      ]);
      expect(lines.some(([tag]) => tag === 'o')).toBe(false);
      const store = ForgeRunStore.open(file);
      expect(store.wasFoundAfterStop(source(3))).toBe(true);
      expect(store.owesUntold(source(3))).toBe(true);
    });

    it('reads nothing of a sent line that says what its rows owe in a form it does not write', async () => {
      const payloads = [3].map(contact);
      const fields = fingerprintFields(payloads);
      const sent = [source(3), rowFingerprint(payloads[0], fields, KEY)];
      const text =
        HEAD +
        `${JSON.stringify({ part: { n: 0, startedAt: SENT_AT } })}\n` +
        `${JSON.stringify(['x', '0.1', 'Contact', SENT_AT, fields, [sent], [[5, 'ReportsToId', REPORTS_TO, 0]]])}\n`;
      const file = memoryRunFile(text);

      const outcome = await reconcileInFlight(file, targetHolding([held(3)]));

      expect(outcome.calls).toBe(0);
      expect(file.text()).toBe(text);
    });
  });
});

describe('the calls a run heard the answer of and its journal could not take', () => {
  /** What the target holds of the contacts sent: each changed as it was saved. */
  const changed = (n: number): Record<string, unknown> => ({ ...held(n), LastName: 'Changed' });
  const table = (rows: number[]): Record<string, string> =>
    Object.fromEntries(rows.map((n) => [source(n), target(n)]));
  const created = (rows: number[]) => [{ sourceIds: rows.map(source) }];

  it('names their records by what the run says of itself, asks the target nothing, and closes them', async () => {
    const file = memoryRunFile(journalOf([1], [2, 3, 4, 5]));
    const before = file.text();
    const org = targetHolding([1, 2, 3].map(changed));
    const outcome = await reconcileInFlight(
      file,
      org,
      undefined,
      // The third linked to a record the target held, the fourth written over
      // one; the target refused the fifth, which the run names nowhere.
      heardAnswersOf({
        table: table([1, 2, 3, 4]),
        created: created([1, 2]),
        existing: [source(3)],
      }),
    );

    expect(added(before, file.text()).map((line) => line.slice(0, 3))).toEqual([
      ['c', source(2), target(2)],
      ['e', source(3), target(3)],
      ['u', source(4), target(4)],
      ['a', expect.any(String)],
    ]);
    expect(outcome).toMatchObject({
      calls: 0,
      heard: [{ objectApiName: 'Contact', rows: 1 }],
      found: [],
      notFound: [],
      uncertain: [],
    });
    expect(org.queries).toEqual([]);
    expect(callsInFlight(file)).toBe(0);
    expect(inFlightLines(outcome, 'TGT', 'removal')).toEqual([
      expect.stringMatching(
        /^the run's journal was cut before the last records it wrote, .*: 1 Contact$/,
      ),
    ]);
  });

  it('looks in the target for the rows whose answer the run lost too, and for a call it says nothing of', async () => {
    for (const kept of [
      { table: table([2]), created: created([2]), existing: [], mayHaveBeenWritten: created([3]) },
      { table: {}, created: [], existing: [] },
    ]) {
      const file = memoryRunFile(journalOf([], [2, 3]));
      const org = targetHolding([held(2), held(3)]);
      const outcome = await reconcileInFlight(file, org, undefined, heardAnswersOf(kept));

      expect(outcome.calls).toBe(1);
      expect(ForgeRunStore.open(file).targetOf(source(2))).toBe(target(2));
      expect(ForgeRunStore.open(file).targetOf(source(3))).toBe(target(3));
      expect(org.queries.length).toBeGreaterThan(0);
    }
  });

  it('owes a row written over a record the lookups it went in without, and keeps the records a job wrote for no row', async () => {
    const disk = memoryRunFile(HEAD);
    const store = ForgeRunStore.open(disk);
    store.beginPart(new Date(SENT_AT));
    const fields = fingerprintFields([contact(2)]);
    const owes = [{ field: 'ReportsToId', sourceRefId: source(9) }];
    store.sent(
      'Contact',
      fields,
      [{ sourceId: source(2), fingerprint: rowFingerprint(contact(2), fields, KEY), owes }],
      new Date(SENT_AT),
    );
    store.flush();
    const before = disk.text();
    const outcome = await reconcileInFlight(
      disk,
      targetHolding([]),
      undefined,
      heardAnswersOf({
        table: table([2]),
        created: [],
        existing: [],
        unattributed: [
          { objectApiName: 'Contact', ids: [target(7), target(2)] },
          { objectApiName: 'Case', ids: [idOf('500T', 1)] },
        ],
      }),
    );

    expect(added(before, disk.text())).toEqual([
      ['n', 'Contact', [target(7)]],
      ['u', source(2), target(2), 'Contact'],
      ['o', 'Contact', target(2), source(2), 'ReportsToId', source(9), 0],
      ['a', expect.any(String)],
    ]);
    expect(outcome.heard).toEqual([{ objectApiName: 'Contact', rows: 1 }]);
  });
});

describe('the upsert calls a journal names no answer of, looked for by their external id', () => {
  /** A contact as an upsert sends it: matched on its external id. */
  const upserted = (n: number): Record<string, unknown> => ({
    LastName: `Upserted ${n}`,
    Ext__c: `EXT-${n}`,
  });
  const keyOf = (n: number): string | undefined => externalIdKey(upserted(n), 'Ext__c', KEY);

  /** A journal whose run sent the rows `rows` in an upsert call it names no answer of. */
  function upsertJournal(rows: number[], key = keyOf): string {
    const disk = memoryRunFile(HEAD);
    const store = ForgeRunStore.open(disk);
    store.beginPart(new Date(SENT_AT));
    const payloads = rows.map(upserted);
    const fields = fingerprintFields(payloads);
    store.sent(
      'Contact',
      fields,
      rows.map((n, i) => {
        const externalKey = key(n);
        return {
          sourceId: source(n),
          fingerprint: rowFingerprint(payloads[i], fields, KEY),
          ...(externalKey !== undefined ? { externalKey } : {}),
        };
      }),
      new Date(SENT_AT),
      'Ext__c',
    );
    store.flush();
    return disk.text();
  }

  it('keeps as created by the run the records the call created, found by the value of their external id, and leaves the ones it wrote over', async () => {
    const text = upsertJournal([1, 2, 3]);
    const file = memoryRunFile(text);
    // Created in the window by the run's user: the rows 1 and 3. Row 2 wrote
    // over a record the target held before the run, which the read of the
    // window does not return. The target keeps the value in another case.
    const org = targetHolding([
      { Id: target(1), ...upserted(1) },
      { Id: target(3), ...upserted(3), Ext__c: 'ext-3', LastName: 'Changed by a flow' },
    ]);

    const outcome = await reconcileInFlight(file, org);

    expect(outcome).toMatchObject({
      calls: 1,
      found: [{ objectApiName: 'Contact', rows: 2 }],
      notFound: [{ objectApiName: 'Contact', rows: 1 }],
      uncertain: [],
    });
    expect(org.queries[0]).toContain('Ext__c');
    const lines = added(text, file.text());
    expect(lines.filter(([tag]) => tag === 'c')).toEqual([
      ['c', source(1), target(1), 'Contact', 'found-owed'],
      ['c', source(3), target(3), 'Contact', 'found-owed'],
    ]);
    expect(lines.at(-1)?.[0]).toBe('a');
  });

  it('leaves a record typed in minutes later with the external id of a row the org never had', async () => {
    const text = upsertJournal([1]);
    const file = memoryRunFile(text);
    const typedIn = {
      Id: target(9),
      ...upserted(1),
      CreatedDate: '2026-10-20T10:04:00.000+0000',
    };

    const outcome = await reconcileInFlight(file, targetHolding([typedIn]));

    expect(outcome.found).toEqual([]);
    expect(outcome.uncertain).toEqual([{ objectApiName: 'Contact', rows: 1 }]);
    expect(outcome.alike).toEqual([{ objectApiName: 'Contact', ids: [target(9)] }]);
    expect(file.text()).toBe(text);
  });

  it('says a row may be in the target when two records of the window carry its external id, and leaves the call open', async () => {
    const text = upsertJournal([1]);
    const file = memoryRunFile(text);

    const outcome = await reconcileInFlight(
      file,
      targetHolding([
        { Id: target(1), ...upserted(1) },
        { Id: target(7), ...upserted(1) },
      ]),
    );

    expect(outcome.found).toEqual([]);
    expect(uncertainRows(outcome)).toBe(1);
    expect(added(text, file.text()).some(([tag]) => tag === 'a')).toBe(false);
  });

  it('says a row kept without the value it matches on may be in the target', async () => {
    const text = upsertJournal([1, 2], (n) => (n === 1 ? keyOf(1) : undefined));
    const file = memoryRunFile(text);

    const outcome = await reconcileInFlight(
      file,
      targetHolding([{ Id: target(1), ...upserted(1) }]),
    );

    expect(outcome.found).toEqual([{ objectApiName: 'Contact', rows: 1 }]);
    expect(uncertainRows(outcome)).toBe(1);
  });

  it('leaves the rows the target does not hold uncertain while the org may still be running the call', async () => {
    const text = upsertJournal([1, 2]);
    const file = memoryRunFile(text);
    const at = '2026-10-20T10:02:00.000Z';

    const outcome = await reconcileInFlight(
      file,
      targetHolding([{ Id: target(1), ...upserted(1) }], { serverTime: at }),
      () => new Date(at),
    );

    expect(outcome.found).toEqual([{ objectApiName: 'Contact', rows: 1 }]);
    expect(outcome.notFound).toEqual([]);
    expect(outcome.uncertain).toEqual([{ objectApiName: 'Contact', rows: 1 }]);
    expect(outcome.callsUnderway).toEqual([
      expect.objectContaining({ rows: 1, leftMs: 8 * 60_000 }),
    ]);
    expect(callsInFlight(file)).toBe(1);
  });

  it('looks for what both sends of a call that went on with one more created, and waits for the last', async () => {
    const disk = memoryRunFile(HEAD);
    const store = ForgeRunStore.open(disk);
    const time = (minutes: number): string =>
      new Date(Date.parse(SENT_AT) + minutes * 60_000).toISOString();
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(SENT_AT) });
    try {
      store.beginPart(new Date());
      const calls = insertCallsIn(store);
      const rows = [1, 2].map((n) => ({ sourceId: source(n), payload: upserted(n) }));
      const callId = calls.sending('Contact', rows, 'Ext__c') ?? '';
      // Killed in its second send, eight minutes after the first.
      await calls.through?.(callId, async () => {
        vi.setSystemTime(Date.parse(time(8)));
        await tellOneMoreSend();
      });
    } finally {
      vi.useRealTimers();
    }
    store.flush();
    const file = memoryRunFile(disk.text());
    expect(callsInFlight(file)).toBe(1);
    const org = targetHolding([{ Id: target(1), ...upserted(1) }], { serverTime: time(12) });

    const outcome = await reconcileInFlight(file, org, () => new Date(time(12)));

    expect(org.queries[0]).toContain('CreatedDate >= 2026-10-20T09:58:00Z');
    expect(org.queries[0]).toContain('CreatedDate <= 2026-10-20T10:18:00Z');
    expect(outcome.found).toEqual([{ objectApiName: 'Contact', rows: 1 }]);
    expect(outcome.uncertain).toEqual([{ objectApiName: 'Contact', rows: 1 }]);
    expect(outcome.callsUnderway).toEqual([
      expect.objectContaining({ rows: 1, sentAt: time(8), leftMs: 6 * 60_000 }),
    ]);
  });

  it('takes what each send of a call created, killed in its third before the org made anything of it', async () => {
    const lines = upsertJournal([1, 2, 3, 4, 5]).split('\n');
    const sent = lines.find((line) => line.startsWith('["x"')) ?? '';
    const time = (minutes: number): string =>
      new Date(Date.parse(SENT_AT) + minutes * 60_000).toISOString();
    const again = [4, 8].map((minutes) => sent.replace(SENT_AT, time(minutes)));
    expect(new Set([sent, ...again]).size).toBe(3);
    const file = memoryRunFile([...lines.slice(0, -1), ...again, ''].join('\n'));
    // Two rows by the first send, two by the second, seconds after it went.
    const made = [1, 2, 3, 4].map((n) => {
      const CreatedDate = new Date(Date.parse(time(n < 3 ? 0 : 4)) + 30_000).toISOString();
      return { Id: target(n), ...upserted(n), CreatedDate, SystemModstamp: CreatedDate };
    });

    const outcome = await reconcileInFlight(file, targetHolding(made));

    expect(outcome.found).toEqual([{ objectApiName: 'Contact', rows: 4 }]);
    expect(outcome.alike ?? []).toEqual([]);
  });

  it('counts an upsert call under way among the calls a journal names no answer of', () => {
    expect(callsInFlight(memoryRunFile(upsertJournal([1, 2])))).toBe(1);
  });
});

describe('the key a journal’s calls are printed under', () => {
  /** `text` as the file of a run on disk: its key `key`, at a path of its own. */
  function onDisk(text: string, key: string | undefined) {
    let gone = false;
    const file = Object.assign(memoryRunFile(text), {
      key: {
        path: '/runs/forge-runs/run.key.json',
        read: () => (gone ? undefined : key),
        make: () => {
          throw new Error('no key is made to read a journal back');
        },
        forget: () => {
          gone = true;
        },
      },
    });
    return { file, gone: () => gone };
  }

  it('still finds the rows of a journal begun by an earlier version, which had none', async () => {
    const text = journalOf([1], [2, 3], { key: 'none' });
    expect(text).toMatch(/"[01][0-9a-z]{13}"/);
    const { file } = onDisk(text, undefined);

    const outcome = await reconcileInFlight(file, targetHolding([held(1), held(2), held(3)]));

    expect(outcome.found).toEqual([{ objectApiName: 'Contact', rows: 2 }]);
    expect(outcome.keyMissing).toBeUndefined();
    expect((await reconcileInFlight(file, targetHolding([]))).calls).toBe(0);
  });

  it('finds in one reading the rows of a part that had no key and of the one that went on with one', async () => {
    const before = journalOf([], [1], { key: 'none' });
    const store = memoryRunFile(before);
    const next = ForgeRunStore.open(store);
    next.beginPart(new Date(SENT_AT));
    const fields = fingerprintFields([contact(2)]);
    next.sent(
      'Contact',
      fields,
      [{ sourceId: source(2), fingerprint: rowFingerprint(contact(2), fields, KEY) }],
      new Date(SENT_AT),
    );
    next.flush();
    const { file, gone } = onDisk(store.text(), KEY);

    const outcome = await reconcileInFlight(file, targetHolding([held(1), held(2)]));

    expect(outcome.found).toEqual([{ objectApiName: 'Contact', rows: 2 }]);
    // Every call closed, nothing is looked for by the prints again.
    expect(gone()).toBe(true);
  });

  it('writes no row again when it is gone and the org may hold them, and says which file to put back', async () => {
    const text = journalOf([1], [2, 3]);
    const { file } = onDisk(text, undefined);

    const outcome = await reconcileInFlight(file, targetHolding([held(1), held(2), held(3)]));

    expect(outcome.found).toEqual([]);
    expect(outcome.notFound).toEqual([]);
    expect(outcome.uncertain).toEqual([{ objectApiName: 'Contact', rows: 2 }]);
    expect(outcome.keyMissing).toBe('/runs/forge-runs/run.key.json');
    expect(file.text()).toBe(text);
    expect(inFlightLines(outcome, 'uat').at(-1)).toBe(
      '  The key file that lets SandForge recognize the records of those rows is missing or ' +
        'cannot be read, so none of them could be matched. Put /runs/forge-runs/run.key.json ' +
        'back where the run kept it, then resume the run again.',
    );
    expect(inFlightLines(outcome, 'uat', 'removal').at(-1)).toContain(
      'then delete the records of the run again.',
    );
    expect(inFlightLines(outcome, 'uat', 'preview').at(-1)).toContain(
      'then preview the deletion of its records again.',
    );

    // Put back, it tells them.
    const back = onDisk(file.text(), KEY);
    const told = await reconcileInFlight(back.file, targetHolding([held(1), held(2), held(3)]));
    expect(told.found).toEqual([{ objectApiName: 'Contact', rows: 2 }]);
  });

  it('leaves to the resume, its key gone, the rows of a call that wrote nothing', async () => {
    const { file } = onDisk(journalOf([], [2, 3]), undefined);

    const outcome = await reconcileInFlight(file, targetHolding([]));

    expect(outcome.notFound).toEqual([{ objectApiName: 'Contact', rows: 2 }]);
    expect(outcome.keyMissing).toBeUndefined();
  });

  it('writes no row of an upsert again when it is gone and the org may hold them', async () => {
    const row = { LastName: 'Marked', Ext__c: 'EXT-1' };
    const disk = memoryRunFile(HEAD);
    const store = ForgeRunStore.open(disk);
    store.beginPart(new Date(SENT_AT));
    const fields = fingerprintFields([row]);
    store.sent(
      'Contact',
      fields,
      [
        {
          sourceId: source(1),
          fingerprint: rowFingerprint(row, fields, KEY),
          externalKey: externalIdKey(row, 'Ext__c', KEY),
        },
      ],
      new Date(SENT_AT),
      'Ext__c',
    );
    store.flush();
    const records = [{ Id: target(1), ...row }];

    const without = await reconcileInFlight(
      onDisk(disk.text(), undefined).file,
      targetHolding(records),
    );
    expect(without.uncertain).toEqual([{ objectApiName: 'Contact', rows: 1 }]);
    expect(without.keyMissing).toBeDefined();
    const withIt = await reconcileInFlight(onDisk(disk.text(), KEY).file, targetHolding(records));
    expect(withIt.found).toEqual([{ objectApiName: 'Contact', rows: 1 }]);
  });

  it('is kept while a call is left open', async () => {
    const { file, gone } = onDisk(journalOf([], [1, 2]), KEY);

    // A record of the window no row explains: the row not found may be it.
    const outcome = await reconcileInFlight(
      file,
      targetHolding([held(1), { ...held(2), LastName: 'Changed by a flow' }]),
    );

    expect(outcome.uncertain).toEqual([{ objectApiName: 'Contact', rows: 1 }]);
    expect(outcome.keyMissing).toBeUndefined();
    expect(gone()).toBe(false);
  });
});

describe('when the rows of a journal were sent', () => {
  const time = (at: string): Date => new Date(`2026-10-16T${at}.000Z`);
  /** The seconds after ten each row was sent from and to, of the calls `write` keeps. */
  function sent(
    write: (store: ForgeRunStore, call: (rows: number[], at: string) => string) => void,
    asked: number[],
  ): Array<[number, number] | undefined> {
    const disk = memoryRunFile(HEAD);
    const store = ForgeRunStore.open(disk);
    store.beginPart(time('10:00:00'));
    write(store, (rows, at) =>
      store.sent(
        'Contact',
        ['LastName'],
        rows.map((n) => ({ sourceId: source(n), fingerprint: 'f' })),
        time(at),
      ),
    );
    store.close();
    const spans = rowsSentIn(disk, new Set(asked.map(source)));
    const seconds = (at: number): number => (at - time('10:00:00').getTime()) / 1_000;
    return asked.map((n) => {
      const span = spans.get(source(n));
      return span && [seconds(span.from), seconds(span.to)];
    });
  }

  it('are those of their calls, up to the last one gone when each was answered', () => {
    expect(
      sent(
        (store, call) => {
          const first = call([1, 2], '10:00:01');
          const beside = call([3], '10:00:05');
          store.answered(first);
          // Sent again, smaller, once the target refused the call.
          store.answered(call([2], '10:00:09'));
          store.answered(beside);
          call([4], '10:00:30');
        },
        [1, 2, 3, 4, 5],
      ),
    ).toEqual([[1, 5], [1, 9], [5, 9], [30, 30], undefined]);
  });

  it('go, of a Bulk API job, to the first time the journal gives after its answer', () => {
    expect(
      sent(
        (store, call) => {
          const job = call([1], '10:00:01');
          store.jobOpened(job, '750000000000001AAA');
          store.answered(job);
          call([2], '10:04:00');
        },
        [1, 2],
      ),
    ).toEqual([
      [1, 240],
      [240, 240],
    ]);
  });
});

describe('the calls a journal names no answer of', () => {
  it('names each by its object, the rows no record is named of, and when it went; an answered one, or none, is none', () => {
    expect(openCallsOf(memoryRunFile(journalOf([1], [2, 3])))).toEqual([
      { objectApiName: 'Contact', rows: 2, at: SENT_AT },
    ]);
    expect(openCallsOf(memoryRunFile(journalOf([1], [2, 3], { answered: true })))).toEqual([]);
    expect(openCallsOf(memoryRunFile(HEAD))).toEqual([]);
    expect(rowsUnansweredIn(memoryRunFile(journalOf([1], [2, 3])))).toEqual([
      { objectApiName: 'Contact', sourceIds: [source(2), source(3)] },
    ]);
  });

  it('names the rows of the calls sent since a time alone, asked for the last part of a run', () => {
    const later = '2026-12-30T00:00:00.000Z';
    const disk = memoryRunFile(journalOf([], [1]));
    const store = ForgeRunStore.open(disk);
    store.beginPart(new Date(later));
    const row = { sourceId: source(2), fingerprint: rowFingerprint(contact(2), ['LastName'], KEY) };
    store.sent('Contact', ['LastName'], [row], new Date(later));
    store.flush();

    const of = (...rows: number[]) => ({ objectApiName: 'Contact', sourceIds: rows.map(source) });
    expect(rowsUnansweredIn(disk)).toEqual([of(1), of(2)]);
    expect(rowsUnansweredIn(disk, later)).toEqual([of(2)]);
  });

  it('leaves out a row named since, and a call every row of which is', () => {
    const disk = memoryRunFile(journalOf([], [1, 2]));
    const store = ForgeRunStore.open(disk);
    store.beginPart(new Date(SENT_AT));
    store.setMapping('created', source(1), target(1), 'Contact');
    store.flush();
    expect(openCallsOf(disk)).toMatchObject([{ rows: 1 }]);

    store.setMapping('created', source(2), target(2), 'Contact');
    store.flush();
    expect(openCallsOf(disk)).toEqual([]);
  });
});

describe('reconciling a call sent as a Bulk API job', () => {
  const JOB = '750000000000001AAA';

  /** A journal whose run sent contacts `rows` as a job, opened, its answer never kept. */
  function jobJournal(rows: number[], opened = true): string {
    const disk = memoryRunFile(HEAD);
    const store = ForgeRunStore.open(disk);
    store.beginPart(new Date(SENT_AT));
    const payloads = rows.map(contact);
    const fields = fingerprintFields(payloads);
    const callId = store.sent(
      'Contact',
      fields,
      rows.map((n, i) => ({
        sourceId: source(n),
        fingerprint: rowFingerprint(payloads[i], fields, KEY),
      })),
      new Date(SENT_AT),
    );
    if (opened) store.jobOpened(callId, JOB);
    store.flush();
    return disk.text();
  }

  /** A successful result of the job: the cells it was sent, as a CSV echoes them, and its id. */
  function result(n: number, id = target(n)): Record<string, unknown> {
    const cells = Object.fromEntries(
      Object.entries(contact(n)).map(([field, value]) => [field, String(value)]),
    );
    return { sf__Id: id, sf__Created: 'true', ...cells };
  }

  /** A target whose job `JOB` reads back as `read`, and whose window must never be read. */
  function targetWithJob(read: JobResultsRead): InFlightTarget & { queries: string[] } {
    const org = targetHolding([]);
    return { ...org, readJob: vi.fn(async () => read) };
  }

  it('names the records of a job that ended while the key of the journal is gone, and finds the row of each once it is back', async () => {
    const key = { path: '/runs/run.key.json', make: () => KEY, forget: () => undefined };
    const gone = Object.assign(memoryRunFile(jobJournal([1, 2, 3])), {
      key: { ...key, read: () => undefined },
    });
    const org = targetWithJob({
      state: 'ended',
      info: { state: 'JobComplete' },
      results: {
        successfulResults: [1, 2, 3].map((n) => result(n)),
        failedResults: [],
        unprocessedRecords: [],
      },
    });

    const without = await reconcileInFlight(gone, org);

    expect(without.uncertain).toEqual([{ objectApiName: 'Contact', rows: 3 }]);
    expect(without.keyMissing).toBe('/runs/run.key.json');
    // The journal names each record of the job all the same: a removal takes them.
    expect(without.unattributed).toEqual([{ objectApiName: 'Contact', rows: 3 }]);
    expect(unreachableAfter(undefined, without)).toBe(0);

    const back = Object.assign(memoryRunFile(gone.text()), { key: { ...key, read: () => KEY } });
    const withIt = await reconcileInFlight(back, org);
    expect(withIt.found).toEqual([{ objectApiName: 'Contact', rows: 3 }]);
    expect(withIt.keyMissing).toBeUndefined();
  });

  it('keeps the rows its results answer as written by the run, by their fingerprint, and reads no window', async () => {
    const text = jobJournal([1, 2, 3]);
    const file = memoryRunFile(text);
    const org = targetWithJob({
      state: 'ended',
      info: { state: 'JobComplete' },
      // Out of the order sent, as a job's results come.
      results: { successfulResults: [result(3), result(1)], failedResults: [] },
    });

    const outcome = await reconcileInFlight(file, org);

    expect(org.readJob).toHaveBeenCalledWith(JOB);
    expect(org.queries).toEqual([]);
    expect(outcome.found).toEqual([{ objectApiName: 'Contact', rows: 2 }]);
    expect(outcome.notFound).toEqual([{ objectApiName: 'Contact', rows: 1 }]);
    const lines = added(text, file.text());
    expect(lines.filter(([tag]) => tag === 'c')).toEqual([
      ['c', source(1), target(1), 'Contact', 'found-owed'],
      ['c', source(3), target(3), 'Contact', 'found-owed'],
    ]);
    expect(lines.at(-1)?.[0]).toBe('a');
    expect((await reconcileInFlight(file, org)).calls).toBe(0);
  });

  it('keeps as the run’s, under no row, the records the job wrote that no row could be matched to', async () => {
    const text = jobJournal([1, 2]);
    const file = memoryRunFile(text);
    const changed = { ...result(2), LastName: 'Changed by a flow' };
    const org = targetWithJob({
      state: 'ended',
      info: { state: 'JobComplete' },
      results: { successfulResults: [result(1), changed] },
    });

    const outcome = await reconcileInFlight(file, org);

    expect(outcome.found).toEqual([{ objectApiName: 'Contact', rows: 1 }]);
    // Row 2 may be the record no row matched: never written again, its call left open.
    expect(outcome.notFound).toEqual([]);
    expect(uncertainRows(outcome)).toBe(1);
    const lines = added(text, file.text());
    expect(lines).toContainEqual(['n', 'Contact', [target(2)]]);
    expect(lines.filter(([tag]) => tag === 'a')).toEqual([]);
    // What a removal of the part takes back: the record found, and the one no row matched.
    const records = JournalPart.read(file, 0)?.runRecords();
    const ids: string[] = [];
    for await (const page of records?.pages('Contact') ?? []) ids.push(...page);
    expect(ids.sort()).toEqual([target(1), target(2)].sort());

    // Read again, the job says the same: row 2 stays uncertain, the record
    // is not named twice, and the call stays open.
    const after = file.text();
    const again = await reconcileInFlight(file, org);
    expect(again.calls).toBe(1);
    expect(uncertainRows(again)).toBe(1);
    expect(again.notFound).toEqual([]);
    expect(added(after, file.text())).toEqual([]);
  });

  it('writes again the rows of a job it answered none of, when every record it wrote is matched', async () => {
    const text = jobJournal([1, 2]);
    const file = memoryRunFile(text);
    const org = targetWithJob({
      state: 'ended',
      info: { state: 'JobComplete' },
      results: { successfulResults: [result(1)], failedResults: [] },
    });

    const outcome = await reconcileInFlight(file, org);

    expect(outcome.notFound).toEqual([{ objectApiName: 'Contact', rows: 1 }]);
    expect(uncertainRows(outcome)).toBe(0);
    expect(added(text, file.text()).at(-1)?.[0]).toBe('a');
  });

  it('finds each row of a job some of whose rows went without their owner, inactive in the target', async () => {
    // The target holds the owner of rows 2 and 3 inactive: they went in
    // without OwnerId, their cell empty, and the target gave them the user the
    // run writes as. A field one row leaves out is no part of any row's
    // fingerprint, so whatever the job echoes in that cell — empty, or the id
    // of the user it gave the record to — each row is found again by its own.
    const INACTIVE = idOf('005I', 1);
    const sentRow = (n: number): Record<string, unknown> =>
      n === 2 || n === 3 ? contact(n) : { ...contact(n), OwnerId: INACTIVE };
    const disk = memoryRunFile(HEAD);
    const store = ForgeRunStore.open(disk);
    store.beginPart(new Date(SENT_AT));
    const payloads = [1, 2, 3, 4].map(sentRow);
    const fields = fingerprintFields(payloads);
    expect(fields).not.toContain('OwnerId');
    const callId = store.sent(
      'Contact',
      fields,
      [1, 2, 3, 4].map((n, i) => ({
        sourceId: source(n),
        fingerprint: rowFingerprint(payloads[i], fields, KEY),
      })),
      new Date(SENT_AT),
    );
    store.jobOpened(callId, JOB);
    store.flush();
    const text = disk.text();
    const file = memoryRunFile(text);
    const echoed = (n: number, ownerCell: string): Record<string, unknown> => ({
      ...result(n),
      OwnerId: ownerCell,
    });
    const org = targetWithJob({
      state: 'ended',
      info: { state: 'JobComplete' },
      results: {
        successfulResults: [
          echoed(1, INACTIVE),
          echoed(2, ''),
          echoed(3, USER),
          echoed(4, INACTIVE),
        ],
        failedResults: [],
      },
    });

    const outcome = await reconcileInFlight(file, org);

    expect(outcome.found).toEqual([{ objectApiName: 'Contact', rows: 4 }]);
    expect(outcome.notFound).toEqual([]);
    expect(uncertainRows(outcome)).toBe(0);
    expect(
      added(text, file.text())
        .filter(([tag]) => tag === 'c')
        .map(([, from, to]) => [from, to]),
    ).toEqual([1, 2, 3, 4].map((n) => [source(n), target(n)]));
  });

  it('takes the records a job wrote under no row for none of a REST call’s rows', async () => {
    // The run kept, under no row, a record its job wrote; a REST call of the
    // same object was under way when it stopped, its row carrying the same
    // values: the record is the job's, not the call's row.
    const disk = memoryRunFile(HEAD);
    const store = ForgeRunStore.open(disk);
    store.beginPart(new Date(SENT_AT));
    store.createdUnattributed('Contact', [target(1)]);
    const payloads = [contact(1)];
    const fields = fingerprintFields(payloads);
    store.sent(
      'Contact',
      fields,
      [{ sourceId: source(1), fingerprint: rowFingerprint(payloads[0], fields, KEY) }],
      new Date(SENT_AT),
    );
    store.flush();
    const file = memoryRunFile(disk.text());

    const outcome = await reconcileInFlight(file, targetHolding([held(1)]));

    expect(outcome.found).toEqual([]);
  });

  it('leaves the rows of a job still running uncertain and its call open, and the rows of one never closed to the resume', async () => {
    const running = memoryRunFile(jobJournal([1, 2]));
    const before = running.text();
    const stillRunning = await reconcileInFlight(running, targetWithJob({ state: 'running' }));
    expect(uncertainRows(stillRunning)).toBe(2);
    expect(running.text()).toBe(before);

    const neverClosed = memoryRunFile(jobJournal([1, 2]));
    const text = neverClosed.text();
    const closed = await reconcileInFlight(neverClosed, targetWithJob({ state: 'never-closed' }));
    expect(closed.notFound).toEqual([{ objectApiName: 'Contact', rows: 2 }]);
    expect(added(text, neverClosed.text())).toEqual([['a', expect.any(String)]]);
  });

  it('says why a job could not be read, its rows uncertain', async () => {
    const file = memoryRunFile(jobJournal([1]));

    const outcome = await reconcileInFlight(
      file,
      targetWithJob({ state: 'unread', reason: 'INVALIDJOB: no such job' }),
    );

    expect(outcome.unread).toEqual([
      { objectApiName: 'Contact', reason: 'INVALIDJOB: no such job' },
    ]);
    expect(uncertainRows(outcome)).toBe(1);
  });

  it('looks for the rows of a call sent before its job opened in the window, as a REST call’s', async () => {
    const text = jobJournal([1], false);
    const file = memoryRunFile(text);
    const org = { ...targetHolding([held(1)]), readJob: vi.fn() };

    const outcome = await reconcileInFlight(file, org);

    expect(org.readJob).not.toHaveBeenCalled();
    expect(outcome.found).toEqual([{ objectApiName: 'Contact', rows: 1 }]);
  });
});

describe('a clone of the whole org killed once its Bulk API job of cases was closed', () => {
  // The sequence of a real run between two scratch orgs: 2 522 cases went in
  // one call, 22 of the source's own and 2 500 a seed wrote; two of them carry
  // the same values and were kept out of the job, to go by REST; the process
  // was killed as the org said the job `UploadComplete`, and the job went on
  // to `JobComplete`, 2 520 processed, 30 seconds after the kill. The three
  // fields every case fills hold the same value on all of them.
  const JOB = '750000000000002AAA';
  const SEEDED = 2500;
  const ROWS = 2522;
  const caseSource = (n: number): string => idOf('500S', n);
  const caseTarget = (n: number): string => idOf('500T', n);
  /** The case `n` as the call sends it: seeded, one of the source's own, or one of the two alike. */
  function caseRow(n: number): Record<string, unknown> {
    const common = { CurrencyIsoCode: 'USD', IsEscalated: false, Status: 'New' };
    if (n <= SEEDED) {
      return {
        ...common,
        Origin: 'Web',
        SuppliedName: `Seeded ${n}`,
        SuppliedEmail: `seeded${n}@example.com.invalid`,
      };
    }
    if (n <= ROWS - 2) return { ...common, Subject: `Case ${n}`, AccountId: idOf('001T', n) };
    return { ...common, Subject: 'Same', Description: 'Same', Origin: 'Phone' };
  }
  const numbers = Array.from({ length: ROWS }, (_, i) => i + 1);
  const twins = new Set([ROWS - 1, ROWS]);
  const JOB_END = '2026-11-13T16:07:33.000+0000';

  /** The journal of the run, as the run kept the call through the journal of its executor. */
  function killedJournal(asJob: boolean): string {
    const disk = memoryRunFile(HEAD);
    const store = ForgeRunStore.open(disk);
    store.beginPart(new Date(SENT_AT));
    const callId = insertCallsIn(store).sending(
      'Case',
      numbers.map((n) => ({ sourceId: caseSource(n), payload: caseRow(n) })),
      undefined,
      asJob,
    );
    if (callId === undefined) throw new Error('no call kept');
    store.jobOpened(callId, JOB);
    store.flush();
    return disk.text();
  }

  /**
   * What the job's results say: a row for each case it wrote, out of the
   * order sent, every column of the job's CSV echoed, an empty cell where a
   * row carried no value, a checkbox as the org writes it back.
   */
  function jobResults(): JsforceIngestJobResults {
    const sent = numbers.filter((n) => !twins.has(n));
    const csv = buildBulkCsv('insert', sent.map(caseRow));
    const successfulResults = sent.map((n, i) => ({
      sf__Id: caseTarget(n),
      sf__Created: 'true',
      ...Object.fromEntries(
        csv.columns.map((column, c) => [
          column,
          column === 'IsEscalated' ? csv.rows[i][c].toUpperCase() : csv.rows[i][c],
        ]),
      ),
    }));
    return {
      successfulResults: successfulResults.reverse(),
      failedResults: [],
      unprocessedRecords: [],
    };
  }

  const ended = (): JobResultsRead => ({
    state: 'ended',
    info: { state: 'JobComplete', numberRecordsProcessed: 2520, systemModstamp: JOB_END },
    results: jobResults(),
  });

  it('links each case the job wrote to its row by what the row was sent with, writes the two alike again, and closes the call', async () => {
    const text = killedJournal(true);
    const file = memoryRunFile(text);
    const org = { ...targetHolding([]), readJob: vi.fn(async () => ended()) };

    const outcome = await reconcileInFlight(file, org);

    expect(org.queries).toEqual([]);
    expect(outcome.found).toEqual([{ objectApiName: 'Case', rows: 2520 }]);
    // Kept out of the job, the two alike were written by nothing: the resume writes them.
    expect(outcome.notFound).toEqual([{ objectApiName: 'Case', rows: 2 }]);
    expect(uncertainRows(outcome)).toBe(0);
    const lines = added(text, file.text());
    const found = lines.filter(([tag]) => tag === 'c');
    expect(found).toHaveLength(2520);
    // Each row to the record the org gave it, never another's.
    for (const [, from, to] of found) {
      expect(String(to)).toBe(caseTarget(Number(String(from).slice(4, 15))));
    }
    expect(lines.filter(([tag]) => tag === 'n')).toEqual([]);
    expect(lines.at(-1)).toEqual(['a', '0.1']);
    // When the job ended, as the org dated it: the part ends no earlier.
    expect(lines).toContainEqual(['d', '0.1', JOB, '2026-11-13T16:07:33.000Z', expect.any(String)]);
    expect((await reconcileInFlight(file, org)).calls).toBe(0);
  });

  it('says for a removal’s preview what the removal would keep of the calls, counted, and for the removal what it keeps', async () => {
    const file = memoryRunFile(killedJournal(false));
    const org = { ...targetHolding([]), readJob: vi.fn(async () => ended()) };

    const outcome = await reconcileInFlight(file, org);

    expect(outcome.unattributed).toEqual([{ objectApiName: 'Case', rows: 2520 }]);
    expect(inFlightLines(outcome, 'TGT', 'preview')).toEqual(
      expect.arrayContaining([
        '1 insert or upsert call(s) were under way when the run stopped, their answer never ' +
          'kept: their rows were looked for in TGT, as a removal looks for them first',
        '  written by a Bulk API job and matched to no row, which a removal keeps as written by ' +
          'the run and deletes with its records, counted here: 2520 Case',
      ]),
    );
    expect(inFlightLines(outcome, 'TGT', 'removal')).toContain(
      '  written by a Bulk API job and matched to no row, kept as written by the run and deleted ' +
        'with its records: 2520 Case',
    );
  });

  it('links none of the rows of a journal that kept no key of them, their one fingerprint shared by all, and says so', async () => {
    // The journal 1.78.0 kept: the fingerprint alone, over the three fields
    // every case fills, the same on all of them.
    const text = killedJournal(false);
    const sentLine = text.split('\n').find((line) => line.startsWith('["x"')) ?? '[]';
    const rows = (JSON.parse(sentLine) as unknown[][])[5] as unknown[][];
    expect(rows[0]).toHaveLength(2);
    const file = memoryRunFile(text);
    const org = { ...targetHolding([]), readJob: vi.fn(async () => ended()) };

    const outcome = await reconcileInFlight(file, org);

    expect(outcome.found).toEqual([]);
    expect(uncertainRows(outcome)).toBe(2522);
    expect(outcome.untold).toEqual([{ objectApiName: 'Case', rows: 2522 }]);
    expect(outcome.ofEndedJobs).toEqual([{ objectApiName: 'Case', rows: 2522 }]);
    expect(outcome.unattributed).toEqual([{ objectApiName: 'Case', rows: 2520 }]);
    const lines = added(text, file.text());
    // Never a record taken for a row: every one of them the run's, under no row.
    expect(lines.filter(([tag]) => tag === 'c')).toEqual([]);
    const unattributedIds = lines
      .filter(([tag]) => tag === 'n')
      .flatMap(([, , ids]) => ids as string[]);
    expect(unattributedIds.sort()).toEqual(
      numbers
        .filter((n) => !twins.has(n))
        .map(caseTarget)
        .sort(),
    );
    expect(lines.filter(([tag]) => tag === 'a')).toEqual([]);
    expect(inFlightLines(outcome, 'TGT')).toContain(
      '  Case: 2522 row(s) the journal cannot tell apart, several under one fingerprint, under ' +
        'which the Bulk API job wrote records: none of those records is linked to a row',
    );
    // A removal takes them back: the journal names them all.
    expect(unnamedUncertainRows(outcome)).toBe(0);
  });

  it('counts out of reach the rows no call looked for sent, and those the target may hold', () => {
    const lost = [{ objectApiName: 'Case', sourceIds: ['a', 'b', 'c'] }];
    const looked = {
      calls: 1,
      found: [{ objectApiName: 'Case', rows: 1 }],
      notFound: [],
      uncertain: [],
      unread: [],
      lookedFor: new Set(['a', 'b']),
    };

    expect(unreachableAfter(lost, undefined)).toBe(3);
    expect(unreachableAfter(lost, looked)).toBe(1);
    const alike = { ...looked, uncertain: [{ objectApiName: 'Case', rows: 1 }] };
    expect(unreachableAfter(lost, alike)).toBe(2);
    expect(unreachableAfter(undefined, alike)).toBe(1);
  });

  it('says the job still open within its hour, with its id, its state, what it processed and when its hour ends', async () => {
    const text = killedJournal(true);
    const file = memoryRunFile(text);
    const org = {
      ...targetHolding([]),
      readJob: vi.fn(async (): Promise<JobResultsRead> => ({
        state: 'running',
        info: { state: 'Open', numberRecordsProcessed: 0 },
        openUntil: '2026-11-13T15:49:00.000Z',
        graceLeftMs: 46 * 60_000 + 10_000,
      })),
    };

    const outcome = await reconcileInFlight(file, org);

    expect(uncertainRows(outcome)).toBe(2520);
    expect(outcome.underway).toEqual([
      {
        objectApiName: 'Case',
        jobId: JOB,
        rows: 2520,
        state: 'Open',
        processed: 0,
        openUntil: '2026-11-13T15:49:00.000Z',
        graceLeftMs: 46 * 60_000 + 10_000,
      },
    ]);
    expect(file.text()).toBe(text);
    expect(inFlightLines(outcome, 'TGT')).toContain(
      `  Case: Bulk API job ${JOB} is Open, 0 row(s) processed: the run stopped before it ` +
        'closed it, and closed, it would still write them; a resume from ' +
        '2026-11-13T15:49:00.000Z, in about 47 minute(s), aborts it if it is open still, then ' +
        'writes its rows',
    );
  });

  it('counts apart, of a job not ended or one it could not read, the rows of the same values kept out of it, which never left', async () => {
    const info = { state: 'InProgress', numberRecordsProcessed: 800 } as const;
    for (const read of [
      { state: 'running', info },
      { state: 'unread', reason: 'INVALIDJOB: no such job' },
    ] satisfies JobResultsRead[]) {
      const file = memoryRunFile(killedJournal(true));
      const org = {
        ...targetHolding([]),
        readJob: vi.fn(async (): Promise<JobResultsRead> => read),
      };

      const outcome = await reconcileInFlight(file, org);

      expect(outcome.uncertain, read.state).toEqual([{ objectApiName: 'Case', rows: 2520 }]);
      expect(outcome.notFound, read.state).toEqual([{ objectApiName: 'Case', rows: 2 }]);
      expect(outcome.keptOutOfJobs, read.state).toEqual([{ objectApiName: 'Case', rows: 2 }]);
      expect(inFlightLines(outcome, 'TGT')).toEqual(
        expect.arrayContaining([
          '  not in TGT, written by the resume: 2 Case',
          "  of those, never sent, their values the same as another row's and kept out of the " +
            'Bulk API job for it: 2 Case',
          '  may already be in TGT: 2520 Case',
        ]),
      );
      // What a removal leaves behind is what the job holds, never the two.
      expect(unnamedUncertainRows(outcome), read.state).toBe(2520);
    }
  });

  it('takes every row for the job’s of a journal that kept no key of them, which tells none apart', async () => {
    const file = memoryRunFile(killedJournal(false));
    const org = {
      ...targetHolding([]),
      readJob: vi.fn(async (): Promise<JobResultsRead> => ({ state: 'running' })),
    };

    const outcome = await reconcileInFlight(file, org);

    expect(uncertainRows(outcome)).toBe(2522);
    expect(outcome.underway?.[0]?.rows).toBe(2522);
    expect(outcome.keptOutOfJobs).toBeUndefined();
  });
});

describe('a job read back over the run’s connection', () => {
  const JOB = '750000000000001AAA';

  /** A jsforce connection whose job `JOB` the org says is in `state`, its results those given. */
  function connection(state: string, results: JsforceIngestJobResults = {}): Connection {
    const job = {
      check: vi.fn(async () => ({ id: JOB, state, numberRecordsProcessed: 1 })),
      getSuccessfulResults: vi.fn(async () => results.successfulResults ?? []),
      getAllResults: vi.fn(async () => results),
      abort: vi.fn(async () => undefined),
    };
    const bulk2 = { job: vi.fn(() => job) };
    return { bulk2 } as unknown as Connection;
  }

  it('reads the job by its id, its state held to an ingest job’s, and its results once it ended', async () => {
    const results = {
      successfulResults: [{ sf__Id: '003000000000001AAA', sf__Created: 'true', LastName: 'A' }],
      failedResults: [],
      unprocessedRecords: [],
    };
    const target = inFlightTargetOf(connection('JobComplete', results), async () => []);

    expect(await target.readJob?.(JOB)).toEqual({
      state: 'ended',
      info: { state: 'JobComplete', numberRecordsProcessed: 1 },
      results,
    });
  });

  it('reads no state the Bulk API does not give an ingest job, and says so', async () => {
    const target = inFlightTargetOf(connection('Closed'), async () => []);

    const read = await target.readJob?.(JOB);

    expect(read).toMatchObject({ state: 'unread' });
    expect(read?.state === 'unread' ? read.reason : '').toContain('not an ingest job');
  });
});

describe('what the platform writes with a record, beside a call under way', () => {
  /** Born the second a call was sent, by the run's user, as the org dates them. */
  const born = { CreatedById: USER, CreatedDate: '2026-10-20T10:00:01.000+0000' };

  /**
   * A target holding `records` per object, answering a read of the run's
   * window as the org does: the object named, the run's user's records in the
   * window, the columns asked — one the object does not have is refused.
   */
  function orgOf(
    records: Record<string, Array<Record<string, unknown>>>,
  ): InFlightTarget & { queries: string[] } {
    const queries: string[] = [];
    return {
      queries,
      queryPages: (soql: string) =>
        (async function* page() {
          queries.push(soql);
          const read =
            /^SELECT (.+) FROM (\w+) WHERE CreatedById = '(\w+)' AND CreatedDate >= (\S+) AND CreatedDate <= (\S+) ORDER BY Id$/.exec(
              soql,
            );
          if (!read) throw new Error(`MALFORMED_QUERY: ${soql}`);
          const [, columns, object, user, from, to] = read;
          const rows = records[object];
          if (!rows) throw new Error(`INVALID_TYPE: sObject type '${object}' is not supported.`);
          const known = new Set(rows.flatMap((row) => Object.keys(row)));
          const names = columns.split(', ');
          const missing = names.find((name) => !known.has(name));
          if (missing)
            throw new Error(`INVALID_FIELD: No such column '${missing}' on entity '${object}'.`);
          yield rows
            .filter((row) => {
              const at = Date.parse(String(row.CreatedDate));
              return row.CreatedById === user && at >= Date.parse(from) && at <= Date.parse(to);
            })
            .map((row) => Object.fromEntries(names.map((name) => [name, row[name] ?? null])));
        })(),
      userId: vi.fn(async () => USER),
      fieldsOf: async () => [
        { name: 'LastName', type: 'string' },
        { name: 'ParentId', type: 'reference' },
        { name: 'Subject', type: 'combobox' },
      ],
    };
  }

  /** The journal of a run, through `write`, then flushed. */
  function journal(write: (store: ForgeRunStore, sent: SentCall) => void): string {
    const disk = memoryRunFile(HEAD);
    const store = ForgeRunStore.open(disk);
    store.beginPart(new Date(SENT_AT));
    write(store, (objectApiName, rows) => {
      const fields = fingerprintFields(rows.map(([, payload]) => payload));
      return store.sent(
        objectApiName,
        fields,
        rows.map(([sourceId, payload]) => ({
          sourceId,
          fingerprint: rowFingerprint(payload, fields, KEY),
        })),
        new Date(SENT_AT),
      );
    });
    store.flush();
    return disk.text();
  }
  type SentCall = (objectApiName: string, rows: Array<[string, Record<string, unknown>]>) => string;

  /** A person account, as a call sends it and the target holds it. */
  const person = (n: number): Record<string, unknown> => ({
    LastName: `Person ${n}`,
    PersonEmail: `person${n}@example.com.invalid`,
  });
  /** Its contact, which the platform writes with it: the same name and email. */
  const itsContact = (n: number): Record<string, unknown> => ({
    Id: idOf('003T', n),
    ...born,
    LastName: `Person ${n}`,
    Email: `person${n}@example.com.invalid`,
    AccountId: idOf('001T', n),
    IsPersonAccount: true,
  });

  it('looks for a call of person accounts among accounts alone: the contacts the platform wrote with them are never read, matched, or left unexplained', async () => {
    const text = journal((_, send) => {
      send('Account', [
        [idOf('001S', 1), person(1)],
        [idOf('001S', 2), person(2)],
      ]);
    });
    const file = memoryRunFile(text);
    const org = orgOf({
      Account: [1, 2].map((n) => ({ Id: idOf('001T', n), ...born, ...person(n) })),
      Contact: [itsContact(1), itsContact(2)],
    });

    const outcome = await reconcileInFlight(file, org);

    expect(outcome).toMatchObject({
      calls: 1,
      found: [{ objectApiName: 'Account', rows: 2 }],
      notFound: [],
      uncertain: [],
      unread: [],
    });
    expect(org.queries.every((soql) => soql.includes(' FROM Account '))).toBe(true);
    expect(added(text, file.text()).filter(([tag]) => tag === 'c')).toEqual([
      ['c', idOf('001S', 1), idOf('001T', 1), 'Account', 'found-owed'],
      ['c', idOf('001S', 2), idOf('001T', 2), 'Account', 'found-owed'],
    ]);
  });

  it.each([
    ['the call wrote none of its contacts, and the journal names them', false, true],
    ['the call wrote both, and the journal names them', true, true],
    ['the call wrote none, and the run could not look them up', false, false],
    ['the call wrote both, and the run could not look them up', true, false],
  ])(
    'matches no contact the platform wrote with a person account to a row of a call of contacts that share its values: %s',
    async (_, written, named) => {
      // The source holds each person twice: as a person account, and as a
      // private contact of the same name and email. The account's contact,
      // which the platform wrote, was mapped as the run links it once the
      // account node had its turn (`mapContactsOfPersonAccounts`) — save
      // where the read of them failed, which leaves the journal silent.
      const privateContact = (n: number): Record<string, unknown> => ({
        LastName: `Person ${n}`,
        Email: `person${n}@example.com.invalid`,
      });
      const text = journal((store, send) => {
        for (const n of [1, 2]) {
          store.setMapping('created', idOf('001S', n), idOf('001T', n), 'Account');
          if (named)
            store.setMapping('existing', idOf('003S', 100 + n), idOf('003T', n), 'Contact');
        }
        send('Contact', [
          [idOf('003S', 1), privateContact(1)],
          [idOf('003S', 2), privateContact(2)],
        ]);
      });
      const file = memoryRunFile(text);
      const org = orgOf({
        Contact: [
          itsContact(1),
          itsContact(2),
          ...(written
            ? [1, 2].map((n) => ({ Id: idOf('003T', 10 + n), ...born, ...privateContact(n) }))
            : []),
        ],
      });

      const outcome = await reconcileInFlight(file, org);

      expect(outcome).toMatchObject({
        found: written ? [{ objectApiName: 'Contact', rows: 2 }] : [],
        notFound: written ? [] : [{ objectApiName: 'Contact', rows: 2 }],
        uncertain: [],
      });
      const found = added(text, file.text()).filter(([tag]) => tag === 'c');
      expect(found.map(([, , targetId]) => targetId)).toEqual(
        written ? [idOf('003T', 11), idOf('003T', 12)] : [],
      );
    },
  );

  it('matches an event a call wrote, and none of its copies in the calendars of its invitees, which hold the same values', async () => {
    const event = { Subject: 'Visit', DurationInMinutes: 60 };
    const text = journal((_, send) => {
      send('Event', [[idOf('00US', 1), event]]);
    });
    const file = memoryRunFile(text);
    const org = orgOf({
      Event: [
        { Id: idOf('00UT', 1), ...born, ...event, IsChild: true },
        { Id: idOf('00UT', 2), ...born, ...event, IsChild: false },
        { Id: idOf('00UT', 3), ...born, ...event, IsChild: true },
      ],
    });

    const outcome = await reconcileInFlight(file, org);

    expect(outcome).toMatchObject({
      found: [{ objectApiName: 'Event', rows: 1 }],
      uncertain: [],
      unread: [],
    });
    expect(added(text, file.text()).filter(([tag]) => tag === 'c')).toEqual([
      ['c', idOf('00US', 1), idOf('00UT', 2), 'Event', 'found-owed'],
    ]);
  });

  it('reads the contacts of an org without person accounts, which has no such column, by the rest', async () => {
    const contact = { LastName: 'Marked 1', Email: 'person1@example.com.invalid' };
    const text = journal((_, send) => {
      send('Contact', [[idOf('003S', 1), contact]]);
    });
    const file = memoryRunFile(text);
    const org = orgOf({ Contact: [{ Id: idOf('003T', 1), ...born, ...contact }] });

    const outcome = await reconcileInFlight(file, org);

    expect(outcome).toMatchObject({
      found: [{ objectApiName: 'Contact', rows: 1 }],
      uncertain: [],
      unread: [],
    });
    expect(org.queries.map((soql) => soql.includes('IsPersonAccount'))).toEqual([true, false]);
  });

  it('leaves unread the contacts an org refuses for another reason, asked once', async () => {
    const text = journal((_, send) => {
      send('Contact', [[idOf('003S', 1), { LastName: 'Marked 1', Gone__c: 'x' }]]);
    });
    const file = memoryRunFile(text);
    const org = orgOf({ Contact: [itsContact(1)] });

    const outcome = await reconcileInFlight(file, org);

    expect(outcome.unread).toEqual([
      { objectApiName: 'Contact', reason: expect.stringContaining('Gone__c') },
    ]);
    expect(outcome.uncertain).toEqual([{ objectApiName: 'Contact', rows: 1 }]);
    expect(org.queries).toHaveLength(1);
  });

  it('matches no post of a record’s creation, which the platform wrote with a case of the run, to a row of a call of feed items', async () => {
    const caseId = idOf('500T', 1);
    const textPost = { ParentId: caseId, Type: 'TextPost', Body: 'Called the customer back' };
    const text = journal((store, send) => {
      store.setMapping('created', idOf('500S', 1), caseId, 'Case');
      send('FeedItem', [[idOf('0D5S', 1), textPost]]);
    });
    const file = memoryRunFile(text);
    const org = orgOf({
      FeedItem: [
        // The platform's, in the case's save, half a minute before the call.
        {
          Id: idOf('0D5T', 1),
          CreatedById: USER,
          CreatedDate: '2026-10-20T09:59:30.000+0000',
          ParentId: caseId,
          Type: 'CreateRecordEvent',
          Body: null,
        },
        // The call's.
        { Id: idOf('0D5T', 2), ...born, ...textPost },
      ],
    });

    const outcome = await reconcileInFlight(file, org);

    expect(outcome).toMatchObject({
      found: [{ objectApiName: 'FeedItem', rows: 1 }],
      notFound: [],
      uncertain: [],
    });
    expect(added(text, file.text()).filter(([tag]) => tag === 'c')).toEqual([
      ['c', idOf('0D5S', 1), idOf('0D5T', 2), 'FeedItem', 'found-owed'],
    ]);
  });

  /** A target holding, of three cases of the run, the post the platform wrote of each creation. */
  const withCreationPosts = (...posts: Array<Record<string, unknown>>): InFlightTarget =>
    orgOf({
      FeedItem: [
        ...[1, 2, 3].map((n) => ({
          Id: idOf('0D5T', n),
          ...born,
          ParentId: idOf('500T', n),
          Type: 'CreateRecordEvent',
          Body: null,
        })),
        ...posts,
      ],
    });
  /** The journal of a run that wrote three cases, then sent the feed items of `calls`, none answered. */
  const feedCalls = (...calls: Array<Array<Record<string, unknown>>>): string => {
    vi.useFakeTimers({ now: new Date(SENT_AT), toFake: ['Date'] });
    try {
      return journal((store) => {
        for (const n of [1, 2, 3])
          store.setMapping('created', idOf('500S', n), idOf('500T', n), 'Case');
        let row = 0;
        for (const call of calls) {
          insertCallsIn(store).sending(
            'FeedItem',
            call.map((payload) => ({ sourceId: idOf('0D5S', ++row), payload })),
          );
        }
      });
    } finally {
      vi.useRealTimers();
    }
  };
  const textPost = (n: number): Record<string, unknown> => ({
    ParentId: idOf('500T', n),
    Type: 'TextPost',
    Body: `Called the customer back, ${n}`,
  });

  it('says a call of feed items that never went in is not there, beside the posts the platform wrote of the creation of the cases', async () => {
    // Every post of a creation in the window read as a row the target may have
    // changed as it saved it: none of the call was in the org, and the resume
    // asked for a decision on every row.
    const text = feedCalls([textPost(1), textPost(2)]);
    const file = memoryRunFile(text);

    const outcome = await reconcileInFlight(file, withCreationPosts());

    expect(outcome).toMatchObject({
      calls: 1,
      found: [],
      notFound: [{ objectApiName: 'FeedItem', rows: 2 }],
      uncertain: [],
      unread: [],
    });
    expect(added(text, file.text()).map(([tag]) => tag)).toEqual(['a']);
  });

  it('says so beside the posts the platform wrote of a change of a case too', async () => {
    const file = memoryRunFile(feedCalls([textPost(1)]));

    const outcome = await reconcileInFlight(
      file,
      withCreationPosts(
        { Id: idOf('0D5T', 4), ...born, ParentId: idOf('500T', 1), Type: 'TrackedChange' },
        { Id: idOf('0D5T', 5), ...born, ParentId: idOf('500T', 1), Type: 'ChangeStatusPost' },
      ),
    );

    expect(outcome).toMatchObject({
      notFound: [{ objectApiName: 'FeedItem', rows: 1 }],
      uncertain: [],
    });
  });

  it('matches the post of a creation to no row that fills its case alone', async () => {
    // The two rows share one field, the case each hangs from, and the platform's
    // post of the case fills it with the same value.
    const file = memoryRunFile(
      feedCalls([
        { ParentId: idOf('500T', 1), Body: 'Called back' },
        { ParentId: idOf('500T', 2), Title: 'The offer' },
      ]),
    );

    expect(await reconcileInFlight(file, withCreationPosts())).toMatchObject({
      found: [],
      notFound: [{ objectApiName: 'FeedItem', rows: 2 }],
      uncertain: [],
    });
  });

  it.each([
    [
      'its call sent the post of a creation itself',
      () =>
        feedCalls([
          textPost(1),
          { ParentId: idOf('500T', 9), Type: 'CreateRecordEvent', Body: 'x' },
        ]),
      2,
    ],
    [
      'another call under way sent one',
      () =>
        feedCalls(
          [textPost(1)],
          [{ ParentId: idOf('500T', 9), Type: 'CreateRecordEvent', Body: 'x' }],
        ),
      2,
    ],
    [
      'its journal does not say what its rows are',
      () =>
        feedCalls([textPost(1)])
          .split('\n')
          .filter((line) => !line.startsWith('["f"'))
          .join('\n'),
      1,
    ],
  ])('keeps a row uncertain beside the posts of a creation when %s', async (_, text, rows) => {
    const file = memoryRunFile(text());

    const outcome = await reconcileInFlight(file, withCreationPosts());

    expect(outcome).toMatchObject({
      found: [],
      notFound: [],
      uncertain: [{ objectApiName: 'FeedItem', rows }],
    });
  });

  it('keeps a row uncertain beside a post someone could have written', async () => {
    const file = memoryRunFile(feedCalls([textPost(1)]));

    const outcome = await reconcileInFlight(
      file,
      withCreationPosts({ Id: idOf('0D5T', 4), ...born, ...textPost(1), Body: 'Changed as saved' }),
    );

    expect(outcome.uncertain).toEqual([{ objectApiName: 'FeedItem', rows: 1 }]);
  });
});
