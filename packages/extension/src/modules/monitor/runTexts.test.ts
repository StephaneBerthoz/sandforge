import path from 'node:path';
import ts from 'typescript';
import { beforeAll, describe, expect, it } from 'vitest';
import { runLineWordings, syncOperationWordings } from '@sandforge/shared';
import { textsWritten, type TextSink, type TextWritten } from '../../test/textsWritten.js';
import { wordedIn } from '../../test/wordedTexts.js';

/** What Live Operations calls a run, and the step it is at: every module hands them here. */
const SAID_OF_A_RUN: readonly TextSink[] = [
  { of: 'LiveOperationTracker.register', argument: 2 },
  { of: 'LiveOperationTracker.updateProgress', argument: 4 },
  { of: 'sendOperationProgress', argument: 5 },
];

/** An org's own words, and the notes under a refused row, which `row-notes.ts` words. */
const NOT_OF_A_LINE: ReadonlySet<string> = new Set([
  'extractErrorMessage',
  'codeAndMessage',
  'errors',
]);

/** What no line says in the panel, by why. A text of these that is worded or gone is taken off. */
const NOT_SAID: Readonly<Record<string, readonly string[]>> = {
  'the page of the run draws no step, and Live Operations is given none of these': [
    'Validating template and building plan',
    'Seed complete',
    'Simulation complete',
    'Sync complete',
  ],
  'a key the deployment panel words, as `compare.deployment.progress`': [
    'retrieve',
    'tests',
    'components',
  ],
  "a combination of a selection, named by its configuration's own words": ['edge:<>'],
  'why a row failed, which the run’s result says beside it': [
    '<> names the owner of its opportunity, whose owner in the target could not be read.',
    '<> names a user the target has no counterpart of: a team member and a split go in for the ' +
      "opportunity's owner, which is the owner of its copy in the target, for a user an owner " +
      'mapping gives, or for a user of the same id the target holds active.',
    '<> names <>, which the target holds no active one of by that name: sent without it, the ' +
      'split would go in as one of the Revenue type.',
    'a split type',
    'the split type <>',
  ],
  'a mark a record is kept under, which no line is made of': [
    'the source does not hold it',
    "the source holds it outside its object's filter",
  ],
  'said of a Sync, whose results are worded by `sync-notes.ts`': [
    ' in full, as a delta run reads only what changed: "Run full next time" beside the ' +
      'configuration, or its mode set to full',
  ],
  'said of a Sync or an Autopilot run, whose results name the field it emptied': [
    'emptied by the anonymization',
  ],
  "said of a Seed's preview, as the summary of what the platform writes": [
    'the relations of the users invited',
  ],
  'said by the page of Autopilot, which maps no record type': [
    '<> <> record type <>, which is inactive in the source org: the run matches only the active ' +
      'record types of the two orgs, by API name. Activate record type <> on <> in the source ' +
      'org, with one of that API name active in the target org.',
  ],
};

const EXTENSION = path.resolve(__dirname, '../../..').replaceAll('\\', '/');
const SHARED = path.posix.join(EXTENSION, '../shared/src');

/** The extension's program, what it takes of the shared package read from its sources. */
function programOfTheExtension(): ts.Program {
  const file = `${EXTENSION}/tsconfig.json`;
  const { config } = ts.readConfigFile(file, ts.sys.readFile);
  const { fileNames, options } = ts.parseJsonConfigFileContent(config, ts.sys, EXTENSION);
  return ts.createProgram(fileNames, {
    ...options,
    noEmit: true,
    rootDir: undefined,
    paths: { '@sandforge/shared': [`${SHARED}/index.ts`] },
  });
}

const isASource = (file: string): boolean =>
  (file.startsWith(`${EXTENSION}/src/`) || file.startsWith(`${SHARED}/`)) &&
  !file.startsWith(`${EXTENSION}/src/test/`) &&
  !file.endsWith('.test.ts');

describe('the lines the modules write of a run', () => {
  let texts: readonly TextWritten[] = [];
  beforeAll(() => {
    texts = textsWritten(programOfTheExtension(), SAID_OF_A_RUN, isASource, NOT_OF_A_LINE);
  }, 300_000);

  it('are read to their last note, through the functions that word it', () => {
    const read = texts.map(({ words }) => words.join('<>'));
    expect(read).toEqual(
      expect.arrayContaining([
        'Loading frozen dataset',
        '[dry-run] <>: <> <> would be copied (<>)',
        '<> may not be left empty, and names a <> record left aside',
        'held back, naming a user the target has nobody for (--owners same finds one of the same ' +
          'username, --owner-map gives another)',
      ]),
    );
  });

  it('are each worded for the panel, but those no line says', () => {
    const isWorded = wordedIn([...runLineWordings(), ...syncOperationWordings()]);
    const unworded = new Map(
      texts.flatMap(({ words, at }) => (isWorded(words) ? [] : [[words.join('<>'), at] as const])),
    );
    const known = new Set(Object.values(NOT_SAID).flat());
    const bare = [...unworded]
      .filter(([text]) => !known.has(text))
      .map(([text, at]) => `${at.replace(`${EXTENSION}/`, '')} says "${text}"`);
    expect(
      bare,
      'Live Operations says these in English in every language: give each a wording in ' +
        'packages/shared/src/utils/run-line-notes.ts (or run-operations.ts for a whole line), ' +
        'its words in the six languages, and an example in runWords.test.ts',
    ).toEqual([]);
    expect(
      [...known].filter((text) => !unworded.has(text)),
      'worded, or said no more',
    ).toEqual([]);
  });
});
