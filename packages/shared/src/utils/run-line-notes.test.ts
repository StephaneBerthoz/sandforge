import { describe, it, expect } from 'vitest';
import { LINE_NOTES, PRICES_SWAPPED } from './run-line-notes.js';
import { partsIn } from './wordings.js';

/** The notes a text is made of, by the end of their keys, and what none of them says. */
function told(text: string): { notes: string[]; asWritten?: string } {
  const { parts, asWritten } = partsIn(text, LINE_NOTES);
  const notes = parts.map(({ key }) => key.slice(key.lastIndexOf('.') + 1));
  return asWritten === undefined ? { notes } : { notes, asWritten };
}

describe('LINE_NOTES', () => {
  it('tells rows held back for a user the target has nobody for, counted or all of them', () => {
    const why =
      'held back, naming a user the target has nobody for (--owners same finds one of the same ' +
      'username, --owner-map gives another)';
    expect(told(`2 of them ${why}`)).toEqual({ notes: ['heldForUser'] });
    expect(told(`every record is ${why}`)).toEqual({ notes: ['everyForUser'] });
  });

  it('tells a value replaced from the reason it was, both in one sentence', () => {
    expect(
      partsIn(
        '"Hot", "Warm" not allowed for record type Partner, replaced by "Cold", the default ' +
          'of record type Partner',
        LINE_NOTES,
      ),
    ).toEqual({
      parts: [
        {
          key: 'monitor.liveOps.part.picklistValues',
          params: { quotedValues: '"Hot", "Warm"', type: 'Partner' },
        },
        {
          key: 'monitor.liveOps.part.picklistNotForType',
          params: { quotedValues: '"Hot", "Warm"', type: 'Partner' },
        },
        {
          key: 'monitor.liveOps.part.picklistDefault',
          params: { quotedValue: 'Cold', type: 'Partner' },
        },
      ],
    });
  });

  it('tells a picklist the anonymization emptied, and the value its rows were given', () => {
    expect(
      told(
        'emptied by the anonymization, replaced by "Not said", the first value its record type ' +
          'takes: the field is required and has no default there',
      ),
    ).toEqual({ notes: ['picklistAnonymized', 'picklistFirstOfItsType'] });
  });

  it('tells one copy from several, and why no run invites anyone', () => {
    const copies = 'left out, and the run invites no user in the target';
    expect(told(`1 copy in an invitee's calendar ${copies}`)).toEqual({ notes: ['copiesNobody'] });
    expect(
      told(
        `3 copies in invitees' calendars ${copies}: it copies none. Invite them there, or clone ` +
          'the events with --owners same',
      ),
    ).toEqual({ notes: ['copiesNobody', 'invitesNever'] });
  });

  it('gives as it was written a note that differs by a word from the one a run writes', () => {
    expect(told('4 left aside, 2 of them set aside')).toEqual({
      notes: ['leftAside'],
      asWritten: '2 of them set aside',
    });
  });

  it('holds each note under keys of its own, but the one a load and a clone say in two ways', () => {
    const keys = LINE_NOTES.map((note) => note.keys.join(' '));
    expect(keys.filter((key, i) => keys.indexOf(key) !== i)).toEqual([
      'monitor.liveOps.part.pricesLinked',
    ]);
    expect(LINE_NOTES).toEqual(expect.arrayContaining([...PRICES_SWAPPED]));
  });
});
