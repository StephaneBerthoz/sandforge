import type { Connection } from 'jsforce';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  changedOn,
  connectionTo,
  DroppingOrg,
  LATER,
  shortWaits,
  type Drop,
} from '../../test/droppingOrg.js';
import { publishArticleVersion } from '../common/articlePublication.js';

const A = '001000000000001AAA';
const B = '001000000000002AAA';
const NOWHERE = '001000000000009AAA';
const ARTICLE = 'ka0000000000001AAA';
const FILE = '069000000000001AAA';

describe('a call sent again after one whose answer was lost', () => {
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

  it.each([
    ['some', [A, B] as string | string[], 2],
    ['one', A as string | string[], 1],
  ])('says deleted, of %s, what the delete whose answer was lost took', async (_, ids, count) => {
    const org = new DroppingOrg({ Id: A }, { Id: B });
    org.drops = ['after'];
    const conn = await connectedTo(org);
    const answers = [await accounts(conn).destroy(ids as string[])].flat();
    expect(answers.map(({ success }) => success)).toEqual(Array(count).fill(true));
    expect(org.calls.filter((call) => call.startsWith('DELETE'))).toHaveLength(2);
  });

  it('says gone, as before, what no delete of the run took', async () => {
    const org = new DroppingOrg({ Id: B });
    const conn = await connectedTo(org);
    const [gone, deleted] = await accounts(conn).destroy([A, B]);
    expect(gone).toMatchObject({ success: false, errors: [{ statusCode: 'ENTITY_IS_DELETED' }] });
    expect(deleted.success).toBe(true);
  });

  it.each<Drop>(['before', 'after'])(
    'says gone what was deleted before the run, its delete dropped %s the org had it',
    async (drop) => {
      const org = new DroppingOrg({ Id: B });
      org.bin.set(A, { Id: A, ...changedOn(-LATER) });
      org.drops = [drop];
      const conn = await connectedTo(org);
      const [gone, deleted] = await accounts(conn).destroy([A, B]);
      expect(gone).toMatchObject({ success: false, errors: [{ statusCode: 'ENTITY_IS_DELETED' }] });
      expect(deleted.success).toBe(true);

      org.drops = [drop];
      await expect(accounts(conn).destroy(A)).rejects.toMatchObject({
        errorCode: 'ENTITY_IS_DELETED',
      });
    },
  );

  it.each<[Drop, boolean]>([
    ['before', false],
    ['after', true],
  ])(
    'says of a link it no longer finds, its removal dropped %s the org had it',
    async (drop, taken) => {
      // The org dates no removal of a link: what became of the others of its call tells.
      const [GONE, HELD] = ['06A000000000001AAA', '06A000000000002AAA'];
      const org = new DroppingOrg({ Id: HELD, ContentDocumentId: FILE, LinkedEntityId: B });
      if (taken) org.records.set(GONE, { Id: GONE, ContentDocumentId: FILE, LinkedEntityId: A });
      org.drops = [drop];
      const conn = await connectedTo(org);
      const answers = await conn.sobject('ContentDocumentLink').destroy([GONE, HELD]);
      expect(answers.map(({ success }) => success)).toEqual([taken, true]);
    },
  );

  it('says back what the undelete whose answer was lost took out of the bin, and no more', async () => {
    const org = new DroppingOrg();
    org.bin.set(A, { Id: A });
    org.bin.set(B, { Id: B });
    org.drops = ['after'];
    const conn = await connectedTo(org);
    const back = await conn.soap.undelete([A, B]);
    expect(back.map(({ id, success }) => [id, success])).toEqual([
      [A, true],
      [B, true],
    ]);
    expect(org.calls.filter((call) => call.startsWith('undelete'))).toHaveLength(2);

    const [none] = await conn.soap.undelete([NOWHERE]);
    expect(none.success).toBe(false);
  });

  it.each<Drop>(['before', 'after'])(
    'says no record back that the bin did not hold, the undelete dropped %s the org had it',
    async (drop) => {
      const org = new DroppingOrg();
      org.bin.set(B, { Id: B, ...changedOn(-LATER) });
      org.drops = [drop];
      const conn = await connectedTo(org);
      const [none, back] = await conn.soap.undelete([A, B]);
      expect(none.success).toBe(false);
      expect(JSON.stringify(none)).toContain('Entity is not in the recycle bin');
      expect(back).toMatchObject({ id: B, success: true });
    },
  );

  it('says no record back that was in the org before the undelete', async () => {
    const org = new DroppingOrg({ Id: A });
    org.drops = ['before'];
    const conn = await connectedTo(org);
    expect((await conn.soap.undelete([A]))[0].success).toBe(false);
  });

  it.each<[Drop, number]>([
    ['before', 2],
    ['after', 1],
  ])('publishes an article once, its call dropped %s the org had it', async (drop, times) => {
    const org = new DroppingOrg({ Id: ARTICLE, PublishStatus: 'Draft' });
    org.drops = [drop];
    const conn = await connectedTo(org);
    await publishArticleVersion(conn, ARTICLE);
    expect(org.records.get(ARTICLE)?.['PublishStatus']).toBe('Online');
    expect(org.calls.filter((call) => call.startsWith('publish'))).toHaveLength(times);
  });

  it.each<Drop>(['before', 'after'])(
    'links a file to each record once, the call dropped %s the org had it',
    async (drop) => {
      const links = [A, B].map((LinkedEntityId) => ({
        ContentDocumentId: FILE,
        LinkedEntityId,
        ShareType: 'V',
      }));
      const org = new DroppingOrg();
      org.drops = [drop];
      const conn = await connectedTo(org);
      const answers = await conn.sobject('ContentDocumentLink').create(links);
      const held = [...org.records].map(([id, { LinkedEntityId }]) => [id, LinkedEntityId]);
      expect(held.map(([, entity]) => entity)).toEqual([A, B]);
      // Each link made is answered as made, by its own id.
      expect(answers).toEqual(held.map(([id]) => ({ id, success: true, errors: [] })));
    },
  );

  it.each<Drop>(['before', 'after'])(
    'leaves a link that was there before to the refusal of the org, the call dropped %s the org had it',
    async (drop) => {
      const before = { Id: '06A000000000001AAA', ContentDocumentId: FILE, LinkedEntityId: A };
      const org = new DroppingOrg(before);
      org.drops = [drop];
      const conn = await connectedTo(org);
      const links = [A, B].map((LinkedEntityId) => ({ ContentDocumentId: FILE, LinkedEntityId }));
      const [there, made] = await conn.sobject('ContentDocumentLink').create(links);
      // Said made, an undo of the run would remove the link of someone else.
      expect(there).toMatchObject({ success: false, errors: [{ statusCode: 'DUPLICATE_VALUE' }] });
      expect(made.success).toBe(true);
      expect([...org.records.keys()]).toEqual([before.Id, made.id]);
    },
  );
});
