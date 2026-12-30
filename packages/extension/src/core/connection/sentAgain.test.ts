import type { Connection } from 'jsforce';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  changedOn,
  COLLEAGUE,
  connectionTo,
  DroppingOrg,
  LATER,
  RUN_USER,
  shortWaits,
  type Drop,
  type Row,
} from '../../test/droppingOrg.js';
import { whatTheWriteLeft } from '../common/thrownWrite.js';
import { listensForChanges } from '../engine/changedAsItWrote.js';
import { inItsOwnRun, stopsThisRun } from '../engine/runStop.js';
import { fillingIn, sendUntilAnswered, sentSince } from '../engine/sameSentTwice.js';
import { mayHoldWhatWasSent } from '../common/changedSinceSent.js';
import {
  compositeConnectionOf,
  compositeReader,
} from '../../modules/checkpoint/compositeQueries.js';

const A = '001000000000001AAA';
const B = '001000000000002AAA';
const PARENT = '001000000000009AAA';
const realTimeout = globalThis.setTimeout;

describe('an update or a delete the network breaks', () => {
  let close: (() => void) | undefined;
  beforeEach(() => vi.stubGlobal('setTimeout', shortWaits()));
  afterEach(() => {
    vi.unstubAllGlobals();
    close?.();
  });

  async function connectedTo(org: DroppingOrg): Promise<Connection> {
    const to = await connectionTo(org);
    ({ close } = to);
    return to.conn;
  }
  const accounts = (conn: Connection) => conn.sobject('Account');

  it.each<Drop>(['before', 'after'])(
    'sets a lookup whose update was dropped %s the org had it',
    async (drop) => {
      const org = new DroppingOrg({ Id: A }, { Id: B });
      org.drops = [drop, drop];
      const conn = await connectedTo(org);
      const rows = [
        { Id: A, ParentId: PARENT },
        { Id: B, ParentId: PARENT },
      ];
      expect(await accounts(conn).update(rows)).toEqual([
        { id: A, success: true, errors: [] },
        { id: B, success: true, errors: [] },
      ]);
      expect([A, B].map((id) => org.records.get(id)?.['ParentId'])).toEqual([PARENT, PARENT]);
      // Found as it was sent, a record is written no second time.
      const sent = org.calls.filter((call) => call.startsWith('PATCH'));
      expect(sent).toHaveLength(drop === 'before' ? 3 : 1);
    },
  );

  it('sets it of one record sent alone too', async () => {
    const org = new DroppingOrg({ Id: A });
    org.drops = ['after'];
    const conn = await connectedTo(org);
    expect(await accounts(conn).update({ Id: A, ParentId: PARENT })).toEqual({
      id: A,
      success: true,
      errors: [],
    });
    expect(org.calls.filter((call) => call.startsWith('PATCH'))).toHaveLength(1);
  });

  it('leaves the record someone changed while it waited, says so, and writes the others', async () => {
    const org = new DroppingOrg({ Id: A, Name: 'Acme' }, { Id: B, Name: 'Bolt' });
    org.drops = ['before'];
    org.meanwhile = (records) =>
      void records.set(A, { Id: A, Name: 'By hand', ...changedOn(LATER) });
    const conn = await connectedTo(org);
    const answers = await accounts(conn).update([
      { Id: A, Name: 'Masked 1' },
      { Id: B, Name: 'Masked 2' },
    ]);
    expect(answers).toEqual([
      {
        id: A,
        success: false,
        errors: [
          {
            statusCode: 'CHANGED_SINCE_SENT',
            message:
              'This record was changed in the org before its call could go again: it was left as it ' +
              'is. Set there what the run was to give it, if it still lacks it.',
            fields: [],
          },
        ],
      },
      { id: B, success: true, errors: [] },
    ]);
    expect([A, B].map((id) => org.records.get(id)?.['Name'])).toEqual(['By hand', 'Masked 2']);
    expect(org.calls.at(-1)).toBe(`PATCH ${B}`);
  });

  it('tells the run the call is of which record someone changed, and of no other', async () => {
    const org = new DroppingOrg({ Id: A }, { Id: B });
    org.drops = ['after', 'after'];
    org.meanwhile = (records) =>
      void records.set(B, { ...records.get(B), Name: 'By hand', ...changedOn(LATER) });
    const conn = await connectedTo(org);
    const [run, another] = [new Set<string>(), new Set<string>()];
    const keep = (kept: Set<string>) => (type: string, ids: readonly string[]) =>
      ids.forEach((id) => kept.add(`${type} ${id}`));
    inItsOwnRun(() => listensForChanges(keep(another)));

    await inItsOwnRun(async () => {
      listensForChanges(keep(run));
      await accounts(conn).update([A, B].map((Id) => ({ Id, Name: 'By the run' })));
      expect([...run]).toEqual([`Account ${B}`]);
      run.clear();
      await accounts(conn)
        .update({ Id: B, Name: 'Alone' })
        .catch(() => undefined);
    });

    expect([...run]).toEqual([`Account ${B}`]);
    expect([...another]).toEqual([]);
  });

  describe('told of the records of a send whose answer was lost that the org holds as they were sent', () => {
    const NAMED = { Name: 'By the run' };
    /** The records told of an update of `ids` once `meanwhile` came between its two sends. */
    async function toldOf(
      ids: string[],
      meanwhile: (records: Map<string, Row>) => void,
      { drop = 'after', lacking = [] }: { drop?: Drop; lacking?: string[] } = {},
    ): Promise<string[]> {
      const org = new DroppingOrg(...ids.map((Id) => ({ Id, Name: 'Old' })));
      org.drops = [drop];
      org.lacking = lacking;
      org.meanwhile = meanwhile;
      const conn = await connectedTo(org);
      const told: string[] = [];
      const answers = await inItsOwnRun(async () => {
        listensForChanges((_, theirs) => told.push(...theirs));
        return accounts(conn).update(ids.map((Id) => ({ Id, ...NAMED })));
      });
      close?.();
      close = undefined;
      // Told or not, the record holds what it was sent, and is written no second time.
      expect(answers.map(({ success }) => success)).toEqual(ids.map(() => true));
      expect(ids.map((id) => org.records.get(id)?.['Name'])).toEqual(ids.map(() => NAMED.Name));
      return told;
    }
    /** Someone gives `id` a value the call does not carry, `ms` from now. */
    const phones =
      (id: string, user: string, ms = LATER) =>
      (records: Map<string, Row>) =>
        void records.set(id, { ...records.get(id), Phone: 'By hand', ...changedOn(ms, user) });

    it.each([
      ['the user the run writes as', RUN_USER],
      ['a colleague', COLLEAGUE],
    ])('names the one %s gave another field meanwhile, and no other', async (_, user) => {
      expect(await toldOf([A, B], phones(B, user))).toEqual([B]);
      expect(await toldOf([B], phones(B, user))).toEqual([B]);
    });

    it('names a colleague’s whenever it came', async () => {
      expect(await toldOf([A, B], phones(B, COLLEAGUE, 0))).toEqual([B]);
    });

    it('names none the org dates as it took the send', async () => {
      expect(await toldOf([A, B], () => undefined)).toEqual([]);
      expect(await toldOf([A], () => undefined, { lacking: ['LastModifiedById'] })).toEqual([]);
    });

    it('names none the org wrote together, still at it once the connection had broken, and the one changed after', async () => {
      const itself = (ms: number) => (records: Map<string, Row>) => {
        const later = changedOn(ms, RUN_USER);
        for (const id of [A, B]) records.set(id, { ...records.get(id), ...later });
      };
      expect(await toldOf([A, B], itself(10_000))).toEqual([]);
      const another = '001000000000003AAA';
      const thenBy = (records: Map<string, Row>) => {
        itself(10_000)(records);
        phones(another, RUN_USER)(records);
      };
      expect(await toldOf([A, B, another], thenBy)).toEqual([another]);
    });

    it('names the one changed since where the org does not say by whom', async () => {
      const lacking = ['LastModifiedById'];
      expect(await toldOf([A, B], phones(B, RUN_USER), { lacking })).toEqual([B]);
    });

    it('names those someone gave the very values of the call, which never left', async () => {
      const org = new DroppingOrg();
      const conn = await connectedTo(org);
      const sentAfter = (ms: number) =>
        inItsOwnRun(async () => {
          for (const Id of [A, B])
            org.records.set(Id, { Id, ...NAMED, ...changedOn(ms, RUN_USER) });
          const told: string[] = [];
          listensForChanges((_, theirs) => told.push(...theirs));
          const rows = [A, B].map((Id) => ({ Id, ...NAMED }));
          await sentSince({ firstSentAt: Date.now() }, () => accounts(conn).update(rows));
          expect(org.calls.filter((call) => call.startsWith('PATCH'))).toEqual([]);
          return told;
        });

      // Of the very second it went, it may be the run's own, which made the records just before.
      expect(await sentAfter(0)).toEqual([]);
      expect(await sentAfter(LATER)).toEqual([A, B]);
    });
  });

  it('refuses one record someone changed, sent alone, under the same codes', async () => {
    const org = new DroppingOrg({ Id: A, Name: 'Acme' });
    org.drops = ['before'];
    org.meanwhile = (records) =>
      void records.set(A, { Id: A, Name: 'By hand', ...changedOn(LATER) });
    const conn = await connectedTo(org);
    const update = () => accounts(conn).update({ Id: A, Name: 'Masked' });
    await expect(update()).rejects.toMatchObject({ errorCode: 'MAY_BE_WRITTEN_THEN_CHANGED' });
    // Sent again after a send that never left, the org had nothing.
    const neverLeft = sentSince({ firstSentAt: Date.now() }, update);
    await expect(neverLeft).rejects.toMatchObject({ errorCode: 'CHANGED_SINCE_SENT' });
    expect(org.records.get(A)?.['Name']).toBe('By hand');
  });

  describe('of records someone changed after it went, its answer lost', () => {
    const MAY = 'MAY_BE_WRITTEN_THEN_CHANGED';
    const sent = { Phone: '+33 1 00 00 00 01', Description: 'From the source' };
    /** The colleague changes the description of A over what the org holds of it then. */
    const theDescriptionOfA = (records: Map<string, Row>) =>
      void records.set(A, { ...records.get(A), Description: 'By hand', ...changedOn(LATER) });
    const codeOf = (answer: unknown) =>
      (answer as { errors?: Array<{ statusCode: string }> }).errors?.[0]?.statusCode;

    it.each<[string, Drop, string[], string]>([
      ['the org took it, and it holds another row of it', 'after', [A, B], MAY],
      ['the org took it, and nothing else tells', 'after', [A], MAY],
      ['the org never had it, as another row tells', 'before', [A, B], 'CHANGED_SINCE_SENT'],
      ['the org never had it, and nothing tells', 'before', [A], MAY],
    ])('says what may have gone in: %s', async (_, drop, ids, code) => {
      const org = new DroppingOrg({ Id: A, Phone: '1' }, { Id: B, Phone: '2' });
      org.drops = [drop];
      org.meanwhile = theDescriptionOfA;
      const conn = await connectedTo(org);
      const [answer, ...others] = await accounts(conn).update(ids.map((Id) => ({ Id, ...sent })));
      expect(codeOf(answer)).toBe(code);
      expect(mayHoldWhatWasSent((answer as { errors: unknown }).errors)).toBe(code === MAY);
      expect(others.every(({ success }) => success)).toBe(true);
      expect(org.records.get(A)).toMatchObject({
        Description: 'By hand',
        Phone: drop === 'after' ? sent.Phone : '1',
      });
    });

    it.each<[string, Row, unknown, string[]]>([
      ['by the values it was given', sent, sent.Phone, []],
      ['by the field it was to empty', { ...sent, Phone: null }, null, []],
      ['by nothing, its values not read', sent, sent.Phone, ['Phone']],
    ])(
      'says that they may have when the org took it, but for another row it could not lock: it tells %s',
      async (_, given, phone, lacking) => {
        const org = new DroppingOrg({ Id: A, Phone: '1' }, { Id: B, Phone: '2' });
        org.lacking = lacking;
        org.drops = ['after'];
        org.locked.add(B);
        org.meanwhile = theDescriptionOfA;
        const conn = await connectedTo(org);
        const answers = await accounts(conn).update([A, B].map((Id) => ({ Id, ...given })));
        // The other row goes in at the second send: that alone does not tell that the first never came.
        expect(answers.map(({ success }) => success)).toEqual([false, true]);
        expect(org.records.get(A)).toMatchObject({ Phone: phone, Description: 'By hand' });
        expect(codeOf(answers[0])).toBe(MAY);
      },
    );

    it('says that they may have when a row of the call is refused by the org', async () => {
      const org = new DroppingOrg({ Id: A, Phone: '1' });
      org.drops = ['after'];
      org.meanwhile = theDescriptionOfA;
      const conn = await connectedTo(org);
      const gone = '001000000000008AAA';
      const answers = await accounts(conn).update([A, gone].map((Id) => ({ Id, ...sent })));
      expect(answers.map(codeOf)).toEqual([MAY, 'ENTITY_IS_DELETED']);
    });
  });

  const PHONE = { Phone: '+33 1 00 00 00 01', Description: 'From the source' };
  it.each<[Drop, string, string]>([
    ['before', 'a colleague', COLLEAGUE],
    ['after', 'a colleague', COLLEAGUE],
    ['before', 'the user the run writes as', RUN_USER],
    ['after', 'the user the run writes as', RUN_USER],
  ])(
    'leaves empty what someone emptied, the update dropped %s the org had it, by %s',
    async (drop, _, user) => {
      const org = new DroppingOrg({ Id: A, Phone: '1', Description: 'Old' }, { Id: B, Phone: '2' });
      org.drops = [drop];
      org.meanwhile = (records) =>
        void records.set(A, { Id: A, Phone: null, Description: null, ...changedOn(LATER, user) });
      const conn = await connectedTo(org);
      const answers = await accounts(conn).update([
        { Id: A, ...PHONE },
        { Id: B, ...PHONE },
      ]);
      expect(answers).toMatchObject([
        {
          success: false,
          // The other record tells whether the org had it.
          errors: [
            { statusCode: drop === 'after' ? 'MAY_BE_WRITTEN_THEN_CHANGED' : 'CHANGED_SINCE_SENT' },
          ],
        },
        { success: true },
      ]);
      expect(org.records.get(A)).toMatchObject({ Phone: null, Description: null });
      expect(org.records.get(B)).toMatchObject(PHONE);
    },
  );

  describe('of a lookup its sender still owes a record it created', () => {
    const link = (conn: Connection, ...ids: string[]) =>
      fillingIn(() => accounts(conn).update(ids.map((Id) => ({ Id, ParentId: PARENT }))));

    /** The answers of {@link link}, and the records told as someone's. */
    async function linkedAndTold(conn: Connection, ...ids: string[]) {
      const told: string[] = [];
      const answers = await inItsOwnRun(() => {
        listensForChanges((_, theirs) => told.push(...theirs));
        return link(conn, ...ids);
      });
      return { answers, told };
    }

    it.each([
      ['a colleague', COLLEAGUE],
      ['the user the run writes as', RUN_USER],
    ])(
      'sets it when %s changed another field meanwhile, and tells whose record it is',
      async (_, user) => {
        const org = new DroppingOrg({ Id: A, Name: 'Acme' }, { Id: B, Name: 'Bolt' });
        org.drops = ['before'];
        org.meanwhile = (records) =>
          void records.set(A, { Id: A, Name: 'By hand', ...changedOn(LATER, user) });
        const conn = await connectedTo(org);
        const { answers, told } = await linkedAndTold(conn, A, B);
        expect(answers).toMatchObject([{ success: true }, { success: true }]);
        expect(org.records.get(A)).toMatchObject({ Name: 'By hand', ParentId: PARENT });
        expect(told).toEqual([A]);
      },
    );

    it('tells nothing of a record the run made the moment before, nor of a lookup the org emptied itself', async () => {
      const org = new DroppingOrg();
      const conn = await connectedTo(org);
      const [{ id }] = await accounts(conn).create([{ Name: 'New' }]);
      for (const drop of ['before', 'after'] as const) {
        org.drops = [drop];
        org.meanwhile = (records) =>
          void records.set(String(id), { ...records.get(String(id)), ParentId: null });
        const { answers, told } = await linkedAndTold(conn, String(id));
        expect(answers).toMatchObject([{ success: true }]);
        expect(org.records.get(String(id))?.['ParentId']).toBe(PARENT);
        expect(told).toEqual([]);
      }
    });

    it('leaves it empty when the org took the send, and someone emptied it since', async () => {
      const org = new DroppingOrg({ Id: A }, { Id: B });
      org.drops = ['after'];
      org.meanwhile = (records) =>
        void records.set(A, { Id: A, ParentId: null, ...changedOn(LATER) });
      const conn = await connectedTo(org);
      // The other record of the call holds its lookup: the send came through.
      expect(await link(conn, A, B)).toMatchObject([
        { errors: [{ statusCode: 'MAY_BE_WRITTEN_THEN_CHANGED' }] },
        { success: true },
      ]);
      expect([A, B].map((id) => org.records.get(id)?.['ParentId'])).toEqual([null, PARENT]);
    });

    it('sets it again when nothing tells that the org took the send', async () => {
      const org = new DroppingOrg({ Id: A });
      org.drops = ['after'];
      org.meanwhile = (records) =>
        void records.set(A, { Id: A, ParentId: null, ...changedOn(LATER) });
      const conn = await connectedTo(org);
      expect(await link(conn, A)).toMatchObject([{ success: true }]);
      expect(org.records.get(A)?.['ParentId']).toBe(PARENT);
    });

    it('leaves the one of a record its sender did not create', async () => {
      const org = new DroppingOrg({ Id: A }, { Id: B });
      org.drops = ['before'];
      org.meanwhile = (records) => {
        for (const Id of [A, B]) records.set(Id, { Id, ParentId: null, ...changedOn(LATER) });
      };
      const conn = await connectedTo(org);
      const answers = await fillingIn(
        () =>
          accounts(conn).update([
            { Id: A, ParentId: PARENT },
            { Id: B, ParentId: PARENT },
          ]),
        (id) => id === B,
      );
      expect(answers).toMatchObject([
        { errors: [{ statusCode: 'MAY_BE_WRITTEN_THEN_CHANGED' }] },
        { success: true },
      ]);
      expect([A, B].map((id) => org.records.get(id)?.['ParentId'])).toEqual([null, PARENT]);
    });
  });

  it.each([
    ['a second after it was sent', 1_200],
    ['the very second it was sent', 0],
  ])('leaves the record someone changed %s', async (_, after) => {
    const org = new DroppingOrg({ Id: A, Name: 'Acme' });
    org.drops = ['before'];
    org.meanwhile = (records) =>
      void records.set(A, { Id: A, Name: 'By hand', ...changedOn(after) });
    const conn = await connectedTo(org);
    const [answer] = await accounts(conn).update([{ Id: A, Name: 'Masked' }]);
    expect(answer).toMatchObject({ errors: [{ statusCode: 'MAY_BE_WRITTEN_THEN_CHANGED' }] });
    expect(org.records.get(A)?.['Name']).toBe('By hand');
  });

  it('writes the record the run itself created the moment before', async () => {
    const org = new DroppingOrg();
    const conn = await connectedTo(org);
    const [{ id }] = await accounts(conn).create([{ Name: 'New' }]);
    org.drops = ['before'];
    const [answer] = await accounts(conn).update([{ Id: String(id), Name: 'Masked' }]);
    expect(answer.success).toBe(true);
    expect(org.records.get(String(id))?.['Name']).toBe('Masked');
  });

  it('leaves the record changed the very second it was sent where the org does not say by whom', async () => {
    const org = new DroppingOrg({ Id: A, Name: 'Acme' });
    org.drops = ['before'];
    org.lacking = ['LastModifiedById'];
    org.meanwhile = (records) => void records.set(A, { Id: A, Name: 'By hand', ...changedOn(0) });
    const conn = await connectedTo(org);
    await accounts(conn).update([{ Id: A, Name: 'Masked' }]);
    expect(org.records.get(A)?.['Name']).toBe('By hand');
  });

  it.each([
    ['that is unavailable', 503, 'SERVER_UNAVAILABLE'],
    ['that has ended the session', 401, 'INVALID_SESSION_ID'],
    ['that failed', 500, 'UNKNOWN_EXCEPTION'],
  ])('looks again, and writes over nothing unseen, on an org %s', async (_, status, code) => {
    const org = new DroppingOrg({ Id: A, Name: 'Acme' });
    org.meanwhile = (records) =>
      void records.set(A, { Id: A, Name: 'By hand', ...changedOn(LATER) });
    const conn = await connectedTo(org);
    const update = () => accounts(conn).update([{ Id: A, Name: 'Masked' }]);

    org.drops = ['before'];
    org.refusedReads = [
      [status, code],
      [status, code],
    ];
    expect(await update()).toMatchObject([
      { errors: [{ statusCode: 'MAY_BE_WRITTEN_THEN_CHANGED' }] },
    ]);

    org.drops = ['before'];
    org.refusedReads = Array<[number, string]>(3).fill([status, code]);
    const err = await update().catch((thrown: unknown) => thrown);
    expect(String(err)).toContain(code);
    expect(whatTheWriteLeft(err)).toBe('may-have-written');
    expect(org.records.get(A)?.['Name']).toBe('By hand');
  });

  it('goes again as it is where the object dates no change', async () => {
    const org = new DroppingOrg({ Id: A });
    org.drops = ['before'];
    org.lacking = ['LastModifiedDate', 'LastModifiedById'];
    const conn = await connectedTo(org);
    await accounts(conn).update([{ Id: A, ParentId: PARENT }]);
    expect(org.records.get(A)?.['ParentId']).toBe(PARENT);
  });

  it('never sends an insert again whose answer was lost, nor an upsert', async () => {
    const org = new DroppingOrg({ Id: A });
    org.drops = ['after', 'after'];
    const conn = await connectedTo(org);
    await expect(accounts(conn).create([{ Name: 'New' }])).rejects.toThrow('socket hang up');
    await expect(accounts(conn).upsert([{ Key__c: 'k', Name: 'New' }], 'Key__c')).rejects.toThrow(
      'socket hang up',
    );
    expect(org.calls).toHaveLength(2);
  });

  it('gives up after three sends, then sends the next ones once until one is answered', async () => {
    const org = new DroppingOrg({ Id: A });
    org.drops = Array<Drop>(7).fill('before');
    const conn = await connectedTo(org);
    const update = () => accounts(conn).update([{ Id: A, ParentId: PARENT }]);
    const patched = () => org.calls.filter((call) => call.startsWith('PATCH')).length;

    const err = await update().catch((thrown: unknown) => thrown);
    expect(whatTheWriteLeft(err)).toBe('may-have-written');
    expect(patched()).toBe(4);
    await expect(update()).rejects.toThrow('socket hang up');
    expect(patched()).toBe(5);
    // The network is back for good: a call is answered, and the next one waits again.
    org.drops = [];
    await update();
    org.drops = ['before'];
    await update();
    expect(org.records.get(A)?.['ParentId']).toBe(PARENT);
  });

  it.each([
    ['a read', (conn: Connection) => conn.query(`SELECT Id FROM Account WHERE Id = '${A}'`)],
    ['an insert', (conn: Connection) => conn.sobject('Account').create([{ Name: 'New' }])],
  ])('goes again as before once %s was answered after a long cut', async (_, call) => {
    const org = new DroppingOrg({ Id: A });
    org.drops = Array<Drop>(4).fill('before');
    const conn = await connectedTo(org);
    const update = () => accounts(conn).update([{ Id: A, ParentId: PARENT }]);
    await expect(update()).rejects.toThrow('socket hang up');

    await call(conn);
    org.drops = ['before'];
    await update();
    expect(org.records.get(A)?.['ParentId']).toBe(PARENT);
  });

  it.each([
    ['an update', (conn: Connection) => conn.sobject('Account').update([{ Id: A, Name: 'New' }])],
    ['a delete', (conn: Connection) => conn.sobject('Account').destroy([A])],
    ['an undelete', (conn: Connection) => conn.soap.undelete([B])],
  ])('sends %s no more once the run it is of was stopped as it waited', async (_, write) => {
    const org = new DroppingOrg({ Id: A, Name: 'Acme' });
    org.bin.set(B, { Id: B });
    const conn = await connectedTo(org);
    const stop = new AbortController();

    // The wait before it goes again is where the stop comes.
    vi.stubGlobal('setTimeout', ((then: () => void, ms = 0) => {
      if (ms >= 1_000 && ms < 60_000) stop.abort();
      return shortWaits(realTimeout)(then, ms);
    }) as typeof setTimeout);
    org.drops = ['before', 'before'];
    await inItsOwnRun(async () => {
      stopsThisRun(() => stop.signal.aborted);
      await expect(write(conn)).rejects.toThrow('socket hang up');
      expect(org.calls).toHaveLength(1);
      // What a stopped run gives back, it sends on purpose.
      await write(conn);
    });
    expect(org.drops).toEqual([]);
  });

  it('is left to the sender that sends it again itself, and still looks at what it writes over', async () => {
    const org = new DroppingOrg({ Id: A, Name: 'Acme' });
    org.drops = ['before'];
    org.meanwhile = (records) =>
      void records.set(A, { Id: A, Name: 'By hand', ...changedOn(LATER) });
    const conn = await connectedTo(org);
    const waits: number[] = [];
    const [answer] = await sendUntilAnswered(
      () => accounts(conn).update([{ Id: A, Name: 'Masked' }]),
      { sameTwice: true, waiting: (_cause, delay) => void waits.push(delay) },
    );
    expect(waits).toHaveLength(1);
    expect(answer).toMatchObject({ success: false });
    expect(org.records.get(A)?.['Name']).toBe('By hand');
  });
});

describe('a read that goes by POST, which the network breaks', () => {
  let close: (() => void) | undefined;
  beforeEach(() => vi.stubGlobal('setTimeout', shortWaits()));
  afterEach(() => {
    vi.unstubAllGlobals();
    close?.();
  });

  async function connectedTo(org: DroppingOrg): Promise<Connection> {
    const to = await connectionTo(org);
    ({ close } = to);
    return to.conn;
  }
  /** Two queries, which go in one composite. */
  const twoReads = (conn: Connection) => {
    const reader = compositeReader(compositeConnectionOf(conn));
    return Promise.all(
      [A, B].map(async (id) => {
        const { records } = await reader
          .lane({ oneRow: true })
          .query(`SELECT Id FROM Account WHERE Id = '${id}'`);
        return records.map((row) => row['Id']);
      }),
    );
  };

  it.each<Drop>(['before', 'after', 'unavailable'])(
    'is asked again, a composite of queries dropped %s: none of them is left without its answer',
    async (drop) => {
      const org = new DroppingOrg({ Id: A }, { Id: B });
      org.drops = [drop, drop];
      expect(await twoReads(await connectedTo(org))).toEqual([[A], [B]]);
      expect(org.calls.filter((call) => call === 'POST composite')).toHaveLength(3);
    },
  );

  it('fails once it was asked four times in vain', async () => {
    const org = new DroppingOrg({ Id: A }, { Id: B });
    org.drops = Array<Drop>(4).fill('before');
    await expect(twoReads(await connectedTo(org))).rejects.toThrow('socket hang up');
    expect(org.drops).toEqual([]);
  });

  it('goes once where its sender asks for one send', async () => {
    const org = new DroppingOrg({ Id: A });
    org.drops = ['before'];
    const conn = await connectedTo(org);
    const url = '/services/data/v66.0/query?q=x';
    const body = JSON.stringify({ compositeRequest: [{ method: 'GET', url, referenceId: 'q' }] });
    const asked = conn.request({ method: 'POST', url: '/composite', body }, {
      retry: { maxRetries: 0 },
    } as Parameters<Connection['request']>[1]);
    await expect(asked).rejects.toThrow('socket hang up');
    expect(org.calls).toEqual(['POST composite']);
  });
});
