/**
 * What the pages and the command lines say a run that anonymizes replaces.
 *
 * "Every personal field is anonymized" was said of every clone an agent
 * starts, on the guide, both READMEs and in the tools themselves, when the
 * clone copied company names, most of each address and the texts: it is true
 * of the mode `everything` alone. And the pages that explained that mode
 * listed the first and last names of people among what it adds, which a run
 * without it replaces too, so that their readers took the names to be copied.
 *
 * What a clone replaces is held field by field in
 * `packages/extension/cli/mcpRealData.fields.test.ts`; its words are written
 * once, in `anonymizationWords.ts`, and held here to the pages.
 *
 * Run from the repo root: npx vitest run docs/anonymization-words.docs.test.ts
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  anonymizationWords,
  EVERYTHING_ADDS,
} from '../packages/extension/cli/anonymizationWords.js';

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

/** The pages that explain the mode `everything`, a paragraph of which names it once for all its sentences. */
const EXPLAIN_THE_MODE = new Set([
  'docs/faq.md',
  'docs/forge-reference.md',
  'docs/modules/autopilot.md',
  'docs/modules/dataops.md',
]);

/** Sync anonymizes in one way, every personal field, or not at all. */
const ONE_WAY = new Set(['docs/modules/sync.md']);

/** What names the mode, its flag, or the template and the framework that stand for it, by their label. */
const NAMES_THE_MODE =
  /everything|tpl-auto-personal|every_personal_field|\*\*Every personal field|Every personal field (?:\(automatic\)|anonymizes)|\[Every personal field\]/;

/** The sentences of `text` that promise every personal field outside the mode everything. */
function promises(text: string, by: 'sentence' | 'paragraph'): string[] {
  return text
    .split(/\n(?=\s*(?:[-*|#]|\d+\.|\n|$))/)
    .map(joined)
    .filter((paragraph) => !paragraph.trimStart().startsWith('#'))
    .flatMap((paragraph) =>
      paragraph
        .split(/(?<=[.;:])\s+/)
        .filter((sentence) => /every personal field/i.test(sentence))
        .filter((sentence) => !NAMES_THE_MODE.test(by === 'paragraph' ? paragraph : sentence)),
    );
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
  it.each(PAGES.filter((page) => !ONE_WAY.has(page)))(
    'promises every personal field of the mode everything alone, in %s',
    (page) => {
      expect(promises(read(page), EXPLAIN_THE_MODE.has(page) ? 'paragraph' : 'sentence')).toEqual(
        [],
      );
    },
  );

  it('catches the promises the pages made, and lets the mode have its own', () => {
    for (const said of [
      'Every personal field of a clone of the whole org is anonymized, always: no tool copies them.',
      'From a production org, every personal field is anonymized as well.',
      '| `clone_org_plan` | a dry run; every personal field is anonymized |',
    ]) {
      expect(promises(said, 'sentence'), said).toHaveLength(1);
    }
    expect(
      promises('In the mode `everything`, every personal field is anonymized.', 'sentence'),
    ).toEqual([]);
  });

  it("says on the MCP server's guide what each mode replaces and leaves, in the words of the tools", () => {
    const guide = joined(read('docs/mcp.md'));
    expect(guide).toContain(`**By default** (\`standard\`). ${anonymizationWords('standard')}`);
    expect(guide).toContain(
      '**With `anonymizeEverything: true`** (`everything`, `--anonymize-everything` on a ' +
        `terminal). ${anonymizationWords('everything')}`,
    );
  });

  it('tells an agent that company names, addresses and texts stay unless everything is asked for', () => {
    expect(read('packages/cli/AGENTS.md')).toContain(
      'company names, most of an address and texts stay as read unless ' +
        '`clone --anonymize-everything`: ask the person',
    );
    expect(read('packages/cli/skills/sandforge/SKILL.md')).toContain(
      'copies company names, most of each address and the texts as they are unless everything is ' +
        'asked for: ask the person which they want',
    );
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
