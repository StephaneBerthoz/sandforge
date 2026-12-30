import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import i18n from '../i18n';
import fr from '../i18n/locales/fr.json';
import { refusalText } from './refusalWords';

beforeAll(() => {
  i18n.addResourceBundle('fr', 'translation', fr, true, true);
});

afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe('refusalText', () => {
  it('says a refusal in the language of the page, its figures with it', async () => {
    await i18n.changeLanguage('fr');
    expect(
      refusalText(
        i18n.t,
        'The target holds more than 2,000 records of Account under the same few values of Site: match the object on a field each record holds a value of its own in.',
      ),
    ).toBe(
      "La cible contient plus de 2\u202f000 enregistrements Account avec les mêmes quelques valeurs de Site : faites correspondre l'objet par un champ où chaque enregistrement a sa propre valeur.",
    );
  });

  it('words the reason in a refusal when it is one of SandForge’s, and leaves the org’s', async () => {
    await i18n.changeLanguage('fr');
    const said = refusalText(
      i18n.t,
      'The schedule was not saved: SandForge cannot read the cron expression "* *" (a schedule takes five fields (minute, hour, day of the month, month, day of the week); this one has 2).',
    );
    expect(said).toContain('« * * »');
    expect(said).toContain('cinq champs');
    expect(said).not.toContain('takes');
    expect(
      refusalText(i18n.t, 'Contact could not be described in the source org: INVALID_TYPE'),
    ).toMatch(/INVALID_TYPE$/);
  });

  it('says each thing wrong in a rules file on its own line', async () => {
    await i18n.changeLanguage('fr');
    expect(
      refusalText(
        i18n.t,
        'Invalid rules file:\n- "Contact": key must match "ObjectApiName.FieldApiName"\n- "Contact.Email": rule must be an object with a "generator" property',
      ),
    ).toBe(
      'Le fichier de règles ne se lit pas. Corrigez-le, puis relancez :\n' +
        '- « Contact » ne nomme pas un champ : écrivez Objet.Champ\n' +
        "- Contact.Email n'a pas de générateur",
    );
  });

  it('gives back what an org answered', () => {
    expect(refusalText(i18n.t, 'INVALID_SESSION_ID: Session expired')).toBe(
      'INVALID_SESSION_ID: Session expired',
    );
  });
});
