import { describe, it, expect, vi } from 'vitest';
import { simulatedWrites, wouldInsertOf } from './SimulatedWrites.js';
import type { FieldInfo, ForgeExecutorDeps } from '../ForgeExecutor.js';
import { logger } from '../../../logger.js';

const HELD = '001Fk00000AbCdEIAV';

const field = (name: string, more: Partial<FieldInfo> = {}): FieldInfo => ({
  name,
  queryable: true,
  createable: true,
  isReference: false,
  type: 'string',
  ...more,
});

const FIELDS = [
  field('Name'),
  field('Ext__c', { unique: true, caseSensitive: false }),
  field('Formula__c', { unique: true, createable: false }),
];

/** A target one of whose accounts holds `X-1`, and the deps a simulation writes through. */
function simulation(over: Partial<ForgeExecutorDeps> = {}) {
  const insertRecords = vi.fn<ForgeExecutorDeps['insertRecords']>();
  const queryRecords = vi.fn<ForgeExecutorDeps['queryRecords']>(async (_org, soql) =>
    /WHERE Ext__c IN \('x-1'\)/i.test(soql) ? [{ Id: HELD, Ext__c: 'X-1' }] : [],
  );
  const deps = {
    insertRecords,
    queryRecords,
    describeFields: vi.fn<ForgeExecutorDeps['describeFields']>().mockResolvedValue(FIELDS),
    ...over,
  };
  let issued = 0;
  const simulated = simulatedWrites(
    deps,
    (prefix) => `${prefix}SIM${++issued}`,
    async () => '001',
  );
  return { deps, simulated };
}

describe('simulatedWrites', () => {
  it('refuses a record on a unique value the target holds, naming the record as the target does', async () => {
    const { deps, simulated } = simulation();

    const [refused, written] = await simulated.insertRecords('tgt', 'Account', [
      { Name: 'Acme', Ext__c: 'x-1' },
      { Name: 'Acme', Ext__c: 'X-2' },
    ]);

    expect(refused).toMatchObject({
      success: false,
      errors: [
        `DUPLICATE_VALUE: duplicate value found: Ext__c duplicates value on record with id: ${HELD}`,
      ],
    });
    expect(written).toEqual({ id: '001SIM1', success: true, errors: [] });
    expect(deps.insertRecords).not.toHaveBeenCalled();
  });

  it('asks nothing of a record that fills no unique field the run may set', async () => {
    const { deps, simulated } = simulation();

    const answers = await simulated.insertRecords('tgt', 'Account', [
      { Name: 'Acme', Ext__c: null, Formula__c: 'X-1' },
    ]);

    expect(answers[0].success).toBe(true);
    expect(deps.queryRecords).not.toHaveBeenCalled();
  });

  it('counts a record written when the target could not be described or asked, and logs what was not asked, never the value', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    // Salesforce quotes the statement it refuses, the value asked for in it.
    const no = vi.fn().mockRejectedValue(new Error("INVALID_FIELD: WHERE Ext__c IN ('X-1')"));
    const unread = simulation({ describeFields: no });
    const unasked = simulation({ queryRecords: no });

    for (const { simulated } of [unread, unasked]) {
      const [answer] = await simulated.insertRecords('tgt', 'Account', [{ Ext__c: 'X-1' }]);
      expect(answer.success).toBe(true);
    }

    const said = warn.mock.calls.map(([line]) => String(line));
    warn.mockRestore();
    expect(said).toHaveLength(2);
    expect(said[0]).toContain('the fields of Account could not be read');
    expect(said[1]).toContain('who holds a value of Account.Ext__c could not be asked');
    expect(said.join()).not.toContain('X-1');
  });

  it('sends no job, and no record on its own', () => {
    const { simulated } = simulation({ bulkWriteRecords: vi.fn(), insertAlone: vi.fn() });

    expect(simulated.bulkWriteRecords).toBeUndefined();
    expect(simulated.insertAlone).toBeUndefined();
  });
});

describe('wouldInsertOf', () => {
  const remapper = {
    createdByObject: () => [
      { objectApiName: 'Account', sourceIds: ['a'] },
      { objectApiName: 'Contact', sourceIds: ['b', 'c'] },
    ],
  };

  it('tells what a simulation would insert of each object, the most first', () => {
    expect(wouldInsertOf({ simulated: {}, wouldInsertCount: 3, remapper })).toEqual({
      wouldInsertByObject: [
        { objectApiName: 'Contact', rows: 2 },
        { objectApiName: 'Account', rows: 1 },
      ],
    });
  });

  it('tells nothing of a run, nor of a simulation that counted a row it cannot tell the object of', () => {
    expect(wouldInsertOf({ simulated: null, wouldInsertCount: 3, remapper })).toEqual({});
    expect(wouldInsertOf({ simulated: {}, wouldInsertCount: 4, remapper })).toEqual({});
  });
});
