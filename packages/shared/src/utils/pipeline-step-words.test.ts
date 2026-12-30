import { describe, expect, it } from 'vitest';
import { stepPieces, stepWordKeys } from './pipeline-step-words.js';

/** The keys a text is said by, or its own words where no wording knows them. */
const said = (text: string): string[] =>
  stepPieces(text).pieces.map(({ said: piece }) =>
    typeof piece === 'string' ? piece : piece.map(({ key }) => key).join('+'),
  );

describe('what a step of a pipeline says', () => {
  it('reads a seed with its counts and the way to delete what it made', () => {
    const { pieces, end } = stepPieces(
      "Seeded 1,200 records into dev: delete them from Seed's History.",
    );
    expect(pieces[0].said).toEqual([
      { key: 'stepWords.seed.done', params: { number: '1,200', org: 'dev' } },
    ]);
    expect(pieces.every(({ said: piece }) => typeof piece !== 'string')).toBe(true);
    expect(end).toBe('.');
  });

  it('reads what a masking left, whole and in part, with the fields kept', () => {
    const stopped = (left: string): string[] =>
      said(`Anonymize step "Mask" was cancelled: it masked 4 records in dev${left}.`);
    const inPart = '8 masked in part (Lead: Description, Email (3) and LastName kept)';

    expect(stopped(` before the stop, and 3 still hold their values, and ${inPart}`)).toEqual([
      'stepWords.mask.cancelledWithLeft',
      'stepWords.mask.inPart',
    ]);
    expect(stopped(` before the stop, and ${inPart}`)).toEqual([
      'stepWords.mask.cancelledWithInPart',
    ]);
    expect(stopped(` (2 more held nothing to mask) before the stop, and ${inPart}`)).toEqual([
      'stepWords.mask.cancelled',
      'stepWords.mask.nothingHeld',
      'stepWords.mask.cancelledInPart',
    ]);
  });

  it('reads what a Rewind step held to its bounds is refused for, and what lifts it', () => {
    expect(
      said(
        'Rewind step "Back": The rewind of dev would rewind 1,200 records (1,000 to delete, ' +
          "150 to give back, 50 to bring back), past this step's limit of 100. Rewind refused; " +
          "preview the rewind, then raise the step's maxRecords to what it rewinds and confirm it " +
          'again. No record was written.',
      ),
    ).toEqual([
      'stepWords.step',
      'stepWords.rewind.tooMany',
      'stepWords.rewind.refused',
      'stepWords.rewind.lift.maxRecords',
      'stepWords.nothingWritten',
    ]);
  });

  it('reads what a masking step meets: what fires, what mails, the settings that let it', () => {
    expect(
      said(
        'Anonymize step "Mask": dev runs automation as this masking writes over its records: ' +
          'Contact: flow "Notify" (as it is masked, after save). Nothing was written. Turn on ' +
          'acceptAutomation in the step to mask all the same, or turn that automation off in dev ' +
          'first.',
      ),
    ).toEqual([
      'stepWords.step',
      'stepWords.fires.masking',
      'stepWords.nothingWritten',
      'stepWords.fires.accept',
    ]);
  });

  it('reads the template a masking step cannot use, deleted or for DataOps alone', () => {
    expect(
      said(
        'Anonymize step "Mask": No masking template a pipeline can use is under ' +
          'tpl-auto-personal: deleted since, or for DataOps alone. Choose another. Nothing was ' +
          'masked.',
      ),
    ).toEqual([
      'stepWords.at+automation.runnability.anonymizeTemplateMissing',
      'stepWords.nothingMasked',
    ]);
  });

  it("keeps an org's own words", () => {
    expect(said('INVALID_SESSION_ID: Session expired or invalid')).toEqual([
      'INVALID_SESSION_ID: Session expired or invalid',
    ]);
  });

  it('names each key once', () => {
    const keys = stepWordKeys();
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.length).toBeGreaterThan(300);
  });
});
