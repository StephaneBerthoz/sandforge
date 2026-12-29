import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { WrittenWithoutFields } from './WrittenWithoutFields';

const WRITTEN = {
  rows: 3,
  fields: [
    {
      field: 'ValidatedFromAddress',
      refusedBy: 'restricted-picklist' as const,
      reason: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value for restricted picklist field',
      rows: 2,
    },
    { field: 'Phone', reason: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: Write it our way', rows: 1 },
  ],
};

describe('WrittenWithoutFields', () => {
  afterEach(async () => {
    await act(async () => {
      await i18n.changeLanguage('en');
    });
  });

  it('says how many records went without, then each field, what refused it and in what words', () => {
    render(
      <div data-testid="lines">
        <WrittenWithoutFields written={WRITTEN} testId="without" />
      </div>,
    );

    expect(screen.getByTestId('lines').textContent).toContain(
      '3 records written again without the fields the target org refused them on:',
    );
    const address = screen.getByTestId('without-ValidatedFromAddress').textContent;
    expect(address).toContain(
      'ValidatedFromAddress, left out of 2 records: a restricted picklist refused its value.',
    );
    expect(address).toContain(WRITTEN.fields[0]?.reason);
    // Recorded before a picklist's refusal was written again: a rule's.
    expect(screen.getByTestId('without-Phone').textContent).toContain(
      'a validation rule refused it',
    );
  });

  it('says it in the language of the panel', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await act(async () => {
      await i18n.changeLanguage('fr');
    });
    render(<WrittenWithoutFields written={WRITTEN} testId="without" />);

    expect(screen.getByTestId('without-ValidatedFromAddress').textContent).not.toContain(
      'left out of',
    );
  });
});
