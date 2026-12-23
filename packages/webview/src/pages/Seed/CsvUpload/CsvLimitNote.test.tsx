import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { CsvLimitCost } from '@sandforge/shared';
import '../../../i18n';
import { CsvLimitNote } from './CsvLimitNote';

/** The paragraphs of the note, as they read. */
function said(over: Partial<CsvLimitCost>): (string | undefined)[] {
  render(
    <CsvLimitNote
      cost={{
        automation: 'Ledger_Trigger',
        limit: 'Too many SOQL queries',
        from: 200,
        extraCalls: 0,
        refusedAlone: 0,
        notTried: 0,
        allowed: 500,
        ...over,
      }}
    />,
  );
  const note = screen.getByTestId('csv-notes');
  expect(note.textContent).toContain('Large calls refused for a Salesforce limit');
  return [...note.querySelectorAll('p')].map((p) => p.textContent?.trim());
}

describe('CsvLimitNote', () => {
  it('says which automation hit which limit, and what the smaller calls took, with nothing to do once every record went in', () => {
    expect(said({ size: 50, extraCalls: 19 })).toEqual([
      'Ledger_Trigger hit a Salesforce limit (Too many SOQL queries) on a call of 200 records, and the org refused the whole call. The import sent them again 50 at a time, which took 19 more API requests.',
    ]);
  });

  it('names no trigger the refusal did not, and says how to import the records refused even on their own', () => {
    expect(said({ automation: undefined, extraCalls: 2, refusedAlone: 200 })).toEqual([
      'A trigger or a Flow of the org hit a Salesforce limit (Too many SOQL queries) on a call of 200 records, and the org refused the whole call.',
      '200 records stayed refused: the automation passes the limit on a record sent on its own.',
      'To import what was refused, turn that automation off in the org or have it fixed. Then remove what this import created, if anything, and import the file again.',
    ]);
  });

  it('says once the smaller calls it may send are spent how many it could, and how to import the rest', () => {
    expect(said({ size: 25, extraCalls: 500, notTried: 1 }).slice(1)).toEqual([
      '1 record stayed refused: the import had used the 500 extra API requests it may take.',
      'To import what was refused, turn that automation off in the org or have it fixed. Then remove what this import created, if anything, and import the file again.',
    ]);
  });

  it('says when the day’s API requests allowed no smaller call that they come back', () => {
    expect(said({ notTried: 149, allowed: 0 }).slice(1)).toEqual([
      '149 records stayed refused: too few API requests are left in the org today to try them in smaller calls.',
      'To import what was refused, wait until the org has API requests again, within 24 hours, or turn that automation off there. Then remove what this import created, if anything, and import the file again.',
    ]);
  });
});
