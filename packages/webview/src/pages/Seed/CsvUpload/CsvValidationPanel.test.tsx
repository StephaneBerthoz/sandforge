import { describe, it, expect, vi } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import i18n from '../../../i18n/index';
import fr from '../../../i18n/locales/fr.json';
import { CsvValidationPanel } from './CsvValidationPanel';
import type { CsvCellForm, CsvValidationError, CsvValidationResult } from '@sandforge/shared';

describe('CsvValidationPanel', () => {
  const onBack = vi.fn();
  const onProceed = vi.fn();

  const validResult: CsvValidationResult = {
    valid: true,
    errors: [],
    errorCount: 0,
    errorRowCount: 0,
    warningCount: 0,
  };

  const errorResult: CsvValidationResult = {
    valid: false,
    errors: [
      {
        row: 1,
        column: 'Email',
        field: 'Email__c',
        errorType: 'type_mismatch',
        message: 'Invalid email format',
        value: 'notanemail',
      },
      {
        row: 2,
        column: 'Email',
        field: 'Email__c',
        errorType: 'type_mismatch',
        message: 'Invalid email format',
        value: 'bad',
      },
      {
        row: 3,
        column: 'Name',
        field: 'Name',
        errorType: 'missing_required',
        message: 'Required field is empty',
        value: '',
      },
    ],
    errorCount: 3,
    errorRowCount: 3,
    warningCount: 0,
  };

  it('should show success state when validation passes', () => {
    render(
      <CsvValidationPanel
        validationResult={validResult}
        totalRows={3}
        onBack={onBack}
        onProceed={onProceed}
      />,
    );
    expect(screen.getByTestId('validation-success').textContent).toBe('All 3 rows are valid');
    expect(screen.getByTestId('proceed-button')).toBeDefined();
  });

  it('should group errors by type in accordion sections', () => {
    render(
      <CsvValidationPanel
        validationResult={errorResult}
        totalRows={3}
        onBack={onBack}
        onProceed={onProceed}
      />,
    );
    expect(screen.getByTestId('csv-validation-panel')).toBeDefined();
    expect(screen.getByTestId('validation-error-count')).toBeDefined();
    // Should show Type Mismatch group with count 2
    expect(screen.getByText('Type Mismatch (2)')).toBeDefined();
    // Should show Missing Required group with count 1
    expect(screen.getByText('Missing Required (1)')).toBeDefined();
  });

  it('says in the page’s words how to write a number, a date and a checkbox the check refused', () => {
    const misread = (row: number, expected: CsvCellForm, value: string) => ({
      row,
      column: 'Col',
      field: 'Col__c',
      errorType: 'type_mismatch' as const,
      message: 'The words of the extension',
      expected,
      value,
    });
    render(
      <CsvValidationPanel
        validationResult={{
          valid: false,
          errors: [misread(1, 'number', '12,5'), misread(2, 'date', '31/12/2026')],
          errorCount: 2,
          errorRowCount: 2,
          warningCount: 0,
        }}
        totalRows={3}
        onBack={onBack}
        onProceed={onProceed}
      />,
    );
    expect(screen.getByText('Write the number with a dot and no spaces: 1234.56')).toBeDefined();
    expect(screen.getByText('Write the date as year-month-day: 2026-12-31')).toBeDefined();
    expect(screen.queryByText('The words of the extension')).toBeNull();
  });

  it.each([
    [
      'en',
      [
        'Family__c needs a value, and this cell gives none',
        'Code__c takes 1,300 characters at most, and this value has 1,302',
        'Not in the list of Industry, which takes no other value',
        'Badge__c takes each value once, and row 12 already gives it this one',
      ],
    ],
    [
      'fr',
      [
        "Family__c demande une valeur, et cette cellule n'en donne aucune",
        'Code__c accepte 1 300 caractères au plus, et cette valeur en compte 1 302',
        "Absente de la liste du champ Industry, qui n'accepte aucune autre valeur",
        "Badge__c n'accepte chaque valeur qu'une fois, et la ligne 12 lui donne déjà celle-ci",
      ],
    ],
  ])('says in the page’s language, %s, what is wrong with each cell', async (language, said) => {
    // Under a translated title, each line was in English whatever the language.
    const errors: CsvValidationError[] = [
      { errorType: 'missing_required', field: 'Family__c', value: '' },
      {
        errorType: 'length_exceeded',
        field: 'Code__c',
        value: 'long',
        maxLength: 1300,
        length: 1302,
      },
      { errorType: 'invalid_picklist', field: 'Industry', value: 'Nope' },
      { errorType: 'duplicate_external_id', field: 'Badge__c', value: '7', firstRow: 12 },
    ].map((error, i) => ({
      ...error,
      row: 20 + i,
      column: `Column ${i}`,
      message: 'The words of the extension',
    })) as CsvValidationError[];
    if (language === 'fr') i18n.addResourceBundle('fr', 'translation', fr);
    await act(async () => {
      await i18n.changeLanguage(language);
    });
    try {
      render(
        <CsvValidationPanel
          validationResult={{ ...errorResult, errors, errorCount: 4, errorRowCount: 4 }}
          totalRows={30}
          onBack={onBack}
          onProceed={onProceed}
        />,
      );
      for (const words of said) expect(screen.getByText(words)).toBeDefined();
      expect(screen.queryByText('The words of the extension')).toBeNull();
    } finally {
      await act(async () => {
        await i18n.changeLanguage('en');
      });
    }
  });

  /** One error on each of `rows` rows, the first 100 of them listed. */
  const errorsOn = (rows: number): CsvValidationResult => ({
    valid: false,
    errors: Array.from({ length: Math.min(rows, 100) }, (_, i) => ({
      row: i + 1,
      column: 'Name',
      field: 'Name',
      errorType: 'missing_required' as const,
      message: 'Required',
      value: '',
    })),
    errorCount: rows,
    errorRowCount: rows,
    warningCount: 0,
  });

  it.each([
    [499, 5_000, true],
    [500, 5_000, false],
    [1, 11, true],
    [1, 5, false],
  ])(
    'offers Proceed Anyway below 10% of the rows of the file: %i of %i rows, %s',
    (rows, totalRows, offered) => {
      // The rate was taken on the last row in error: one error on row 3 of
      // 5 000 read as a third of the file.
      render(
        <CsvValidationPanel
          validationResult={errorsOn(rows)}
          totalRows={totalRows}
          onBack={onBack}
          onProceed={onProceed}
        />,
      );
      expect(screen.queryByTestId('proceed-anyway-button') !== null).toBe(offered);
    },
  );

  it('says every error found, and that the first ones alone are listed', () => {
    render(
      <CsvValidationPanel
        validationResult={errorsOn(250)}
        totalRows={5_000}
        onBack={onBack}
        onProceed={onProceed}
      />,
    );
    expect(screen.getByTestId('validation-error-count').textContent).toBe('250 errors found');
    expect(screen.getByTestId('validation-listed').textContent).toBe(
      'The first 100 are listed below.',
    );
  });

  it('names the required fields no column goes to, and says when going on makes sense', () => {
    // The check read "All 3 rows are valid", then the org refused all three.
    render(
      <CsvValidationPanel
        validationResult={{
          ...validResult,
          valid: false,
          requiredUnmapped: [
            { field: 'LastName', label: 'Last Name' },
            { field: 'CloseDate', label: 'Close Date' },
          ],
        }}
        totalRows={3}
        onBack={onBack}
        onProceed={onProceed}
      />,
    );

    expect(screen.getByTestId('validation-required-unmapped').textContent).toBe(
      'Every new record needs these fields, and no column of the file goes to them: Last Name (LastName), Close Date (CloseDate). Map a column to each, or add the missing columns to the file.',
    );
    expect(screen.queryByTestId('validation-error-count')).toBeNull();
    expect(screen.getByTestId('proceed-anyway-button')).toBeDefined();
    expect(screen.getByTestId('validation-actions').textContent).toContain(
      'Go on only if a trigger or a Flow of the org fills these fields: otherwise it refuses every row.',
    );
  });

  it('says of an account that gives no name what each kind of account is named by', () => {
    render(
      <CsvValidationPanel
        validationResult={{
          ...errorResult,
          errors: [
            {
              row: 3,
              column: 'Company',
              field: 'Name',
              errorType: 'missing_required',
              message: 'The words of the extension',
              names: { business: 'Name', person: 'LastName' },
              value: '',
            },
          ],
        }}
        totalRows={3}
        onBack={onBack}
        onProceed={onProceed}
      />,
    );
    expect(
      screen.getByText(
        'This row gives no name: a business account needs Name, a person account LastName',
      ),
    ).toBeDefined();
  });

  it('should call onBack when "Fix and Re-validate" is clicked', () => {
    render(
      <CsvValidationPanel
        validationResult={errorResult}
        totalRows={3}
        onBack={onBack}
        onProceed={onProceed}
      />,
    );
    fireEvent.click(screen.getByTestId('back-button'));
    expect(onBack).toHaveBeenCalled();
  });

  it('should call onProceed when proceed button is clicked in success state', () => {
    render(
      <CsvValidationPanel
        validationResult={validResult}
        totalRows={3}
        onBack={onBack}
        onProceed={onProceed}
      />,
    );
    fireEvent.click(screen.getByTestId('proceed-button'));
    expect(onProceed).toHaveBeenCalled();
  });
});
