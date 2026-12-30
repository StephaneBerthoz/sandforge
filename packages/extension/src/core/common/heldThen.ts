/**
 * What the lookups a run leaves for later hold in the records an upsert, or an
 * update, wrote over: read as its call answers, before anyone opens them.
 *
 * The org held those records before the run, and their lookups may name
 * another record already. Once their turn comes, minutes later, nothing tells
 * that value of old, which the run's goes over, from one someone set since,
 * which stays: the org dates a record, not its fields. The value read here
 * does (`WhereLeft.heldThen`).
 */
import { FILLED_PER_CALL, type OrgToFill } from './fillWhereLeft.js';

/** A lookup left for later, by the Id of its record. */
export interface LookupLeft {
  readonly id: string;
  readonly field: string;
}

const keyOf = (id: string): string => id.slice(0, 15);

/** See the module's comment: one for each object a run writes. */
export class HeldThen {
  private readonly values = new Map<string, Record<string, unknown>>();
  /** The records asked, answered or not: what they hold later is not what they held then. */
  private readonly asked = new Set<string>();
  private readonly reads: Promise<void>[] = [];

  constructor(
    private readonly org: Pick<OrgToFill, 'read'>,
    private readonly objectApiName: string,
  ) {}

  /**
   * Read what `lookups` hold, at once, two hundred records a read. A record
   * asked already is not asked again, and one the org does not answer for is
   * not known: this never throws.
   */
  note(lookups: readonly LookupLeft[]): void {
    const fields = new Map<string, { id: string; fields: string[] }>();
    for (const { id, field } of lookups) {
      if (this.asked.has(keyOf(id))) continue;
      const of = fields.get(keyOf(id)) ?? { id, fields: [] };
      of.fields.push(field);
      fields.set(keyOf(id), of);
    }
    for (const key of fields.keys()) this.asked.add(key);
    const records = [...fields.values()];
    for (let at = 0; at < records.length; at += FILLED_PER_CALL) {
      const these = records.slice(at, at + FILLED_PER_CALL);
      this.reads.push(
        this.org
          .read(
            this.objectApiName,
            these.map(({ id }) => id),
            these.flatMap((of) => of.fields),
          )
          .then(
            (held) => held.forEach((record, key) => this.values.set(key, record)),
            () => undefined,
          ),
      );
    }
  }

  /** Once every read is answered. */
  async read(): Promise<void> {
    await Promise.all(this.reads.splice(0));
  }

  /** What `field` of the record `id` held then, null for nothing; undefined when it is not known. */
  of(id: string, field: string): unknown {
    const record = this.values.get(keyOf(id));
    if (record === undefined || !(field in record)) return undefined;
    const held = record[field];
    return held === undefined || held === '' ? null : held;
  }
}
