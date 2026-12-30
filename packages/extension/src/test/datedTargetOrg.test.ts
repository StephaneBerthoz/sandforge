import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { CHANGED_SINCE_REFUSAL } from '../core/common/updateUnlessChanged.js';
import { COLLEAGUE, datedTargetOrg, RUN_USER, type Meanwhile } from './datedTargetOrg.js';
import { idField, textField } from './keptTargetOrg.js';

const READ = "SELECT Id, LastName FROM Contact WHERE Id IN ('%s')";

/** The target, what someone does in it meanwhile, and `later` to have some seconds go by. */
function target(meanwhile: Meanwhile = {}) {
  const now = performance.now.bind(performance);
  let passed = 0;
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now() + passed);
  onTestFinished(() => clock.mockRestore());
  const org = datedTargetOrg(
    [{ Contact: [idField, textField('LastName'), textField('Ext__c')] }, { Contact: [] }],
    meanwhile,
  );
  const insert = async (...rows: Array<Record<string, unknown>>): Promise<string[]> =>
    (await org.deps.insertRecords('tgt', 'Contact', rows)).map(({ id }) => id);
  const update = async (id: string, values: Record<string, unknown>, unmodifiedSince?: number) =>
    (await org.deps.updateRecords?.(
      'tgt',
      'Contact',
      [{ Id: id, ...values }],
      unmodifiedSince === undefined ? undefined : { unmodifiedSince },
    )) ?? [];
  const read = async (id: string) =>
    (await org.deps.queryRecords('tgt', READ.replace('%s', id))).at(0);
  return { org, insert, update, read, later: (ms: number) => (passed += ms) };
}

describe('datedTargetOrg', () => {
  it('dates a record as it is made, to the second, by the user the run writes as', async () => {
    const { insert, read } = target();
    const [id] = await insert({ LastName: 'Doe' });

    const made = await read(id);

    expect(made).toMatchObject({
      LastName: 'Doe',
      CreatedById: RUN_USER,
      LastModifiedById: RUN_USER,
    });
    expect(made?.['CreatedDate']).toMatch(/\.000\+0000$/);
    expect(made?.['LastModifiedDate']).toBe(made?.['CreatedDate']);
  });

  it('dates what a colleague edits anew, in their name, and refuses an update held to an earlier date', async () => {
    const { org, insert, update, read, later } = target();
    const [id, other] = await insert({ LastName: 'Doe' }, { LastName: 'Smith' });
    const before = Date.parse(String((await read(id))?.['LastModifiedDate']));
    later(5_000);
    org.edit('Contact', id, { LastName: 'Roe' });

    expect(await read(id)).toMatchObject({ LastName: 'Roe', LastModifiedById: COLLEAGUE });
    const [refused] = await update(id, { LastName: 'Doe' }, before);
    const [taken] = await update(other, { LastName: 'Smythe' }, before);

    expect(refused).toMatchObject({
      id,
      success: false,
      errorDetails: [{ statusCode: CHANGED_SINCE_REFUSAL.statusCode }],
    });
    expect(taken.success).toBe(true);
    expect((await read(id))?.['LastName']).toBe('Roe');
    expect((await read(other))?.['LastName']).toBe('Smythe');
    expect(org.heldTo).toEqual([
      { objectApiName: 'Contact', since: before },
      { objectApiName: 'Contact', since: before },
    ]);
  });

  it('upserts over the record that holds the key, and makes one more for a key none does', async () => {
    const { org, insert, read, later } = target();
    const [held] = await insert({ LastName: 'Doe', Ext__c: 'C-1' });
    later(5_000);

    const answers = await org.deps.upsertRecords?.('tgt', 'Contact', 'Ext__c', [
      { LastName: 'Roe', Ext__c: 'C-1' },
      { LastName: 'New', Ext__c: 'C-2' },
    ]);

    expect(answers?.map(({ created }) => created)).toEqual([false, true]);
    expect(answers?.[0].id).toBe(held);
    const over = await read(held);
    expect(over).toMatchObject({ LastName: 'Roe', LastModifiedById: RUN_USER });
    expect(over?.['LastModifiedDate']).not.toBe(over?.['CreatedDate']);
    expect(org.rowsOf('Contact')).toHaveLength(2);
  });

  it('lets someone act once an insert is taken, and once a read is answered', async () => {
    const inserted = vi.fn();
    const seen = vi.fn();
    const { insert, read } = target({ inserted, read: seen });
    const [id] = await insert({ LastName: 'Doe' });
    await read(id);

    expect(inserted).toHaveBeenCalledExactlyOnceWith('Contact', [id]);
    expect(seen).toHaveBeenCalledExactlyOnceWith(READ.replace('%s', id));
  });
});
