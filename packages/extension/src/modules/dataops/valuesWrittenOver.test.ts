import { describe, expect, it } from 'vitest';
import type { Connection } from 'jsforce';

import { contactId, writtenOverOrgs } from '../../test/writtenOverOrgs.js';
import { HISTORY_COUNT_RECORDS } from './maskingHistory.js';
import { readsOfWhatIsLeft, ValuesWrittenOver } from './valuesWrittenOver.js';

const change = { FieldName: 'Contact.LastName', OldValue: 'Ada', NewValue: 'Lee' };
const FIELDS = { Contact: ['LastName'] };

describe('ValuesWrittenOver', () => {
  it('counts the history and the feed of the records written over, those the run created aside', async () => {
    const orgs = writtenOverOrgs(4);
    const values = new ValuesWrittenOver(orgs.target as never as Connection, () => {});
    const ids = [...orgs.held.keys()];
    orgs.lines.push(...ids);
    for (const ParentId of ids) orgs.followed.post({ ParentId, changes: [change] });

    values.note('Contact', 'insert', [{ id: ids[0], success: true }]);
    values.note('Contact', 'update', [
      { id: ids[0], success: true },
      { id: ids[1], success: true },
      { id: ids[2], success: false, errors: ['UNABLE_TO_LOCK_ROW: locked'] },
    ]);
    // An upsert says which it created; one that says nothing may have written over it.
    values.note('Contact', 'upsert', [
      { id: ids[3], success: true, created: true },
      { id: ids[1], success: true, created: false },
    ]);
    values.note('Contact', 'delete', [{ id: ids[2], success: true }]);

    expect(await values.left(FIELDS)).toEqual([
      { objectApiName: 'Contact', historyObject: 'ContactHistory', left: 1 },
      { objectApiName: 'Contact', historyObject: 'ContactFeed', feed: true, left: 1 },
    ]);
    // No field replaced, no record written over: nothing asked.
    orgs.asked.length = 0;
    expect(await values.left({ Contact: [], Lead: ['LastName'] })).toEqual([]);
    expect(orgs.asked).toEqual([]);
  });

  it('counts those of a record the run may have written before someone changed it, its answer lost', async () => {
    const orgs = writtenOverOrgs(2);
    const values = new ValuesWrittenOver(orgs.target as never as Connection, () => {});
    const [id, left] = orgs.held.keys();
    orgs.lines.push(id, left);
    values.note('Contact', 'update', [
      { id, success: false, errors: ['MAY_BE_WRITTEN_THEN_CHANGED: The answer was lost'] },
      { id: left, success: false, errors: ['CHANGED_SINCE_SENT: left as it is'] },
    ]);
    expect(await values.left(FIELDS)).toEqual([
      { objectApiName: 'Contact', historyObject: 'ContactHistory', left: 1 },
    ]);
  });

  it('counts the first records past its bound, and says there are at least so many', async () => {
    const orgs = writtenOverOrgs(1);
    const values = new ValuesWrittenOver(orgs.target as never as Connection, () => {});
    const many = Array.from({ length: HISTORY_COUNT_RECORDS + 1 }, (_, n) => contactId(n + 1));
    orgs.lines.push(...many);
    values.note(
      'Contact',
      'update',
      many.map((id) => ({ id, success: true })),
    );
    expect(await values.left(FIELDS)).toEqual([
      {
        ...{ objectApiName: 'Contact', historyObject: 'ContactHistory' },
        ...{ left: HISTORY_COUNT_RECORDS, atLeast: true },
      },
    ]);
    expect(readsOfWhatIsLeft([{ rows: many.length, operation: 'update' }])).toBe(
      1 + (2 * HISTORY_COUNT_RECORDS) / 200 + String(many.length).length,
    );
    expect(readsOfWhatIsLeft([{ rows: 5, operation: 'insert' }])).toBe(0);
    // An upsert asks before each of its calls which of its records the org holds.
    expect(readsOfWhatIsLeft([{ rows: many.length, operation: 'upsert' }])).toBe(
      1 +
        (2 * HISTORY_COUNT_RECORDS) / 200 +
        Math.ceil(many.length / 200) +
        String(many.length).length,
    );
  });

  it('says a read the org refused by its code, and undoes nothing', async () => {
    const orgs = writtenOverOrgs(1);
    const target = {
      ...orgs.target,
      query: async () => {
        throw new Error('INSUFFICIENT_ACCESS: no access to Hazelgate 1');
      },
    };
    const values = new ValuesWrittenOver(target as never as Connection, () => {});
    values.note('Contact', 'update', [{ id: contactId(1), success: true }]);
    expect(await values.left(FIELDS)).toEqual([
      { objectApiName: 'Contact', unread: 'INSUFFICIENT_ACCESS' },
      { objectApiName: 'Contact', feed: true, unread: 'INSUFFICIENT_ACCESS' },
    ]);
  });
});
