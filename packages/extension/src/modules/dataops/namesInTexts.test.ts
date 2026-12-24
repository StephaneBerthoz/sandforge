import { describe, expect, it } from 'vitest';
import { namesInTextsLines } from './namesInTexts.js';

describe('namesInTextsLines', () => {
  it('says how many names the texts were read for, and what stays', () => {
    expect(namesInTextsLines({ people: 1234, companies: 56 }, false)).toEqual([
      'texts read for the names of the run: 1234 people by first and last name, 56 company name(s) ' +
        'on the records tied to them (a first or a last name alone stays, and so does the name of ' +
        'someone the run does not copy)',
    ]);
    expect(namesInTextsLines({ people: 1, companies: 0 }, true)[0]).toMatch(
      /^texts it would read for the names of the run: 1 people/,
    );
  });

  it('says the names it does not hold, past its bound or refused by the org, and what finds one left', () => {
    const [, past, unread, left] = namesInTextsLines(
      {
        people: 200_000,
        companies: 9,
        past: { most: 200_000, people: true },
        unread: [
          { objectApiName: 'Lead', code: 'INVALID_FIELD' },
          { objectApiName: 'Contact', code: 'REQUEST_LIMIT_EXCEEDED' },
        ],
        textsLeft: 3,
      },
      false,
      '--verify --values',
    );
    expect(past).toBe(
      '  more people than the 200000 a run keeps the names of: a text may still name one of the ' +
        'others; --verify --values finds those left in a copy',
    );
    expect(unread).toBe(
      '  names not read before the write: Lead (INVALID_FIELD), Contact (REQUEST_LIMIT_EXCEEDED): ' +
        'a text written before those records may still name one, so the run is partial; ' +
        '--verify --values finds those left in a copy',
    );
    expect(left).toBe(
      "  3 text(s) left as the target has them: they differ from the source's, and a name not read " +
        'could have gone over a made-up one',
    );
  });

  it('names both people and companies past the bound', () => {
    const report = {
      people: 1,
      companies: 1,
      past: { most: 1, people: true as const, companies: true as const },
    };
    expect(namesInTextsLines(report, false)[1]).toContain('more people and companies than the 1 ');
  });

  it('says nothing of a run that held none', () => {
    expect(namesInTextsLines(undefined, false)).toEqual([]);
  });
});
