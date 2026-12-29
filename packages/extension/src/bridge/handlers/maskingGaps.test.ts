import { describe, expect, it, vi } from 'vitest';

import {
  maskingNotCovered,
  notEditable,
  writtenByResume,
  type MaskingCoverAsked,
} from './maskingGaps.js';

interface Work {
  tally: { objectApiName: string; total: number };
}

/** A run of `template` over the objects given, each with its records. */
function asked(
  objects: Record<string, number>,
  over: Partial<MaskingCoverAsked<Work>> = {},
): MaskingCoverAsked<Work> {
  return {
    templateName: 'Ours',
    automatic: false,
    planned: Object.keys(objects),
    work: Object.entries(objects).map(([objectApiName, total]) => ({
      tally: { objectApiName, total },
    })),
    apply: 'Apply',
    abandon: 'Abandon',
    ...over,
  };
}

const sees = async () => ({ rules: [{}], missing: [] });

describe('what a masking would leave unmasked', () => {
  it('is nothing when every field is shown, an object with no record not asked about', async () => {
    const fieldsOf = vi.fn(sees);
    expect(await maskingNotCovered(asked({ Contact: 2, Lead: 0 }), fieldsOf)).toBeUndefined();
    expect(fieldsOf).toHaveBeenCalledTimes(1);
  });

  it('names the fields the org hides, and the way out', async () => {
    const hidden = async () => ({ rules: [], missing: ['Email'] });
    const refused = await maskingNotCovered(asked({ Contact: 2 }), hidden);
    expect(refused).toMatchObject({
      code: 'MASKING_FIELDS_UNSEEN',
      gaps: {
        fieldsNotFound: [{ objectApiName: 'Contact', fieldApiName: 'Email' }],
        objectsNotCovered: ['Contact'],
      },
    });
    expect(refused?.message).toContain(
      'or take the field out of the template. Nothing was masked.',
    );
    const drawn = asked({ Contact: 2 }, { automatic: true, carriesOn: 'run' });
    expect((await maskingNotCovered(drawn, hidden))?.message).toContain(
      'or mask every record again with the rules the org gives now (Apply). Nothing was masked.',
    );
  });

  it('names what the user may not edit, a field of an object or the object whole', () => {
    expect(
      notEditable([
        { objectApiName: 'Contact', operation: 'update', deniedFields: ['Email', 'Phone'] },
        { objectApiName: 'Lead', operation: 'update', deniedFields: [] },
      ]),
    ).toEqual({
      code: 'CRUD_FLS_DENIED',
      message: expect.stringContaining('fields [Email, Phone]') as string,
      gaps: {
        fieldsNotFound: [],
        objectsNotCovered: [],
        notWritable: ['Contact.Email', 'Contact.Phone', 'Lead'],
      },
    });
  });

  it('refuses a run that names no object, or masks no field of one', async () => {
    expect(await maskingNotCovered(asked({}, { planned: ['Case'] }), sees)).toMatchObject({
      gaps: { fieldsNotFound: [], objectsNotCovered: ['Case'] },
    });
    const none = await maskingNotCovered(asked({ Contact: 1 }), async () => ({
      rules: [],
      missing: [],
    }));
    expect(none?.message).toContain('masks no field of Contact in this org');
  });
});

describe('the objects a resume writes', () => {
  it('are those with a record to read, to try again, to read back or put back since', () => {
    const none = { done: true, toReadBack: 0, toRetry: 0 };
    expect(
      writtenByResume([
        { ...none, objectApiName: 'Account' },
        { ...none, objectApiName: 'Contact', toRetry: 1 },
        { ...none, objectApiName: 'Lead', toReadBack: 1 },
        { ...none, objectApiName: 'Case', putBack: 1 },
        { ...none, objectApiName: 'Task', done: false, toRead: 0 },
        { ...none, objectApiName: 'Event', done: false, toRead: 3 },
        // Not counted, or of a run in slices, whose set says what is left.
        { ...none, objectApiName: 'Opportunity', done: false, toRead: null },
        { ...none, objectApiName: 'Campaign', done: false },
      ]),
    ).toEqual(['Contact', 'Lead', 'Case', 'Event', 'Opportunity', 'Campaign']);
  });
});
