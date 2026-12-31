import { describe, expect, it } from 'vitest';
import { ForgeRunStore, memoryRunFile } from '../ForgeRunStore.js';
import { notSaidWhy } from '../../../core/common/fillWhereLeft.js';
import { leftAsSetIn, setByOthersNote } from './LookupsLeftOwed.js';

const CHILD = '001T00000000001AAA';
const PARENT = '001T00000000003AAA';

describe('the lookups someone set since the run left them empty', () => {
  it('are owed no more by the journal of the run, each of its record', () => {
    const file = memoryRunFile('{"run":{"journalId":"j","targetOrgId":"t","startedAt":"x"}}\n');
    const store = ForgeRunStore.open(file);
    store.beginPart(new Date('2026-10-14T08:00:00.000Z'));
    const owe = (fieldName: string) =>
      store.owe({
        objectApiName: 'Account',
        newId: CHILD,
        sourceId: undefined,
        fieldName,
        sourceRefId: '001S00000000003AAA',
      });
    for (const field of ['ParentId', 'Second__c', 'Third__c']) owe(field);
    leftAsSetIn(store).onLeftAsSet?.('Account', { Id: CHILD, ParentId: PARENT, Third__c: PARENT });
    store.flush();

    const again = ForgeRunStore.open(file);
    again.beginPart(new Date('2026-10-14T09:00:00.000Z'));
    expect(again.owedLeftByEarlierParts().map(({ fieldName }) => fieldName)).toEqual(['Second__c']);
  });

  it('are held apart from those that name another record nothing says whose, which stay owed', () => {
    const store = ForgeRunStore.open(memoryRunFile());

    leftAsSetIn(store).onWhoseNotKnown?.(CHILD, 'ParentId');

    expect(store.saidToNameAnother(CHILD, 'ParentId')).toBe(true);
    expect(store.saidToNameAnother(CHILD, 'Second__c')).toBe(false);
    expect(store.wasPatched(CHILD, 'ParentId')).toBe(false);
  });

  it('are kept nowhere by a run that has no journal', () => {
    expect(leftAsSetIn(undefined)).toEqual({});
  });

  it('are said once each lookup, with the records, and count as no failure', () => {
    const lookup = { objectApiName: 'Account', field: 'ParentId', count: 1, recordIds: [CHILD] };
    expect(setByOthersNote(lookup)).toEqual({
      objectApiName: 'Account',
      stage: 'scope',
      failedCount: 0,
      attemptedCount: 0,
      samples: [
        {
          recordSummary: `${CHILD}: ParentId`,
          messages: ['Set to another record since the run left it empty: left as it is.'],
        },
      ],
      lookupsSetSince: [lookup],
    });
  });
});

it('says why a lookup the target would not say of was not set', () => {
  expect(notSaidWhy('socket hang up')).toBe(
    'The target did not say whether it is still empty (socket hang up): it was not set, which ' +
      'could have written over what someone set since.',
  );
});
