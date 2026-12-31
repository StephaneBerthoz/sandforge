/**
 * What a clone that anonymizes says it replaces, and what it copies as the
 * source holds it, by its mode: the one place these words are written, for
 * the lines and the question of the clone, the MCP server's tools and the
 * plan of an environment. Each said its own, and "every personal field" was
 * promised of a clone that copies account names, most of an address and the
 * texts as they are. No mode replaces them all: SandForge replaces what it
 * recognizes, by a field's name, its type and the org's classification, and
 * these words say what stays. `mcpRealData.fields.test.ts` holds them to what
 * a clone writes, field by field.
 */

import {
  ANONYMIZE_EVERYTHING_FLAG,
  personObjectsOf,
  personalFieldsFirst,
  type ForgeClassificationRead,
  type ForgeCopiedAsRead,
  type ForgeGraph,
  type ForgeGraphNode,
  type ForgeTemplateFields,
  type RunAnonymizationMode,
} from '@sandforge/shared';
import {
  everythingFieldNames,
  type EverythingCandidate,
} from '../src/modules/dataops/everyPersonalField.js';
import { choicesLeftLine } from '../src/modules/dataops/personalCheckboxes.js';
import { FieldsSeenEmpty } from '../src/modules/forge/fieldsHoldingNothing.js';
import { peopleByTheirFieldsLine } from '../src/modules/dataops/personObjects.js';
import { ownOptionWords } from './relayWords.js';

/** What a run in a mode replaces, and what it leaves. */
interface ModeWords {
  /** The personal data it replaces. */
  replaced: string;
  /** What may be personal and is copied as the source holds it. */
  left: string;
}

/** What a text keeps of the names of the run's own people, in a list of what stays. */
const NAME_ALONE_LEFT =
  'the first or last name alone of someone the record is not about (but for a last name after a ' +
  'title such as Mrs)';

const MODE_WORDS: Readonly<Record<RunAnonymizationMode, ModeWords>> = {
  standard: {
    replaced:
      "people's first and last names, emails, phone numbers, birthdates, a mailing or billing " +
      "street, any field named Street (a lead's, a work order's) and what the source org " +
      'classifies as personal',
    left:
      'account and company names, their websites, ticker symbols and D-U-N-S numbers, the name of ' +
      "an assistant, of an email's sender or on a quote, a name in a field such as " +
      'Spouse_Name__c, the Name of a custom object, the rest of the addresses, a birthdate in a ' +
      'field such as Born_On__c, the words typed in a phone field, such as "see Mrs Martin", a phone or an identity number in ' +
      'most Number fields, Mobile__c among them, every text whatever it holds, and any field ' +
      'SandForge does not recognize',
  },
  everything: {
    replaced:
      'the names of people and accounts, the Name of a custom object whose own fields say its ' +
      'records are people, emails, phone numbers, the words typed in a phone field, birthdates, addresses, websites, a phone, a social security, a passport, a card or ' +
      'a bank account number held in a Number field, ' +
      'what the source org classifies as personal, and, in texts, emails, phone numbers, the ' +
      'social security, identity, passport, card and bank account numbers that a word names or ' +
      'their check digits prove, the IP ' +
      "addresses of the long ones, the record's own names, the full names of the other people the " +
      'run copies or its records point at and the company the record is tied to',
    left:
      `in a text, ${NAME_ALONE_LEFT}, the ` +
      "name of someone whose record the run does not read, a user's among them where it keeps the " +
      'same owners, a postal address, a date and most links; in a one-line text, an IP address ' +
      'and a phone number written as digits in a row; an External ID or a unique field no rule ' +
      'names, named when personal data is found in it; and any field SandForge does not recognize',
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
  "account and company names, an assistant's name, a name in a field such as Spouse_Name__c, " +
  'the Name of a custom object whose own fields say its records are people, ' +
  "websites, the rest of most addresses, a person's number in a Number field such as Mobile__c " +
  'and a birthdate under a name such as Born_On__c';

/** What a clone in `mode` replaces, and what it copies as the source holds it. */
export function modeWords(mode: RunAnonymizationMode): ModeWords {
  return MODE_WORDS[mode];
}

/**
 * What a clone in `mode` does to personal data, in two or three short
 * sentences: what it replaces, what it copies as it is, and how to have
 * more of that replaced, or, in `everything`, what is left to read. Said
 * where a clone answers; before one is asked for, {@link briefWords}.
 *
 * @param everything - What asks for the rest, as its reader gives it: the
 *   flag on a terminal, the parameter of a tool.
 */
export function anonymizationWords(mode: RunAnonymizationMode, everything?: string): string {
  const { replaced, left } = MODE_WORDS[mode];
  const said = `Replaced in the fields SandForge recognizes: ${replaced}. Copied as they are: ${left}.`;
  if (mode === 'everything') return `${said} Read the texts before you share the copy.`;
  return everything === undefined ? said : `${said} ${everything} replaces most of those too.`;
}

/**
 * The same of a clone nobody asked more of, in the two sentences a tool's
 * description holds: an agent reads them at each call, and the dry run says
 * the rest.
 *
 * @param everything - What asks for more, as its reader gives it.
 */
export function briefWords(everything: string): string {
  return (
    "People's names, emails, phone numbers and birthdates are replaced in the fields SandForge " +
    'recognizes; account names, most of each address and every text are copied as they are. ' +
    `${everything} replaces most of those too, never all.`
  );
}

/** What of a run says which personal fields it copies: its mode, and the fields it leaves out. */
interface CopyingRun {
  anonymizationMode: RunAnonymizationMode;
  /** Per object, the fields it does not copy at all. */
  fieldExclusions: Readonly<Record<string, readonly string[]>>;
}

/**
 * The fields SandForge recognizes as personal that a run that anonymizes
 * copies as the source holds them, per object it writes: in `standard`, those
 * the mode `everything` would replace besides; in either, those discovery
 * named personal that its reader took out of the selection. An object with
 * none is left out, and none at all is no promise: a text of one line and a
 * field SandForge does not recognize are copied and not named here. Read from
 * the describes discovery read, of which none is asked again.
 *
 * @param graph - The graph the run executes.
 * @param fieldsOf - An object's fields, as the source describes them.
 */
export async function personalFieldsCopiedOf(
  graph: {
    readonly nodes: ReadonlyArray<
      Pick<ForgeGraphNode, 'objectApiName' | 'included' | 'piiFields' | 'anonymizeFields'>
    >;
    /** What the org classifies and the run copies: a checkbox, which `everything` unticks. */
    readonly classification?: Pick<ForgeClassificationRead, 'copied'>;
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
        ? [
            ...everythingFieldNames(objectApiName, await fieldsOf(objectApiName), named),
            ...(graph.classification?.copied ?? [])
              .filter((field) => field.objectApiName === objectApiName && field.kind === 'checkbox')
              .map((field) => field.fieldApiName),
          ]
        : [];
    const names = personalFieldsFirst(
      [...new Set([...named, ...besides])].filter((name) => !out.has(name.toLowerCase())).sort(),
    );
    if (names.length > 0) copied[objectApiName] = names;
  }
  return copied;
}

/** The graph of a clone, as far as it names the checkboxes that say what a person chose. */
interface ChoicesGraph {
  readonly nodes: ReadonlyArray<Pick<ForgeGraphNode, 'objectApiName' | 'included' | 'optOuts'>>;
  readonly classification?: Pick<ForgeClassificationRead, 'copied'>;
}

/**
 * The checkboxes that say what a person chose, an opt-out, a refusal or a
 * consent, that a run that anonymizes copies as the source holds them in
 * either mode, per object it writes: those discovery names by name or label,
 * and those the org classifies. An object with none is left out, as is a
 * field the run leaves out of its rows.
 */
export function optOutsCopiedOf(
  graph: ChoicesGraph,
  run: Pick<CopyingRun, 'fieldExclusions'>,
): Record<string, string[]> {
  const optOuts: Record<string, string[]> = {};
  for (const node of graph.nodes) {
    if (!node.included) continue;
    const out = new Set(
      (run.fieldExclusions[node.objectApiName] ?? []).map((name) => name.toLowerCase()),
    );
    const names = [
      ...new Set([...(node.optOuts ?? []), ...optOutsClassifiedOf(graph, node.objectApiName)]),
    ]
      .filter((name) => !out.has(name.toLowerCase()))
      .sort();
    if (names.length > 0) optOuts[node.objectApiName] = names;
  }
  return optOuts;
}

/** The checkboxes of an object that say what a person chose and that the org classifies. */
function optOutsClassifiedOf({ classification }: ChoicesGraph, objectApiName: string): string[] {
  return (classification?.copied ?? [])
    .filter((field) => field.objectApiName === objectApiName && field.kind === 'optOut')
    .map((field) => field.fieldApiName);
}

/** `Object.Field` of a list per object, in the order of the objects. */
export function fieldPathsOf(fields: Readonly<Record<string, readonly string[]>>): string[] {
  return Object.entries(fields)
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([object, names]) => names.map((name) => `${object}.${name}`));
}

/** What a clone that anonymizes copies as the source holds it, of its graph and its choices. */
export async function cloneAnonymizationOf(
  graph: Parameters<typeof personalFieldsCopiedOf>[0] &
    ChoicesGraph & { readonly nodes: Parameters<typeof personObjectsOf>[0] },
  fieldsOf: Parameters<typeof personalFieldsCopiedOf>[1],
  run: CopyingRun,
): Promise<CloneAnonymization> {
  const optOuts = optOutsCopiedOf(graph, run);
  const copied = await personalFieldsCopiedOf(graph, fieldsOf, run);
  const personObjects = personObjectsOf(graph.nodes, run.fieldExclusions);
  return {
    mode: run.anonymizationMode,
    copied,
    ...(Object.keys(copied).length > 0 ? { seen: new FieldsSeenEmpty(copied) } : {}),
    ...(Object.keys(optOuts).length > 0 ? { optOuts } : {}),
    ...(personObjects.length > 0 ? { personObjects } : {}),
  };
}

/**
 * What `--json` says of the fields a clone copies as they are: their names,
 * by object, and, once the run has read its rows, those no row it read held
 * anything in, which whoever names a few of them names last. And the objects
 * whose `Name` it replaces as a person's, by their own fields.
 */
export function personalFieldsCopiedJson(anonymization: CloneAnonymization | undefined): {
  personalFieldsCopied?: CloneAnonymization['copied'];
  personalFieldsEmpty?: Record<string, string[]>;
  personObjects?: readonly string[];
} {
  if (!anonymization) return {};
  const personalFieldsEmpty = anonymization.seen?.empty() ?? {};
  return {
    personalFieldsCopied: anonymization.copied,
    ...(Object.keys(personalFieldsEmpty).length > 0 ? { personalFieldsEmpty } : {}),
    ...(anonymization.personObjects ? { personObjects: anonymization.personObjects } : {}),
  };
}

/**
 * The lines of {@link cloneAnonymizationOf}: the fields it copies as they are,
 * in one line the checkboxes that say what a person chose, but for those the
 * lines of the org's classification have named already, and the objects whose
 * `Name` it replaces as a person's.
 */
export function cloneAnonymizationLines(
  graph: ChoicesGraph,
  anonymization: CloneAnonymization,
  run: { source: string },
): string[] {
  const byName = Object.entries(anonymization.optOuts ?? {}).map(([object, names]) => {
    const said = new Set(optOutsClassifiedOf(graph, object));
    return [object, names.filter((name) => !said.has(name))] as const;
  });
  return [
    ...copiedFieldsLines(anonymization, run),
    ...choicesLeftLine(fieldPathsOf(Object.fromEntries(byName))),
    ...peopleByTheirFieldsLine(anonymization.personObjects ?? []),
  ];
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
  /** What the rows the run read hold of them, or not: {@link personalFieldsCopiedJson}. */
  seen?: FieldsSeenEmpty;
  /**
   * The checkboxes that say what a person chose, which no mode unticks:
   * {@link optOutsCopiedOf}. Absent when it copies none.
   */
  optOuts?: Readonly<Record<string, readonly string[]>>;
  /**
   * The objects whose `Name` it replaces as a person's, by their own fields:
   * {@link personObjectsOf}. Absent when there is none.
   */
  personObjects?: readonly string[];
  /** Of a run `--resume` takes up, what the records already written hold as the source does. */
  copiedAsReadBefore?: ForgeCopiedAsRead;
}

/** The template whose lists of fields a clone sets aside. */
export interface FieldsSetAside {
  /** Its name. */
  template: string;
  /** The lists it holds, by object: what a run of a version before 1.96.0 was held to. */
  fields: readonly ForgeTemplateFields[];
  /** Set when they name no field SandForge recognizes: set aside in either mode. */
  namesNone?: true;
  /** What asks for everything of the run; none when the template does, saved in that mode. */
  askedBy: readonly string[];
}

/** What such a clone says of these lists, among the choices the template brings. */
export function fieldsSetAsideLine({
  template,
  fields,
  namesNone,
  askedBy,
}: FieldsSetAside): string {
  const objects = [...new Set(fields.map((entry) => entry.objectApiName))].join(', ');
  if (namesNone) {
    return (
      `  fields to anonymize: the template "${template}" lists on ${objects} no field SandForge ` +
      'recognizes as personal: its lists are set aside, and the run anonymizes there those it ' +
      'recognizes.'
    );
  }
  return (
    `  fields to anonymize: the list the template "${template}" holds for ${objects} is set ` +
    'aside, everything being asked for: the run anonymizes there what SandForge recognizes as ' +
    'personal.' +
    `${askedBy.length === 0 ? '' : ` Without ${askedBy.join(' and ')}, that list applies.`}`
  );
}

/**
 * The fields a clone anonymizes, per object it writes: those discovery named
 * personal on each node in the run's mode, the fields the source org
 * classifies among them. A dry run said "anonymize: on" and named the
 * classified fields alone, so a clone into a client's org could not show what
 * it anonymized, nor what the mode everything added.
 */
export function anonymizedFieldsOf(graph: Pick<ForgeGraph, 'nodes'>): Record<string, string[]> {
  const fields: Record<string, string[]> = {};
  for (const node of graph.nodes) {
    if (!node.included) continue;
    const names = [...new Set(node.anonymizeFields ?? [])].sort();
    if (names.length > 0) fields[node.objectApiName] = names;
  }
  return fields;
}

/** The line a clone that anonymizes says of {@link anonymizedFieldsOf}: how many, of which objects. */
export function anonymizedFieldsLine(fields: Record<string, string[]>): string {
  const objects = Object.entries(fields).sort(
    ([a, x], [b, y]) => y.length - x.length || a.localeCompare(b),
  );
  const total = objects.reduce((sum, [, names]) => sum + names.length, 0);
  if (total === 0)
    return 'anonymizes no field: discovery named none personal on the objects it writes';
  return (
    `anonymizes ${total} field(s) of ${objects.length} object(s) it writes: ` +
    `${objects.map(([object, names]) => `${object} ${names.length}`).join(', ')} (--json names each)`
  );
}

/**
 * The fields such a clone anonymizes that the template does not list, by the
 * objects it lists: those a person who saved it may have taken out to be
 * copied as they are, and those the run it was saved from never named. None of
 * a template that names no field, whose line says it, nor of a clone that sets
 * no list aside.
 *
 * @param anonymized - The fields the clone anonymizes, by object.
 */
export function fieldsNotListedLines(
  setAside: FieldsSetAside | undefined,
  anonymized: Readonly<Record<string, readonly string[]>>,
): string[] {
  if (!setAside || setAside.namesNone) return [];
  const { template, fields } = setAside;
  const objects = fields.flatMap(({ objectApiName, fieldNames }) => {
    const names = (anonymized[objectApiName] ?? []).filter((name) => !fieldNames.includes(name));
    return names.length > 0 ? [`  ${objectApiName}: ${names.join(', ')}`] : [];
  });
  if (objects.length === 0) return [];
  return [`among them, those the template "${template}" does not list:`, ...objects];
}

/**
 * The line a clone that anonymizes says of the fields it copies as they are,
 * before it reads a row; none when it copies none. It names the option that
 * has them replaced too, those a template's list leaves out among them.
 */
export function copiedFieldsLines(
  { mode, copied }: CloneAnonymization,
  run: { source: string },
): string[] {
  const objects = Object.entries(copied).sort(
    ([a, x], [b, y]) => y.length - x.length || a.localeCompare(b),
  );
  if (objects.length === 0) return [];
  const more =
    mode === 'standard' ? `; ${ownOptionWords(ANONYMIZE_EVERYTHING_FLAG)} replaces them too` : '';
  return [
    `copies as ${run.source} holds them ${countWords(copied)} it recognizes as personal: ` +
      `${objects.map(([object, names]) => `${object} ${names.length}`).join(', ')} (--json ` +
      `names each)${more}`,
  ];
}

/** What a clone copies as it is and names nowhere, whatever its mode: what it does not recognize. */
const NOT_RECOGNIZED = 'any field SandForge does not recognize';

/**
 * What the question of a clone of the whole org says of personal data, for
 * whoever answers it: what is replaced, and what is not. It said "no
 * personal field copied as it is" of a clone that copied the name of every
 * account, and "every personal field anonymized" of one that copied the
 * names on its quotes.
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
      : 'every field copied as it is, none recognized as personal';
  }
  const { mode, copied, optOuts = {} } = anonymization;
  const left = Object.keys(copied).length > 0;
  const chosen = Object.values(optOuts).flat().length;
  const choices = chosen > 0 ? `${chosen} checkbox(es) that say what a person chose, ` : '';
  if (mode === 'everything') {
    return (
      'names, emails, phone numbers, addresses and texts anonymized in the fields SandForge ' +
      `recognizes${left ? `, but for ${countWords(copied)} left out of the selection` : ''}; ` +
      `copied as they are: ${choices}in a text, ${NAME_ALONE_LEFT} and the name of someone whose ` +
      'record the clone does not read, and ' +
      NOT_RECOGNIZED
    );
  }
  return (
    "people's names, emails and phone numbers anonymized in the fields SandForge recognizes; " +
    `copied as they are: ${left ? `${countWords(copied)} such as account names, addresses and long texts, ` : ''}${choices}` +
    `every text of one line, and ${NOT_RECOGNIZED}`
  );
}

/** The same of the objects a run writes rows of alone, as its plan counts them. */
export function anonymizationOfPlan(
  anonymization: CloneAnonymization | undefined,
  objects: ReadonlyArray<{ objectApiName: string; rows: number }>,
): CloneAnonymization | undefined {
  if (anonymization === undefined) return undefined;
  const written = new Set(objects.flatMap((o) => (o.rows > 0 ? [o.objectApiName] : [])));
  const ofWritten = (fields: Readonly<Record<string, readonly string[]>>) =>
    Object.fromEntries(Object.entries(fields).filter(([object]) => written.has(object)));
  const optOuts = ofWritten(anonymization.optOuts ?? {});
  const personObjects = (anonymization.personObjects ?? []).filter((o) => written.has(o));
  return {
    mode: anonymization.mode,
    copied: ofWritten(anonymization.copied),
    ...(Object.keys(optOuts).length > 0 ? { optOuts } : {}),
    ...(personObjects.length > 0 ? { personObjects } : {}),
  };
}

/** What a clone in `standard` says of the texts, which a replay does not do. */
const EVERY_TEXT = 'every text whatever it holds';

/**
 * What a replay of a checkpoint that masks does to personal data, by its
 * mode: the words of a clone, but that a replay redacts the long texts in
 * `standard` too. One of a single line is read in `everything` alone.
 *
 * @param everything - What asks for the rest, as its reader gives it.
 */
export function replayMaskingWords(mode: RunAnonymizationMode, everything?: string): string {
  const said = anonymizationWords(mode, everything);
  return mode === 'standard'
    ? `${said.replace(EVERY_TEXT, 'every text of one line')} The long texts are redacted.`
    : said;
}
