import type { RunNotice } from '@sandforge/shared';
import i18n from 'i18next';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import de from '../../i18n/locales/de.json';
import en from '../../i18n/locales/en.json';
import es from '../../i18n/locales/es.json';
import fr from '../../i18n/locales/fr.json';
import ja from '../../i18n/locales/ja.json';
import ptBR from '../../i18n/locales/pt-BR.json';
import type { Translate } from '../../utils/refusalSentences';
import { resumeStopsAgain, sliceStopWords } from './sliceStop';

const LOCALES = { en, fr, de, es, ja, 'pt-BR': ptBR };
const t: Translate = (key, options) => i18n.t(key, options);
/** What the page says of a stop, its narrow spaces as plain ones. */
const said = (stop: Omit<RunNotice, 'message'>, open = true): string =>
  sliceStopWords({ ...stop, message: 'host words' }, t, open).replace(/\s/gu, ' ');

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

const NOT_TAKEN = {
  code: 'SNAPSHOT_NOT_TAKEN',
  params: {
    object: 'Contact',
    halved: 3,
    why: 'The backup could not be written to disk: ENOSPC: no space left on device',
  },
};
const STOPS: ReadonlyArray<Omit<RunNotice, 'message'>> = [
  { code: 'SLICES_EXCEEDED', params: { object: 'Task', most: 2000, size: 1000 } },
  { code: 'SLICE_DISK_SHORT', params: { needed: 5 * 1024 ** 3, free: 1024 ** 3 } },
  {
    code: 'SLICE_READ_TOO_HEAVY',
    params: { object: 'Contact', halved: 3, why: 'QUERY_TIMEOUT: too long' },
  },
  NOT_TAKEN,
];

describe('why a masking in slices stopped between two of them', () => {
  it('says each in French, with a way on', () => {
    const [grown, disk, heavy, notTaken] = STOPS.map((stop) => said(stop));
    expect(grown).toContain(
      'Task a grandi pendant ce temps et contient plus de lignes que 2 000 tranches de 1 000',
    );
    expect(disk).toContain('prend environ 5 GB, et le disque a 1 GB de libre');
    expect(heavy).toContain('même réduite de moitié 3 fois (QUERY_TIMEOUT: too long)');
    expect(notTaken).toContain(
      "La sauvegarde n'a pas pu être écrite sur le disque : ENOSPC: no space left on device",
    );
  });

  it('has a run the org would not read a slice for given up before a lighter one, refused while it is open', () => {
    const [, , heavy] = STOPS;
    expect(said(heavy)).toMatch(
      /Si elle s'arrête encore là, abandonnez l'exécution, baissez sandforge\.backup\.maxRecordsPerObject dans les paramètres, puis masquez de nouveau avec des tranches plus petites\.$/,
    );
    // Stopped at its first slice, it left no run to give up.
    expect(said(heavy, false)).toMatch(
      /Rien n'a été masqué, et aucune exécution ne reste ouverte : baissez sandforge\.backup\.maxRecordsPerObject/,
    );
    expect(said(heavy, false)).not.toContain('abandonnez');
  });

  it('has them in the six languages', async () => {
    for (const lng of Object.keys(LOCALES)) {
      await i18n.changeLanguage(lng);
      for (const stop of STOPS) {
        for (const open of [true, false]) {
          expect(said(stop, open), `${lng} ${stop.code}`).not.toMatch(/dataops\.|host words|\{\{/);
        }
      }
    }
  });

  it('leaves a code it does not know to the words of the host', () => {
    expect(said({ code: 'SOMETHING_ELSE', params: {} })).toBe('host words');
    expect(said({ code: 'SLICE_DISK_SHORT' })).toBe('host words');
  });

  it('offers Resume but where the set holds as many slices as it may', () => {
    expect(STOPS.map((stop) => resumeStopsAgain({ ...stop, message: '' }))).toEqual([
      true,
      false,
      false,
      false,
    ]);
    expect(resumeStopsAgain(undefined)).toBe(false);
  });
});
