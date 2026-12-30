/**
 * The personal fields of a clone `--resume` takes up, against those its first
 * part anonymized.
 *
 * Before 1.96.0, a clone asked to anonymize everything was held to the fields
 * its template listed, or SandForge named fewer of them: what it wrote holds
 * the others as the source does. Its journal says what its graph selected.
 * Taken up, it anonymizes them in what it has left to write, and says, by
 * object, those the target already holds as they were read.
 */
import type {
  ForgeConfig,
  ForgeCopiedAsRead,
  ForgeFieldsAnonymized,
  ForgeGraph,
} from '@sandforge/shared';
import type {
  ForgeRunJournal,
  ForgeRunResumeHead,
} from '../../src/modules/forge/ForgeRunJournal.js';
import type { ForgeRunStore } from '../../src/modules/forge/ForgeRunStore.js';
import { sameRunSetup } from '../../src/modules/forge/runFingerprint.js';
import type { CloneAnonymization, FieldsSetAside } from '../anonymizationWords.js';
import { commandOf, typedWord } from '../invocation.js';

/** What of a journal's head says how its run was begun. */
type BegunRun = Pick<ForgeRunResumeHead, 'fingerprint' | 'startedWith'>;

/**
 * The graph a version before 1.96.0 began the run with, when it anonymized;
 * nothing for a run whose fields were read for it (`ForgeGraph.leftAsChosen`).
 */
function graphBegunBefore(head: Pick<BegunRun, 'startedWith'>): ForgeGraph | undefined {
  const { config, graph } = head.startedWith ?? {};
  return config?.anonymizePII === true && graph?.leftAsChosen !== true ? graph : undefined;
}

/** The fields each object of `graph` anonymizes, by its name. */
function selectedIn(graph: Pick<ForgeGraph, 'nodes'>): Map<string, readonly string[]> {
  return new Map(graph.nodes.map((node) => [node.objectApiName, node.anonymizeFields ?? []]));
}

/**
 * Whether the run `head` began is the one `graph` and `setup` make: the same
 * by its fingerprint or, of one begun before 1.96.0, the same but for personal
 * fields it did not anonymize and this one does. A field it anonymized and
 * this one would copy as read makes another run.
 *
 * @param setAside - The template whose lists of fields this run sets aside:
 *   that version held the run to them, and its setup names them.
 */
export function takesUpItsSetup(
  head: BegunRun,
  graph: ForgeGraph,
  setup: unknown,
  setAside?: Pick<FieldsSetAside, 'fields'>,
): boolean {
  if (sameRunSetup(head.fingerprint, graph, setup)) return true;
  const begun = graphBegunBefore(head);
  if (!begun) return false;
  const selected = selectedIn(begun);
  const widened = graph.nodes.every(({ objectApiName, anonymizeFields }) =>
    (selected.get(objectApiName) ?? []).every((field) => anonymizeFields.includes(field)),
  );
  if (!widened) return false;
  const asBegun: ForgeGraph = {
    ...graph,
    nodes: graph.nodes.map((node) => ({
      ...node,
      anonymizeFields: [...(selected.get(node.objectApiName) ?? node.anonymizeFields)],
    })),
  };
  const heldToThem = setAside ? [{ ...Object(setup), anonymizeFields: setAside.fields }] : [];
  return [setup, ...heldToThem].some((one) => sameRunSetup(head.fingerprint, asBegun, one));
}

/** What a run was set up with, as much as says which fields it anonymizes. */
interface FieldsOfRun {
  graph: Pick<ForgeGraph, 'nodes'>;
  config?: Pick<ForgeConfig, 'anonymizePII'>;
}

/**
 * The personal fields the run `head` began and the run `now` do not both
 * anonymize, as a refused resume names what differs: the fingerprint holds
 * them, and the line said that what differed was in none of what the journal
 * keeps. None when one of the two anonymizes nothing, which is said of its
 * options. Those a run begun before 1.96.0 left are no reason to refuse it
 * ({@link takesUpItsSetup}): named, seventy of them hid the one that is.
 */
export function anonymizedOtherwiseWords(
  head: Pick<BegunRun, 'startedWith'>,
  now: FieldsOfRun,
): string[] {
  const then = head.startedWith;
  if (!then?.config.anonymizePII || !now.config?.anonymizePII) return [];
  const was = selectedIn(then.graph);
  const is = selectedIn(now.graph);
  const more = (one: typeof was, than: typeof was): string[] =>
    [...one].flatMap(([object, fields]) =>
      than.has(object)
        ? fields
            .filter((field) => !than.get(object)?.includes(field))
            .map((field) => `${object}.${field}`)
        : [],
    );
  const onlyThen = more(was, is);
  const onlyNow = graphBegunBefore(head) ? [] : more(is, was);
  return [
    ...(onlyThen.length > 0
      ? [`it anonymized ${onlyThen.join(', ')}, which this one copies as read`]
      : []),
    ...(onlyNow.length > 0
      ? [`this one anonymizes ${onlyNow.join(', ')}, which it copied as read`]
      : []),
  ];
}

/**
 * Per object the run `head` began wrote records of, the personal fields this
 * run anonymizes and that part did not; nothing when there is none. Its
 * journal does not say which part wrote which field: past the first, a later
 * part may have anonymized them (`unsure`).
 */
export function copiedAsReadBefore(
  head: BegunRun,
  store: Pick<ForgeRunStore, 'mappings' | 'partCount'>,
  graph: ForgeGraph,
  { fieldExclusions }: Pick<ForgeConfig, 'fieldExclusions'> = {},
): ForgeCopiedAsRead | undefined {
  const begun = graphBegunBefore(head);
  if (!begun) return undefined;
  const nodes = new Map(begun.nodes.map((node) => [node.objectApiName, node]));
  const fields = new Map<string, string[]>();
  for (const { objectApiName, anonymizeFields, piiFieldFacts } of graph.nodes) {
    const then = nodes.get(objectApiName);
    // An object of which its graph said nothing had its fields named as it was written.
    if (!then || !(then.fieldCount > 0 || then.piiFields.length > 0)) continue;
    const out = new Set([...then.anonymizeFields, ...(fieldExclusions?.[objectApiName] ?? [])]);
    const copied = anonymizeFields.filter(
      (field) => !out.has(field) && piiFieldFacts?.[field]?.computed !== true,
    );
    if (copied.length > 0) fields.set(objectApiName, copied.sort());
  }
  if (fields.size === 0) return undefined;
  const objects = new Map<string, ForgeFieldsAnonymized>();
  for (const { kind, objectApiName = '' } of store.mappings()) {
    const copied = fields.get(objectApiName);
    if (kind === 'existing' || copied === undefined) continue;
    objects.set(objectApiName, { objectApiName, fields: copied });
    if (objects.size === fields.size) break;
  }
  if (objects.size === 0) return undefined;
  return {
    objects: [...objects.values()].sort((a, b) => a.objectApiName.localeCompare(b.objectApiName)),
    ...(store.partCount > 1 ? { unsure: true as const } : {}),
  };
}

/** {@link copiedAsReadBefore} of the run whose journal is at `journal`, which is read and let go. */
export async function copiedBefore(
  journals: Pick<ForgeRunJournal, 'headAt' | 'openAt'>,
  journal: string,
  graph: ForgeGraph,
  config: Pick<ForgeConfig, 'fieldExclusions'>,
): Promise<ForgeCopiedAsRead | undefined> {
  const begun = (await journals.headAt(journal))?.resume;
  if (!begun) return undefined;
  const store = journals.openAt(journal);
  try {
    return copiedAsReadBefore(begun, store, graph, config);
  } finally {
    store.close();
  }
}

/** The lines a clone says of {@link copiedAsReadBefore}, before it reads or writes a record. */
export function copiedBeforeLines(
  { objects, unsure }: ForgeCopiedAsRead,
  run: { source: string; target: string },
  journal: string,
): string[] {
  return [
    `the records this run has already written to ${run.target} ${unsure ? 'may hold' : 'hold'} these ` +
      `personal fields as ${run.source} holds them; it anonymizes them in what it has left to write:`,
    ...objects.map(({ objectApiName, fields }) => `  ${objectApiName}: ${fields.join(', ')}`),
    `to put those records right: ${commandOf('clone')} --remove ${typedWord(journal)} --target ` +
      `${typedWord(run.target)} deletes what the run created, then run the clone again; or mask ` +
      'them in place, in DataOps',
  ];
}

/** The clone that takes a run up, as {@link copiedBeforeSaid} reads it. */
interface CloneTakingUp {
  journals: Pick<ForgeRunJournal, 'headAt' | 'openAt'>;
  journal: string;
  graph: ForgeGraph;
  config: Pick<ForgeConfig, 'fieldExclusions'>;
  run: { source: string; target: string };
}

/**
 * {@link copiedBeforeLines} of the clone `taking`, once {@link copiedBefore}
 * is kept on its `anonymization` for its JSON to say; no line when it copied
 * none of them, or anonymizes nothing.
 */
export async function copiedBeforeSaid(
  { journals, journal, graph, config, run }: CloneTakingUp,
  anonymization: CloneAnonymization | undefined,
): Promise<string[]> {
  if (!anonymization) return [];
  const before = await copiedBefore(journals, journal, graph, config);
  if (!before) return [];
  anonymization.copiedAsReadBefore = before;
  return copiedBeforeLines(before, run, journal);
}

/** The same as `--json` says it, beside what the run copies: nothing for a run that takes none up. */
export function copiedBeforeJson(anonymization: CloneAnonymization | undefined): {
  copiedAsReadBefore?: ForgeCopiedAsRead;
} {
  const copiedAsReadBefore = anonymization?.copiedAsReadBefore;
  return copiedAsReadBefore ? { copiedAsReadBefore } : {};
}
