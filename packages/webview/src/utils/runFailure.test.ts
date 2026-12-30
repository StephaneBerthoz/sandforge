import { afterEach, describe, expect, it } from 'vitest';
import { runFailureKeys } from '@sandforge/shared';
import i18n from '../i18n';
import de from '../i18n/locales/de.json';
import en from '../i18n/locales/en.json';
import es from '../i18n/locales/es.json';
import fr from '../i18n/locales/fr.json';
import ja from '../i18n/locales/ja.json';
import ptBR from '../i18n/locales/pt-BR.json';
import { runFailureText } from './runFailure';
import { runFileStopWords } from './runFileStop';

afterEach(async () => {
  await i18n.changeLanguage('en');
});

const inFrench = async (): Promise<void> => {
  i18n.addResourceBundle('fr', 'translation', fr, true, true);
  await i18n.changeLanguage('fr');
};

describe('runFailureText', () => {
  it('says why a run failed in the language of the page', async () => {
    await inFrench();
    expect(runFailureText(i18n.t, 'No record could be synced.')).toBe(
      "Aucun enregistrement n'a pu être synchronisé.",
    );
  });

  it('counts the records the org refused, one as one', async () => {
    expect(runFailureText(i18n.t, 'The org refused the 1 record(s)')).toBe(
      'The org refused the only record.',
    );
    await inFrench();
    expect(runFailureText(i18n.t, 'The org refused the 1200 record(s)')).toBe(
      `L'org a refusé les ${(1200).toLocaleString('fr')} enregistrements.`,
    );
  });

  it('says what a field an object cannot be matched on is, in the sentence', async () => {
    await inFrench();
    expect(
      runFailureText(
        i18n.t,
        'Product2 is matched on Family__c, which is a formula. Match it on another field: its ' +
          "externalId in an SFDMU export, or its matchKey under the configuration's matched " +
          'objects.',
      ),
    ).toBe(
      'Product2 est apparié sur Family__c, qui est une formule. Appariez-le sur un autre champ : ' +
        'son externalId dans un export SFDMU, ou son matchKey parmi les objets appariés de la ' +
        'configuration.',
    );
  });

  it('leaves what an org answered to the page', () => {
    expect(runFailureText(i18n.t, 'INVALID_SESSION_ID: Session expired')).toBeUndefined();
  });

  it('is what every banner of a run says it by', async () => {
    await inFrench();
    expect(runFileStopWords(i18n.t, 'No record could be cloned.')).toBe(
      "Aucun enregistrement n'a pu être cloné.",
    );
  });

  it.each(Object.entries({ en, fr, de, es, ja, 'pt-BR': ptBR }))(
    'holds the words of each in %s',
    (_language, catalogue) => {
      const held = (key: string): unknown =>
        key
          .split('.')
          .reduce<unknown>(
            (at, name) => (at as Record<string, unknown> | undefined)?.[name],
            catalogue,
          );
      expect(
        runFailureKeys().filter((key) => held(key) === undefined && !held(`${key}_other`)),
      ).toEqual([]);
    },
  );
});
