import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  changedOn,
  connectionTo,
  DroppingOrg,
  LATER,
  shortWaits,
} from '../../../test/droppingOrg.js';
import { IdRemapper } from '../IdRemapper.js';
import { patchCycleFkUpdates } from './CycleFkPatcher.js';

vi.mock('../../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const CHILD = '001000000000001AAA';
const PARENT = '001000000000002AAA';
const OTHER = '001000000000003AAA';
const SOURCE_PARENT = '001S00000000002AAA';
const SOURCE_CHILD = '001S00000000001AAA';

describe('the second pass of a clone, over an org that is unavailable for some seconds', () => {
  let close: (() => void) | undefined;
  beforeEach(() => vi.stubGlobal('setTimeout', shortWaits()));
  afterEach(() => {
    vi.unstubAllGlobals();
    close?.();
  });

  /**
   * The pass, of one lookup; `then` is what someone does as each call finds
   * the org unavailable, `matched` whether the clone found the record by a key.
   */
  async function pass(then?: DroppingOrg['meanwhile'], matched = false) {
    const org = new DroppingOrg({ Id: CHILD, ParentId: null });
    // Sent four times by the connection, it goes again with the pass after that.
    org.drops = Array<'unavailable'>(4).fill('unavailable');
    org.meanwhile = then;
    const to = await connectionTo(org);
    ({ close } = to);
    const remapper = new IdRemapper();
    remapper.add(SOURCE_PARENT, PARENT);
    if (matched) remapper.addUpdated(SOURCE_CHILD, CHILD, 'Account');
    else remapper.add(SOURCE_CHILD, CHILD);
    const error = await patchCycleFkUpdates({
      pendingFkUpdates: [
        {
          objectApiName: 'Account',
          newId: CHILD,
          sourceId: SOURCE_CHILD,
          fieldName: 'ParentId',
          sourceRefId: SOURCE_PARENT,
        },
      ],
      remapper,
      updateRecords: async (_org, object, rows) =>
        (await to.conn.sobject(object).update(rows as Array<{ Id: string }>)).map((answer) => ({
          id: answer.id ?? '',
          success: answer.success,
          errors: answer.errors.map((error) => JSON.stringify(error)),
        })),
      targetOrgId: 'tgt',
      enabled: true,
      onProgress: () => undefined,
    });
    return { org, error };
  }

  it('sets the lookup once the org answers', async () => {
    const { org, error } = await pass();
    expect(error).toBeNull();
    expect(org.records.get(CHILD)?.['ParentId']).toBe(PARENT);
  });

  /** Someone writes in the record, whose lookup is empty then. */
  const describedByHand: DroppingOrg['meanwhile'] = (records) =>
    void records.set(CHILD, { Id: CHILD, Description: 'By hand', ...changedOn(LATER) });

  it('sets the lookup of a record it created, someone writing in it meanwhile', async () => {
    const { org, error } = await pass(describedByHand);
    expect(error).toBeNull();
    expect(org.records.get(CHILD)).toMatchObject({ Description: 'By hand', ParentId: PARENT });
  });

  it('leaves the lookup of a record the target held before, which someone may have emptied', async () => {
    const { org, error } = await pass(describedByHand, true);
    expect(org.records.get(CHILD)?.['ParentId']).toBeUndefined();
    expect(error?.samples[0].messages[0]).toContain('CHANGED_SINCE_SENT');
  });

  it('leaves the one someone set meanwhile, and says so', async () => {
    const { org, error } = await pass((records) => {
      records.set(CHILD, { Id: CHILD, ParentId: OTHER, ...changedOn(LATER) });
    });
    expect(org.records.get(CHILD)?.['ParentId']).toBe(OTHER);
    expect(error?.samples[0].messages[0]).toContain('CHANGED_SINCE_SENT');
  });
});
