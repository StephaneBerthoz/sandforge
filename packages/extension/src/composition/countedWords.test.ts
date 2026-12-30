import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({
  language: 'en',
  bundle: undefined as Record<string, string> | undefined,
}));

vi.mock('vscode', () => ({
  env: {
    get language() {
      return host.language;
    },
  },
  l10n: {
    t: (text: string, ...args: unknown[]) =>
      (host.bundle?.[text] ?? text).replace(/\{(\d+)\}/g, (_match, n: string) =>
        String(args[Number(n)]),
      ),
  },
}));

import {
  componentsCounted,
  daysCounted,
  minutesCounted,
  objectsCounted,
  recordsCounted,
} from './countedWords';

const L10N = join(__dirname, '..', '..', 'l10n');

const bundle = (name: string): Record<string, string> =>
  JSON.parse(readFileSync(join(L10N, name), 'utf8')) as Record<string, string>;

/** Counts as VS Code does in an editor of `language`, from the bundle shipped for it. */
function inLanguage(language: string): void {
  host.language = language;
  host.bundle = language === 'en' ? undefined : bundle(`bundle.l10n.${language}.json`);
}

afterEach(() => inLanguage('en'));

describe('what a dialog counts, with its noun', () => {
  const COUNTED = [
    recordsCounted,
    componentsCounted,
    objectsCounted,
    minutesCounted,
    daysCounted,
  ] as const;

  it.each([
    ['en', ['1 record', '1 component', '1 object', '1 minute', '1 day']],
    ['fr', ['1 enregistrement', '1 composant', '1 objet', '1 minute', '1 jour']],
    ['de', ['1 Datensatz', '1 Komponente', '1 Objekt', '1 Minute', '1 Tag']],
    ['es', ['1 registro', '1 componente', '1 objeto', '1 minuto', '1 día']],
    ['pt-br', ['1 registro', '1 componente', '1 objeto', '1 minuto', '1 dia']],
    ['ja', ['1 件のレコード', '1 個のコンポーネント', '1 個のオブジェクト', '1 分', '1 日間']],
  ])('says one of each as one, in %s', (language, said) => {
    inLanguage(language);
    expect(COUNTED.map((counted) => counted(1))).toEqual(said);
  });

  it('says none and several by the plural rule of the language', () => {
    expect([recordsCounted(0), recordsCounted(3)]).toEqual(['0 records', '3 records']);
    inLanguage('fr');
    expect([recordsCounted(0), recordsCounted(3)]).toEqual([
      '0 enregistrement',
      '3 enregistrements',
    ]);
  });

  it('keeps the rule of English in a language no bundle is shipped for', () => {
    host.language = 'ru';
    expect(recordsCounted(21)).toBe('21 records');
  });
});

describe('a number before its noun, in the texts of the host', () => {
  /** What a number stands before and which is never one there, or is told apart by the code. */
  const NEVER_ONE: Record<string, string> = {
    '{0} records': 'the plural of a pair, for `recordsCounted`',
    '{0} components': 'the plural of a pair, for `componentsCounted`',
    '{0} objects': 'the plural of a pair, for `objectsCounted`',
    '{0} minutes': 'the plural of a pair, for `minutesCounted`',
    '{0} days': 'the plural of a pair, for `daysCounted`',
    'SandForge: {0} orgs': 'the plural of a pair, for the status bar',
    'SandForge: {0} ({1} orgs)': 'said of several orgs only',
    'Duration: about {0} minutes.': 'a minute or less has a sentence of its own',
    'Duration: about {0} hours.': 'said past two hours only',
    'More than {0} records is a large volume for this org.': 'a threshold in the thousands',
  };

  /** Where the number is a limit, a budget or a cap of the org or of a setting. */
  const A_LIMIT =
    /tokens (?:used|available)|\(\{1\} tokens\)|more than \{1\} records:|reads \{0\} records of one object at most|daily (?:requests|batches) left|\{0\} API requests, and|in the last \{2\} minutes/;

  /** A name before the noun, not a number: "Case records (12)", "DEV runs automation". */
  const A_NAME =
    /^\{1\} records \(\{0\}\)|^Clone \{1\} records|names \{3\} records|the \{2\} records that hold/;

  const COUNTED =
    /\{\d\}(?: [a-z]+| API)? (?:records|objects|minutes|days|hours|contacts|relations|prices|requests|emails|components|orgs|tokens|values|batches|jobs|rows|fields|files|copies|steps|users|roles)\b/;

  it('stands only where one is never said: a sentence takes the counted words whole', () => {
    const uncounted = Object.keys(bundle('bundle.l10n.json')).filter(
      (key) => COUNTED.test(key) && !(key in NEVER_ONE) && !A_LIMIT.test(key) && !A_NAME.test(key),
    );
    expect(uncounted).toEqual([]);
  });
});
