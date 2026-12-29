import { describe, expect, it } from 'vitest';
import {
  keepRecognizedSince,
  recognizedSinceKept,
  recognizedSinceSentence,
  recognizedSinceWords,
  type RecognizedSinceKept,
} from './recognizedSince.js';

describe('keepRecognizedSince', () => {
  it('keeps what the last resume left, in place of what the one before it left', () => {
    const kept: RecognizedSinceKept = {};
    keepRecognizedSince(kept, { recognizedSince: ['Contact.Title'] });
    expect(kept).toEqual({ recognizedSince: ['Contact.Title'] });
    keepRecognizedSince(kept, { recognizedSince: ['Contact.Department'] });
    expect(kept).toEqual({ recognizedSince: ['Contact.Department'] });
    keepRecognizedSince(kept, {});
    expect(kept).toEqual({});
  });

  it('takes nothing off when the last resume could not tell, and keeps why out', () => {
    const kept: RecognizedSinceKept = { recognizedSince: ['Contact.Title'] };
    keepRecognizedSince(kept, {
      recognizedSince: ['Lead.Company'],
      recognizedSinceUnread: 'Contact: insufficient access',
    });
    expect(kept).toEqual({
      recognizedSince: ['Contact.Title', 'Lead.Company'],
      recognizedSinceUnread: true,
    });
    expect(recognizedSinceKept({ ...kept, setId: 'set-1' } as RecognizedSinceKept)).toEqual(kept);
    expect(recognizedSinceKept({})).toEqual({});
  });
});

describe('recognizedSinceSentence', () => {
  it('names the fields left and the run that masks them, or says it is not known', () => {
    expect(recognizedSinceSentence(undefined, 'Apply')).toBe('');
    expect(recognizedSinceSentence({}, 'Apply')).toBe('');
    expect(
      recognizedSinceSentence(
        { recognizedSince: ['Contact.Title'] },
        'the same line without --resume',
      ),
    ).toBe(
      ' Not masked, as a resume keeps to the rules its run began with: Contact.Title, personal in ' +
        'the org since. The same line without --resume masks them, on every record.',
    );
    expect(recognizedSinceSentence({ recognizedSinceUnread: 'Contact: refused' }, 'Apply')).toBe(
      ' Whether the org has any personal fields since that run began is not known (Contact: ' +
        'refused): a resume leaves them as they are.',
    );
  });
});

describe('recognizedSinceWords', () => {
  it('says nothing of a run that left none, and each of the two it can say', () => {
    expect(recognizedSinceWords({})).toEqual([]);
    const both = recognizedSinceWords({
      recognizedSince: ['Contact.Title', 'Lead.Company'],
      recognizedSinceUnread: true,
    });
    expect(both).toHaveLength(2);
    expect(both[0]).toContain('Contact.Title, Lead.Company: personal in the org since the run');
    expect(both[1]).toContain('whether the org had other personal fields');
  });
});
