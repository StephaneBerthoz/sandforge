import { describe, expect, it } from 'vitest';
import { hiddenFromAReplayLines, hiddenFromTheSourceLines } from './hiddenNamesWords.js';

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
});
