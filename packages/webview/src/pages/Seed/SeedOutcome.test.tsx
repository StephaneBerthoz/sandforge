import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import type { SeedObjectResult } from '@sandforge/shared';
import i18n from '../../i18n';
import { SeedObjectsTable, SeedRefusals, seedOutcomeSentence, seedPlannedOf } from './SeedOutcome';

const t = i18n.t.bind(i18n);

/** An object of a seed that created what it sent. */
function object(overrides: Partial<SeedObjectResult> = {}): SeedObjectResult {
  return {
    objectApiName: 'Account',
    recordsCreated: 25,
    recordsFailed: 0,
    createdIds: [],
    errors: [],
    ...overrides,
  };
}

/** The test ids Quick Seed gives the table. */
const TEST_IDS = {
  table: 'objects',
  notes: (name: string) => `notes-${name}`,
  writtenByThePlatform: (name: string) => `platform-${name}`,
};

describe('seedOutcomeSentence', () => {
  it('says what a seed that created all it sent created, and where', () => {
    expect(
      seedOutcomeSentence(t, {
        stopped: false,
        created: 150,
        failed: 0,
        planned: 150,
        org: 'dev1',
      }),
    ).toBe('Created 150 records in dev1.');
    expect(
      seedOutcomeSentence(t, { stopped: false, created: 1, failed: 0, planned: 1, org: 'dev1' }),
    ).toBe('Created 1 record in dev1.');
  });

  it('says of how many, and how many failed, for a seed the org refused records of', () => {
    expect(
      seedOutcomeSentence(t, {
        stopped: false,
        created: 147,
        failed: 3,
        planned: 150,
        org: 'dev1',
      }),
    ).toBe('Created 147 of 150 records in dev1. 3 records failed.');
  });

  it('says of how many for a seed short of an object it skipped, though no record failed', () => {
    // Partial, it read "Created 50 records in dev1." as a seed that did all it set out to.
    expect(
      seedOutcomeSentence(t, { stopped: false, created: 50, failed: 0, planned: 150, org: 'dev1' }),
    ).toBe('Created 50 of 150 records in dev1.');
  });

  it('says nothing was created by a seed that created nothing', () => {
    expect(
      seedOutcomeSentence(t, { stopped: false, created: 0, failed: 25, planned: 25, org: 'dev1' }),
    ).toBe('Nothing was created in dev1. 25 records failed.');
  });

  it('says a seed a cancel stopped stopped, after how many of all it set out to create', () => {
    expect(
      seedOutcomeSentence(t, { stopped: true, created: 20, failed: 0, planned: 150, org: 'dev1' }),
    ).toBe('Stopped after creating 20 of 150 records in dev1.');
    // Stopped as its articles were linked: every record was in.
    expect(
      seedOutcomeSentence(t, { stopped: true, created: 150, failed: 0, planned: 150, org: 'dev1' }),
    ).toBe('Stopped after creating 150 records in dev1.');
    expect(
      seedOutcomeSentence(t, { stopped: true, created: 0, failed: 0, planned: 150, org: 'dev1' }),
    ).toBe('Stopped: nothing was created in dev1.');
  });

  it('says that what a call never answered wrote is not known, and not that nothing was created', () => {
    const lost = { created: 0, failed: 25, planned: 25, unanswered: true, org: 'dev1' };
    expect(seedOutcomeSentence(t, { ...lost, stopped: true })).toBe(
      'Stopped: a call to dev1 was never answered, and what it wrote there is not known. ' +
        'No other new record was written. 25 records failed.',
    );
    expect(seedOutcomeSentence(t, { ...lost, stopped: false })).toBe(
      'A call to dev1 was never answered: what it wrote there is not known. ' +
        'No other new record was written. 25 records failed.',
    );
    expect(seedOutcomeSentence(t, { ...lost, created: 5, planned: 30, stopped: true })).toBe(
      'Stopped after creating 5 of 30 records in dev1. 25 records failed.',
    );
  });

  it('names the org in words when the page does not know its name', () => {
    expect(
      seedOutcomeSentence(t, { stopped: false, created: 2, failed: 0, planned: 2, org: '' }),
    ).toBe('Created 2 records in the org.');
  });
});

describe('seedPlannedOf', () => {
  const COUNTS = [
    { objectApiName: 'Account', recordCount: 50 },
    { objectApiName: 'Contact', recordCount: 100 },
    { objectApiName: 'Knowledge__kav', recordCount: 20 },
  ];

  it('counts every object the seed was sent with, one it skipped among them', () => {
    expect(
      seedPlannedOf(COUNTS, {
        objectResults: [
          object({ recordsCreated: 50 }),
          object({ objectApiName: 'Contact', recordsCreated: 0, errors: ['Skipped.'] }),
          object({ objectApiName: 'Knowledge__kav', recordsCreated: 20 }),
        ],
        totalRecordsCreated: 70,
        totalRecordsFailed: 0,
      }),
    ).toBe(170);
  });

  it('counts the two entries of an object given twice once, as its one result does', () => {
    const twice = [
      { objectApiName: 'Account', recordCount: 20 },
      { objectApiName: 'Account', recordCount: 10 },
    ];
    expect(
      seedPlannedOf(twice, {
        objectResults: [object({ recordsCreated: 30 })],
        totalRecordsCreated: 30,
        totalRecordsFailed: 0,
      }),
    ).toBe(30);
  });

  it('leaves out an optional object the org did not take, which leaves the seed a success', () => {
    expect(
      seedPlannedOf(COUNTS, {
        objectResults: [
          object({ recordsCreated: 50 }),
          object({ objectApiName: 'Contact', recordsCreated: 100 }),
          object({
            objectApiName: 'Knowledge__kav',
            recordsCreated: 0,
            errors: ['Skipped: the org has no Knowledge.'],
            optional: true,
          }),
        ],
        totalRecordsCreated: 150,
        totalRecordsFailed: 0,
      }),
    ).toBe(150);
  });

  it('counts of an object the seed wrote what it sent of it, fewer than its count when its relation placed fewer', () => {
    // The count of a relation's children is the most it takes: ten accounts of
    // one to three contacts each leave a seed of "100 contacts" a success.
    expect(
      seedPlannedOf(COUNTS, {
        objectResults: [
          object({ recordsCreated: 50 }),
          object({ objectApiName: 'Contact', recordsCreated: 60, recordsFailed: 3 }),
          object({ objectApiName: 'Knowledge__kav', recordsCreated: 20 }),
        ],
        totalRecordsCreated: 130,
        totalRecordsFailed: 3,
      }),
    ).toBe(133);
  });

  it('leaves out the contact roles linked to the ones the platform wrote, which are none it creates', () => {
    const roles = [
      { objectApiName: 'Opportunity', recordCount: 10 },
      { objectApiName: 'OpportunityContactRole', recordCount: 10 },
    ];
    const seeded = (created: number, linked: number) =>
      seedPlannedOf(roles, {
        objectResults: [
          object({ objectApiName: 'Opportunity', recordsCreated: 10 }),
          object({
            objectApiName: 'OpportunityContactRole',
            recordsCreated: created,
            writtenByThePlatform: { records: linked, given: linked },
          }),
        ],
        totalRecordsCreated: 10 + created,
        totalRecordsFailed: 0,
      });
    expect(seeded(6, 4)).toBe(16);
    // Every one linked, with a word of what the org refused of their fields: none skipped.
    expect(seeded(0, 10)).toBe(10);
  });

  it('counts whole each object of a seed a cancel stopped, the one it cut short and those it never reached', () => {
    expect(
      seedPlannedOf(COUNTS, {
        cancelled: true,
        objectResults: [
          object({ recordsCreated: 50 }),
          object({ objectApiName: 'Contact', recordsCreated: 40 }),
        ],
        totalRecordsCreated: 90,
        totalRecordsFailed: 0,
      }),
    ).toBe(170);
  });

  it('is never fewer than the records the seed created and failed', () => {
    expect(
      seedPlannedOf([], {
        objectResults: [object()],
        totalRecordsCreated: 25,
        totalRecordsFailed: 3,
      }),
    ).toBe(28);
  });
});

describe('SeedRefusals', () => {
  it('groups by reason the refusals of each object that has some, named with its count', () => {
    render(
      <SeedRefusals
        results={[
          object(),
          object({
            objectApiName: 'Contact',
            recordsCreated: 20,
            recordsFailed: 5,
            errors: Array.from(
              { length: 5 },
              () => 'REQUIRED_FIELD_MISSING: Required fields are missing: [LastName]',
            ),
          }),
        ]}
      />,
    );

    const refusals = screen.getByTestId('seed-result-refusals');
    expect(refusals.textContent).toContain('Contact');
    expect(refusals.textContent).toContain('20/25');
    expect(refusals.textContent).not.toContain('Account');
    expect(within(refusals).getByTestId('seed-result-error-group-Contact-0').textContent).toContain(
      '5 × REQUIRED_FIELD_MISSING (LastName)',
    );
  });

  it('draws nothing for a seed the org refused nothing of', () => {
    render(<SeedRefusals results={[object()]} />);
    expect(screen.queryByTestId('seed-result-refusals')).toBeNull();
  });
});

describe('SeedObjectsTable', () => {
  it('gives each object one row with its count, in place of a card each', () => {
    render(
      <SeedObjectsTable
        results={[object(), object({ objectApiName: 'Contact', recordsCreated: 50 })]}
        testIds={TEST_IDS}
      />,
    );

    const rows = screen.getAllByTestId('objects-row');
    expect(rows.map((row) => row.textContent)).toEqual(['Account25/25', 'Contact50/50']);
    expect(screen.getAllByRole('row')).toHaveLength(3);
  });

  it('counts what a stop let each object write out of all it was to, those it never reached among them', () => {
    render(
      <SeedObjectsTable
        results={[object(), object({ objectApiName: 'Contact', recordsCreated: 6 })]}
        notSent={[
          { objectApiName: 'Contact', recordCount: 44 },
          { objectApiName: 'Case', recordCount: 5 },
        ]}
        testIds={TEST_IDS}
      />,
    );

    const rows = screen.getAllByTestId('objects-row');
    expect(rows.map((row) => row.textContent)).toEqual(['Account25/25', 'Contact6/50', 'Case0/5']);
  });

  it('opens under an object the notes of how it was written, and only under one that has some', () => {
    render(
      <SeedObjectsTable
        results={[
          object(),
          object({
            objectApiName: 'Case',
            notes: ['Written one record at a time once a flow refused a batch.'],
          }),
        ]}
        testIds={TEST_IDS}
      />,
    );

    expect(screen.getByTestId('notes-Case').textContent).toBe(
      'Written one record at a time once a flow refused a batch.',
    );
    expect(screen.queryByTestId('notes-Account')).toBeNull();
    // Two objects, one line of notes, and the heading.
    expect(screen.getAllByRole('row')).toHaveLength(4);
  });

  it('says under an object the fields that got a generated sentence instead of an AI value', () => {
    render(
      <SeedObjectsTable
        results={[object({ aiFallback: { fields: ['Description'], reason: 'no-answer' } })]}
        testIds={TEST_IDS}
      />,
    );

    expect(screen.getByTestId('seed-result-ai-fallback').textContent).toContain('Description');
  });
});
