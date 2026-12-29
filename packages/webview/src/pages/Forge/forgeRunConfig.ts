/**
 * What a stored run configuration says, and the template a run is saved as.
 *
 * A past run (History) and a saved template carry the same configuration: the
 * run's config with its org pair taken off. Both lists describe it the same
 * way, and a template is built from a run in one place, so the results screen
 * and the Template tab cannot disagree about what a template holds.
 */
import type {
  AnonymizationMethod,
  ForgeAnonymizationCategory,
  ForgeConfig,
  ForgeGraph,
  ForgeGraphNode,
  ForgeInputMode,
  ForgeTemplate,
  ForgeTemplateFields,
} from '@sandforge/shared';
import { isRecordScoped, soqlRootFilter } from '@sandforge/shared';

/** A run's configuration as History and templates keep it: without the org pair. */
export type StoredForgeConfig = Omit<ForgeConfig, 'sourceOrgId' | 'targetOrgId'>;

/** The tab label each input mode a tab of the page starts was run from. */
export const INPUT_MODE_KEYS: Readonly<Record<Exclude<ForgeInputMode, 'org'>, string>> = {
  record: 'forge.recordTab',
  soql: 'forge.soqlTab',
  template: 'forge.templateTab',
  ai: 'forge.aiTab',
};

/**
 * The tab label of the input mode a past run or a template was run from; a
 * clone of the whole org, which no tab starts, by what it cloned: "Whole
 * org", its depth beside it saying ALL.
 */
export function inputModeKeyOf(mode: ForgeInputMode): string {
  return mode === 'org' ? 'forge.wholeOrg' : INPUT_MODE_KEYS[mode];
}

/**
 * Whether the run clones records and what they reach: one record's graph, or
 * the records a query chooses (`queryScope: 'records'`), each with what the
 * clone of that record copies. It reads only that, where discovery counted
 * whole tables: the counts, sizes and durations shown before such a run are
 * the source tables', and so the most it may read, not the clone's.
 */
export function clonesFromRecords(
  config:
    | Pick<ForgeConfig, 'inputMode' | 'recordId' | 'soqlQuery' | 'queryScope'>
    | null
    | undefined,
): boolean {
  return isRecordScoped(config);
}

/**
 * Whether the run clones the whole source org: its graph grows to hundreds
 * of objects and past, never drawn unless asked for, and it is not rehearsed
 * nor started by Clone directly. The depth ALL says it as the input mode
 * does: the extension refuses any other pairing of the two.
 */
export function clonesWholeOrg(
  config: Pick<ForgeConfig, 'inputMode' | 'depth'> | null | undefined,
): boolean {
  return config?.inputMode === 'org' || config?.depth === 'all';
}

/** The part of a stored config that identifies what was cloned. */
export function configSubject(config: StoredForgeConfig): string | undefined {
  switch (config.inputMode) {
    case 'record':
      return config.recordId;
    case 'soql':
      return config.soqlQuery;
    case 'template':
      return config.templateId;
    case 'ai':
      return config.aiPrompt;
    case 'org':
      // A clone of the whole org starts from no record, query or draft.
      return undefined;
  }
}

/**
 * Drop the org pair from a run's config.
 *
 * Copy-then-delete, as the extension does for History: spreading keeps every
 * field added to ForgeConfig later, where a field list would silently stop
 * saving them.
 */
export function withoutOrgs(config: ForgeConfig): StoredForgeConfig {
  const copy: Partial<ForgeConfig> = { ...config };
  delete copy.sourceOrgId;
  delete copy.targetOrgId;
  return copy as StoredForgeConfig;
}

/**
 * The parts of a run's config the form has no control for, which a template
 * or a past run brings back and a Discover sends on: the decisions taken on
 * the Gaps tab, the objects left out, the rows held back, what Review's
 * Controls tab sets — field exclusions, filters, owners and field mappings —
 * and whether its Automation tab lets the target's assignment rules apply.
 * Built from the form alone, the config Discover sent dropped every one.
 */
const CARRIED_KEYS = [
  'fieldExclusions',
  'ownerMappings',
  'owners',
  'fieldMappings',
  'objectSoqlFilters',
  'picklistValueMappings',
  'recordTypeMappings',
  'defaultValues',
  'truncateFields',
  'excludedObjects',
  'ignoredGaps',
  'skippedRows',
  'applyAssignmentRules',
] as const satisfies ReadonlyArray<keyof ForgeConfig>;

/** What a run carries that the form does not show (see `CARRIED_KEYS`). */
export type CarriedRunChoices = Partial<Pick<ForgeConfig, (typeof CARRIED_KEYS)[number]>>;

/**
 * The choices `config` carries, only those it holds: none for no config.
 *
 * The filter a query read as tables (before 1.81.0) gave its root object is
 * not one of them: it was the query's WHERE, which the run's next Discover
 * reads from the query as it stands — carried, a WHERE clause taken off the
 * query would still have held the root, and would now filter the parents of
 * that object its records name. A query that chooses records sends none of
 * its own: a filter on its object is one set on Review → Controls, and is
 * carried as any other.
 */
export function carriedChoices(config: StoredForgeConfig | ForgeConfig | null): CarriedRunChoices {
  const carried: CarriedRunChoices = {};
  if (!config) return carried;
  for (const key of CARRIED_KEYS) {
    if (config[key] !== undefined) Object.assign(carried, { [key]: config[key] });
  }
  const root =
    config.soqlQuery && config.queryScope !== 'records'
      ? soqlRootFilter(config.soqlQuery)?.objectApiName
      : undefined;
  if (root !== undefined && carried.objectSoqlFilters?.[root] !== undefined) {
    const filters = { ...carried.objectSoqlFilters };
    delete filters[root];
    if (Object.keys(filters).length > 0) carried.objectSoqlFilters = filters;
    else delete carried.objectSoqlFilters;
  }
  return carried;
}

/**
 * The carried choices that leave part of the source org behind, by the
 * objects each names: the objects a filter narrows, those left out, those
 * whose rows a decision on Gaps holds back, and those whose fields are left
 * out.
 *
 * A clone of the whole org takes them as any run does: a past run put back
 * in the form brings its filters and exclusions with it, and the run then
 * copies less than the whole org, which nothing on the form showed. Its note
 * lists them, by these names, with a way to drop them. Null when none of
 * them is carried. The other carried choices — mappings, owners, defaults,
 * decisions on gaps — change how a row is written, not which rows go.
 */
export interface CarriedNarrowing {
  /** Objects a carried SOQL filter narrows. */
  filtered: string[];
  /** Objects a carried exclusion leaves out. */
  excluded: string[];
  /** Objects whose rows a carried decision on Gaps holds back. */
  heldBack: string[];
  /** Objects some of whose fields a carried exclusion leaves out. */
  fields: string[];
}

/** The keys of {@link CarriedNarrowing}'s choices, which "Remove these choices" drops. */
const NARROWING_KEYS = [
  'objectSoqlFilters',
  'excludedObjects',
  'skippedRows',
  'fieldExclusions',
] as const satisfies ReadonlyArray<(typeof CARRIED_KEYS)[number]>;

/** See {@link CarriedNarrowing}. */
export function carriedNarrowing(carried: CarriedRunChoices): CarriedNarrowing | null {
  const narrowing: CarriedNarrowing = {
    filtered: Object.keys(carried.objectSoqlFilters ?? {}),
    excluded: [...new Set(carried.excludedObjects ?? [])],
    // One object may hold rows back on several gaps: named once.
    heldBack: [...new Set((carried.skippedRows ?? []).map((rows) => rows.object))],
    fields: Object.entries(carried.fieldExclusions ?? {})
      .filter(([, fields]) => fields.length > 0)
      .map(([object]) => object),
  };
  return Object.values(narrowing).some((objects) => objects.length > 0) ? narrowing : null;
}

/** `carried` without the choices {@link carriedNarrowing} lists; the others are kept. */
export function withoutNarrowing(carried: CarriedRunChoices): CarriedRunChoices {
  const kept: CarriedRunChoices = { ...carried };
  for (const key of NARROWING_KEYS) delete kept[key];
  return kept;
}

/**
 * `config`, built by the form, with the choices it carries over it: the
 * filters merged with those the form built, the query's root filter winning.
 */
export function withCarried(config: ForgeConfig, carried: CarriedRunChoices): ForgeConfig {
  const next: ForgeConfig = { ...config, ...carried };
  if (config.objectSoqlFilters || carried.objectSoqlFilters) {
    next.objectSoqlFilters = { ...carried.objectSoqlFilters, ...config.objectSoqlFilters };
  }
  return next;
}

/** What a template is made of, as the results screen holds it. */
export interface RunToSave {
  /** Template id. */
  id: string;
  /** Name the user gave it. */
  name: string;
  /** Description the user gave it, possibly empty. */
  description: string;
  /** The run's configuration, org pair included. */
  config: ForgeConfig;
  /** Method per PII category the run was reviewed with. */
  anonymizationRules: Record<ForgeAnonymizationCategory, AnonymizationMethod>;
  /** Preset picked in Review, or '' for none. */
  anonymizationPresetId: string;
  /** Objects the run included. */
  objectCount: number;
  /** Records the run set out to clone. */
  recordCount: number;
  /** When it is saved, as an ISO 8601 timestamp. */
  savedAt: string;
  /**
   * The graph the run was reviewed on: which objects the user left out, and
   * which personal fields were anonymized on each.
   */
  graph?: ForgeGraph | null;
  /** The choice to copy the files, as Review held it; the acceptance is never kept. */
  fileCopy?: { enabled: boolean; maxFileSizeMB: number };
}

/**
 * The objects the run leaves out: those the user left out on the graph, and
 * those the config names that the graph holds no node of. A node put back in
 * is not left out, whatever the config said. What a template keeps, and the
 * choices file of a clone of the whole org copied as code.
 */
export function excludedOn(config: ForgeConfig, graph: ForgeGraph | null | undefined): string[] {
  if (!graph) return config.excludedObjects ?? [];
  const onGraph = new Set(graph.nodes.map((node) => node.objectApiName));
  return [
    ...(config.excludedObjects ?? []).filter((name) => !onGraph.has(name)),
    ...graph.nodes.filter((node) => node.leftOutByUser === true).map((n) => n.objectApiName),
  ];
}

/** The personal fields of an object the person took out of its anonymization. */
function leftAsRead(node: Pick<ForgeGraphNode, 'piiFields' | 'anonymizeFields'>): string[] {
  return node.piiFields.filter((field) => !node.anonymizeFields.includes(field));
}

/**
 * The personal fields a run copies as they are, by object: those Review found
 * on the objects it writes and the person took out of its anonymization. What
 * the choices file of a clone of the whole org keeps of them.
 */
export function fieldsAsReadOn(graph: ForgeGraph | null | undefined): Record<string, string[]> {
  return Object.fromEntries(
    (graph?.nodes ?? [])
      .filter((node) => node.included)
      .map((node): [string, string[]] => [node.objectApiName, leftAsRead(node)])
      .filter(([, fields]) => fields.length > 0),
  );
}

/**
 * The template a run is saved as, from its results or from Review: its input,
 * scope options, the objects it leaves out and the decisions taken on its
 * gaps, its anonymization down to the fields, the choice to copy its files,
 * and the org it writes to. The source org is not kept — the record id or
 * query is the recipe; which org it is read from is picked again. Nor is a
 * simulation: whether a run only simulates is chosen run by run.
 */
export function templateFromRun(run: RunToSave): ForgeTemplate {
  const config = withoutOrgs(run.config);
  delete config.dryRun;
  const excluded = excludedOn(run.config, run.graph);
  if (excluded.length > 0) config.excludedObjects = excluded;
  else delete config.excludedObjects;
  const everything = run.config.anonymizationMode === 'everything';
  const fields =
    run.graph && run.config.anonymizePII
      ? run.graph.nodes
          .filter((node) => node.piiFields.length > 0)
          .map((node): ForgeTemplateFields => {
            const asRead = leftAsRead(node);
            return {
              objectApiName: node.objectApiName,
              fieldNames: [...node.anonymizeFields],
              ...(asRead.length > 0 || everything ? { asRead } : {}),
            };
          })
      : [];
  return {
    id: run.id,
    name: run.name.trim(),
    description: run.description.trim(),
    config,
    targetOrgId: run.config.targetOrgId,
    anonymization: {
      ...(run.anonymizationPresetId ? { presetId: run.anonymizationPresetId } : {}),
      rules: { ...run.anonymizationRules },
      ...(fields.length > 0 ? { fields } : {}),
    },
    ...(run.fileCopy?.enabled ? { files: { maxFileSizeMB: run.fileCopy.maxFileSizeMB } } : {}),
    objectCount: run.objectCount,
    recordCount: run.recordCount,
    createdAt: run.savedAt,
    lastUsedAt: run.savedAt,
  };
}
