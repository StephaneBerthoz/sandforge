/**
 * The orders and contracts a clone copies past Draft: written as drafts, the
 * only status Salesforce takes of a new one, and given the status they had
 * once everything they need is in.
 */

import type { StatusesGivenShort } from '@sandforge/shared';
import {
  STATUS_LIFECYCLES,
  draftStartOf,
  statusCategories,
  type SoqlQuery,
  type StatusCategories,
} from '../../core/common/platformRecords.js';
import { ShortOfRows } from '../forge/stages/ShortOfRows.js';

/** How many distinct reasons are kept for the records of an object left drafts. */
const REASONS_KEPT = 3;

/** The records of an object that stay drafts, where the source held them past it. */
export interface StatusesLeftDraft {
  records: number;
  /** The org's reasons, the first {@link REASONS_KEPT} that differ; none for a cancelled clone. */
  reasons: string[];
  /** Set when a cancel kept the update from being sent. */
  cancelled?: true;
}

/** What {@link CloneDraftStatuses.giveBack} did: per object, the ids set back and those left. */
export interface StatusesGivenBack {
  givenBack: Map<string, string[]>;
  leftDraft: Map<string, StatusesLeftDraft>;
  /** Of those set back, the ones short of rows the source holds under them, which did not go in. */
  givenShort: ReadonlyMap<string, StatusesGivenShort>;
}

/** Whether the records of an object are born drafts, and get their status afterwards. */
export function startsAsDraft(objectApiName: string): boolean {
  return STATUS_LIFECYCLES[objectApiName] !== undefined;
}

/**
 * Sent with the status the source holds, an activated order was refused —
 * "for a new order, choose Draft" — and its products with it, which an order
 * takes only as a draft. Forge and Autopilot write them so.
 */
export class CloneDraftStatuses {
  private readonly categories = new Map<string, Promise<StatusCategories | undefined>>();
  /** Per object, in the order written, the records owed a status: their id in the target, and it. */
  private readonly owed = new Map<string, Array<{ id: string; status: string }>>();
  /** Counts the products an order lacks when it gets its status: one is enough for the platform. */
  private readonly short: ShortOfRows;

  /**
   * @param query - A read of the target, whose own statuses say which are drafts.
   * @param inTheTarget - The id in the target of a record of the source, once written or linked to.
   */
  constructor(
    private readonly query: SoqlQuery,
    inTheTarget: (sourceId: string) => string | undefined,
  ) {
    this.short = new ShortOfRows(inTheTarget);
  }

  /** Note the rows of an object read from the source, before any is written. */
  read(objectApiName: string, rows: readonly Record<string, unknown>[]): void {
    this.short.read(objectApiName, rows);
  }

  /**
   * Put the records past Draft at a Draft status, and answer the one each
   * had, index-aligned. A target that cannot say its statuses, or a status it
   * does not know, leaves the record as it is: the insert says why.
   */
  async startAsDrafts(
    objectApiName: string,
    payloads: Record<string, unknown>[],
  ): Promise<ReadonlyArray<string | undefined>> {
    const lifecycle = STATUS_LIFECYCLES[objectApiName];
    if (!lifecycle || payloads.length === 0) return [];
    let categories = this.categories.get(objectApiName);
    if (!categories) {
      categories = statusCategories(this.query, lifecycle);
      this.categories.set(objectApiName, categories);
    }
    const known = await categories;
    if (!known) return [];
    return payloads.map((payload) => {
      const draft = draftStartOf(payload['Status'], known);
      if (draft === undefined) return undefined;
      const had = String(payload['Status']);
      payload['Status'] = draft;
      return had;
    });
  }

  /** Note a record written as a draft, for its status. */
  owe(objectApiName: string, id: string, status: string): void {
    const owed = this.owed.get(objectApiName) ?? [];
    owed.push({ id, status });
    this.owed.set(objectApiName, owed);
  }

  /**
   * Give the drafts the status they had, object by object in the order they
   * were written: an order's contract is activated before the order is.
   *
   * @param update - Updates records of an object, one outcome each in order;
   *   fewer when a cancel stopped it. Told what is still the draft the clone
   *   wrote: a status someone gave one since stays, `nothingLeft` to send.
   * @param stopped - Whether the clone was cancelled: nothing is sent after it.
   */
  async giveBack(
    update: (
      objectApiName: string,
      records: Array<{ Id: string; Status: string }>,
      stillDraft: (status: unknown) => boolean,
    ) => Promise<
      ReadonlyArray<{ success: boolean; errors: readonly string[]; nothingLeft?: true }>
    >,
    stopped: () => boolean,
  ): Promise<StatusesGivenBack> {
    const done: Omit<StatusesGivenBack, 'givenShort'> = {
      givenBack: new Map(),
      leftDraft: new Map(),
    };
    for (const [objectApiName, records] of this.owed) {
      const draft = (await this.categories.get(objectApiName))?.draft;
      const outcomes = stopped()
        ? []
        : await update(
            objectApiName,
            records.map(({ id, status }) => ({ Id: id, Status: status })),
            (status) => status === draft,
          );
      const given = records.flatMap(({ id, status }, i) => {
        if (!outcomes[i]?.success || outcomes[i].nothingLeft) return [];
        this.short.gaveStatus(objectApiName, id, status);
        return [id];
      });
      if (given.length > 0) done.givenBack.set(objectApiName, given);
      const setSince = outcomes.filter(({ nothingLeft }) => nothingLeft).length;
      if (given.length + setSince === records.length) continue;
      const reasons = new Set(
        outcomes.flatMap((outcome) =>
          outcome.success ? [] : [outcome.errors[0] ?? 'The status was not updated'],
        ),
      );
      done.leftDraft.set(objectApiName, {
        records: records.length - given.length - setSince,
        reasons: [...reasons].slice(0, REASONS_KEPT),
        ...(outcomes.length < records.length ? { cancelled: true as const } : {}),
      });
    }
    this.owed.clear();
    return { ...done, givenShort: this.short.counted() };
  }
}
