import { describe, expect, it } from 'vitest';
import { namesInTextsLines, namesNotReadSaid } from './namesInTexts.js';

describe('namesInTextsLines', () => {
  it('says how many names the texts were read for, and what stays', () => {
    expect(namesInTextsLines({ people: 1234, companies: 56 }, false)).toEqual([
      'texts read for the names of the run: 1234 people by first and last name, 56 company name(s) ' +
        'on the records tied to them (a last name alone stays, and so do the first name alone of ' +
        'someone the record is not about and the name of someone the run does not copy)',
    ]);
    expect(namesInTextsLines({ people: 1, companies: 0 }, true)[0]).toMatch(
      /^texts it would read for the names of the run: 1 people/,
    );
  });

  it('says the names it does not hold, past its bound or refused by the org, and what finds one left', () => {
    const unread = [
      { objectApiName: 'Lead', code: 'INVALID_FIELD' },
      { objectApiName: 'Contact', code: 'REQUEST_LIMIT_EXCEEDED' },
    ];
    const [, past, said] = namesInTextsLines(
      { people: 200_000, companies: 9, past: { most: 200_000, people: true }, unread },
      false,
      '--verify --values',
    );
    expect(past).toBe(
      '  more people than the 200000 a run keeps the names of: a text may still name one of the ' +
        'others; --verify --values finds those left in a copy',
    );
    expect(said).toBe(
      '  names not read: Lead (INVALID_FIELD), Contact (REQUEST_LIMIT_EXCEEDED): ' +
        'a text may still name one of them, so the run is partial; ' +
        '--verify --values finds those left in a copy',
    );
  });

  it('says the texts a sync did not write for a name not read, and what has them written', () => {
    const unread = [{ objectApiName: 'Lead', code: 'INVALID_FIELD' }];
    const report = { people: 1, companies: 0, unread, textsLeft: 3 };
    const [, ran, left, next] = namesInTextsLines(report, false);
    expect(ran).toBe('  names not read: Lead (INVALID_FIELD): the run is partial');
    expect(left).toMatch(
      /^ {2}3 text\(s\) not written, .*\[REDACTED\] where the target requires it$/,
    );
    expect(next).toContain('give the user read access to these objects');
    expect(next).toContain('remove the records this run created first');

    const simulated = namesInTextsLines(report, true);
    expect(simulated).toHaveLength(3);
    expect(simulated[2]).toMatch(/^ {2}3 text\(s\) it would not write, /);

    // None of its texts could say one: nothing is left to write.
    const none = { ...report, textsLeft: 0, unread: [{ ...unread[0], next: 'changed' as const }] };
    expect(namesInTextsLines(none, false)).toHaveLength(2);
    expect(namesNotReadSaid({ anonymization: { namesInTexts: none } })).toBe(
      'the names of Lead (INVALID_FIELD) could not be read',
    );
  });

  it('says them where no page shows the run, with what a full run is needed for', () => {
    const said = namesNotReadSaid({
      anonymization: {
        namesInTexts: {
          people: 1,
          companies: 0,
          unread: [{ objectApiName: 'Lead', code: 'INVALID_FIELD', next: 'changed' }],
          textsLeft: 2,
        },
      },
    });
    expect(said).toContain('2 text(s) that may say one of them were not written');
    expect(said).toContain('Lead: the next run reads only what changed since this one');
    expect(said).toContain('"Run full next time"');
  });

  it('says how many names whoever wrote in gave were looked for in their own message alone', () => {
    const said = namesInTextsLines({ people: 9, companies: 0, sendersApart: 4 }, false);
    expect(said).toHaveLength(2);
    expect(said[1]).toBe(
      "  4 name(s) given on a web form or by an email's sender, with an address that does not say " +
        'the name is theirs, looked for in the texts about their own message alone: a text about ' +
        'something else may still say one',
    );
    expect(namesInTextsLines({ people: 9, companies: 0 }, false)).toHaveLength(1);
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
