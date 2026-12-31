import { beforeAll, describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { helpSearchUrlOf } from '@sandforge/shared';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { RecordErrorGroups } from './RecordErrorGroups';
import { loadHintWords } from '../../hooks/useHintWords';
import { loadRunNotes } from '../../utils/useRunNotes';

// The words of a hint and those of a run's lines, fetched by the first shown, are in.
beforeAll(async () => {
  await loadHintWords();
  await loadRunNotes();
});

describe('RecordErrorGroups', () => {
  it('says why records were skipped as a line of its own, with how many, beside what the org refused', () => {
    render(
      <RecordErrorGroups
        testIdPrefix="seed-result"
        module="seed"
        objectApiName="Knowledge__kav"
        errors={['Skipped: the reason.', 'REQUIRED_FIELD_MISSING: Title']}
        skips={[{ reason: 'Skipped: the reason.', records: 6 }]}
        recordsFailed={1}
      />,
    );

    expect(screen.getByTestId('seed-result-skipped-Knowledge__kav-0').textContent).toBe(
      '6 × Skipped: the reason.',
    );
    // One line stood for six records: "1 ×" counted the line.
    expect(screen.queryByText(/^1 × Skipped/)).toBeNull();
    expect(screen.getAllByRole('group')).toHaveLength(1);
    expect(screen.getByRole('group').textContent).toContain('REQUIRED_FIELD_MISSING');
  });

  it('shows one line per reason, its count and the fields it named, in place of one per record', () => {
    render(
      <RecordErrorGroups
        testIdPrefix="seed-result"
        module="seed"
        objectApiName="PricebookEntry"
        errors={Array.from(
          { length: 50 },
          () => 'STANDARD_PRICE_NOT_DEFINED: No standard price defined for this product',
        )}
        recordsFailed={50}
      />,
    );

    const errors = screen.getByTestId('seed-result-errors-PricebookEntry');
    expect(within(errors).getAllByRole('group')).toHaveLength(1);
    expect(errors.querySelector('summary')?.textContent).toBe('50 × STANDARD_PRICE_NOT_DEFINED');
    expect(within(errors).getAllByText(/No standard price defined/)).toHaveLength(1);
  });

  it('says what to do about a code a seed meets, in words of a seed', () => {
    render(
      <RecordErrorGroups
        testIdPrefix="seed-result"
        module="seed"
        objectApiName="Contact"
        errors={['REQUIRED_FIELD_MISSING: Required fields are missing: [LastName]']}
        recordsFailed={1}
      />,
    );

    const group = screen.getByTestId('seed-result-error-group-Contact-0');
    expect(group.querySelector('summary')?.textContent).toBe(
      '1 × REQUIRED_FIELD_MISSING (LastName)',
    );
    const hint = within(group).getByTestId('error-hint').textContent ?? '';
    expect(hint).toContain('Configure step');
    // Forge's hint for the code speaks of a clone's depth, which a seed has not.
    expect(hint).not.toMatch(/clone|depth|parents/i);
  });

  it('says what a code every module meets means, in the shared wording, under its example', () => {
    render(
      <RecordErrorGroups
        testIdPrefix="sync-result"
        objectApiName="Account"
        errors={['ENTITY_IS_LOCKED: the entity is locked for editing']}
        recordsFailed={1}
      />,
    );

    const group = screen.getByTestId('sync-result-error-group-Account-0');
    expect(within(group).getByTestId('error-hint').textContent).toContain(
      i18n.t('errors.entityLocked.action'),
    );
    expect(screen.getByText('ENTITY_IS_LOCKED: the entity is locked for editing')).toBeDefined();
  });

  it('links a code the catalogue does not know to a search of Salesforce Help, and keeps the example as the org wrote it', () => {
    render(
      <RecordErrorGroups
        testIdPrefix="sync-result"
        objectApiName="Account"
        errors={['SOMETHING_NEW: the org said this']}
      />,
    );

    expect(screen.getByRole('link').getAttribute('href')).toBe(helpSearchUrlOf('SOMETHING_NEW'));
    expect(screen.getByText('SOMETHING_NEW: the org said this')).toBeDefined();
  });

  it('reads a Bulk API refusal by its code', () => {
    render(
      <RecordErrorGroups
        testIdPrefix="sync-result"
        objectApiName="Contact"
        errors={[
          'REQUIRED_FIELD_MISSING:Required fields are missing: [LastName]:LastName --',
          'REQUIRED_FIELD_MISSING:Required fields are missing: [LastName]:LastName --',
        ]}
      />,
    );

    const group = screen.getByTestId('sync-result-error-group-Contact-0');
    expect(group.querySelector('summary')?.textContent).toBe(
      '2 × REQUIRED_FIELD_MISSING (LastName)',
    );
    expect(within(group).getByTestId('error-hint').textContent).toContain(
      i18n.t('errors.requiredFieldMissing.action'),
    );
  });

  it("says what a lock a trigger's update met calls for under its group, and what a trigger failing calls for under the other", () => {
    const lock =
      'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: ParentRollup: execution of AfterInsert caused by: ' +
      'System.DmlException: Update failed. First exception on row 0 with id 001000000000009AAA; ' +
      'first error: UNABLE_TO_LOCK_ROW, unable to obtain exclusive access to this record: []';
    const failing =
      'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: CaseTrigger: execution of BeforeInsert caused by: ' +
      'System.NullPointerException: Attempt to de-reference a null object';
    render(
      <RecordErrorGroups
        testIdPrefix="sync-result"
        objectApiName="Contact"
        errors={[lock, lock, failing]}
        recordsFailed={3}
      />,
    );

    const locked = screen.getByTestId('sync-result-error-group-Contact-0');
    expect(locked.querySelector('summary')?.textContent).toBe(
      '2 × CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY',
    );
    const lockHint = within(locked).getByTestId('error-hint').textContent ?? '';
    expect(lockHint).toContain(i18n.t('errors.rowLocked.metByTrigger.explanation'));
    expect(lockHint).toContain(i18n.t('errors.rowLocked.action'));
    expect(lockHint).not.toContain(i18n.t('errors.automationRefused.action'));

    const failed = screen.getByTestId('sync-result-error-group-Contact-1');
    expect(failed.querySelector('summary')?.textContent).toBe(
      '1 × CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY',
    );
    expect(within(failed).getByTestId('error-hint').textContent).toContain(
      i18n.t('errors.automationRefused.action'),
    );
  });

  it('writes its reasons at the size of the page’s text, not ten pixels', () => {
    render(
      <RecordErrorGroups testIdPrefix="sync-result" objectApiName="Account" errors={['A_B: a']} />,
    );
    const section = screen.getByTestId('sync-result-errors-Account');
    expect(section.className).toContain('text-xs');
    expect(section.outerHTML).not.toContain('text-[10px]');
  });

  it('says nothing of how many it was given when the run counted none', () => {
    render(
      <RecordErrorGroups testIdPrefix="sync-result" objectApiName="Account" errors={['A_B: a']} />,
    );
    expect(screen.queryByTestId('sync-result-errors-listed-Account')).toBeNull();
  });

  it('names a reason with no code by its words, once', () => {
    render(
      <RecordErrorGroups
        testIdPrefix="seed-result"
        module="seed"
        objectApiName="Account"
        errors={['The approval of the day is closed', 'The approval of the day is closed']}
        recordsFailed={2}
      />,
    );

    const group = screen.getByTestId('seed-result-error-group-Account-0');
    expect(group.textContent).toBe('2 × The approval of the day is closed');
  });

  it('opens the three largest groups and folds the others', () => {
    render(
      <RecordErrorGroups
        testIdPrefix="seed-result"
        module="seed"
        objectApiName="Account"
        errors={[
          'A_A: a',
          'A_A: a',
          'A_A: a',
          'A_A: a',
          'B_B: b',
          'B_B: b',
          'B_B: b',
          'C_C: c',
          'C_C: c',
          'D_D: d',
        ]}
        recordsFailed={10}
      />,
    );

    const open = [0, 1, 2, 3].map(
      (i) =>
        (screen.getByTestId(`seed-result-error-group-Account-${i}`) as HTMLDetailsElement).open,
    );
    expect(open).toEqual([true, true, true, false]);
  });

  it('says the groups are of the first refusals only when the run posted fewer than it counted', () => {
    const { rerender } = render(
      <RecordErrorGroups
        testIdPrefix="seed-result"
        module="seed"
        objectApiName="Account"
        errors={['A: a', 'A: a']}
        recordsFailed={2}
      />,
    );
    expect(screen.queryByTestId('seed-result-errors-listed-Account')).toBeNull();

    rerender(
      <RecordErrorGroups
        testIdPrefix="seed-result"
        module="seed"
        objectApiName="Account"
        errors={['A: a', 'A: a']}
        recordsFailed={4000}
      />,
    );
    expect(screen.getByTestId('seed-result-errors-listed-Account').textContent).toBe(
      'Grouped from the first 2 of the 4,000 records refused.',
    );
  });

  it('says one record listed of several refused in the singular of the language', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      render(
        <RecordErrorGroups
          testIdPrefix="seed-result"
          module="seed"
          objectApiName="Account"
          errors={['A: a']}
          recordsFailed={10}
        />,
      );
      expect(screen.getByTestId('seed-result-errors-listed-Account').textContent).toBe(
        'Regroupés à partir du premier des 10 enregistrements refusés.',
      );
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('says in the interface language that a row went again for a lock, after what the target said', async () => {
    const refusal = 'UNABLE_TO_LOCK_ROW: unable to obtain exclusive access to this record';
    i18n.addResourceBundle('fr', 'translation', fr);
    await i18n.changeLanguage('fr');
    try {
      render(
        <RecordErrorGroups
          testIdPrefix="sync-result"
          objectApiName="Contact"
          errors={[
            `${refusal} — sent again 3 times, waiting longer each time: the target still could ` +
              'not lock a record the write needed',
          ]}
          recordsFailed={1}
        />,
      );

      const said = screen.getByTestId('sync-result-errors-Contact').textContent;
      expect(said).toContain(
        `${refusal} — ${fr.common.rowNote.stillLocked_other.replace('{{count}}', '3')}`,
      );
      expect(said).not.toContain('sent again');
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('says in the interface language why a row is linked to no record, and what has it written', async () => {
    const refusal = 'DUPLICATE_VALUE: duplicate value found on record 001000000000001AAA.';
    i18n.addResourceBundle('fr', 'translation', fr);
    await i18n.changeLanguage('fr');
    try {
      render(
        <RecordErrorGroups
          testIdPrefix="clone-result"
          objectApiName="Contact"
          errors={[
            `${refusal} Not linked to the record the target names: Phone holds a phone number of ` +
              'the range kept for fiction, which two people may share, and that record does not ' +
              "carry this one's name. To have it written as a new record, give it another number " +
              'in the source.',
          ]}
          recordsFailed={1}
        />,
      );

      const said = await screen.findByText(/Pas lié à l'enregistrement que la cible nomme/);
      expect(said.textContent).toContain('donnez-lui un autre numéro dans la source');
      expect(said.textContent).toContain('duplicate value found on record');
      expect(screen.getByTestId('clone-result-errors-Contact').textContent).not.toContain(
        'Not linked',
      );
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('draws nothing for an object nothing refused', () => {
    const { container } = render(
      <RecordErrorGroups
        testIdPrefix="seed-result"
        module="seed"
        objectApiName="Account"
        errors={[]}
        recordsFailed={0}
      />,
    );
    expect(container.innerHTML).toBe('');
  });

  it('shows the groups a run counted itself, and says so when they leave refusals out', () => {
    const group = {
      code: 'UNABLE_TO_LOCK_ROW',
      fields: [],
      count: 1200,
      example: 'UNABLE_TO_LOCK_ROW: unable to obtain exclusive access',
    };
    const counted = (recordsFailed: number) => (
      <RecordErrorGroups
        objectApiName="Contact"
        errors={[]}
        groups={[group]}
        recordsFailed={recordsFailed}
        testIdPrefix="run"
      />
    );
    const { rerender } = render(counted(1200));
    expect(screen.getByTestId('run-error-group-Contact-0').textContent).toContain('1,200 × ');
    expect(screen.queryByTestId('run-errors-listed-Contact')).toBeNull();

    rerender(counted(1203));
    expect(screen.getByTestId('run-errors-listed-Contact').textContent).toContain('1,203');
  });
});
