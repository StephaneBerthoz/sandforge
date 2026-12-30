import { describe, expect, it } from 'vitest';

import { othersChanged } from './othersChanged.js';

const OWN = '005000000000001AAA';
const COLLEAGUE = '005000000000002AAA';
const at = (minute: number): string => `2026-10-05T10:0${minute}:00.000+0000`;
const ROWS = [
  { Id: '001000000000003AAA', LastModifiedDate: at(5), LastModifiedById: COLLEAGUE },
  { Id: '001000000000001AAA', LastModifiedDate: at(5), LastModifiedById: COLLEAGUE },
  { Id: '001000000000002AAA', LastModifiedDate: at(5), LastModifiedById: OWN },
  { Id: '001000000000004AAA', LastModifiedDate: at(1), LastModifiedById: COLLEAGUE },
];
const rowsOf = (objectApiName: string): typeof ROWS => (objectApiName === 'Account' ? ROWS : []);
const READ =
  'SELECT Id, LastModifiedDate, LastModifiedById FROM Account WHERE SystemModstamp >= ' +
  "2026-10-05T10:03:00.000Z AND LastModifiedById NOT IN ('005000000000001')";

describe('othersChanged', () => {
  it('answers the records others changed since the date asked, by Id, whatever the length of an id', () => {
    expect(othersChanged(READ, rowsOf)?.map(({ Id }) => Id)).toEqual([
      '001000000000001AAA',
      '001000000000003AAA',
    ]);
  });

  it('goes on from the Id a page ended at', () => {
    const next = `${READ} AND Id > '001000000000001AAA' ORDER BY Id LIMIT 2000`;
    expect(othersChanged(next, rowsOf)?.map(({ Id }) => Id)).toEqual(['001000000000003AAA']);
  });

  it('leaves any other statement to the org the test wrote', () => {
    expect(othersChanged("SELECT Id FROM Account WHERE Id IN ('x')", rowsOf)).toBeUndefined();
  });
});
