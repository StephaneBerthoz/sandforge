import { describe, expect, it } from 'vitest';
import type { ConflictStrategy } from '@sandforge/shared';
import { LateChanges, type ChangeToWrite } from './lateChanges.js';

const ID = '001000000000001AAA';
const EARLIER = '2026-10-01T08:00:00.000+0000';
const LATER = '2026-10-01T09:00:00.000+0000';
const before = { Id: ID, Ext__c: 'K1', Phone: '1', Fax: null, LastModifiedDate: EARLIER };

type Strategy = Exclude<ConflictStrategy, 'source_wins'>;

/** A change of an account found by its key, and the update that writes it. */
function updating(strategy: Strategy, values: Record<string, unknown>) {
  const change: ChangeToWrite = { record: { ...values, Ext__c: 'K1' }, targetId: ID, before };
  const late = new LateChanges(strategy, 'Ext__c', [change]);
  return { change, late, row: { ...values, Id: ID } };
}

describe('LateChanges', () => {
  it.each(['target_wins', 'newest_wins', 'manual'] as const)(
    'leaves the record whole under %s once a field the change writes was edited',
    (strategy) => {
      const { change, late, row } = updating(strategy, { Phone: '2', Fax: '3' });
      const held = { ...before, Phone: 'typed', LastModifiedDate: LATER };

      expect(late.leaves(row, held)).toEqual(['Phone', 'Fax']);
      expect(late.of(change)).toEqual({ held });
    },
  );

  it('leaves what the source cleared under merge, and says what of the change goes', () => {
    const { change, late, row } = updating('merge', { Phone: null, Fax: '3' });
    const held = { ...before, Phone: 'typed', LastModifiedDate: LATER };

    expect(late.leaves(row, held)).toEqual(['Phone']);
    expect(late.of(change)).toEqual({ held, record: { Fax: '3' } });
  });

  it('leaves nothing of a record dated anew, no field the change writes edited', () => {
    const { change, late, row } = updating('target_wins', { Phone: '2' });

    expect(late.leaves(row, { ...before, Fax: 'typed', LastModifiedDate: LATER })).toEqual([]);
    expect(late.of(change)).toBeUndefined();
  });

  it('leaves nothing of a record that holds what the change gives it already', () => {
    const { change, late, row } = updating('manual', { Phone: '2', Fax: '3' });

    expect(late.leaves(row, { ...before, Phone: '2', LastModifiedDate: LATER })).toEqual([]);
    expect(late.of(change)).toBeUndefined();
  });

  it('goes by the date where a field could not be read', () => {
    const { late, row } = updating('target_wins', { Secret__c: '2' });

    expect(late.leaves(row, { ...before })).toEqual([]);
    expect(late.leaves(row, { ...before, LastModifiedDate: LATER })).toEqual(['Secret__c']);
  });

  it('finds the record by its Id in either length', () => {
    const { late, row } = updating('target_wins', { Phone: '2' });

    expect(late.leaves({ ...row, Id: ID.slice(0, 15) }, { ...before, Phone: 'typed' })).toEqual([
      'Phone',
    ]);
  });

  it('leaves a record made since all but its key, which an upsert would create one without', () => {
    const change: ChangeToWrite = { record: { Ext__c: 'k2', Phone: '2' } };
    const late = new LateChanges('target_wins', 'Ext__c', [change]);
    const held = { Id: ID, Ext__c: 'K2', Phone: null, LastModifiedDate: LATER };

    expect(late.leaves({ Ext__c: 'k2', Phone: '2' }, held)).toEqual(['Phone']);
    expect(late.of(change)).toEqual({ held });
  });

  it('leaves nothing of a row that is none of its changes', () => {
    const { late } = updating('target_wins', { Phone: '2' });

    expect(late.leaves({ Id: '001000000000009AAA', Phone: '2' }, { Phone: 'typed' })).toEqual([]);
  });
});
