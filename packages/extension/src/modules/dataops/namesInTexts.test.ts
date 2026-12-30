import { describe, expect, it } from 'vitest';
import { namesInTextsLines, namesInTextsOf, namesNotReadSaid } from './namesInTexts.js';
import { RunNames } from './runNames.js';

describe('namesInTextsLines', () => {
  it('says whose names the texts were read for: those of the records the run copies', () => {
    expect(namesInTextsLines({ people: 1234, companies: 56 }, false)).toEqual([
      'texts read for the names of the run: 1234 people by first and last name, 56 company name(s) ' +
        'on the records tied to them (the first or last name alone of someone the record is not ' +
        'about stays, but for a last name after a title such as Mrs, and so does the name of ' +
        'someone the run does not copy and none of its records points at)',
    ]);
    expect(namesInTextsLines({ people: 1, companies: 0 }, true)[0]).toMatch(
      /^texts it would read for the names of the run: 1 people/,
    );
  });

  it('says those of records the run does not copy with them, of a run that read them in whole tables', () => {
    const report = { people: 1234, companies: 56, wholeTables: true as const };
    expect(namesInTextsLines(report, false)).toEqual([
      'texts read for the names read in the source: 1234 people by first and last name, ' +
        '56 company name(s) on the records tied to them, those of records the run does not copy ' +
        'included (the first or last name alone of someone the record is not about stays, but for ' +
        'a last name after a title such as Mrs, and so does a name the run did not read)',
    ]);
    expect(namesInTextsLines(report, true)[0]).toMatch(
      /^texts it would read for the names read in the source: 1234 people/,
    );
  });

  it('says that the names of users stay where the run keeps the owners by name, and what has them replaced', () => {
    const kept = { people: 3, companies: 0, ownersKept: true as const };
    for (const report of [kept, { ...kept, wholeTables: true as const }]) {
      for (const dryRun of [false, true]) {
        expect(namesInTextsLines(report, dryRun).slice(1)).toEqual([
          '  the names of users stay in the texts, those its records point at included, as the run ' +
            'keeps the same owners: --owners me has them replaced, each record then going to the ' +
            'user who runs it',
        ]);
      }
    }
    expect(namesInTextsLines({ people: 3, companies: 0 }, false)).toHaveLength(1);
  });

  it('says the names it does not hold, past its bound or refused by the org, and what finds one left', () => {
    const unread = [
      { objectApiName: 'Lead', code: 'INVALID_FIELD' },
      { objectApiName: 'Contact', code: 'REQUEST_LIMIT_EXCEEDED' },
    ];
    const [, past, said, hidden] = namesInTextsLines(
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
    expect(hidden).toBe(
      '  Lead: the user this run reads with does not see a field that holds these names, the first ' +
        'or the last name of a person. Give them Read access to both (field-level security), and ' +
        'the next run looks for these names; what this one wrote keeps its texts until a run ' +
        'writes them again',
    );
  });

  it('says the texts a sync did not write for a name not read, why, and what has them written', () => {
    const unread = [{ objectApiName: 'Lead', code: 'INVALID_FIELD' }];
    const report = { people: 1, companies: 0, unread, textsLeft: 3 };
    const [, ran, why, left, next] = namesInTextsLines(report, false);
    expect(ran).toBe('  names not read: Lead (INVALID_FIELD): the run is partial');
    expect(why).toBe(
      '  Lead: the user this run reads with does not see a field that holds these names, the first ' +
        'or the last name of a person',
    );
    expect(left).toMatch(
      /^ {2}3 text\(s\) not written, .*\[REDACTED\] where the target requires it$/,
    );
    expect(next).toContain('give the user read access to these objects');
    expect(next).toContain('delete the records this run created first');

    const simulated = namesInTextsLines(report, true);
    expect(simulated).toHaveLength(4);
    expect(simulated[3]).toMatch(/^ {2}3 text\(s\) it would not write, /);

    // None of its texts could say one: nothing is left to write.
    const none = { ...report, textsLeft: 0, unread: [{ ...unread[0], next: 'changed' as const }] };
    expect(namesInTextsLines(none, false)).toHaveLength(2);
    expect(namesInTextsLines({ ...report, textsLeft: 0 }, false)[2]).toMatch(
      /Give them Read access to both \(field-level security\), and the next run looks for these names$/,
    );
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

  it('promises no verification of a name hidden from the user, which reads what they see', () => {
    const report = {
      people: 0,
      companies: 0,
      unread: [{ objectApiName: 'Contact', code: 'INVALID_FIELD' }],
    };

    expect(namesInTextsLines(report, false, '--verify --values')[1]).toBe(
      '  names not read: Contact (INVALID_FIELD): ' +
        'a text may still name one of them, so the run is partial',
    );
    expect(namesInTextsLines(report, true)[2]).toBe(
      '  Contact: the user this run reads with does not see a field that holds these names, the ' +
        'first or the last name of a person. Give them Read access to both (field-level ' +
        'security) before the run, for it to look for these names',
    );
  });

  it('gives the way out of a delta run once, with what its next run does', () => {
    const lines = namesInTextsLines(
      {
        people: 0,
        companies: 0,
        unread: [{ objectApiName: 'Contact', code: 'INVALID_FIELD', next: 'changed' }],
      },
      false,
    );

    expect(lines.filter((line) => /read access/i.test(line))).toHaveLength(1);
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

describe('namesInTextsOf', () => {
  it('says of a run that keeps the owners by name that it does, of one that held no name too', () => {
    expect(namesInTextsOf(new RunNames(), [], { ownersKept: true })).toEqual({
      namesInTexts: { people: 0, companies: 0, ownersKept: true },
    });
    expect(namesInTextsOf(new RunNames(), [])).toEqual({});
  });
});
