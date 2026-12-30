import { describe, expect, it } from 'vitest';

import { refusedRecordsOf } from './refusedRecords.js';

const LATE = { id: '00T000000000001AAA', name: 'Welcome call', class: 'late' };
const UNTIED = { id: '00T000000000002AAA', class: 'untied' };
const MADE = { id: '00T000000000003AAA', name: 'Made', class: 'made' };
const ROWS = new Map([
  ['Task', [LATE, UNTIED, MADE]],
  ['Event', [MADE]],
]);

describe('refusedRecordsOf', () => {
  it('names nothing while each class can be asked for', () => {
    expect(refusedRecordsOf({ untied: { objects: [] } }, ROWS)).toEqual({});
  });

  it('names what came late once its box is refused, and nothing else', () => {
    expect(refusedRecordsOf({ lateRefusal: 'a load wrote by then' }, ROWS)).toEqual({
      refusedRecords: {
        late: [{ objectApiName: 'Task', records: [{ id: LATE.id, name: 'Welcome call' }] }],
      },
    });
  });

  it('names what is tied to nothing once its box is refused, by its Id where it has no name', () => {
    expect(
      refusedRecordsOf({ untied: { objects: [], refusal: 'another run wrote by then' } }, ROWS),
    ).toEqual({
      refusedRecords: { untied: [{ objectApiName: 'Task', records: [{ id: UNTIED.id }] }] },
    });
  });

  it('says which hold the values of a row the call sent, whose nobody can say they are', () => {
    const alike = { ...UNTIED, alike: true as const };
    expect(
      refusedRecordsOf(
        { untied: { objects: [], refusal: 'another run wrote by then' } },
        new Map([['Lead', [alike, UNTIED]]]),
      ).refusedRecords?.untied,
    ).toEqual([
      { objectApiName: 'Lead', records: [{ id: UNTIED.id, alike: true }, { id: UNTIED.id }] },
    ]);
  });

  it('says nothing of a refused box that holds no record', () => {
    expect(
      refusedRecordsOf(
        { lateRefusal: 'refused', untied: { objects: [], refusal: 'refused' } },
        new Map([['Event', [MADE]]]),
      ),
    ).toEqual({});
  });
});
