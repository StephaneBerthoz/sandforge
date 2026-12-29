import { afterEach, describe, expect, it } from 'vitest';
import { connectionTo, DroppingOrg, shortWaits } from './droppingOrg.js';

const ACCOUNT = '001000000000001AAA';
const FILE = '069000000000001AAA';

describe('the org whose connection drops', () => {
  let close: (() => void) | undefined;
  afterEach(() => close?.());

  it('reads what it holds, writes it, and says gone what it deleted', async () => {
    const org = new DroppingOrg({ Id: ACCOUNT, Name: 'Acme' });
    const to = await connectionTo(org);
    ({ close } = to);
    const accounts = to.conn.sobject('Account');
    await accounts.update([{ Id: ACCOUNT, Name: 'Bolt' }]);
    const read = await to.conn.query(`SELECT Id, Name FROM Account WHERE Id = '${ACCOUNT}'`);
    expect(read.records).toEqual([{ Id: ACCOUNT, Name: 'Bolt' }]);
    expect((await accounts.destroy([ACCOUNT]))[0].success).toBe(true);
    expect((await accounts.destroy([ACCOUNT]))[0].errors).toMatchObject([
      { statusCode: 'ENTITY_IS_DELETED' },
    ]);
  });

  it('refuses a second link of a file to the same record', async () => {
    const to = await connectionTo(new DroppingOrg());
    ({ close } = to);
    const link = { ContentDocumentId: FILE, LinkedEntityId: ACCOUNT };
    const answers = await to.conn.sobject('ContentDocumentLink').create([link, link]);
    expect(answers.map(({ success }) => success)).toEqual([true, false]);
  });

  it('shortens the waits of some seconds, and no longer one', async () => {
    const waits: Array<number | undefined> = [];
    const real = ((_then: () => void, ms?: number) =>
      waits.push(ms)) as unknown as typeof setTimeout;
    const wait = shortWaits(real);
    wait(() => undefined, 8_000);
    wait(() => undefined, 1_800_000);
    expect(waits).toEqual([1, 1_800_000]);
  });
});
