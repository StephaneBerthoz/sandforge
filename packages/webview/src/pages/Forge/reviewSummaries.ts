/**
 * What Review says of a run before it opens anything: the run in one sentence,
 * what is left to decide, and each row's line. All of it comes from what the
 * screen already holds: nothing here asks the org for anything.
 */
import type { TFunction } from 'i18next';
import { FORGE_ROOTS_DEFAULT, leftOutAsEmptyTable, soqlRootFilter } from '@sandforge/shared';
import type { ForgeConfig, ForgeGraph } from '@sandforge/shared';
import { uiLocale } from '../../utils/formatters';

/** Where a row stands. */
export type ReviewRowState = 'decide' | 'ready' | 'working' | 'failed' | 'toRead';

/** What a row says of itself. */
export interface ReviewRowSaid {
  summary: string;
  state: ReviewRowState;
}

/** Default reference-data objects — must mirror ForgeExecutor's default. */
const REFERENCE_DATA_DEFAULTS = new Set(['BusinessHours', 'OperatingHours']);

/** What a run does with each object of its graph. */
export interface ForgeRunBuckets {
  cloneObjects: string[];
  cloneRecords: number;
  /** Whether an object to clone has a count nobody took, so the records it holds are not known. */
  cloneRecordsUnknown: boolean;
  mappedObjects: string[];
  /** The objects a person left out, on the graph, in Gaps or by a template. */
  leftOutByYou: string[];
  /** Those discovery left out for another reason than an empty table. */
  skippedExcluded: string[];
  skippedOutOfScope: string[];
}

/** Sort every object of a graph into what the run does with it. */
export function forgeRunBuckets(graph: ForgeGraph): ForgeRunBuckets {
  const cloneObjects: string[] = [];
  const mappedObjects: string[] = [];
  const leftOutByYou: string[] = [];
  const skippedExcluded: string[] = [];
  const skippedOutOfScope: string[] = [];
  let cloneRecords = 0;
  let cloneRecordsUnknown = false;

  for (const node of graph.nodes) {
    if (REFERENCE_DATA_DEFAULTS.has(node.objectApiName)) {
      mappedObjects.push(node.objectApiName);
      continue;
    }
    // An empty table discovery left out ("Skip empty objects") is empty, not
    // excluded: counted as excluded, the tables of a clone read as hundreds of
    // objects nobody had unchecked.
    if (node.leftOutByUser === true) {
      leftOutByYou.push(node.objectApiName);
      continue;
    }
    if (!node.included) {
      (leftOutAsEmptyTable(node) ? skippedOutOfScope : skippedExcluded).push(node.objectApiName);
      continue;
    }
    // A count nobody took is not an empty table. A starter template's graph
    // skips discovery, and its zeros read "Will clone 0 objects" with every
    // object of the template "Skipped (empty)", for a run that reads them all.
    if (node.recordCountUnknown === true) {
      cloneObjects.push(node.objectApiName);
      cloneRecordsUnknown = true;
      continue;
    }
    if (node.recordCount === 0) {
      skippedOutOfScope.push(node.objectApiName);
      continue;
    }
    cloneObjects.push(node.objectApiName);
    cloneRecords += node.recordCount;
  }
  return {
    cloneObjects,
    cloneRecords,
    cloneRecordsUnknown,
    mappedObjects,
    leftOutByYou,
    skippedExcluded,
    skippedOutOfScope,
  };
}

/**
 * The most records the run can write, and whether that is less sure than the
 * count: Controls can cap the objects or filter one beside the sentence, after
 * the graph was counted, and the sentence would have gone on naming the whole
 * table. The filter of a query is the query's own, which the count holds.
 */
function recordsAtMost(
  graph: ForgeGraph,
  buckets: ForgeRunBuckets,
  config: Pick<ForgeConfig, 'maxRecordsPerObject' | 'objectSoqlFilters' | 'soqlQuery'> | null,
): { records: number; atMost: boolean } {
  const cap = config?.maxRecordsPerObject;
  const cloned = new Set(buckets.cloneObjects);
  const counts = graph.nodes
    .filter((node) => cloned.has(node.objectApiName))
    .map((node) => node.recordCount);
  const records = counts.reduce((sum, count) => sum + Math.min(count, cap ?? count), 0);
  const queryRoot = config?.soqlQuery ? soqlRootFilter(config.soqlQuery)?.objectApiName : undefined;
  const filtered = Object.keys(config?.objectSoqlFilters ?? {}).some(
    (object) => cloned.has(object) && object !== queryRoot,
  );
  return { records, atMost: filtered || records < buckets.cloneRecords };
}

/** What the sentence of a run is told. */
export interface RunSentenceInput {
  graph: ForgeGraph;
  buckets: ForgeRunBuckets;
  config: Pick<
    ForgeConfig,
    'maxRecordsPerObject' | 'objectSoqlFilters' | 'soqlQuery' | 'sample' | 'queryScope' | 'maxRoots'
  > | null;
  /**
   * The run clones records and what they reach (`clonesFromRecords`): one
   * record's graph, or the records a query chooses.
   */
  oneRecord: boolean;
  /** The two orgs, as the user knows them. */
  source: string;
  target: string;
  /** The run clones the whole source org (`clonesWholeOrg`). */
  wholeOrg?: boolean;
}

/**
 * The run, in a sentence. A count is said only where one is known: the counts
 * of a clone of one record are its source tables' — one case's graph read "1.2 M
 * records" and read a few hundred —, and a starter template's graph holds none.
 */
export function runSentence(
  t: TFunction,
  { graph, buckets, config, oneRecord, source, target, wholeOrg = false }: RunSentenceInput,
): string {
  const orgs = { source, target };
  const objects = buckets.cloneObjects.length;
  // The whole org: every record of every object it takes, which a count says
  // as far as the org gave one.
  if (wholeOrg) {
    // A sample is drawn from those records, never all of them: the heading
    // says what the run copies.
    return t(
      config?.sample ? 'forgeRun.review.sentence.sample' : 'forgeRun.review.sentence.wholeOrg',
      {
        ...orgs,
        count: buckets.cloneRecords,
        formatted: buckets.cloneRecords.toLocaleString(uiLocale()),
        objects: objects.toLocaleString(uiLocale()),
      },
    );
  }
  if (buckets.cloneRecordsUnknown) {
    return t('forgeRun.review.sentence.notCounted', { ...orgs, count: objects });
  }
  // The records a query chooses: their object and the most the run takes,
  // the roots' own count being read before Discover and by the run.
  const queryObject =
    config?.queryScope === 'records' && config.soqlQuery
      ? soqlRootFilter(config.soqlQuery)?.objectApiName
      : undefined;
  if (oneRecord && queryObject !== undefined) {
    // Said in one line where it fits, as the sentence of one record is: the
    // objects it reaches are the Plan row's, below. Naming them too, it took
    // three lines of a 1280 by 800 panel and pushed Automation under the fold.
    const cap = config?.maxRoots ?? FORGE_ROOTS_DEFAULT;
    return t('forgeRun.review.sentence.queryRecords', {
      ...orgs,
      count: cap,
      object: queryObject,
      cap: cap.toLocaleString(uiLocale()),
    });
  }
  if (oneRecord) return t('forgeRun.review.sentence.oneRecord', { ...orgs, count: objects });
  const { records, atMost } = recordsAtMost(graph, buckets, config);
  const count = { ...orgs, count: records, formatted: records.toLocaleString(uiLocale()) };
  return atMost
    ? t('forgeRun.review.sentence.atMost', count)
    : t('forgeRun.review.sentence.counted', count);
}

/** What the line under the sentence is told. */
export interface LeftToDecideInput {
  /** The gaps that will refuse rows with no decision taken. */
  undecided: number;
  /** The run waits for the files to be accepted as they are. */
  filesBlocked: boolean;
  /** The read of the target's gaps is under way. */
  reading: boolean;
  /** The read of the target's gaps could not run. */
  readFailed: boolean;
}

/**
 * What is left to decide before the run. "Nothing" is said only once the
 * target was read: while its gaps are on their way, or could not be read, it
 * is not known.
 */
export function leftToDecide(
  t: TFunction,
  { undecided, filesBlocked, reading, readFailed }: LeftToDecideInput,
): string {
  const decisions = undecided + (filesBlocked ? 1 : 0);
  if (decisions > 0) return t('forgeRun.review.left.decisions', { count: decisions });
  if (readFailed) return t('forgeRun.review.row.gaps.failed');
  if (reading) return t('forgeRun.review.gapsRead.pending');
  return t('forgeRun.review.left.none');
}

/** What the Gaps row is told. */
export interface GapsRowInput {
  undecided: number;
  reading: boolean;
  readFailed: boolean;
  /** The gaps the row lists. */
  shown: number;
  /** The parts of the target a read could not read. */
  unread: number;
}

/** The Gaps row: a decision first, then a read that is not there, then what it found. */
export function gapsRowSaid(
  t: TFunction,
  { undecided, reading, readFailed, shown, unread }: GapsRowInput,
): ReviewRowSaid {
  if (undecided > 0) {
    return {
      summary: t('forgeRun.review.row.gaps.undecided', { count: undecided }),
      state: 'decide',
    };
  }
  if (readFailed) return { summary: t('forgeRun.review.row.gaps.failed'), state: 'failed' };
  if (reading) return { summary: t('forgeRun.review.gapsRead.pending'), state: 'working' };
  if (shown > 0) {
    return { summary: t('forgeRun.review.row.gaps.found', { count: shown }), state: 'toRead' };
  }
  // A read that found nothing is not one that could not look.
  if (unread > 0) return { summary: t('forgeRun.review.row.gaps.partly'), state: 'toRead' };
  return { summary: t('forgeRun.gaps.none'), state: 'ready' };
}

/** What the anonymization part of the Personal data row is told. */
export interface AnonymizationRowInput {
  personalFields: number;
  anonymizes: boolean;
  /**
   * Of a run that anonymizes, how many of them it takes, and how many it
   * writes as the source holds them; absent when it takes them all.
   */
  picked?: { anonymized: number; left: number };
  /**
   * The run neutralizes the emails and phone numbers it does not anonymize:
   * said beside fields it writes as the source holds them, which are not all
   * written so. "170 fields, written as the source holds them" was said of a
   * run whose emails and phone numbers reached no one.
   */
  neutralizesContactPoints?: boolean;
  /**
   * What the read of the personal fields of a graph no discovery of this run
   * named them on leaves to say (`personalFieldsReadSaid`); absent or null
   * once they are all read. None found is not said of it.
   */
  fieldsRead?: { reading: boolean; notRead: readonly string[]; unticked: readonly string[] } | null;
  /** The texts no rule replaces that hold what reads as someone's name. */
  textsLikeNames?: number;
  /** Whether they are still being read: none found yet is not none. */
  textsReading?: boolean;
  /** What was not read for such texts: how many objects, or all of them, the read having failed. */
  textsNotRead?: number | 'all';
}

/** The anonymization part of the Personal data row, the texts to look at after it. */
export function anonymizationRowSaid(t: TFunction, input: AnonymizationRowInput): ReviewRowSaid {
  if (input.fieldsRead?.reading) {
    return { summary: t('forgeRun.review.personalFields.reading'), state: 'working' };
  }
  const fields = personalFieldsSaid(t, input);
  if (!input.anonymizes) return fields;
  if (input.textsReading === true) {
    const reading = t('forgeRun.review.row.anonymization.textsReading');
    return { summary: `${fields.summary} ${reading}`, state: 'working' };
  }
  const { textsLikeNames: texts = 0, textsNotRead: notRead = 0 } = input;
  const said = [
    ...(texts > 0 ? [t('forgeRun.review.row.anonymization.texts', { count: texts })] : []),
    // A read that found nothing is not one that could not look.
    ...(notRead === 'all' ? [t('forgeRun.review.row.anonymization.textsUnread')] : []),
    ...(notRead !== 'all' && notRead > 0
      ? [t('forgeRun.review.row.anonymization.textsNotRead', { count: notRead })]
      : []),
  ];
  if (said.length === 0) return fields;
  return { summary: [fields.summary, ...said].join(' '), state: 'toRead' };
}

/**
 * The objects whose personal fields could not be read, what the run does of
 * these fields, and that those unticked for the last run are not kept.
 */
export function fieldsNotReadSaid(
  t: TFunction,
  {
    notRead,
    unticked,
    anonymizes,
  }: { notRead: readonly string[]; unticked: readonly string[]; anonymizes: boolean },
): string {
  return [
    t('forgeRun.review.personalFields.notRead', { count: notRead.length }),
    anonymizes
      ? t('forgeRun.review.personalFields.runAnonymizes')
      : t('forgeRun.review.personalFields.runWrites'),
    ...(anonymizes && unticked.length > 0
      ? [t('forgeRun.review.personalFields.unticked', { count: unticked.length })]
      : []),
  ].join(' ');
}

/**
 * The personal fields found, whether the run anonymizes them, the objects they
 * were not read of, and what becomes of the emails and phone numbers among
 * those it does not anonymize.
 */
function personalFieldsSaid(t: TFunction, input: AnonymizationRowInput): ReviewRowSaid {
  const said = personalFieldsRead(t, input);
  const { personalFields, anonymizes, picked, fieldsRead } = input;
  const asRead = anonymizes
    ? personalFields > 0 && (picked?.left ?? 0) > 0
    : personalFields > 0 || (fieldsRead?.notRead.length ?? 0) > 0;
  if (!asRead || input.neutralizesContactPoints !== true) return said;
  return {
    ...said,
    summary: [said.summary, t('forgeRun.review.fieldsAsReadNeutralized')].join(' '),
  };
}

/** The personal fields found, whether the run anonymizes them, and the objects they were not read of. */
function personalFieldsRead(t: TFunction, input: AnonymizationRowInput): ReviewRowSaid {
  const { fieldsRead } = input;
  if (!fieldsRead || fieldsRead.notRead.length === 0) return personalFieldsFound(t, input);
  const notRead = fieldsNotReadSaid(t, { ...fieldsRead, anonymizes: input.anonymizes });
  // Those found are of the other objects, or classified by the org.
  const found = input.personalFields > 0 ? [personalFieldsFound(t, input).summary] : [];
  return { summary: [...found, notRead].join(' '), state: 'toRead' };
}

/** The personal fields found, and whether the run anonymizes them. */
function personalFieldsFound(
  t: TFunction,
  { personalFields, anonymizes, picked }: AnonymizationRowInput,
): ReviewRowSaid {
  if (personalFields === 0) {
    return { summary: t('forgeRun.review.row.anonymization.none'), state: 'ready' };
  }
  if (anonymizes && picked && picked.left > 0) {
    return {
      summary: t('forgeRun.review.row.anonymization.partly', {
        count: picked.left,
        anonymized: picked.anonymized,
        found: personalFields,
      }),
      state: 'toRead',
    };
  }
  return anonymizes
    ? {
        summary: t('forgeRun.review.row.anonymization.on', { count: personalFields }),
        state: 'ready',
      }
    : {
        summary: t('forgeRun.review.row.anonymization.off', { count: personalFields }),
        state: 'toRead',
      };
}

/** Where the Compliance tab stands, as it tells its row. */
export type ComplianceRowStatus =
  | { step: 'none' }
  | { step: 'loading' | 'failed' | 'waiting'; framework: string }
  | { step: 'report'; framework: string; verdict: string; passed: boolean };

/** The compliance part of the Personal data row, once a framework is chosen. */
export function complianceRowSaid(
  t: TFunction,
  status: Exclude<ComplianceRowStatus, { step: 'none' }>,
): ReviewRowSaid {
  switch (status.step) {
    case 'loading':
      return { summary: t('forgeRun.review.complianceLoading'), state: 'working' };
    case 'waiting':
      return { summary: t('forgeRun.review.complianceWaiting'), state: 'working' };
    case 'failed':
      return { summary: t('forgeRun.review.row.compliance.failed'), state: 'failed' };
    case 'report':
      return {
        summary: t('forgeRun.review.row.compliance.report', {
          framework: status.framework,
          verdict: status.verdict,
        }),
        state: status.passed ? 'ready' : 'toRead',
      };
  }
}

/** Which of two states a row that holds both stands at: the one asking more of the reader. */
const PRESSING: readonly ReviewRowState[] = ['decide', 'failed', 'toRead', 'working', 'ready'];

/**
 * The Personal data row: the personal fields found and whether the run
 * anonymizes them, then the verdict of the compliance framework, once one is
 * chosen. A framework of None was a row of its own, saying so, Ready.
 */
export function personalDataRowSaid(
  t: TFunction,
  anonymization: AnonymizationRowInput,
  compliance: ComplianceRowStatus,
): ReviewRowSaid {
  const anonymized = anonymizationRowSaid(t, anonymization);
  if (compliance.step === 'none') return anonymized;
  const framed = complianceRowSaid(t, compliance);
  return {
    summary: `${anonymized.summary} ${framed.summary}`,
    state:
      PRESSING.indexOf(framed.state) < PRESSING.indexOf(anonymized.state)
        ? framed.state
        : anonymized.state,
  };
}

/** The Metadata row. */
export function metadataRowSaid(
  t: TFunction,
  { pending, failed, differences }: { pending: boolean; failed: boolean; differences: number },
): ReviewRowSaid {
  if (failed) return { summary: t('forgeRun.review.row.metadata.failed'), state: 'failed' };
  if (pending) return { summary: t('forgeRun.review.diffsLoading'), state: 'working' };
  return differences > 0
    ? { summary: t('forgeRun.review.diffsFound', { count: differences }), state: 'toRead' }
    : { summary: t('forgeRun.review.noDiffs'), state: 'ready' };
}

/** What the Automation row is told. */
export interface AutomationRowInput {
  failed: boolean;
  /** The target's automation was read. */
  read: boolean;
  /** A part that lists what runs could not be read. */
  blind: boolean;
  /** What fires as the run inserts its records, on the objects it still writes. */
  firedAtInsert: number;
  /** The objects the run writes that run anything at all. */
  objectsWithAutomation: number;
  /** What still runs may send emails. */
  sendsEmails: boolean;
}

/** The Automation row. */
export function automationRowSaid(
  t: TFunction,
  { failed, read, blind, firedAtInsert, objectsWithAutomation, sendsEmails }: AutomationRowInput,
): ReviewRowSaid {
  if (failed) return { summary: t('forgeRun.review.row.automation.failed'), state: 'failed' };
  if (!read) return { summary: t('forgeRun.review.automation.loading'), state: 'working' };
  const emails = sendsEmails ? ` ${t('forgeRun.review.row.automation.emails')}` : '';
  if (firedAtInsert > 0) {
    const fires = t('forgeRun.review.row.automation.fires', { count: firedAtInsert });
    return { summary: `${fires}${emails}`, state: 'toRead' };
  }
  if (objectsWithAutomation > 0) {
    return {
      summary: `${t('forgeRun.review.row.automation.notOnInsert')}${emails}`,
      state: 'toRead',
    };
  }
  return blind
    ? { summary: t('forgeRun.review.automation.nothingSeen'), state: 'toRead' }
    : { summary: t('forgeRun.review.row.automation.none'), state: 'ready' };
}

/** How many settings of the run Controls holds: closed, it must still say they are there. */
export function controlsSet(
  config: Pick<
    ForgeConfig,
    | 'fieldExclusions'
    | 'objectSoqlFilters'
    | 'fieldMappings'
    | 'maxRecordsPerObject'
    | 'ownerMappings'
    | 'excludedObjects'
  > | null,
): number {
  if (!config) return 0;
  const entries = (held: object | undefined): number => Object.keys(held ?? {}).length;
  return (
    entries(config.fieldExclusions) +
    entries(config.objectSoqlFilters) +
    entries(config.fieldMappings) +
    entries(config.ownerMappings) +
    (config.excludedObjects?.length ?? 0) +
    (config.maxRecordsPerObject === undefined ? 0 : 1)
  );
}
