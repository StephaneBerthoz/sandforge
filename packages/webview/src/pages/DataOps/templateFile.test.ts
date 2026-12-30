import type { TemplateFileProblem } from '@sandforge/shared';
import i18n from 'i18next';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import de from '../../i18n/locales/de.json';
import en from '../../i18n/locales/en.json';
import es from '../../i18n/locales/es.json';
import fr from '../../i18n/locales/fr.json';
import ja from '../../i18n/locales/ja.json';
import ptBR from '../../i18n/locales/pt-BR.json';
import type { Translate } from '../../utils/refusalSentences';
import { dataOpsErrorWords } from './dataOpsRefusal';
import { templateFileWords } from './templateFile';

const LOCALES = { en, fr, de, es, ja, 'pt-BR': ptBR };
const t: Translate = (key, options) => i18n.t(key, options);

beforeAll(async () => {
  await i18n.init({
    lng: 'fr',
    fallbackLng: false,
    interpolation: { escapeValue: false },
    resources: Object.fromEntries(
      Object.entries(LOCALES).map(([lng, translation]) => [lng, { translation }]),
    ),
  });
});

afterEach(async () => {
  await i18n.changeLanguage('fr');
});

const PROBLEMS: ReadonlyArray<Omit<TemplateFileProblem, 'message'>> = [
  { code: 'tooLong', params: { size: 300_000, max: 200_000 } },
  { code: 'notJson', params: { why: 'Unexpected end of JSON input' } },
  { code: 'shape' },
  { code: 'keys', params: { keys: 'description' } },
  { code: 'salt', params: { keys: 'hashSalt' } },
  { code: 'nameMissing' },
  { code: 'nameLong', params: { max: 80 } },
  { code: 'noRule' },
  { code: 'tooManyRules', params: { max: 200 } },
  { rule: 1, field: 'Email', code: 'fieldInvalid' },
  { rule: 2, field: 'Contact.Email', code: 'twice', params: { rule: 1 } },
  { rule: 3, code: 'method', params: { methods: 'fake, mask' } },
  { rule: 3, code: 'ruleKeys', params: { keys: 'maskKeepLast' } },
  { rule: 4, code: 'settingKeys', params: { keys: 'length' } },
  { rule: 5, code: 'settingNotTaken' },
  { rule: 6, code: 'constantValueMissing', params: { max: 255 } },
  { rule: 7, code: 'maskKeepLastInvalid', params: { max: 255 } },
  { rule: 8, code: 'truncateLengthMissing', params: { max: 255 } },
  { rule: 9, code: 'value', params: { at: 'fieldPattern', why: 'expected string' } },
];
const said = (problems: ReadonlyArray<Omit<TemplateFileProblem, 'message'>>): string | undefined =>
  templateFileWords(
    {
      fileName: 'rules.json',
      problems: problems.map((one) => ({ ...one, message: 'host words' })),
    },
    t,
  );

describe('why a file is not a masking template', () => {
  it('names the file, and each rule it holds wrong, in French', () => {
    expect(
      said([
        { rule: 2, field: 'Contact.Phone', code: 'truncateLengthMissing', params: { max: 255 } },
        { rule: 4, field: 'contact.email', code: 'twice', params: { rule: 1 } },
      ])?.replace(/\s/gu, ' '),
    ).toBe(
      'rules.json n’est pas un modèle de masquage que SandForge peut importer. Règle 2 (Contact.Phone) : ' +
        `${fr.dataops.templateEditor.truncateLengthMissing.replace('{{max}}', '255')} ` +
        'Règle 4 (contact.email) : la règle 1 masque déjà ce champ, et un champ n’accepte qu’une règle.',
    );
  });

  it('says once what two readings of a rule found', () => {
    const kept = { rule: 1, code: 'maskKeepLastInvalid', params: { max: 255 } } as const;
    expect(said([kept, kept])).toBe(said([kept]));
  });

  it('has words for every problem in the six languages', async () => {
    for (const lng of Object.keys(LOCALES)) {
      await i18n.changeLanguage(lng);
      for (const problem of PROBLEMS) {
        expect(said([problem]), `${lng} ${problem.code}`).not.toMatch(
          /dataops\.template|host words|\{\{/,
        );
      }
    }
  });

  it('is what the page shows of the refusal, and leaves one that lists no problem to the host', () => {
    const payload = {
      code: 'TEMPLATE_FILE_INVALID',
      message: 'host words',
      fileName: 'rules.json',
      problems: [{ code: 'noRule', message: 'host words' }],
    };
    expect(dataOpsErrorWords(payload.code, payload)).toContain(
      'Le fichier ne contient aucune règle',
    );
    expect(templateFileWords({ fileName: 'rules.json' }, t)).toBeUndefined();
    expect(
      templateFileWords({ fileName: 'a.json', problems: [{ code: 'other', message: 'As is' }] }, t),
    ).toContain('As is.');
  });
});
