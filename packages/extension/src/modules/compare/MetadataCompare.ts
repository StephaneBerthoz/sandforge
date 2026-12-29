import { createHash } from 'node:crypto';
import type {
  CompareItem,
  CompareReadFailure,
  MetadataComponentType,
  NotComparedReason,
  WhyCallFailed,
} from '@sandforge/shared';
import type { DiffEngine } from './DiffEngine';
import type { ContentReader, ReadContent } from './ContentReader';
import { DEFAULT_READ_BUDGET, type ReadBudget } from './readBudget';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { whyCallFailed } from '../../core/common/whyCallFailed.js';
import { readFailureSaid } from './readFailure.js';
import { logger } from '../../logger.js';

/**
 * Function signature for listing one type in one org: each component's
 * fullName, with what listMetadata says about it serialised.
 */
export type FetchMetadataFn = (
  orgId: string,
  componentType: MetadataComponentType,
) => Promise<Map<string, string>>;

/** What a comparison leaves out of the listings before it compares anything. */
export interface CompareScope {
  /** Whether the components a managed package installed are compared; see {@link installedByPackage}. */
  includeManaged: boolean;
}

/** The verdict on every component compared, and what the scope left out. */
export interface MetadataComparison {
  items: CompareItem[];
  /** Components a managed package installed, left out of both listings; 0 when they were compared. */
  managedLeftOut: number;
  /** Why reads failed, each type and org once for each reason. */
  readFailures: CompareReadFailure[];
}

/**
 * The manageable states a namespaced org gives its own components. What a
 * package installed is `installed`, `installedEditable`, `deprecated` or
 * `deprecatedEditable`; an org with a namespace of its own lists its own
 * components under that namespace too, so the prefix alone would leave out
 * everything a packaging org holds.
 */
const OWN_MANAGEABLE_STATES: ReadonlySet<string> = new Set(['unmanaged', 'beta', 'released']);

/**
 * Whether what the Metadata API says of a component, in a listing or in a
 * retrieval, makes it a component a managed package installed: it carries the
 * package's namespace prefix, in a state that is not the org's own. Two
 * sandboxes listed their 22 Apex classes this way: 8 `installed` under one
 * namespace, 14 `unmanaged` with none; their standard objects carry neither
 * field.
 *
 * @param entry - The component's `FileProperties`, or anything shaped like them.
 */
export function isInstalledByPackage(entry: {
  namespacePrefix?: unknown;
  manageableState?: unknown;
}): boolean {
  const { namespacePrefix, manageableState } = entry;
  if (typeof namespacePrefix !== 'string' || namespacePrefix === '') return false;
  return typeof manageableState !== 'string' || !OWN_MANAGEABLE_STATES.has(manageableState);
}

/**
 * {@link isInstalledByPackage} of a listing entry.
 *
 * @param listing - The entry as `FetchMetadataFn` serialises it.
 */
export function installedByPackage(listing: string): boolean {
  let entry: unknown;
  try {
    entry = JSON.parse(listing);
  } catch {
    return false;
  }
  if (typeof entry !== 'object' || entry === null) return false;
  return isInstalledByPackage(entry as Record<string, unknown>);
}

/**
 * Both listings of one type without what a managed package installed, and how
 * many components that was. A component either org lists as installed leaves
 * both: left out of one side alone, it would read as added or removed.
 */
function withoutManaged(
  source: Map<string, string>,
  target: Map<string, string>,
): { source: Map<string, string>; target: Map<string, string>; leftOut: number } {
  const managed = new Set<string>();
  for (const listing of [source, target]) {
    for (const [name, entry] of listing) {
      if (installedByPackage(entry)) managed.add(name);
    }
  }
  const keep = (listing: Map<string, string>) =>
    new Map([...listing].filter(([name]) => !managed.has(name)));
  return { source: keep(source), target: keep(target), leftOut: managed.size };
}

/** Batches read at once, each from both orgs side by side. */
const READS_IN_FLIGHT = 4;

/** What the modal shows of a modified component: lines before the first difference, and from it. */
const EXCERPT_BEFORE = 3;
const EXCERPT_LINES = 30;
const EXCERPT_LINE_CHARS = 240;

/** One type, as each org lists it. */
interface Listing {
  componentType: MetadataComponentType;
  source: Map<string, string>;
  target: Map<string, string>;
}

/** What a comparison reads, and what it leaves out and why. */
export interface ReadPlan {
  toRead: Map<MetadataComponentType, string[]>;
  notCompared: Map<MetadataComponentType, Map<string, NotComparedReason>>;
}

/** What was read of one type: the answers of both orgs, and the names no read reached. */
interface TypeContent {
  source: ReadContent;
  target: ReadContent;
  unread: Set<string>;
  /** Why a read failed, by the name it was for and the org it was sent to (`failureKey`). */
  failed: Map<string, WhyCallFailed>;
}

type OrgSide = 'source' | 'target';

const failureKey = (side: OrgSide, name: string): string => `${side} ${name}`;

/**
 * Compares metadata components between two Salesforce orgs.
 *
 * Presence comes from the listing; everything else from content. A listing
 * cannot say whether a component changed: it carries the component's id and
 * the dates and users of its last change, which differ between two orgs
 * whether or not anything else does. Judged on it, all 22 Apex classes two
 * sandboxes held were "modified"; read, 7 differed, 7 were the same, and 8
 * came from a managed package whose source neither org shows. So a component
 * both orgs hold is read from each, normalised, and hashed, and it is
 * `modified` only when the two hashes differ. One that was not read is
 * `not_compared`, never a change.
 */
export class MetadataCompare {
  private readonly fetchMetadata: FetchMetadataFn;
  private readonly diffEngine: DiffEngine;
  private readonly reader: ContentReader;
  /** The bound every run reads within; the result reports it. */
  readonly budget: ReadBudget;
  private readonly now: () => number;

  constructor(
    fetchMetadata: FetchMetadataFn,
    diffEngine: DiffEngine,
    reader: ContentReader,
    options: { budget?: ReadBudget; now?: () => number } = {},
  ) {
    this.fetchMetadata = fetchMetadata;
    this.diffEngine = diffEngine;
    this.reader = reader;
    this.budget = options.budget ?? DEFAULT_READ_BUDGET;
    this.now = options.now ?? Date.now;
  }

  /**
   * Compare metadata between source and target orgs for the given component types.
   * Lists each type in both orgs, leaves out what the scope excludes, reads
   * what both hold within the budget, and produces a unified diff list.
   *
   * `signal` stops it before the next type is listed and before the next
   * batch is read, and it then rejects with the signal's reason rather than
   * answering with what it had read: a comparison stopped halfway is not a
   * comparison.
   */
  async compare(
    sourceOrgId: string,
    targetOrgId: string,
    types: MetadataComponentType[],
    scope: CompareScope = { includeManaged: true },
    signal?: AbortSignal,
  ): Promise<MetadataComparison> {
    const listings: Listing[] = [];
    let managedLeftOut = 0;
    for (const componentType of types) {
      signal?.throwIfAborted();
      const [listedInSource, listedInTarget] = await Promise.all([
        this.fetchMetadata(sourceOrgId, componentType),
        this.fetchMetadata(targetOrgId, componentType),
      ]);
      if (scope.includeManaged) {
        listings.push({ componentType, source: listedInSource, target: listedInTarget });
        continue;
      }
      const { source, target, leftOut } = withoutManaged(listedInSource, listedInTarget);
      managedLeftOut += leftOut;
      listings.push({ componentType, source, target });
    }

    const plan = planReads(
      listings,
      (componentType) => this.reader.batchSize(componentType),
      this.budget.components,
    );
    const contents = await this.readPlanned(sourceOrgId, targetOrgId, plan.toRead, signal);
    signal?.throwIfAborted();

    const allItems: CompareItem[] = [];
    const readFailures = new Map<string, CompareReadFailure>();
    for (const { componentType, source, target } of listings) {
      allItems.push(
        ...this.judge(
          componentType,
          source,
          target,
          plan.toRead.get(componentType) ?? [],
          plan.notCompared.get(componentType) ?? new Map(),
          contents.get(componentType),
          readFailures,
        ),
      );
    }
    return {
      items: allItems,
      managedLeftOut,
      readFailures: [...readFailures.values()],
    };
  }

  /**
   * Read every planned batch from both orgs, a few at a time, until the time
   * runs out or `signal` aborts.
   */
  private async readPlanned(
    sourceOrgId: string,
    targetOrgId: string,
    toRead: Map<MetadataComponentType, string[]>,
    signal: AbortSignal | undefined,
  ): Promise<Map<MetadataComponentType, TypeContent>> {
    const startedAt = this.now();
    const deadline = startedAt + this.budget.seconds * 1000;
    const contents = new Map<MetadataComponentType, TypeContent>();
    const batches: Array<() => Promise<void>> = [];

    for (const [componentType, names] of toRead) {
      const content: TypeContent = {
        source: new Map(),
        target: new Map(),
        unread: new Set(),
        failed: new Map(),
      };
      contents.set(componentType, content);
      const size = this.reader.batchSize(componentType) ?? names.length;
      for (let i = 0; i < names.length; i += size) {
        const batch = names.slice(i, i + size);
        batches.push(async () => {
          // The lanes still reading when the signal aborts come back here for
          // their next batch: it is not read.
          signal?.throwIfAborted();
          if (this.now() >= deadline) {
            for (const name of batch) content.unread.add(name);
            return;
          }
          const [source, target] = await Promise.all([
            this.readOne(sourceOrgId, componentType, batch, signal, (name, why) =>
              content.failed.set(failureKey('source', name), why),
            ),
            this.readOne(targetOrgId, componentType, batch, signal, (name, why) =>
              content.failed.set(failureKey('target', name), why),
            ),
          ]);
          for (const [name, value] of source) content.source.set(name, value);
          for (const [name, value] of target) content.target.set(name, value);
        });
      }
    }

    let next = 0;
    const lane = async (): Promise<void> => {
      while (next < batches.length) {
        const batch = batches[next];
        next += 1;
        await batch();
      }
    };
    await Promise.all(Array.from({ length: Math.min(READS_IN_FLIGHT, batches.length) }, lane));
    return contents;
  }

  /**
   * One read; a failure leaves its names unread, which the verdict reports
   * with why, told to `failed` name by name. A read the signal stopped did not fail: the comparison stops with it.
   */
  private async readOne(
    orgId: string,
    componentType: MetadataComponentType,
    batch: string[],
    signal: AbortSignal | undefined,
    failed: (name: string, why: WhyCallFailed) => void,
  ): Promise<ReadContent> {
    try {
      return await this.reader.read(orgId, componentType, batch);
    } catch (err: unknown) {
      signal?.throwIfAborted();
      logger.warn(
        `[compare] reading ${batch.length} ${componentType} failed: ${extractErrorMessage(err)}`,
      );
      const why = whyCallFailed(err);
      for (const name of batch) failed(name, why);
      return new Map();
    }
  }

  /** The verdict on every component of one type. */
  private judge(
    componentType: MetadataComponentType,
    sourceListing: Map<string, string>,
    targetListing: Map<string, string>,
    planned: string[],
    notCompared: Map<string, NotComparedReason>,
    content: TypeContent | undefined,
    readFailures: Map<string, CompareReadFailure>,
  ): CompareItem[] {
    const source = new Map(sourceListing);
    const target = new Map(targetListing);
    const read = new Map<string, { source: string; target: string }>();
    const reasons = new Map(notCompared);

    for (const name of planned) {
      const sourceContent = content?.source.get(name);
      const targetContent = content?.target.get(name);
      if (content?.unread.has(name)) {
        reasons.set(name, 'over_budget');
      } else if (sourceContent === null || targetContent === null) {
        reasons.set(name, 'unreadable');
      } else if (sourceContent === undefined || targetContent === undefined) {
        reasons.set(name, 'read_failed');
        for (const side of ['source', 'target'] as const) {
          if (content?.[side].get(name) !== undefined) continue;
          const failure: CompareReadFailure = {
            componentType,
            side,
            ...(content?.failed.get(failureKey(side, name)) ?? { cause: 'notReturned' }),
          };
          readFailures.set(readFailureSaid(failure), failure);
        }
      } else {
        // The engine compares what it is given: here, the hash of each copy.
        source.set(name, hash(sourceContent));
        target.set(name, hash(targetContent));
        read.set(name, { source: sourceContent, target: targetContent });
      }
    }

    return this.diffEngine.diff(source, target, componentType, reasons).map((found) => {
      // Said here, where the listings are: a deployment from the comparison
      // must know which components a package owns, and nothing after this
      // point still holds what either org listed.
      const managed = [sourceListing, targetListing].some((listing) => {
        const entry = listing.get(found.fullName);
        return entry !== undefined && installedByPackage(entry);
      });
      const item = managed ? { ...found, managed } : found;
      if (item.status === 'modified') {
        const both = read.get(item.fullName);
        const excerpt = both ? firstDifference(both.source, both.target) : undefined;
        return { ...item, sourceValue: excerpt?.source, targetValue: excerpt?.target };
      }
      if (item.status === 'unchanged') {
        return { ...item, sourceValue: undefined, targetValue: undefined };
      }
      return item;
    });
  }
}

/**
 * Which components both orgs hold are read, within `budget` per org.
 *
 * Those whose listings differ come first: an identical listing (same id, same
 * last change) is a copy both orgs took of one version, while a differing one
 * says nothing either way. Within each of the two groups the budget is shared
 * evenly across types, a type needing less than its share leaving the rest to
 * the others, so one type of twenty-four thousand fields cannot crowd out the
 * flows. Past the budget, a component is `over_budget`; of a type that cannot
 * be read, `unreadable`.
 */
export function planReads(
  listings: ReadonlyArray<Pick<Listing, 'componentType' | 'source' | 'target'>>,
  batchSize: (componentType: MetadataComponentType) => number | undefined,
  budget: number,
): ReadPlan {
  const toRead = new Map<MetadataComponentType, string[]>();
  const notCompared = new Map<MetadataComponentType, Map<string, NotComparedReason>>();
  const differing: string[][] = [];
  const identical: string[][] = [];

  for (const { componentType, source, target } of listings) {
    const inBoth = [...source.keys()].filter((name) => target.has(name)).sort();
    const reasons = new Map<string, NotComparedReason>();
    notCompared.set(componentType, reasons);
    if (batchSize(componentType) === undefined) {
      for (const name of inBoth) reasons.set(name, 'unreadable');
      differing.push([]);
      identical.push([]);
      continue;
    }
    differing.push(inBoth.filter((name) => source.get(name) !== target.get(name)));
    identical.push(inBoth.filter((name) => source.get(name) === target.get(name)));
  }

  const first = shareOut(
    differing.map((names) => names.length),
    budget,
  );
  const spent = first.reduce((sum, n) => sum + n, 0);
  const second = shareOut(
    identical.map((names) => names.length),
    budget - spent,
  );

  listings.forEach(({ componentType }, index) => {
    const reasons = notCompared.get(componentType) ?? new Map<string, NotComparedReason>();
    const chosen = [
      ...differing[index].slice(0, first[index]),
      ...identical[index].slice(0, second[index]),
    ];
    for (const name of differing[index].slice(first[index])) reasons.set(name, 'over_budget');
    for (const name of identical[index].slice(second[index])) reasons.set(name, 'over_budget');
    if (chosen.length > 0) toRead.set(componentType, chosen);
  });

  return { toRead, notCompared };
}

/** Split `budget` across demands evenly, the smallest served first. */
function shareOut(demands: number[], budget: number): number[] {
  const shares = demands.map(() => 0);
  const order = demands.map((_, index) => index).sort((a, b) => demands[a] - demands[b]);
  let left = Math.max(0, budget);
  let waiting = order.length;
  for (const index of order) {
    const take = Math.min(demands[index], Math.floor(left / waiting));
    shares[index] = take;
    left -= take;
    waiting -= 1;
  }
  return shares;
}

function hash(content: string): string {
  return createHash('sha256').update(content).digest('hex');
}

/**
 * Where two copies of a component part: a few lines before the first line
 * that differs and the lines from there, numbered, from each copy. A whole
 * class or profile side by side hides a one-line difference in its length.
 */
export function firstDifference(
  source: string,
  target: string,
): { source: string; target: string } {
  const a = source.split('\n');
  const b = target.split('\n');
  let at = 0;
  while (at < a.length && at < b.length && a[at] === b[at]) at += 1;
  const from = Math.max(0, at - EXCERPT_BEFORE);
  return { source: excerpt(a, from), target: excerpt(b, from) };
}

function excerpt(lines: string[], from: number): string {
  const to = Math.min(lines.length, from + EXCERPT_LINES);
  const width = String(to).length;
  const out = lines.slice(from, to).map((line, index) => {
    const text = line.length > EXCERPT_LINE_CHARS ? `${line.slice(0, EXCERPT_LINE_CHARS)}…` : line;
    return `${String(from + index + 1).padStart(width)}│ ${text}`;
  });
  if (from > 0) out.unshift('…');
  if (to < lines.length) out.push('…');
  return out.join('\n');
}
