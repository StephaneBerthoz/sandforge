import { describe, expect, it } from 'vitest';
import {
  hiddenFromAReplayLines,
  peopleNamedByTheTargetLines,
  hiddenFromTheSourceLines,
  peopleNotReadByAnExtractionLines,
  peopleNotReadByAReplayLines,
} from './hiddenNamesWords.js';

describe('the names of people hidden from a run', () => {
  it('are named by an extraction, with whose access gives them back', () => {
    expect(hiddenFromTheSourceLines(['Contact.FirstName', 'Lead.FirstName'])).toEqual([
      'names of people hidden from the user the source was read as: Contact.FirstName, ' +
        'Lead.FirstName: not in the dataset, and a text of it may still say them. Give that user ' +
        'Read access to them (field-level security, in a permission set) and extract again to ' +
        'have them looked for in the texts',
    ]);
    expect(hiddenFromTheSourceLines([])).toEqual([]);
    expect(hiddenFromTheSourceLines(undefined)).toEqual([]);
  });

  it('are counted by an extraction for whom its records point at, where the source says how many', () => {
    expect(
      peopleNotReadByAnExtractionLines([
        { object: 'Contact', people: 3 },
        { object: 'CaseContactRole' },
      ]),
    ).toEqual([
      'people and companies its records point at whose name the source did not give: 3 of Contact, ' +
        'CaseContactRole: a text of the dataset may still say them. Give the user the source is ' +
        'read as Read access to them and extract again to have them looked for in the texts',
    ]);
    expect(peopleNotReadByAnExtractionLines([])).toEqual([]);
    expect(peopleNotReadByAnExtractionLines(undefined)).toEqual([]);
  });

  it('are said by an extraction whose records point at more people than it reads', () => {
    const [given, past, ...rest] = peopleNotReadByAnExtractionLines([
      { object: 'User', people: 1 },
      { object: 'Contact', past: 200_000 },
    ]);
    expect(given).toContain('the source did not give: 1 of User: a text');
    expect(past).toBe(
      'its records point at more people than the 200,000 an extraction reads the names of: ' +
        'Contact: a text of the dataset may still say the others. Extract fewer of the records ' +
        'they are tied to at a time to have them looked for in the texts',
    );
    expect(rest).toEqual([]);
  });

  it('are told apart by a replay: those its checkpoint lacks, those the other org hides', () => {
    const [held, shown, ...rest] = hiddenFromAReplayLines(
      { checkpoint: ['Contact.FirstName'], target: ['Lead.LastName'] },
      'DEV2',
    );
    expect(held).toContain('the checkpoint does not hold');
    expect(held).toContain('Contact.FirstName: a text may still say them');
    expect(held).toContain('take the checkpoint again');
    expect(shown).toContain('DEV2 hides from the user who replays: Lead.LastName: not written');
    expect(rest).toEqual([]);
    expect(hiddenFromAReplayLines({ checkpoint: [], target: [] }, 'DEV2')).toEqual([]);
    expect(hiddenFromAReplayLines(undefined, 'DEV2')).toEqual([]);
  });

  it('are counted by a replay whose records point at people nothing gives the name of', () => {
    expect(
      peopleNotReadByAReplayLines(
        [
          { object: 'Contact', people: 3 },
          { object: 'User', people: 1 },
        ],
        'DEV2',
      ),
    ).toEqual([
      'people and companies its records point at whose name neither the checkpoint nor DEV2 gives: 3 of ' +
        'Contact, 1 of User: a text may still say them. Replay a checkpoint that holds their ' +
        'records, or read these texts again once replayed',
    ]);
    expect(peopleNotReadByAReplayLines([], 'DEV2')).toEqual([]);
    expect(peopleNotReadByAReplayLines(undefined, 'DEV2')).toEqual([]);
  });

  it('are said by a replay that read them in the other org alone, which may hold another name', () => {
    expect(
      peopleNamedByTheTargetLines(
        [
          { object: 'Contact', people: 3 },
          { object: 'User', people: 1 },
        ],
        'DEV2',
      ),
    ).toEqual([
      'people and companies its records point at whose name DEV2 alone gives: 3 of Contact, 1 of User: the ' +
        'texts are read for the name they have there, which may be made up, as in a sandbox ' +
        'masked before, or changed since: a text may still say the real one. Replay a checkpoint ' +
        'that holds their records, or read these texts again once replayed',
    ]);
    expect(peopleNamedByTheTargetLines([], 'DEV2')).toEqual([]);
    expect(peopleNamedByTheTargetLines(undefined, 'DEV2')).toEqual([]);
  });
});
