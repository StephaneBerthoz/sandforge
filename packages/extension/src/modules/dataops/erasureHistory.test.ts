import { describe, expect, it, vi } from 'vitest';

import {
  erasureDefinitions,
  erasureHistoryTargets,
  historyWrittenSession,
} from './erasureHistory.js';
import type { OrgSession } from './RecordRemoval.js';
import type { PreparedErasure } from './SubjectErasure.js';

const JANE = '003000000000001AAA';
const JOHN = '003000000000002AAA';
const JACK = '003000000000003AAA';

/** An erasure of one object, planned: its records as read and the fields it overwrites. */
function planned(over: Partial<PreparedErasure> = {}): PreparedErasure {
  return {
    objectApiName: 'Contact',
    plan: { objectApiName: 'Contact', label: 'Contact', records: 2 },
    records: [{ Id: JANE }, { Id: JOHN }],
    erased: [
      { field: { name: 'Email', label: 'Email' }, method: 'fake' },
      { field: { name: 'LastName', label: 'Last Name' }, method: 'fake' },
    ] as PreparedErasure['erased'],
    ...over,
  };
}

describe('erasureHistoryTargets', () => {
  it('reads the history of the fields an erasure in place overwrites, for the person’s records', () => {
    expect(erasureHistoryTargets([planned()])).toEqual([
      { objectApiName: 'Contact', fields: ['Email', 'LastName'], records: { ids: [JANE, JOHN] } },
    ]);
  });

  it('leaves out an object refused, deleted rather than overwritten, or with nothing to overwrite', () => {
    expect(
      erasureHistoryTargets([
        planned({
          plan: { objectApiName: 'Contact', label: 'Contact', records: 0, refused: 'no' },
        }),
        planned({ ids: [JANE] }),
        planned({ erased: [] }),
        planned({ records: [] }),
      ]),
    ).toEqual([]);
  });
});

describe('erasureDefinitions', () => {
  it('gives the history read what FieldDefinition answered with the classification', () => {
    const definitions = { fields: new Map() };
    expect(
      erasureDefinitions([planned({ definitions }), planned({ objectApiName: 'Lead' })]),
    ).toEqual(new Map([['Contact', definitions]]));
  });
});

describe('historyWrittenSession', () => {
  it('hands the purge the records the org saved, or may have before someone changed them, alone', async () => {
    const add = vi.fn();
    const session = {
      update: vi.fn(async () => [
        { success: true, id: JANE },
        { success: false, errors: [{ message: 'locked' }] },
        { success: false, errors: [{ statusCode: 'MAY_BE_WRITTEN_THEN_CHANGED', message: '' }] },
      ]),
    } as unknown as OrgSession;

    const answer = await historyWrittenSession(session, [{ add }]).update('Contact', [
      { Id: JANE, Email: 'masked@example.invalid' },
      { Id: JOHN, Email: 'masked@example.invalid' },
      { Id: JACK, Email: 'masked@example.invalid' },
    ]);

    expect(add).toHaveBeenCalledWith('Contact', [JANE, JACK]);
    expect(answer).toHaveLength(3);
  });
});
