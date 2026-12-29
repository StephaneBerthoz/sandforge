import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { emptyingRefusalWordings } from '@sandforge/shared';
import i18n from '../../../i18n';
import en from '../../../i18n/locales/en.json';
import fr from '../../../i18n/locales/fr.json';
import de from '../../../i18n/locales/de.json';
import es from '../../../i18n/locales/es.json';
import ja from '../../../i18n/locales/ja.json';
import ptBR from '../../../i18n/locales/pt-BR.json';
import { handlerErrorWords } from '../../../hooks/useMessageResponse';
import { sayErrorsOf } from '../../../utils/channelWords';
import { DATAOPS_ERRORS, dataOpsErrorWords } from '../dataOpsRefusal';
import { emptyErrorWords, emptyRefusedWords } from './emptyRefusal';

const LOCALES = { en, fr, de, es, ja, 'pt-BR': ptBR };
const t = (key: string, options?: Record<string, unknown>): string => i18n.t(key, options ?? {});

const textOf = (catalogue: unknown, key: string): string =>
  key
    .split('.')
    .reduce<unknown>(
      (at, part) => (at as Record<string, unknown> | undefined)?.[part],
      catalogue,
    ) as string;
const holesOf = (text: string): string[] =>
  [...text.matchAll(/\{\{(\w+)/g)].map(([, name]) => name);

beforeAll(() => {
  // In the order the page loads them: its own first, the emptying's with its tab.
  sayErrorsOf(DATAOPS_ERRORS, dataOpsErrorWords);
  sayErrorsOf(DATAOPS_ERRORS, emptyErrorWords);
  i18n.addResourceBundle('fr', 'translation', fr);
});
afterEach(async () => {
  await i18n.changeLanguage('en');
});

const shown = (payload: Record<string, unknown>): string =>
  handlerErrorWords('dataops:empty:run', DATAOPS_ERRORS, payload).words;

describe('what an emptying is refused for, in the interface language', () => {
  it.each(Object.entries(LOCALES))('has words in %s for each sentence', (_locale, catalogue) => {
    for (const { keys, said } of emptyingRefusalWordings()) {
      for (const key of keys) {
        const text = textOf(catalogue, key);
        expect(text, key).toBeTypeOf('string');
        for (const hole of holesOf(text)) expect(holesOf(said), `${key} ${hole}`).toContain(hole);
      }
    }
  });

  it('says every reason in French, the one of another act of the page among them', async () => {
    await i18n.changeLanguage('fr');
    expect(
      shown({
        code: 'API_BUDGET',
        message:
          'The emptying takes about 1,200 API requests, and Acme UAT has 300 left today. Empty ' +
          'fewer objects, or tomorrow. Nothing was deleted.',
        alsoRefused: [{ code: 'EMAILS_NOT_ACCEPTED', message: 'Acme UAT delivers emails.' }],
      }).replace(/[\u00a0\u202f]/g, ' '),
    ).toBe(
      "Le vidage prend environ 1 200 requêtes API, et il en reste 300 à Acme UAT aujourd'hui. " +
        "Videz moins d'objets, ou demain. Rien n'a été supprimé. " +
        fr.dataops.refused.emails,
    );
  });

  it('says beside an act of the page what the emptying alone knows', async () => {
    await i18n.changeLanguage('fr');
    const said = shown({
      code: 'AUTOMATION_NOT_ACCEPTED',
      message: 'Acme UAT runs 2 flows as records go. Nothing was deleted.',
      alsoRefused: [
        { code: 'RUN_WRITING', message: 'e-1 was undone already. Nothing was brought back.' },
      ],
    });
    expect(said).toContain(fr.dataopsEmpty.refused.undoneAlready);
  });

  it('says why the checkpoint it was to take first was refused', async () => {
    await i18n.changeLanguage('fr');
    expect(
      emptyRefusedWords(
        { code: 'DISK', message: 'The disk has 1 GB free, too little. No record was read.' },
        t,
      ),
    ).toBe(
      `Le point de contrôle à prendre d'abord a été refusé. ` +
        `${fr.errors.checkpointRefused.reason.disk} ${fr.dataopsEmpty.refused.nothingDeleted}`,
    );
  });

  it('sends an undo whose journal is gone to the recycle bin too, not to another machine alone', async () => {
    const message =
      'The journal of this emptying is not on this machine. Nothing was brought back.';
    expect(shown({ code: 'EMPTY_UNDO_REFUSED', message })).toMatch(
      /If another machine emptied the org, undo it there\. Otherwise, .* recycle bin .* 15 days at most/,
    );

    await i18n.changeLanguage('fr');
    const said = shown({ code: 'EMPTY_UNDO_REFUSED', message });
    expect(said).toMatch(/Si une autre machine .* Sinon, la corbeille .* 15 jours au plus/);
    expect(said).toContain(fr.dataopsEmpty.refused.nothingBack);
  });

  it('leaves what it does not know to the page', () => {
    expect(emptyRefusedWords({ code: 'DISK', message: 'The disk is full.' }, t)).toBe(undefined);
  });
});
