import { describe, expect, it } from 'vitest';

import {
  nothingWrittenWords,
  previewNextLine,
  refusalOfDryRun,
  refusalOfSummary,
  refusedJson,
  refusedLine,
  refusedLines,
  refusedRemovalSummary,
  refusedSummary,
  refusedSummaryWords,
  wouldBeRefusedJson,
  wouldBeRefusedLine,
} from './runRefused.js';

const EMAILS = { code: 'EMAILS_NOT_ACCEPTED', message: 'TGT delivers every email.' };

describe('refusedLine', () => {
  it('names the code a CI job reads before the sentence', () => {
    expect(refusedLine(EMAILS)).toBe('refused (EMAILS_NOT_ACCEPTED): TGT delivers every email.');
  });

  it('is one line, whatever the lines of the org’s words in it', () => {
    const words = { code: 'ORG_UNTYPED', message: 'TGT said (\nSELECT Id\n       ^\nNo.): stop.' };
    expect(refusedLine(words)).toBe('refused (ORG_UNTYPED): TGT said ( SELECT Id ^ No.): stop.');
    expect(wouldBeRefusedLine(words)).not.toContain('\n');
  });
});

describe('a refusal that lists what to give', () => {
  // On one line, thirty required fields could not be told apart, nor read against the target.
  it.each(['LOAD_CONFIG', 'RULES_INVALID'])('says each thing on its own line, under %s', (code) => {
    const message = 'Not covered:\n- Account.Name: a value\n- Contact.LastName: a value';
    expect(refusedLine({ code, message })).toBe(`refused (${code}): ${message}`);
    expect(wouldBeRefusedLine({ code, message }, 'a load')).toBe(
      `a load would be refused (${code}): ${message}`,
    );
  });

  it('keeps on one line what the org said of a placeholder it refused', () => {
    expect(refusedLine({ code: 'LOAD_CONFIG', message: 'Refused: No\n::error::VAT number' })).toBe(
      'refused (LOAD_CONFIG): Refused: No ::error::VAT number',
    );
  });
});

describe('refusedLines', () => {
  it('keeps the lines of a refusal the command wrote on several, as the faults of a file', () => {
    expect(refusedLines({ code: 'INVALID_FILE', message: 'env.yaml:\n  name: missing' })).toBe(
      'refused (INVALID_FILE): env.yaml:\n  name: missing',
    );
  });
});

describe('nothingWrittenWords', () => {
  it('says nothing was written once, whether or not the words say it already', () => {
    expect(nothingWrittenWords('Too many records.')).toBe('Too many records. Nothing was written.');
    const said =
      'A flow fires. Nothing was written. Add --accept-automation to clone all the same.';
    expect(nothingWrittenWords(said)).toBe(said);
    const staging = 'Seed refused; give --accept-staging to run it. No record was written.';
    expect(nothingWrittenWords(staging)).toBe(staging);
  });
});

describe('wouldBeRefusedLine', () => {
  it('names the code a real run is refused with, as a rewind’s dry run names its own', () => {
    expect(wouldBeRefusedLine(EMAILS)).toBe(
      'a real run would be refused (EMAILS_NOT_ACCEPTED): TGT delivers every email.',
    );
    expect(wouldBeRefusedLine(EMAILS, 'a load')).toBe(
      'a load would be refused (EMAILS_NOT_ACCEPTED): TGT delivers every email.',
    );
  });
});

describe('wouldBeRefusedJson', () => {
  it('keeps the words where scripts read them, and gives each code beside, in their order', () => {
    const storage = { code: 'SEED_STORAGE_EXCEEDED', message: 'The records do not fit.' };

    expect(wouldBeRefusedJson([storage, EMAILS])).toEqual({
      wouldBeRefused: ['The records do not fit.', 'TGT delivers every email.'],
      wouldBeRefusedCodes: ['SEED_STORAGE_EXCEEDED', 'EMAILS_NOT_ACCEPTED'],
    });
  });

  it('gives nothing when a real run would go', () => {
    expect(wouldBeRefusedJson([])).toEqual({});
  });
});

describe('refusedJson', () => {
  it('gives the first under refused, the others beside it, and nothing of a run refused nothing', () => {
    const storage = { code: 'STORAGE_EXCEEDED', message: 'TGT is full.' };

    expect(refusedJson([EMAILS, storage])).toEqual({ refused: EMAILS, alsoRefused: [storage] });
    expect(refusedJson([EMAILS])).toEqual({ refused: EMAILS });
    expect(refusedJson([])).toEqual({});
  });
});

describe('refusedRemovalSummary', () => {
  it('names the removal and its code, and reads as no run’s summary given back to --remove', () => {
    const mute = {
      code: 'MUTE_NO_RIGHT',
      message: 'The user cannot assign. Nothing was assigned.',
    };

    const answer = JSON.parse(
      refusedRemovalSummary(
        { tool: 'sandforge-seed', summary: 'seed.json', target: 'TGT', elapsedMs: 5 },
        mute,
      ),
    ) as Record<string, unknown>;

    expect(answer).toEqual({
      tool: 'sandforge-seed',
      action: 'remove',
      summary: 'seed.json',
      target: 'TGT',
      refused: mute,
      elapsedMs: 5,
    });
    expect(refusalOfSummary(answer, 'sandforge-seed')).toBeUndefined();
  });

  it('names a preview refused before it read a record as the preview', () => {
    const other = { code: 'OTHER_ORG', message: 'TGT is not the org the run wrote to.' };

    expect(
      JSON.parse(
        refusedRemovalSummary(
          {
            tool: 'sandforge-clone',
            action: 'remove-preview',
            summary: 'clone.json',
            target: 'TGT',
            elapsedMs: 3,
          },
          other,
        ),
      ),
    ).toEqual({
      tool: 'sandforge-clone',
      action: 'remove-preview',
      summary: 'clone.json',
      target: 'TGT',
      refused: other,
      elapsedMs: 3,
    });
  });
});

describe('refusedSummary', () => {
  it('says the run wrote nothing as a dry run does not: a real run, refused, its code apart', () => {
    expect(
      JSON.parse(
        refusedSummary(
          { tool: 'sandforge-clone', source: 'SRC', target: 'TGT', elapsedMs: 12 },
          EMAILS,
        ),
      ),
    ).toEqual({
      tool: 'sandforge-clone',
      source: 'SRC',
      target: 'TGT',
      dryRun: false,
      refused: EMAILS,
      elapsedMs: 12,
    });
  });

  it('says a dry run refused as a dry run, which a removal of its summary reads as one', () => {
    const summary = JSON.parse(
      refusedSummary(
        { tool: 'sandforge-clone', source: 'SRC', target: 'TGT', dryRun: true, elapsedMs: 3 },
        EMAILS,
      ),
    ) as Record<string, unknown>;

    // Said a real run's, it read as one a removal or a verification could take.
    expect(summary).toMatchObject({ dryRun: true, refused: EMAILS });
    expect(refusalOfSummary(summary, 'sandforge-clone')).toBeUndefined();
  });

  it('leaves out the source of a run that reads none, and names what else refused it', () => {
    const automation = { code: 'AUTOMATION_NOT_ACCEPTED', message: 'What fires.' };

    const summary = JSON.parse(
      refusedSummary({ tool: 'sandforge-seed', target: 'TGT', elapsedMs: 1 }, automation, [EMAILS]),
    ) as Record<string, unknown>;

    expect(summary).not.toHaveProperty('source');
    expect(summary['refused']).toEqual(automation);
    expect(summary['alsoRefused']).toEqual([EMAILS]);
  });

  it('gives the API requests sent before the refusal when the command counted them', () => {
    const apiRequests = { target: { estimate: 4, sent: 2 }, source: { sent: 0 } };

    const summary = JSON.parse(
      refusedSummary(
        { tool: 'sandforge-clone', source: 'SRC', target: 'TGT', elapsedMs: 5, apiRequests },
        EMAILS,
      ),
    ) as Record<string, unknown>;

    expect(summary['apiRequests']).toEqual(apiRequests);
    // Said where a run's summary says it, before the time it took.
    expect(Object.keys(summary).slice(-2)).toEqual(['apiRequests', 'elapsedMs']);
  });

  it('ends on a new line, as a summary a shell redirects', () => {
    expect(refusedSummary({ tool: 't', target: 'T', elapsedMs: 0 }, EMAILS).endsWith('}\n')).toBe(
      true,
    );
  });
});

describe('refusalOfSummary', () => {
  const saved = refusedSummary({ tool: 'sandforge-clone', target: 'TGT', elapsedMs: 4 }, EMAILS);

  it('reads the refusal of a refused run’s summary, saved as `--json` printed it', () => {
    expect(refusalOfSummary(JSON.parse(saved), 'sandforge-clone')).toEqual(EMAILS);
  });

  it('reads none of another command’s, of a dry run’s, nor of one that holds what a run did', () => {
    const summary = JSON.parse(saved) as Record<string, unknown>;

    expect(refusalOfSummary(summary, 'sandforge-seed')).toBeUndefined();
    expect(refusalOfSummary({ ...summary, dryRun: true }, 'sandforge-clone')).toBeUndefined();
    // A run that wrote never reads as one that wrote nothing, whatever else it names.
    expect(
      refusalOfSummary({ ...summary, result: { successCount: 3 } }, 'sandforge-clone'),
    ).toBeUndefined();
  });
});

describe('refusalOfDryRun', () => {
  const dry = JSON.parse(
    refusedSummary({ tool: 'sandforge-clone', target: 'TGT', dryRun: true, elapsedMs: 2 }, EMAILS),
  ) as Record<string, unknown>;

  it('reads the refusal a refused dry run answers with', () => {
    expect(refusalOfDryRun(dry, 'sandforge-clone')).toEqual(EMAILS);
  });

  it('reads none of a real run’s, of another command’s, nor of a dry run that went', () => {
    expect(refusalOfDryRun({ ...dry, dryRun: false }, 'sandforge-clone')).toBeUndefined();
    expect(refusalOfDryRun(dry, 'sandforge-seed')).toBeUndefined();
    expect(
      refusalOfDryRun({ ...dry, result: { wouldInsertCount: 3 } }, 'sandforge-clone'),
    ).toBeUndefined();
  });
});

describe('refusedSummaryWords', () => {
  it('says the run wrote nothing, its code named, and what there is nothing of to do', () => {
    expect(refusedSummaryWords(EMAILS, 'verify')).toBe(
      'is the summary of a run refused before its first write (EMAILS_NOT_ACCEPTED), which wrote ' +
        'nothing to the target: there is nothing of it to verify.',
    );
    expect(refusedSummaryWords(EMAILS)).toContain('there is nothing of it to delete.');
  });
});

describe('previewNextLine', () => {
  it('names the command that takes the run back: the same one without --preview', () => {
    expect(previewNextLine([])).toBe(
      'the same command without --preview runs the removal of the run',
    );
  });

  it('asks first for what each refusal says, which a flag of the removal answers', () => {
    expect(
      previewNextLine([{ code: 'AUTOMATION_NOT_ACCEPTED', message: 'give --accept-automation' }]),
    ).toBe(
      'the same command without --preview runs the removal of the run, once each refusal above is ' +
        'answered as it says',
    );
  });

  it('names none beside a refusal no flag answers: a production org, or a target refreshed since', () => {
    for (const code of ['PRODUCTION_TARGET', 'GUARD_BLOCKED', 'TARGET_REFRESHED']) {
      expect(previewNextLine([{ code, message: 'Refused.' }])).toBeUndefined();
    }
  });

  it('names what is taken back as the command does: a load, a replay', () => {
    expect(previewNextLine([], 'load')).toBe(
      'the same command without --preview runs the removal of the load',
    );
  });
});
