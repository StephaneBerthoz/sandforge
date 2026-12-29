import { describe, it, expect, vi } from 'vitest';
import type { Connection } from 'jsforce';
import { recordWriteHeaders } from '@sandforge/shared';
import type { SaveOutcome } from '../../core/common/existingRecordMatch.js';
import {
  AutopilotCalls,
  NEVER_SENT,
  autopilotWrites,
  untilTheStop,
  type RecordsToSend,
  type SendRecords,
} from './autopilotWrites.js';
import type { NotedCall } from '../sync/sessionCallsOut.js';
import { limitTriggerOrg, type LimitTriggerOrg } from '../../test/limitTriggerOrg.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/** Contacts of the source, each told apart by its name. */
const contacts = (count: number): Record<string, unknown>[] =>
  Array.from({ length: count }, (_, n) => ({ Id: `003S${n}`, LastName: `Contact ${n}` }));

/** Sends a call with nothing noting it. */
const noted: NotedCall = (_call, send) => send();

/** The insert of a run over `org`. */
const insertInto = (org: LimitTriggerOrg): SendRecords =>
  autopilotWrites(org.connection as unknown as Connection, { noted }).insert;

/** Contacts to send into `org`, 200 a call, by a run nothing stops. */
const into = (org: LimitTriggerOrg, count: number): RecordsToSend => ({
  op: 'insert',
  objectApiName: 'Contact',
  records: contacts(count),
  maxSize: 200,
  send: insertInto(org),
  stopped: async () => false,
});

describe('autopilotWrites', () => {
  it("creates records without the source's Id and jsforce's envelope, past the target's duplicate rules", async () => {
    const create = vi.fn(async () => [{ id: '003T1', success: true, errors: [] }]);
    const answered = vi.fn();
    const { insert } = autopilotWrites({ sobject: () => ({ create }) } as unknown as Connection, {
      answered,
      noted,
    });
    const record = { Id: '003S1', attributes: { type: 'Contact' }, LastName: 'Doe' };

    const outcomes = await insert('Contact', [record]);

    expect(create).toHaveBeenCalledWith([{ LastName: 'Doe' }], { headers: recordWriteHeaders() });
    expect(outcomes).toMatchObject([{ id: '003T1', success: true }]);
    expect(answered).toHaveBeenCalledWith('insert', 'Contact', outcomes);
    // What the run maps the record by stays on it.
    expect(record).toHaveProperty('Id', '003S1');
  });

  it('holds an update to the date it is given, and tells the time of the target', async () => {
    const update = vi.fn().mockResolvedValue([{ id: '07kT1', success: true, errors: [] }]);
    const target = {
      sobject: () => ({ update }),
      soap: { getServerTimestamp: async () => ({ timestamp: '2026-01-05T10:00:00.000Z' }) },
    };
    const writes = autopilotWrites(target as unknown as Connection, { noted });
    const rows = [{ Id: '07kT1', Roles: 'Buyer' }];

    await writes.update('AccountContactRelation', rows, {
      unmodifiedSince: Date.parse('2026-01-05T09:00:00.000Z'),
    });

    expect(update).toHaveBeenCalledWith(rows, {
      headers: { ...recordWriteHeaders(), 'If-Unmodified-Since': 'Mon, 05 Jan 2026 09:00:00 GMT' },
    });
    expect(await writes.serverTime?.()).toBe('2026-01-05T10:00:00.000Z');
    await expect(
      autopilotWrites({ sobject: () => ({ update }) } as unknown as Connection, {
        noted,
      }).serverTime?.(),
    ).rejects.toThrow('does not tell the time');
  });

  it('updates records by their id, and tells what a call threw before the run hears of it', async () => {
    const lost = new Error('socket hang up');
    const update = vi.fn().mockRejectedValue(lost);
    const threw = vi.fn();
    const writes = autopilotWrites({ sobject: () => ({ update }) } as unknown as Connection, {
      threw,
      noted,
    });

    await expect(writes.update('Order', [{ Id: '801T1', Status: 'Activated' }])).rejects.toBe(lost);

    expect(update).toHaveBeenCalledWith([{ Id: '801T1', Status: 'Activated' }], {
      headers: recordWriteHeaders(),
    });
    expect(threw).toHaveBeenCalledWith(lost);
  });

  it('sends each call through what notes it while it is out, by its object and its records', async () => {
    const calls: unknown[] = [];
    const answer = [{ id: '003T1', success: true, errors: [] }];
    const sobject = () => ({ create: async () => answer, update: async () => answer });
    const writes = autopilotWrites({ sobject } as unknown as Connection, {
      noted: (call, send) => {
        calls.push(call);
        return send();
      },
    });

    await writes.insert('Contact', contacts(2));
    await writes.update('Order', [{ Id: '801T1', Status: 'Activated' }]);

    expect(calls).toEqual([
      { doing: 'insert', objectApiName: 'Contact', rows: 2 },
      { doing: 'update', objectApiName: 'Order', rows: 1 },
    ]);
  });
});

describe('AutopilotCalls', () => {
  it('sends the relations refused for the address of one again without it, which alone stays refused', async () => {
    const refusal = 'INVALID_OPERATION: operation is not allowed';
    const send = vi.fn(async (_object: string, records: Record<string, unknown>[]) =>
      records.map(({ Id: id }): SaveOutcome =>
        records.some((record) => record['Id'] === '0CZ3')
          ? { id: '', success: false, errors: [refusal] }
          : { id: String(id), success: true, errors: [] },
      ),
    );

    const outcomes = await new AutopilotCalls().send({
      op: 'insert',
      objectApiName: 'EmailMessageRelation',
      records: [1, 2, 3, 4].map((n) => ({ Id: `0CZ${n}` })),
      maxSize: 200,
      send,
      stopped: async () => false,
    });

    expect(send.mock.calls.map(([, records]) => records.length)).toEqual([4, 2, 2, 1, 1]);
    expect(outcomes.map(({ errors }) => errors)).toEqual([[], [], [refusal], []]);
  });

  it('keeps the refusal of the relations a stop kept from going again apart from the one at fault', async () => {
    const refusal = 'INVALID_EMAIL_ADDRESS: Lee does not have an accessible email address.';
    const send = vi.fn(async (_object: string, records: Record<string, unknown>[]) =>
      records.map((): SaveOutcome => ({ id: '', success: false, errors: [refusal] })),
    );
    const relations: RecordsToSend = {
      op: 'insert',
      objectApiName: 'EmailMessageRelation',
      records: [{ Id: '0CZ1' }, { Id: '0CZ2' }, { Id: '0CZ3' }],
      maxSize: 200,
      send,
      stopped: async () => send.mock.calls.length === 2,
    };

    const outcomes = await new AutopilotCalls().send(relations);

    expect(send.mock.calls.map(([, records]) => records.length)).toEqual([3, 2]);
    expect(outcomes.map(({ errors }) => errors)).toEqual([[refusal], [refusal], [refusal]]);
  });

  it('writes every record of a call whose trigger passes a limit, each once, in smaller calls, and says what it cost', async () => {
    const org = limitTriggerOrg({ above: 50 });
    const calls = new AutopilotCalls();

    const outcomes = await calls.send(into(org, 200));

    // A record on its own, then halves of the call, down to the size it takes.
    expect(org.rest.slice(0, 3)).toEqual([200, 1, 100]);
    expect(org.written).toHaveLength(200);
    expect(new Set(org.written.map(({ row }) => row['LastName'])).size).toBe(200);
    // In the order of the records, whatever call each went in.
    expect(outcomes.map((outcome) => outcome.id)).toEqual(
      contacts(200).map(
        (contact) => org.written.find(({ row }) => row['LastName'] === contact['LastName'])?.id,
      ),
    );
    expect(calls.smallerCalls()).toEqual([
      {
        objectApiName: 'Contact',
        write: 'insert',
        notes: [
          expect.stringMatching(
            /^Ledger_Trigger hit Too many SOQL queries on a call of 200: sent 50 at a time, \d+ calls more\.$/,
          ),
        ],
        // The same in figures, which the panel words in its reader's language.
        cost: {
          automation: 'Ledger_Trigger',
          limit: 'Too many SOQL queries',
          from: 200,
          size: 50,
          extraCalls: expect.any(Number),
          refusedAlone: 0,
          notTried: 0,
          allowed: 500,
        },
      },
    ]);
    // The size is kept: the next page goes at it at once.
    org.rest.length = 0;
    await calls.send(into(org, 100));
    expect(org.rest).toEqual([50, 50]);
  });

  it('leaves the records refused as the org refused them once the gate allows no smaller call, and says so', async () => {
    const org = limitTriggerOrg({ above: 50 });
    const calls = new AutopilotCalls(0);

    const outcomes = await calls.send(into(org, 120));

    expect(org.rest).toEqual([120]);
    expect(outcomes.every((outcome) => !outcome.success)).toBe(true);
    expect(outcomes[0].errors[0]).toContain('Too many SOQL queries: 101');
    expect(calls.smallerCalls()[0].notes.join(' ')).toContain(
      '120 not sent in smaller calls: what the org has left today allowed the run none.',
    );
    expect(calls.smallerCalls()[0].cost).toMatchObject({ from: 120, notTried: 120, allowed: 0 });
  });

  it('says what to fix when a record sent on its own passes the limit too', async () => {
    const org = limitTriggerOrg({ above: 0 });
    const calls = new AutopilotCalls();

    const outcomes = await calls.send(into(org, 30));

    // The call, then two records on their own: the rest is not halved for nothing.
    expect(org.rest).toEqual([30, 1, 1]);
    expect(outcomes).toHaveLength(30);
    expect(calls.smallerCalls()[0].notes.join(' ')).toContain("fix the target's automation");
  });

  it('sends nothing more once the run is stopped: a record refused keeps its refusal, one never sent is said so', async () => {
    const org = limitTriggerOrg({ above: 50 });
    const calls = new AutopilotCalls();
    await calls.send(into(org, 200));
    org.rest.length = 0;
    let checks = 0;

    // At 50 a call from here: stopped before the second of three.
    const outcomes = await calls.send({
      ...into(org, 150),
      stopped: async () => ++checks >= 1,
    });

    expect(org.rest).toEqual([50]);
    expect(outcomes.filter((outcome) => outcome.success)).toHaveLength(50);
    expect(outcomes.slice(50).every((outcome) => outcome === NEVER_SENT)).toBe(true);
    expect(untilTheStop(outcomes)).toHaveLength(50);

    const fresh = new AutopilotCalls();
    const refusedFirst = await fresh.send({ ...into(org, 80), stopped: async () => true });
    expect(refusedFirst.every((outcome) => outcome !== NEVER_SENT)).toBe(true);
    expect(refusedFirst[79].errors[0]).toContain('System.LimitException');
  });

  it('keeps the answers of the calls before one that threw, and throws the first on', async () => {
    const org = limitTriggerOrg({ above: 50 });
    const insert = insertInto(org);
    let sent = 0;
    const calls = new AutopilotCalls();
    const failing: SendRecords = async (name, records): Promise<SaveOutcome[]> => {
      // The third call: the refused one, a record on its own, then this.
      if (++sent === 3) throw new Error('INVALID_SESSION_ID: Session expired or invalid');
      return insert(name, records);
    };

    const outcomes = await calls.send({ ...into(org, 80), send: failing });

    expect(outcomes[0].success).toBe(true);
    expect(outcomes.filter((outcome) => !outcome.success)).toHaveLength(40);
    expect(outcomes[1].errors).toEqual(['INVALID_SESSION_ID: Session expired or invalid']);

    await expect(
      new AutopilotCalls().send({
        ...into(org, 80),
        send: async () => {
          throw new Error('socket hang up');
        },
      }),
    ).rejects.toThrow('socket hang up');
  });
});
