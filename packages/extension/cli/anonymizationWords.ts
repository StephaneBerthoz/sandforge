/**
 * What a clone that anonymizes says it replaces, and what it copies as the
 * source holds it, by its mode: the one place these words are written, for
 * the lines and the question of the clone, the MCP server's tools and the
 * plan of an environment. Each said its own, and "every personal field" was
 * promised of a clone that copies company names, most of an address and the
 * texts as they are. `mcpRealData.fields.test.ts` holds them to what a clone
 * writes, field by field.
 */

import {
  ANONYMIZE_EVERYTHING_FLAG,
  type ForgeGraphNode,
  type RunAnonymizationMode,
} from '@sandforge/shared';
import {
  everythingFieldNames,
  type EverythingCandidate,
} from '../src/modules/dataops/everyPersonalField.js';
import { ownOptionWords } from './relayWords.js';

/** What a run in a mode replaces, and what it leaves. */
interface ModeWords {
  /** The personal data it replaces. */
  replaced: string;
  /** What may be personal and is copied as the source holds it. */
  left: string;
}

const MODE_WORDS: Readonly<Record<RunAnonymizationMode, ModeWords>> = {
  standard: {
    replaced:
      'the first and last names of people, email addresses, phone numbers, birthdates, the ' +
      'street of a mailing or billing address, and the fields the source org classifies as ' +
      'personal',
    left:
      'company names, the name of an assistant, the rest of the addresses, and texts such as a ' +
      'description or a comment, with the names, emails and phone numbers typed in them',
  },
  everything: {
    replaced:
      'the names of people and companies, email addresses, phone numbers, birthdates, standard ' +
      'addresses, the fields the source org classifies as personal, and, in the texts, the ' +
      "email addresses, the phone numbers and the record's own names",
    left:
      "websites, custom address fields, and names typed in a text unless they are the record's " +
      "own: a contact's name in a case stays",
  },
};

/**
 * The fields the mode `everything` replaces besides those the detector names
 * and those the org classifies, the texts aside: a replay redacts those in
 * either mode. The first and last names of people are not among them: the
 * detector names them, and a list that began with them had its readers take
 * a run in `standard` to copy them.
 */
export const EVERYTHING_ADDS =
  "company names, an assistant's name, every part of an address and a birthdate under another name";

/** What a clone in `mode` replaces, and what it copies as the source holds it. */
export function modeWords(mode: RunAnonymizationMode): ModeWords {
  return MODE_WORDS[mode];
}

/**
 * What a clone in `mode` does to personal data, in two or three short
 * sentences: what it replaces, what it copies as it is, and how to have
 * that replaced too, or, in `everything`, what is left to read.
 *
 * @param everything - What asks for the rest, as its reader gives it: the
 *   flag on a terminal, the parameter of a tool.
 */
export function anonymizationWords(mode: RunAnonymizationMode, everything?: string): string {
  const { replaced, left } = MODE_WORDS[mode];
  const said = `Replaced: ${replaced}. Copied as they are: ${left}.`;
  if (mode === 'everything') return `${said} Read the texts before you share the copy.`;
  return everything === undefined ? said : `${said} ${everything} replaces those too.`;
}

/** What of a run says which personal fields it copies: its mode, and the fields it leaves out. */
interface CopyingRun {
  anonymizationMode: RunAnonymizationMode;
  /** Per object, the fields it does not copy at all. */
  fieldExclusions: Readonly<Record<string, readonly string[]>>;
}

/**
 * The fields that may hold personal data a run that anonymizes copies as the
 * source holds them, per object it writes: in `standard`, those the mode
 * `everything` would replace besides; in either, those discovery named
 * personal that its reader took out of the selection. An object with none is
 * left out. Read from the describes discovery read, of which none is asked
 * again.
 *
 * @param graph - The graph the run executes.
 * @param fieldsOf - An object's fields, as the source describes them.
 */
export async function personalFieldsCopiedOf(
  graph: {
    readonly nodes: ReadonlyArray<
      Pick<ForgeGraphNode, 'objectApiName' | 'included' | 'piiFields' | 'anonymizeFields'>
    >;
  },
  fieldsOf: (objectApiName: string) => Promise<readonly EverythingCandidate[]>,
  run: CopyingRun,
): Promise<Record<string, string[]>> {
  const copied: Record<string, string[]> = {};
  for (const { objectApiName, included, piiFields, anonymizeFields } of graph.nodes) {
    if (!included) continue;
    const named = [...new Set([...piiFields, ...anonymizeFields])];
    const out = new Set(
      [...anonymizeFields, ...(run.fieldExclusions[objectApiName] ?? [])].map((name) =>
        name.toLowerCase(),
      ),
    );
    const besides =
      run.anonymizationMode === 'standard'
        ? everythingFieldNames(objectApiName, await fieldsOf(objectApiName), named)
        : [];
    const names = [...named, ...besides].filter((name) => !out.has(name.toLowerCase())).sort();
    if (names.length > 0) copied[objectApiName] = names;
  }
  return copied;
}

/** How many fields of how many objects {@link personalFieldsCopiedOf} named. */
function countWords(copied: Readonly<Record<string, readonly string[]>>): string {
  const objects = Object.values(copied);
  const fields = objects.reduce((sum, names) => sum + names.length, 0);
  return `${fields} field(s) of ${objects.length} object(s)`;
}

/** What a clone that anonymizes knows of its anonymization, once its graph is read. */
export interface CloneAnonymization {
  mode: RunAnonymizationMode;
  /** The fields it copies as they are: {@link personalFieldsCopiedOf}. */
  copied: Readonly<Record<string, readonly string[]>>;
}

/**
 * The line a clone that anonymizes says of the fields it copies as they are,
 * before it reads a row; none when it copies none. It names the option that
 * has them replaced too, but where a template chose the fields itself.
 */
export function copiedFieldsLines(
  { mode, copied }: CloneAnonymization,
  run: { source: string; anonymizeFields?: unknown },
): string[] {
  const objects = Object.entries(copied).sort(
    ([a, x], [b, y]) => y.length - x.length || a.localeCompare(b),
  );
  if (objects.length === 0) return [];
  const more =
    mode === 'standard' && run.anonymizeFields === undefined
      ? `; ${ownOptionWords(ANONYMIZE_EVERYTHING_FLAG)} replaces them too`
      : '';
  return [
    `copies ${countWords(copied)} that may hold personal data as ${run.source} holds them: ` +
      `${objects.map(([object, names]) => `${object} ${names.length}`).join(', ')} (--json ` +
      `names each)${more}`,
  ];
}

/**
 * What the question of a clone of the whole org says of personal data, for
 * whoever answers it: what is replaced, and how much is not. It said "no
 * personal field copied as it is" of a clone that copied the name of every
 * account.
 *
 * @param asIs - The personal fields it does not anonymize, by its gate: every
 *   one with `--no-anonymize`.
 * @param anonymization - Its mode and what it copies besides; absent when it
 *   does not anonymize.
 */
export function personalDataWords(
  asIs: ReadonlyArray<{ fields: readonly string[] }>,
  anonymization: CloneAnonymization | undefined,
): string {
  if (anonymization === undefined) {
    const fields = asIs.reduce((sum, { fields: names }) => sum + names.length, 0);
    return fields > 0
      ? `${fields} personal field(s) of ${asIs.length} object(s) copied as they are`
      : 'no personal field copied as it is';
  }
  const { mode, copied } = anonymization;
  const left = Object.keys(copied).length > 0;
  if (mode === 'everything') {
    return (
      'every personal field anonymized, company names, addresses and texts among them' +
      (left ? `, but for ${countWords(copied)} left out of the selection` : '') +
      "; a name typed in a text stays unless it is the record's own"
    );
  }
  return left
    ? `names, emails and phone numbers of people anonymized; ${countWords(copied)} copied as ` +
        `they are: ${MODE_WORDS.standard.left}`
    : 'no personal field copied as it is';
}

/** The same of the objects a run writes rows of alone, as its plan counts them. */
export function anonymizationOfPlan(
  anonymization: CloneAnonymization | undefined,
  objects: ReadonlyArray<{ objectApiName: string; rows: number }>,
): CloneAnonymization | undefined {
  if (anonymization === undefined) return undefined;
  const written = new Set(objects.flatMap((o) => (o.rows > 0 ? [o.objectApiName] : [])));
  return {
    mode: anonymization.mode,
    copied: Object.fromEntries(
      Object.entries(anonymization.copied).filter(([object]) => written.has(object)),
    ),
  };
}
