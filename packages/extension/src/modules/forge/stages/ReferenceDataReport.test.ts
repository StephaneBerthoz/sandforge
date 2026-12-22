import { describe, expect, it } from 'vitest';
import { referenceDataUnmatchedSamples } from './ReferenceDataReport.js';

describe('referenceDataUnmatchedSamples', () => {
  it('names what the target lacks, and what to make there', () => {
    const [sample] = referenceDataUnmatchedSamples('BusinessHours', [
      { sourceId: '01mS00000000001AAA', matchValue: 'Weekend' },
    ]);

    expect(sample?.messages[0]).toContain('No BusinessHours of the target org is named "Weekend"');
    expect(sample?.messages[0]).toContain('Create a BusinessHours of that name');
  });

  it('says how many of the target share the name, and to keep it on one', () => {
    const [sample] = referenceDataUnmatchedSamples('OperatingHours', [
      { sourceId: '0OHS00000000001AAA', matchValue: 'Standard', sameName: 2 },
    ]);

    expect(sample?.messages[0]).toBe(
      '2 OperatingHours of the target org are named "Standard", and nothing says which one this is: ' +
        'the records that point at it are not linked to one. In the target’s Setup, keep that name ' +
        'on the one they go to and rename the others, then run again.',
    );
  });

  it('names those past the rows it details in one line, by why each is linked to none', () => {
    const row = (n: number, sameName?: number) => ({
      sourceId: `0OHS0000000000${n}AAA`,
      matchValue: `Hours ${n}`,
      ...(sameName === undefined ? {} : { sameName }),
    });
    const samples = referenceDataUnmatchedSamples('OperatingHours', [
      row(1),
      row(2),
      row(3),
      row(4),
      row(5, 2),
      row(6),
    ]);

    expect(samples).toHaveLength(4);
    expect(samples[3]).toEqual({
      recordSummary: '3 more',
      messages: [
        'No OperatingHours of the target org is named "Hours 4" or "Hours 6" either.',
        'Several OperatingHours of the target org are named "Hours 5" too.',
      ],
    });
  });
});
