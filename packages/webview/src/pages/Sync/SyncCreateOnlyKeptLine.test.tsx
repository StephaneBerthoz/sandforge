import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { SyncCreateOnlyKeptLine } from './SyncCreateOnlyKeptLine';

describe('SyncCreateOnlyKeptLine', () => {
  afterEach(async () => {
    await act(async () => {
      await i18n.changeLanguage('en');
    });
  });

  it('says how many records keep a value of the target, and in which fields', () => {
    render(<SyncCreateOnlyKeptLine kept={{ records: 948, fields: ['Master__c'] }} testId="line" />);

    expect(screen.getByTestId('line').textContent).toBe(
      "948 updated records keep the target org's own value of Master__c, which differs from the " +
        "source's: the target org takes it only when a record is created.",
    );
  });

  it('says a target that could not be read, in its words', () => {
    render(
      <SyncCreateOnlyKeptLine
        kept={{ records: 1, fields: ['Master__c', 'Origin__c'], unread: 'QUERY_TIMEOUT' }}
        testId="line"
      />,
    );

    const said = screen.getByTestId('line').textContent ?? '';
    expect(said).toContain('1 record is updated without Master__c, Origin__c, which the target');
    expect(said).toContain('could not be read.');
    expect(said).toContain('QUERY_TIMEOUT');
  });

  it('says it in the language of the panel', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await act(async () => {
      await i18n.changeLanguage('fr');
    });
    render(<SyncCreateOnlyKeptLine kept={{ records: 2, fields: ['Master__c'] }} testId="line" />);

    expect(screen.getByTestId('line').textContent).toMatch(
      /^2 enregistrements mis à jour gardent la valeur de l'org cible pour Master__c/,
    );
  });
});
