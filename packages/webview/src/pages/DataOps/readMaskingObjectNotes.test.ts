import { describe, expect, it } from 'vitest';
import { readMaskingObjectNotes } from './readMaskingObjectNotes';

const NOTHING = {
  contactPoints: [],
  leftSince: [],
  changedSince: [],
  changedUnsure: [],
  copies: 0,
  copiesLeft: 0,
  copiesUnread: 0,
  namesNotRead: [],
  namesElsewhere: [],
  activitiesElsewhere: [],
  feedsNotFollowed: [],
  objects: [],
  valuesKept: false,
};

describe('readMaskingObjectNotes', () => {
  it('reads nothing before a masking, and of one that says nothing of its objects', () => {
    expect(readMaskingObjectNotes(null)).toEqual(NOTHING);
    expect(readMaskingObjectNotes({ objects: 'Contact', namesElsewhere: [3, null] })).toEqual(
      NOTHING,
    );
  });

  it('names what the masking did not read: names on other records, activities, feeds not followed', () => {
    const said = {
      namesNotRead: ['Case'],
      namesElsewhere: ['Contact'],
      activitiesElsewhere: ['Task'],
      feedsNotFollowed: ['Lead'],
    };
    expect(readMaskingObjectNotes(said)).toEqual({ ...NOTHING, ...said });
  });

  it('knows whether the run kept the values it wrote over', () => {
    const answer = { valuesKeptIn: 'backup-1' };
    expect(readMaskingObjectNotes(answer)).toEqual({ ...NOTHING, valuesKept: true });
  });

  it('keeps of each object the counts above zero, a refused phone or email by its field', () => {
    const contact = {
      objectApiName: 'Contact',
      leftSince: 2,
      changedSince: 4,
      contactPoints: [{ field: 'Phone', kind: 'phone', otherForm: 3, emptied: -1 }, null],
    };
    const lead = { objectApiName: 'Lead', leftSince: 0, changedUnsure: 1 };
    expect(readMaskingObjectNotes({ objects: [contact, lead] })).toEqual({
      ...NOTHING,
      contactPoints: [{ field: 'Contact.Phone', kind: 'phone', otherForm: 3, emptied: 0 }],
      leftSince: [{ object: 'Contact', records: 2 }],
      changedSince: [{ object: 'Contact', records: 4 }],
      changedUnsure: [{ object: 'Lead', records: 1 }],
      objects: [contact, lead],
    });
  });

  it('counts the copies of events left to Salesforce, those that kept what they held apart from those not read again', () => {
    const events = { objectApiName: 'Event', copies: 4, copiesLeft: 3, copiesNotRead: 1 };
    const others = { objectApiName: 'Task' };
    expect(readMaskingObjectNotes({ objects: [events, others] })).toEqual({
      ...NOTHING,
      copies: 4,
      copiesLeft: 2,
      copiesUnread: 1,
      objects: [events, others],
    });
  });
});
