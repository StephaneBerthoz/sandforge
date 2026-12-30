import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { WrittenWithoutFields } from './WrittenWithoutFields';

const WRITTEN = {
  rows: 3,
  fields: [
    {
      field: 'Level__c',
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
    const level = screen.getByTestId('without-Level__c').textContent;
    expect(level).toContain(
      'Level__c, left out of 2 records: a restricted picklist refused its value.',
    );
    expect(level).toContain(WRITTEN.fields[0]?.reason);
    // Recorded before a picklist's refusal was written again: a rule's.
    expect(screen.getByTestId('without-Phone').textContent).toContain(
      'a validation rule refused it',
    );
  });

  it('says the value written of a required field whose value its list does not hold', () => {
    render(
      <WrittenWithoutFields
        written={{
          rows: 2,
          fields: [
            {
              field: 'Kind__c',
              refusedBy: 'restricted-picklist',
              reason: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value',
              rows: 2,
              replacedWith: 'Low',
            },
          ],
        }}
        testId="without"
      />,
    );

    expect(screen.getByTestId('without-Kind__c').textContent).toContain(
      'Kind__c, written with “Low”, the first value of its list, on 2 records: ' +
        'a restricted picklist refused its value.',
    );
  });

  it('says an address the org takes for none, and the words it refused it in', () => {
    render(
      <WrittenWithoutFields
        written={{
          rows: 1,
          fields: [
            {
              field: 'Email',
              refusedBy: 'invalid-email',
              reason: 'INVALID_EMAIL_ADDRESS: Email: invalid email address: <value>',
              rows: 1,
            },
          ],
        }}
        testId="without"
      />,
    );

    expect(screen.getByTestId('without-Email').textContent).toBe(
      'Email, left out of 1 record: the target org does not take its value as an email address. ' +
        "The target's words: INVALID_EMAIL_ADDRESS: Email: invalid email address: <value>",
    );
  });

  it('says it in the language of the panel', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await act(async () => {
      await i18n.changeLanguage('fr');
    });
    render(<WrittenWithoutFields written={WRITTEN} testId="without" />);

    expect(screen.getByTestId('without-Level__c').textContent).not.toContain('left out of');
  });
});
