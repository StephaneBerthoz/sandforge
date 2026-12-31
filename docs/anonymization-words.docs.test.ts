/**
 * What the pages, the command lines and the panel say a run that anonymizes
 * replaces.
 *
 * "Every personal field is anonymized" was said of every clone an agent
 * starts, on the guide, both READMEs and in the tools themselves, when the
 * clone copied account names, most of each address and the texts. It is true
 * of no mode: a run replaces what SandForge recognizes, and even with
 * everything asked for, a name in a field that does not say so and a number
 * typed in a subject stay. And the pages that explained the mode `everything`
 * listed the first and last names of people among what it adds, which a run
 * without it replaces too, so that their readers took the names to be copied.
 *
 * What a clone replaces is held field by field in
 * `packages/extension/cli/mcpRealData.fields.test.ts`; its words are written
 * once, in `anonymizationWords.ts`, and held here to the pages. What stays in
 * a text is given there with examples, each read here by the rule itself.
 *
 * Run from the repo root: npx vitest run docs/anonymization-words.docs.test.ts
 */
import { createHmac } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  anonymizationWords,
  EVERYTHING_ADDS,
  modeWords,
} from '../packages/extension/cli/anonymizationWords.js';
import { RUN_NAMES_MOST, RunNames } from '../packages/extension/src/modules/dataops/runNames.js';
import { redactShortText } from '../packages/extension/src/modules/dataops/shortTextRedaction.js';
import { redactText } from '../packages/extension/src/modules/dataops/textRedaction.js';
import { PeopleOfTheRun } from '../packages/extension/src/modules/forge/peopleOfTheRun.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const read = (path: string): string =>
  readFileSync(resolve(REPO_ROOT, path), 'utf8').replace(/\r\n/g, '\n');

/** A text on one line, as a reader takes it whatever its width. */
const joined = (text: string): string => text.replace(/\s+/g, ' ');

const pagesOf = (folder: string): string[] =>
  readdirSync(resolve(REPO_ROOT, folder))
    .filter((file) => file.endsWith('.md'))
    .map((file) => `${folder}/${file}`);

/** Every page a person or an agent reads before a run. */
const PAGES = [
  'README.md',
  'packages/extension/README.md',
  'packages/cli/README.md',
  'packages/cli/AGENTS.md',
  'packages/cli/skills/sandforge/SKILL.md',
  ...pagesOf('docs'),
  ...pagesOf('docs/modules'),
];

/**
 * The names 1.94 gave the template and the line of a sync, which the page of
 * upgrading quotes beside the new ones. The names of today say "recognized",
 * and are read as any other words of a page.
 */
const LABELS: readonly RegExp[] = [
  /`Every personal field \(automatic\)`/g,
  /`anonymize: on, every personal field`/g,
];

/** All of the personal data there is, or all that a clone holds, in the words that say so. */
const ALL_PERSONAL =
  String.raw`(?:every|each|all(?: of)?(?: the| its| their)?|its|the|their) (?:other )?` +
  String.raw`personal (?:fields?|data)\b`;
const REPLACED = String.raw`(?:anonymi[sz]|mask|replac|redact|pseudonym)`;

/** What promises that nothing personal is copied. */
const PROMISES: readonly RegExp[] = [
  new RegExp(String.raw`\b${REPLACED}\w* ${ALL_PERSONAL}`, 'gi'),
  new RegExp(
    String.raw`\b${ALL_PERSONAL}[^.;:,]{0,60}? (?:is|are|gets?|goes?|stays?) (?:\w+ ){0,2}${REPLACED}`,
    'gi',
  ),
  /\bevery personal field\b/gi,
  /\bpersonal (?:fields?|data) (?:never|(?:does|do) not) (?:leaves?|reach(?:es)?|gets?|goes?)\b/gi,
  /\b(?:no|none of the|none of its) personal (?:fields?|data)\b[^.;:]{0,30}? (?:is|are|gets?) (?:\w+ )?(?:copied|left|sent|kept|written)\b/gi,
];

/** What holds the promise to what a run knows: the fields it finds, names or recognizes. */
const HELD_TO_WHAT_IT_KNOWS =
  /^[^.;:]{0,80}?\b(?:it|SandForge|the clone|the detector|discovery|the inventory|a run|which|that)?\s?(?:finds?|found|recognizes|names|covers|knows|leaves)\b/i;

/** What denies it: "does not anonymize every personal field", "not every personal field is replaced". */
const DENIED = /\b(?:not|never|nor|neither|cannot|without)(?: \w+){0,3} ?$/i;

/** The sentences of a page, its headings, its code blocks and the product's own names aside. */
function sentencesOf(text: string): string[] {
  return LABELS.reduce(
    (left, label) => left.replace(label, 'the label'),
    // A heading and a list item are read apart from what is around them.
    text
      .replace(/^```[\s\S]*?^```/gm, '')
      .split(/\n(?=\s*(?:[-*|#]|\d+\.|\n|$))/)
      .map(joined)
      .filter((paragraph) => !paragraph.trimStart().startsWith('#'))
      .join('\n'),
  )
    .split(/\n|(?<=[.;:|])\s+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence !== '');
}

/** The sentences of `text` that promise all of the personal data, whatever mode they name. */
function promises(text: string): string[] {
  return sentencesOf(text).filter((sentence) =>
    PROMISES.some((promise) =>
      [...sentence.matchAll(promise)].some((match) => {
        const after = sentence.slice(match.index + match[0].length);
        return !DENIED.test(sentence.slice(0, match.index)) && !HELD_TO_WHAT_IT_KNOWS.test(after);
      }),
    ),
  );
}

/** How a language of the panel says what a promise is made of, and what makes it none. */
interface PromiseWords {
  /** All of the personal data there is. */
  all: RegExp;
  /** None of it. */
  none: RegExp;
  /** What a run does to it: the two make a promise together. */
  done: RegExp;
  /** What holds it to what a run knows. */
  known: RegExp;
  /** Copied as the source holds it: no promise of all of it, and one of none. */
  asItIs: RegExp;
}

/** The languages of the panel, and of the editor's own questions and settings. */
const LANGUAGES: Record<string, PromiseWords> = {
  en: {
    all: /\b(?:every|each|all(?: the| its)?) personal (?:fields?|data)\b/i,
    none: /\bno(?:ne of (?:the|its))? personal (?:fields?|data)\b|\bpersonal data never\b/i,
    done: /anonymi[sz]|mask|replac|redact|copied|never leaves/i,
    known: /recogni[sz]es|finds?\b|found/i,
    asItIs: /\bas (?:it is|they are|read)\b/i,
  },
  fr: {
    all: /(?:tous|toutes|chaque|tout) (?:les |ses )?(?:champs?|données?) personnel/i,
    none: /aucune? (?:champ|donnée) personnel/i,
    done: /anonymis|masqu|remplac|caviard|copié/i,
    known: /reconn|trouv/i,
    asItIs: /tel(?:le)?s? quel/i,
  },
  de: {
    all: /\b(?:jedes|jede|alle) (?:\w+ )?personenbezogene/i,
    none: /\bkeine?\w* (?:\w+ )?personenbezogene/i,
    done: /anonymisier|maskier|ersetz|geschwärzt|kopiert/i,
    known: /erkenn|gefunden/i,
    asItIs: /unverändert/i,
  },
  es: {
    all: /(?:todos?|todas|cada) (?:los |las )?(?:campos?|datos?) personal/i,
    none: /ning[uú]n\w* (?:campo|dato) personal/i,
    done: /anonimiz|enmascar|reemplaz|redact|copia/i,
    known: /reconoce|encontr|encuentr/i,
    asItIs: /tal cual/i,
  },
  'pt-BR': {
    all: /(?:todos?|todas|cada) (?:os |as )?(?:campos?|dados?) pessoa/i,
    none: /nenhum\w* (?:campo|dado) pessoa/i,
    done: /anonimiz|mascar|substitu|copiad/i,
    known: /reconhe|encontr/i,
    asItIs: /como est/i,
  },
  ja: {
    all: /(?:すべて|全て|全部|各)の?個人|個人[^。「」]{0,8}すべて/,
    none: /個人(?:データ|情報|項目)[^。「」]{0,20}(?:コピーされません|残りません)/,
    done: /匿名化|マスク|置き換え|コピー|残り/,
    known: /認識|見つか/,
    asItIs: /そのまま/,
  },
};

/** Whether a sentence of a language promises that all the personal data is replaced. */
function promisesAll(language: string, sentence: string): boolean {
  const words = LANGUAGES[language];
  if (!words) throw new Error(`no words of ${language}`);
  if (!words.done.test(sentence) || words.known.test(sentence)) return false;
  return words.none.test(sentence) || (words.all.test(sentence) && !words.asItIs.test(sentence));
}

/** Each text of a JSON file, under its key. */
function textsOf(file: string): Array<[key: string, text: string]> {
  const flat = (value: unknown, path: string): Array<[string, string]> =>
    typeof value === 'string'
      ? [[path, value]]
      : Object.entries(value as Record<string, unknown>).flatMap(([key, inner]) =>
          flat(inner, path === '' ? key : `${path}.${key}`),
        );
  return flat(JSON.parse(read(file)), '');
}

/** The files a language is read in: the panel's, then the editor's questions and settings. */
function filesOf(language: string): string[] {
  const suffix = language === 'en' ? '' : `.${language.toLowerCase()}`;
  return [
    `packages/webview/src/i18n/locales/${language}.json`,
    `packages/extension/l10n/bundle.l10n${suffix}.json`,
    `packages/extension/package.nls${suffix}.json`,
  ];
}

/** Those of `texts`, in one language, that promise all of the personal data. */
function promisesOfThePanel(
  language: string,
  texts: ReadonlyArray<readonly [key: string, text: string]>,
): string[] {
  return texts
    .filter(([, text]) =>
      text.split(/(?<=[.;:。])\s*/).some((sentence) => promisesAll(language, sentence)),
    )
    .map(([key, text]) => `${key}: ${text}`);
}

/** What puts the names of people among the fields the mode everything adds. */
const NAMES_OF_PEOPLE_ADDED =
  /(?:besides,?|classifies(?: in Setup)?,(?: and)?|everything`?\)?[,:]|mask, and) the names of people/;

/** The help of a command, as its script holds it. */
const HELP: Record<string, string> = {
  clone: joined(read('packages/extension/cli/clone/args.ts')),
  autopilot: joined(read('packages/extension/cli/sandforge-autopilot.ts')),
  checkpoint: joined(read('packages/extension/cli/sandforge-checkpoint.ts')),
};

describe('what the pages say a run that anonymizes replaces', () => {
  it.each(PAGES)('promises in no mode that all the personal data is replaced, in %s', (page) => {
    expect(promises(read(page))).toEqual([]);
  });

  it('catches the promises the pages made and those near them, a mode named beside them or not', () => {
    for (const said of [
      'Every personal field of a clone of the whole org is anonymized, always: no tool copies them.',
      'From a production org, every personal field is anonymized as well.',
      '| `clone_org_plan` | a dry run; every personal field is anonymized |',
      'All personal fields are anonymized, always.',
      'A clone from production anonymizes its personal fields, always.',
      'Its personal data is always anonymized.',
      'Each personal field of a clone is anonymized.',
      'Every personal field is anonymized, and everything else is copied.',
      'Personal data never leaves production.',
      'No personal field is copied as it is.',
      'Every  personal\nfield is anonymized.',
      'In the mode `everything`, every personal field is anonymized.',
      '| `mode` | `standard` as before; `everything` every personal field |',
    ]) {
      expect(promises(said), said).toHaveLength(1);
    }
  });

  it('lets a page say what is not replaced, what a run finds, and the names 1.94 gave', () => {
    for (const said of [
      'A standard clone does not anonymize every personal field.',
      'A clone copies account names: not every personal field is replaced.',
      'A clone from production anonymizes the personal fields it finds unless you untick it.',
      'Every field SandForge recognizes as personal is anonymized by default.',
      'An empty list does not say that nothing personal is copied.',
      'An Autopilot plan takes **Recognized personal fields**, a DataOps Preview shows **Recognized personal fields (automatic)**.',
      '`Recognized personal fields (automatic)`, where it was `Every personal field (automatic)`.',
      'Neither copies the personal data of production as it is.',
    ]) {
      expect(promises(said), said).toEqual([]);
    }
  });

  it("says on the MCP server's guide what each mode replaces and leaves, in the words of the tools", () => {
    const guide = joined(read('docs/mcp.md'));
    expect(guide).toContain(`**By default** (\`standard\`). ${anonymizationWords('standard')}`);
    expect(guide).toContain(
      '**With `anonymizeEverything: true`** (`everything`, `--anonymize-everything` on a ' +
        `terminal). ${anonymizationWords('everything')}`,
    );
    expect(guide).toContain('No mode replaces all that is personal');
    // An empty list of the fields copied is read as no promise.
    expect(guide).toContain('does not say that nothing personal is copied');
  });

  it('tells an agent that account names, addresses and texts stay unless everything is asked for', () => {
    expect(read('packages/cli/AGENTS.md')).toContain(
      'account names, most of an address and texts stay as read unless ' +
        '`clone --anonymize-everything`: ask the person',
    );
    expect(read('packages/cli/skills/sandforge/SKILL.md')).toContain(
      'copies account names, most of each address and the texts as they are unless everything is ' +
        'asked for: ask the person which they want',
    );
  });
});

describe('what the panel says a run that anonymizes replaces', () => {
  it.each(Object.keys(LANGUAGES))(
    'promises in no text that all the personal data is replaced, in %s',
    (language) => {
      for (const file of filesOf(language)) {
        expect(promisesOfThePanel(language, textsOf(file)), file).toEqual([]);
      }
    },
  );

  it('reads every language the panel speaks', () => {
    const spoken = readdirSync(resolve(REPO_ROOT, 'packages/webview/src/i18n/locales'))
      .filter((file) => file.endsWith('.json'))
      .map((file) => file.replace('.json', ''));
    expect(Object.keys(LANGUAGES).sort()).toEqual(spoken.sort());
  });

  it('catches in each language what the panel said of a sync, and of a clone that copied names', () => {
    for (const [language, said] of [
      ['en', 'Every personal field is anonymized before it is written.'],
      ['en', 'No personal field is copied.'],
      ['en', 'No personal field is copied as it is.'],
      ['fr', 'Chaque champ personnel est anonymisé avant d’être écrit.'],
      ['de', 'Jedes personenbezogene Feld wird vor dem Schreiben anonymisiert.'],
      ['es', 'Cada campo personal se anonimiza antes de escribirse.'],
      ['pt-BR', 'Cada campo pessoal é anonimizado antes de ser gravado.'],
      ['ja', 'すべての個人項目を書き込む前に匿名化します。'],
      ['fr', 'Aucun champ personnel n’est copié tel quel.'],
      ['de', 'Es wird kein personenbezogenes Feld unverändert kopiert.'],
      ['es', 'Ningún campo personal se copia tal cual.'],
      ['pt-BR', 'Nenhum campo pessoal é copiado como está.'],
      ['ja', '個人データはそのままコピーされません。'],
    ] as const) {
      expect(promisesOfThePanel(language, [['said', said]]), said).toHaveLength(1);
    }
  });

  it('lets each language say what SandForge recognizes, and that a copy keeps the rest', () => {
    for (const [language, said] of [
      ['en', 'Every personal field is copied as it is.'],
      ['en', 'Every personal field SandForge recognizes is anonymized.'],
      ['fr', 'Chaque champ personnel que SandForge reconnaît est anonymisé.'],
      ['de', 'Jedes personenbezogene Feld, das SandForge erkennt, wird anonymisiert.'],
      ['es', 'Cada campo personal que SandForge reconoce se anonimiza.'],
      ['pt-BR', 'Cada campo pessoal que o SandForge reconhece é anonimizado.'],
      ['ja', 'SandForge が認識したすべての個人項目を匿名化します。'],
    ] as const) {
      expect(promisesOfThePanel(language, [['said', said]]), said).toEqual([]);
    }
  });
});

describe('what the pages and the help say the mode everything adds', () => {
  it('never lists the names of people there, which a run without it replaces', () => {
    for (const page of PAGES) {
      expect(NAMES_OF_PEOPLE_ADDED.test(joined(read(page))), page).toBe(false);
    }
    for (const [command, help] of Object.entries(HELP)) {
      expect(NAMES_OF_PEOPLE_ADDED.test(help), command).toBe(false);
    }
    // The wordings that were read so.
    for (const said of [
      'besides the fields the detector names and those the org classifies, the names of people',
      'those the org classifies in Setup, the names of people (first, middle and last names)',
      'mask, and the names of people and companies',
      'In the mode everything (`SANDFORGE_ANONYMIZATION=everything`), the names of people',
    ]) {
      expect(NAMES_OF_PEOPLE_ADDED.test(said), said).toBe(true);
    }
  });

  it('gives one list of it, the same in the help of each command and on each page', () => {
    for (const [command, help] of Object.entries(HELP)) {
      expect(help, command).toContain(EVERYTHING_ADDS);
      expect(help, command).toContain('first and last names of people among them');
    }
    expect(joined(read('docs/modules/checkpoint.md'))).toContain(`${EVERYTHING_ADDS} are masked`);
    // With the long texts after it, which a replay redacts in either mode.
    const withTexts = `${EVERYTHING_ADDS.replace(' and a birthdate', ', a birthdate')} and the long texts`;
    for (const page of ['docs/forge-reference.md', 'docs/modules/autopilot.md']) {
      expect(joined(read(page)), page).toContain(withTexts);
    }
  });
});

/**
 * What a language of the panel says of a one-line text beside the framework
 * that anonymizes everything: whose names are replaced in it, and what is
 * copied as it is.
 */
const ONE_LINE_TEXTS: Record<string, readonly [replaced: string, left: string]> = {
  en: [
    'in a one-line text, emails, phones, the full names of the people the run copies or its records point at',
    'In a text, the first or last name alone of someone the record is not about (but for a last name after a title such as Mrs) and the name of someone the run does not copy and none of its records points at are copied as they are',
  ],
  fr: [
    'dans un texte d’une ligne, e-mails, téléphones, noms complets des personnes que l’exécution copie ou vers qui pointent ses enregistrements',
    'Dans un texte, le prénom ou le nom de famille seul d’une personne que l’enregistrement ne concerne pas (sauf un nom de famille précédé d’une civilité comme « Mme ») et le nom d’une personne que l’exécution ne copie pas et vers qui aucun de ses enregistrements ne pointe sont copiés tels quels',
  ],
  de: [
    'in einem einzeiligen Text, E-Mail-Adressen, Telefonnummern, die vollständigen Namen der Personen, die der Lauf kopiert oder auf die seine Datensätze verweisen',
    'In einem Text bleiben der Vor- oder Nachname allein einer Person, um die es im Datensatz nicht geht (mit Ausnahme eines Nachnamens nach einer Anrede wie „Frau“) und der Name einer Person, die der Lauf nicht kopiert und auf die keiner seiner Datensätze verweist, unverändert',
  ],
  es: [
    'en un texto de una línea, correos, teléfonos, los nombres completos de las personas que la ejecución copia o a las que apuntan sus registros',
    'En un texto, el nombre de pila o el apellido solo de alguien a quien el registro no se refiere (salvo un apellido tras un tratamiento como «Sra.») y el nombre de alguien que la ejecución no copia y a quien no apunta ninguno de sus registros se copian tal cual',
  ],
  'pt-BR': [
    'em um texto de uma linha, e-mails, telefones, os nomes completos das pessoas que a execução copia ou para quem seus registros apontam',
    'Em um texto, o primeiro nome ou o sobrenome sozinho de alguém de quem o registro não trata (exceto um sobrenome depois de um tratamento como “Sra.”) e o nome de alguém que a execução não copia e para quem nenhum de seus registros aponta são copiados como estão',
  ],
  ja: [
    '1 行のテキストでは、メール、電話番号、この実行がコピーする人と、そのレコードの参照先の人の姓名',
    'テキスト内の、レコードが対象としない人の名だけ・姓だけの記載（「様」などの敬称が付いた姓を除く）と、この実行がコピーせず、そのレコードの参照先でもない人の名前はそのままコピーします',
  ],
};

/** What each language of the panel says there of a checkbox that says something of a person. */
const PERSONAL_CHECKBOX: Record<string, string> = {
  en: 'A checkbox that says something of a person, such as a declared disability, is unticked, but for one that says what the person chose, an opt-out or a consent.',
  fr: 'Une case à cocher qui dit quelque chose d’une personne, un handicap déclaré par exemple, est décochée, sauf celle qui dit ce que la personne a choisi, un refus d’être contacté ou un consentement.',
  de: 'Ein Kontrollkästchen, das etwas über eine Person aussagt, etwa eine angegebene Behinderung, wird deaktiviert, außer es sagt, wofür sich die Person entschieden hat, etwa ein Opt-out oder eine Einwilligung.',
  es: 'Una casilla de verificación que dice algo de una persona, como una discapacidad declarada, se desmarca, salvo la que dice lo que la persona eligió, una exclusión voluntaria (opt-out) o un consentimiento.',
  'pt-BR':
    'Uma caixa de seleção que diz algo de uma pessoa, como uma deficiência declarada, é desmarcada, exceto a que diz o que a pessoa escolheu, uma recusa de contato (opt-out) ou um consentimento.',
  ja: '人について何かを示すチェックボックス（申告された障害など）は、本人の選択（オプトアウトや同意）を示すものを除いてオフになります。',
};

describe('what is said an Autopilot run does to a one-line text', () => {
  it('says on its page, in the FAQ and in its help whose names it replaces there, and what stays', () => {
    const page = joined(read('docs/modules/autopilot.md'));
    expect(page).toContain(
      "the full name of a person the run copies, which takes the name written on that person's record",
    );
    expect(page).toContain(
      'the first or last name alone of someone the record is not about (but for a last name after a title such as Mrs), the name of someone the run does not copy and none of its records points at',
    );
    expect(page).toContain('a text may still say one of them, and the run ends partial');
    expect(joined(read('docs/faq.md'))).toContain(
      'a subject that names a contact of the run takes the name written on that contact',
    );
    expect(HELP['autopilot']).toContain(
      'In a one-line text, emails, phones, the full names of the people the run copies or its records point at',
    );
    expect(HELP['autopilot']).toContain(
      'any other first or last name alone, the name of someone the run does not copy and none ' +
        'of its records points at, and a field ' +
        'SandForge does not recognize are copied',
    );
    // What reading those names takes, and how many a run keeps.
    expect(HELP['autopilot']).toContain(
      'a request for every 2,000 records of a selected object and for every 200 of one read by id or of people pointed at',
    );
    expect(page).toContain(
      'a request for every 2,000 records of a selected object and for every 200 of an object read by id',
    );
    expect(page).toContain(
      `A run keeps the names of ${RUN_NAMES_MOST.toLocaleString('en-US')} people and of as many ` +
        'companies at most',
    );
    // What each said of a run that read none.
    for (const text of [page, HELP['autopilot'] ?? '']) {
      expect(text).not.toMatch(/A one-line text (?:is not read|and a field SandForge)/);
    }
  });

  it.each(Object.keys(LANGUAGES))(
    'says the same beside its framework in the panel, in %s',
    (language) => {
      const said = new Map(textsOf(`packages/webview/src/i18n/locales/${language}.json`)).get(
        'autopilot.step3.everyPersonalFieldDesc',
      );
      for (const words of ONE_LINE_TEXTS[language] ?? ['no words of it']) {
        expect(said).toContain(words);
      }
    },
  );

  it.each(Object.keys(LANGUAGES))(
    'says there that a checkbox that says something of a person is unticked, in %s',
    (language) => {
      const said = new Map(textsOf(`packages/webview/src/i18n/locales/${language}.json`)).get(
        'autopilot.step3.everyPersonalFieldDesc',
      );
      expect(said).toContain(PERSONAL_CHECKBOX[language] ?? 'no words of it');
    },
  );
});

/**
 * A text as a run that anonymizes everything writes it, on the record of Jane
 * Roe, a contact of Lumiere Fictive SAS: read as one of a single line, then
 * as a long one. The run copies eight other people, and two companies.
 *
 * @param contact - The contact the record points at, where it is a case's.
 */
function written(text: string, contact?: string): { oneLine: string; long: string } {
  const names = new RunNames();
  for (const [id, first, last] of [
    ['003000000000001AAA', 'Marie', 'Dupont'],
    ['003000000000002AAA', 'Rose', 'Waters'],
    ['003000000000003AAA', '美咲', '田中'],
    ['003000000000004AAA', 'Hope', 'Street'],
    ['003000000000005AAA', 'Zoé', 'Renard'],
    ['003000000000006AAA', 'Max', 'Power'],
    ['003000000000007AAA', 'Tom', 'Long'],
    ['003000000000008AAA', 'Paul', 'Petit'],
    ['003000000000011AAA', 'Paul', 'Marks'],
    ['003000000000012AAA', 'Marie', 'Parks'],
  ]) {
    names.addPerson({ id, first, last }, () => ({ first: 'Alex', last: 'Ashbury' }));
  }
  names.addCompany('001000000000001AAA', 'Lumiere Fictive SAS', () => 'Noroit Services');
  names.addCompany('001000000000002AAA', 'Orange SA', () => 'Suroit Services');
  const options = {
    digest: (input: string) => createHmac('sha256', 'key').update(input).digest('hex'),
    known: [
      { original: 'Jane', masked: 'Robin', field: 'FirstName' },
      { original: 'Roe', masked: 'Birch', field: 'LastName' },
    ],
    addresses: [{ original: 'https://www.acme.example/', masked: null, field: 'Website' }],
    names: names.around({
      Id: '003000000000009AAA',
      AccountId: '001000000000001AAA',
      Partner__c: '001000000000002AAA',
      ...(contact ? { ContactId: contact } : {}),
    }),
  };
  return {
    oneLine: redactShortText(text, { ...options, field: 'Subject' }),
    long: redactText(text, { ...options, machines: true }),
  };
}

/** The name of a record whose first name is a common word. */
const DEAN = [{ original: 'Dean', masked: 'Robin', field: 'FirstName' }];

describe('what the pages say of a text, on examples the rule reads', () => {
  const guide = joined(read('docs/mcp.md'));

  it.each([
    ['the name of another person of the run, in either order and any case', 'DUPONT Marie'],
    ['the company the record is tied to', 'Lumiere Fictive SAS'],
    ['the same without its legal form', 'Lumiere Fictive'],
    ['two words that are also someone’s name', 'Hope Street'],
    ['a phone in the groups of a country', '06 12 34 56 78'],
    ['another country’s', '(212) 555-0123'],
    ['the last name of another person after a title', 'Mme Dupont'],
    ['the same in a language written without spaces', '田中様'],
  ])('replaces %s, in a text of either length: %s', (_what, example) => {
    expect(guide).toContain(example);
    const { oneLine, long } = written(`Call ${example} today`);
    expect(oneLine).not.toContain(example);
    expect(long).not.toContain(example);
  });

  it.each([
    ['the first name alone of someone the record is not about', 'Call Marie'],
    ['the last name alone of someone the record is not about', 'J. Dupont'],
    ['a name in two cells of a rich text', '<td>Marie</td><td>Dupont</td>'],
    ['a name hyphens join in a file name', 'CV-Marie-Dupont.pdf'],
    ['a name spelled letter by letter', 'D U P O N T'],
    ['base64 no message announces', 'TWFyaWUgRHVwb250'],
    ['a last name alone in a link', 'www.dupont-plumbing.example'],
    ['a name in a path', '/docs/Marie/Dupont'],
    ['a name two people share', 'Marie and Paul Dupont'],
    ['a last name that reads as a verb', 'Rose waters the garden'],
    ['a last name that did what the first name says', 'the waters rose'],
    ['two everyday words that are a name with their capitals', 'Max power 3.5 kW'],
    ['a company by a common word', 'Orange'],
    ['a company without its legal form, in lower case', 'lumiere fictive'],
    ['a phone written with slashes', '06/12/34/56/78'],
  ])('leaves %s, in a text of either length: %s', (_what, example) => {
    expect(guide).toContain(example);
    expect(written(example)).toEqual({ oneLine: example, long: example });
  });

  it('replaces a name a tag cuts within a line of a rich text, and keeps the tag', () => {
    const example = '<b>Marie</b> Dupont';
    expect(guide).toContain(`\`${example}\``);
    expect(written(example).long).toBe('<b>Alex</b> Ashbury');
  });

  it.each([
    ['?email=marie%40acme.example', /^\?email=redacted-[\da-f]{8}%40example\.invalid$/],
    ['/in/marie-dupont', /^\/in\/Alex-Ashbury$/],
    ['?name=Marie%20Dupont', /^\?name=Alex%20Ashbury$/],
    ['?first=Marie&city=Lyon&last=Dupont', /^\?first=Alex&city=Lyon&last=Ashbury$/],
    ['/users/mdupont', /^\/users\/aashbury$/],
    ['?user=mdupont', /^\?user=aashbury$/],
  ])(
    'replaces what a link holds of someone, in a text of either length: %s',
    (example, becomes) => {
      expect(guide).toContain(`\`${example}\``);
      const link = `https://other.example${example.startsWith('/') ? '' : '/'}`;
      const { oneLine, long } = written(`See ${link}${example} today`);
      expect(oneLine).toBe(long);
      expect(long.slice(`See ${link}`.length, -' today'.length)).toMatch(becomes);
    },
  );

  it.each([
    ['Zo&eacute; Renard', 'Alex Ashbury'],
    ['=?UTF-8?Q?Marie_Dupont?=', '=?UTF-8?Q?Alex_Ashbury?='],
    ['MarieDupont', 'AlexAshbury'],
    ['CV_Marie_Dupont.pdf', 'CV_Alex_Ashbury.pdf'],
    ['login: mdupont', 'login: aashbury'],
  ])('replaces a name in the other forms of a text, of either length: %s', (example, becomes) => {
    expect(guide).toContain(`\`${example}\``);
    expect(written(example)).toEqual({ oneLine: becomes, long: becomes });
  });

  it('replaces an address spelled out, and an encoded word it cannot read', () => {
    for (const address of ['marie (at) acme.example', 'marie @ acme.example']) {
      expect(guide).toContain(`\`${address}\``);
      expect(written(`Write to ${address}`).long).toMatch(
        /^Write to redacted-[\da-f]{8}@example\.invalid$/,
      );
    }
    expect(guide).toContain('"webinar @ zoom.us"');
    expect(written('webinar @ zoom.us')).toEqual({
      oneLine: 'webinar @ zoom.us',
      long: 'webinar @ zoom.us',
    });
    expect(written('=?x-none?B?TWFyaWU=?=')).toEqual({ oneLine: '[REDACTED]', long: '[REDACTED]' });
  });

  it('says where a name of two ordinary words is taken for the words, or the words for the name', () => {
    const page = joined(read('docs/modules/dataops.md'));
    for (const [example, becomes] of [
      ['Quote for rose waters', 'Quote for Alex Ashbury'],
      ['when rose waters the garden', 'when rose waters the garden'],
      ['The Waters Rose', 'The Ashbury Alex'],
      ['the rose waters smell nice', 'the Alex Ashbury smell nice'],
      ['New customer waters rose', 'New customer Ashbury Alex'],
      ['if rose waters the buyer calls', 'if Alex Ashbury the buyer calls'],
      ['Rose waters, directrice', 'Alex Ashbury, directrice'],
      ['Vu avec Rose waters', 'Vu avec Alex Ashbury'],
      ['The call from Paul marks the start', 'The call from Paul marks the start'],
      ['Send Rose waters the quote', 'Send Rose waters the quote'],
      ['Marie parks, directrice', 'Marie parks, directrice'],
    ]) {
      expect(page).toContain(`"${example}"`);
      expect(written(example)).toEqual({ oneLine: becomes, long: becomes });
    }
  });

  it('replaces the name of another person that is all a text says, whatever joins the two', () => {
    expect(guide).toContain('with any sign between the two where the text says nothing else');
    expect(guide).toContain('"marie_dupont"');
    expect(written('marie_dupont')).toEqual({ oneLine: 'Alex_Ashbury', long: 'Alex_Ashbury' });
    expect(written('Marie/Dupont')).toEqual({ oneLine: 'Alex/Ashbury', long: 'Alex/Ashbury' });
    expect(written('max power')).toEqual({ oneLine: 'Alex Ashbury', long: 'Alex Ashbury' });
  });

  it.each([
    ['the name of someone whose record the run does not read', 'Call Odile Marchal'],
    ['a postal address', 'Meet at 9 rue du Port, 75001 Paris'],
    ['a date', 'Born on 9/2/1984'],
    ['a link but the record’s own', 'See https://other.example/p?x=1'],
    ['a name in a language written without spaces', '田中美咲より連絡'],
  ])('leaves %s, in a text of either length', (_what, text) => {
    expect(written(text)).toEqual({ oneLine: text, long: text });
  });

  it('replaces a last name alone in the texts about its person, but where the words say something else', () => {
    const [marie, tom, paul] = ['1', '7', '8'].map((n) => `00300000000000${n}AAA`);
    for (const [example, contact, becomes] of [
      ['Dupont called', marie, 'Ashbury called'],
      ['dupont called', marie, 'Ashbury called'],
      ['J. Dupont', marie, 'J. Ashbury'],
      ['Tor Dupont', marie, '[REDACTED] Ashbury'],
      ['rue Dupont', marie, 'rue Dupont'],
      ['a long call', tom, 'a long call'],
      ['Petit colis perdu', paul, 'Petit colis perdu'],
      ['T. Long', tom, 'A. Ashbury'],
      ['Dupont-Martin', marie, 'Ashbury-[REDACTED]'],
      ['Mrs Dupont-Martin', marie, 'Mrs Ashbury'],
      ['Dupont-Renewal', marie, 'Ashbury-Renewal'],
    ] as const) {
      expect(guide, example).toContain(`"${example}"`);
      expect(written(example, contact), example).toEqual({ oneLine: becomes, long: becomes });
    }
    // The same word, where the sentence says someone.
    expect(written('Long called', tom).long).toBe('Ashbury called');
    // Of someone else, without a title, it stays.
    expect(written('Dupont called', tom).long).toBe('Dupont called');
  });

  it('leaves in a one-line text alone an IP address, the digits in a row, the groups a code has and a first name that is a common word beside none that says someone', () => {
    for (const example of ['0612345678', '030 1234567', '612 345 678']) {
      expect(guide).toContain(`\`${example}\``);
      expect(written(example).oneLine, example).toBe(example);
      expect(written(example).long, example).not.toContain(example);
    }
    // An IP address, which takes in a long one the address of a machine that does not exist.
    expect(guide).toContain('an IP address, `[203.0.113.7]`,');
    expect(written('[203.0.113.7]')).toEqual({
      oneLine: '[203.0.113.7]',
      long: expect.stringMatching(
        /^\[(?!203\.0\.113\.7\])(?:192\.0\.2|198\.51\.100|203\.0\.113)\.\d+\]$/,
      ),
    });
    expect(written('Call Jane')).toEqual({ oneLine: 'Call Robin', long: 'Call Robin' });
    expect(written('Call jane')).toEqual({ oneLine: 'Call Robin', long: 'Call Robin' });
    expect(written('Bag jane')).toEqual({ oneLine: 'Bag jane', long: 'Bag Robin' });
    expect(redactShortText('Dean of Students', { digest: () => '', known: DEAN })).toBe(
      'Dean of Students',
    );
    expect(redactText('Dean of Students', { digest: () => '', known: DEAN })).toBe(
      'Robin of Students',
    );
    // Said beside them: a word that says phone, and the record's own website.
    expect(written('Tel 0612345678').oneLine).not.toContain('0612345678');
    expect(written('Mobile 0612345678').oneLine).not.toContain('0612345678');
    expect(written('See acme.example').oneLine).toBe('See [REDACTED]');
  });

  it('says so in the words of a clone in the mode everything', () => {
    expect(modeWords('everything').left).toBe(
      'in a text, the first or last name alone of someone the record is not about (but for a last ' +
        "name after a title such as Mrs), the name of someone whose record the run does not read, a user's " +
        'among them where it keeps the same owners, a ' +
        'postal address, a date and most links; in a one-line text, an IP address and a phone ' +
        'number written as digits in a row; an External ID or a unique field no rule names, named ' +
        'when personal data is found in it; and any field SandForge does not recognize',
    );
  });
});

/**
 * The tables of the page on masking that say which names of a text a run
 * replaces, which it leaves for someone to read again and which it leaves
 * without a word: each row is read by the engine and by the verification.
 */
describe('what the page says of the names read in a text, row by row', () => {
  const PEOPLE: ReadonlyArray<readonly [string | null, string]> = [
    ['Marie', 'Dupont'],
    ['Lucía', 'Ferrándiz Oquendo'],
    ['Conor', "O'Rourke"],
    ['Elif', 'Yıldırım'],
    [null, 'Astrid Lindqvist'],
    ['Odile & Marc', 'Vasseur'],
    ['Łukasz', 'Wiśniewski'],
    ['יעל', 'כהן'],
    ['伟', '王'],
    ['美咲', '田中'],
    ['Владимир', 'Зуев'],
    ['Help', 'Desk'],
    ['Ana', 'White'],
    ['Ana', 'Price'],
    ['Green', 'Field'],
    ['Nancy', 'Kesselring'],
    ['Jan', 'Novák'],
    ['Jan', 'Nowak'],
  ];
  const names = new RunNames();
  const verified = new PeopleOfTheRun(true);
  const ids = new Map<string, string>();
  for (const [at, [first, last]] of PEOPLE.entries()) {
    const id = `003${String(at + 1).padStart(12, '0')}AAA`;
    ids.set(last, id);
    names.addPerson({ id, first, last }, () => ({
      first: first === null ? null : 'Alex',
      last: 'Ashbury',
    }));
    verified.addPerson(id, first, last);
  }
  /** The record a text is about, for the rows that say whose; the others are about no one the run holds. */
  const recordOf = (whose: string): { ContactId: string } => {
    const theirs = /^(Marie Dupont|王伟|田中|Владимир|Help Desk|Ana White|Nancy)/.exec(whose)?.[1];
    const last = {
      'Marie Dupont': 'Dupont',
      王伟: '王',
      田中: '田中',
      Владимир: 'Зуев',
      'Help Desk': 'Desk',
      'Ana White': 'White',
      Nancy: 'Kesselring',
    }[theirs ?? ''];
    return { ContactId: ids.get(last ?? '') ?? '003000000000999AAA' };
  };
  const page = read('docs/modules/dataops.md');
  const section = page.slice(
    page.indexOf('### The names read in a text'),
    page.indexOf('### Masking in slices'),
  );
  /** The rows of each table: whom or what a row is about, and its examples. */
  const tables = section
    .split(/\n\s*\n/)
    .filter((block) => block.startsWith('|'))
    .map((table) =>
      table
        .trim()
        .split('\n')
        .slice(2)
        .map((row) => ({
          whose: row.split('|')[1]!.trim(),
          examples: Array.from(
            row.slice(row.indexOf('|', 1)).matchAll(/`([^`]+)`/g),
            ([, code]) => code!,
          ),
        })),
    );
  const [anywhere, aboutThem, listed, nowhere] = tables as [
    (typeof tables)[number],
    (typeof tables)[number],
    (typeof tables)[number],
    (typeof tables)[number],
  ];
  const readBy = (text: string, whose: string): { oneLine: string; long: string } => {
    const options = { names: names.around(recordOf(whose)), digest: () => 'a'.repeat(64) };
    return {
      oneLine: redactShortText(text, options),
      long: redactText(text, { ...options, machines: true }),
    };
  };

  it('has its four tables, each with its rows', () => {
    expect(tables.map((rows) => rows.length >= 6)).toEqual([true, true, true, true]);
    expect([...anywhere, ...aboutThem].every(({ examples }) => examples.length === 2)).toBe(true);
    expect([...listed, ...nowhere].every(({ examples }) => examples.length === 1)).toBe(true);
  });

  it.each([...anywhere, ...aboutThem].map((row) => [row.examples[0]!, row] as const))(
    'replaces, and finds where one is left: %s',
    (_text, { whose, examples: [text, becomes] }) => {
      expect(readBy(text!, whose)).toEqual({ oneLine: becomes, long: becomes });
      expect(verified.foundIn(text!, recordOf(whose)).size).toBeGreaterThan(0);
    },
  );

  it.each(listed.map((row) => [row.examples[0]!, row] as const))(
    'leaves, and lists to read again: %s',
    (_text, { whose, examples: [text] }) => {
      expect(readBy(text!, whose)).toEqual({ oneLine: text, long: text });
      expect(verified.foundIn(text!, recordOf(whose)).size).toBe(0);
      expect(verified.doubtsIn(text!, recordOf(whose)).size).toBeGreaterThan(0);
    },
  );

  it.each(nowhere.map((row) => [row.examples[0]!, row] as const))(
    'leaves, and lists nowhere: %s',
    (_text, { whose, examples: [text] }) => {
      expect(readBy(text!, whose)).toEqual({ oneLine: text, long: text });
      expect(verified.foundIn(text!, recordOf(whose)).size).toBe(0);
      expect(verified.doubtsIn(text!, recordOf(whose)).size).toBe(0);
    },
  );
});
