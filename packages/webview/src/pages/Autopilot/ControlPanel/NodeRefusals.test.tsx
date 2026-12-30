import { beforeAll, afterEach, describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import i18n from '../../../i18n';
import en from '../../../i18n/locales/en.json';
import fr from '../../../i18n/locales/fr.json';
import { NodeRefusals } from './NodeRefusals';
import { loadHintWords } from '../../../hooks/useHintWords';

// The words of a hint, fetched by the first one shown, are in.
beforeAll(async () => {
  await loadHintWords();
});

describe('NodeRefusals', () => {
  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('says why records were held back in the interface language, under the code and the field', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    render(
      <NodeRefusals
        title="Refus"
        testId="node-refusals"
        refusals={[
          {
            statusCode: 'RECORD_TYPE_UNAVAILABLE',
            fields: ['RecordTypeId'],
            count: 3,
            message:
              '3 Account records use record type Partner, which the running user cannot use in ' +
              'the target org. Give the running user access to record type Partner on Account, ' +
              'or map it to one they have.',
          },
        ]}
      />,
    );

    const line = await screen.findByText(/^3 enregistrements Account utilisent/);
    expect(line.textContent).toBe(
      `${fr.runNotes.type.closed_other
        .replace('{{count}}', '3')
        .replace('{{object}}', 'Account')
        .replace('{{type}}', 'Partner')} ${fr.runNotes.type.orMapIt}`,
    );
    expect(screen.getByTestId('node-refusals').textContent).toContain('RECORD_TYPE_UNAVAILABLE');
  });

  it('leaves what the target said as it came, with what it means', () => {
    render(
      <NodeRefusals
        title="Refused"
        testId="node-refusals"
        refusals={[
          {
            statusCode: 'PARENT_REFUSED',
            fields: ['AccountId'],
            count: 1,
            message: 'Le compte a été refusé.',
          },
        ]}
      />,
    );
    const said = screen.getByTestId('node-refusals').textContent;
    expect(said).toContain('Le compte a été refusé.');
    expect(said).toContain(en.errors.parentRefused.explanation);
  });
});
