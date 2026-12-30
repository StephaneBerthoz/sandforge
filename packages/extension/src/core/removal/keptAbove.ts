/**
 * What a pass of deletes has still to send that would take along a record it
 * left in the org.
 *
 * A delete the network broke goes again once someone looked at the record,
 * and leaves it when it was changed meanwhile (`changedSinceSent.ts`). Left
 * so, a task still went a call later: with the contact it hung from, which
 * the org deletes with everything under it. A pass tells this one what it
 * left, and is told which of its own records hold them: read up from the
 * record left, through its lookups, to the parents whose describe says the
 * org deletes such a child along, and from those to theirs.
 *
 * What could not be read tells nothing of what is above: until the pass ends,
 * every record it has still to send may be, and stays (`unread`).
 */

import * as z from 'zod';
import { extractErrorMessage } from '../common/extractErrorMessage.js';
import { readRecordsById, type OrgSession } from '../../modules/dataops/RecordRemoval.js';

/** What is read of the org, from a record up to what it hangs from. */
export interface AboveOrg extends Pick<OrgSession, 'query'> {
  describe(objectApiName: string): Promise<unknown>;
  describeGlobal(): Promise<unknown>;
}

/** Objects no delete of a record goes through: a lookup to these alone is not read. */
const NEVER_ABOVE: ReadonlySet<string> = new Set(['User', 'Group', 'Organization', 'RecordType']);

/** An object's describe, as far as it is read here. */
const describedSchema = z.object({
  fields: z.array(
    z.object({ name: z.string(), type: z.string(), referenceTo: z.array(z.string()).optional() }),
  ),
  childRelationships: z
    .array(
      z.object({
        childSObject: z.string(),
        field: z.string().nullish(),
        cascadeDelete: z.boolean().optional(),
      }),
    )
    .optional(),
});
type Described = z.infer<typeof describedSchema>;

/** The first characters of the ids of each object, as the org lists its objects. */
const prefixesSchema = z.object({
  sobjects: z.array(z.object({ name: z.string(), keyPrefix: z.string().nullish() }).loose()),
});

const keyOf = (id: string): string => id.slice(0, 15);

/** See the module's comment. */
export class KeptAbove {
  /** By key, the objects of the records that stay under each record they hang from. */
  private readonly held = new Map<string, Set<string>>();
  /** The records read up from already, by key. */
  private readonly climbed = new Set<string>();
  private readonly described = new Map<string, Promise<Described>>();
  private prefixes: ReadonlyMap<string, string> | undefined;
  private why: string | undefined;

  constructor(private readonly org: AboveOrg) {}

  /** Why what a record left hangs from is not known, in words: any other may be above it. */
  get unread(): string | undefined {
    return this.why;
  }

  /**
   * The objects of the records left that a delete of the record would take
   * along; none, of one no record left is known to hang from, or that is not
   * known to be apart from them ({@link unread}); undefined when it may go.
   */
  holdersOf(id: string): readonly string[] | undefined {
    const holders = this.held.get(keyOf(id));
    if (holders) return [...holders];
    return this.why === undefined ? undefined : [];
  }

  /** Why the record is kept, in words; undefined when it may go. */
  reasonOf(id: string): string | undefined {
    const holders = this.held.get(keyOf(id));
    if (!holders) return this.why;
    return (
      `Kept: ${[...holders].join(', ')} records that stay hang from them, and the org deletes ` +
      'such records along.'
    );
  }

  /** Told of the records of `objectApiName` left in the org: what they hang from stays with them. */
  async leave(objectApiName: string, ids: readonly string[]): Promise<void> {
    let above = new Map([[objectApiName, new Set(ids)]]);
    while (above.size > 0 && this.why === undefined) {
      const next = new Map<string, Set<string>>();
      for (const [child, left] of above) {
        const open = [...left].filter((id) => !this.climbed.has(keyOf(id)));
        if (open.length === 0) continue;
        try {
          for (const [parent, parents] of await this.parentsOf(child, open)) {
            next.set(parent, new Set([...(next.get(parent) ?? []), ...parents]));
          }
        } catch (err: unknown) {
          this.why =
            `Kept: the org did not say what the ${objectApiName} records that stay in it hang from ` +
            `(${extractErrorMessage(err)}), and deleting these could delete them too. Run the same ` +
            'again to have it read again.';
          return;
        }
        for (const id of open) this.climbed.add(keyOf(id));
      }
      above = next;
    }
  }

  private describe(objectApiName: string): Promise<Described> {
    const known = this.described.get(objectApiName);
    if (known) return known;
    const read = this.org.describe(objectApiName).then((answer) => describedSchema.parse(answer));
    this.described.set(objectApiName, read);
    return read;
  }

  /** The object of the record `id` a lookup to several names: the one whose ids begin so. */
  private async objectOf(id: string, among: readonly string[]): Promise<string> {
    if (among.length === 1) return among[0];
    this.prefixes ??= new Map(
      prefixesSchema
        .parse(await this.org.describeGlobal())
        .sobjects.flatMap(({ name, keyPrefix }) => (keyPrefix ? [[name, keyPrefix] as const] : [])),
    );
    const named = among.find((name) => this.prefixes?.get(name) === id.slice(0, 3));
    if (named === undefined) throw new Error(`no object it lists has the id ${id.slice(0, 3)}…`);
    return named;
  }

  /** The records whose delete takes one of `ids` along, by object, each noted held by them. */
  private async parentsOf(
    child: string,
    ids: readonly string[],
  ): Promise<Map<string, Set<string>>> {
    const parents = new Map<string, Set<string>>();
    const lookups = (await this.describe(child)).fields.flatMap(({ name, type, referenceTo }) => {
      const to = (referenceTo ?? []).filter((object) => !NEVER_ABOVE.has(object));
      return type === 'reference' && to.length > 0 ? [{ name, to: referenceTo ?? [] }] : [];
    });
    if (lookups.length === 0) return parents;
    const rows = await readRecordsById(
      this.org,
      child,
      lookups.map(({ name }) => name),
      ids,
    );
    for (const row of rows) {
      const under = this.held.get(keyOf(String(row.Id))) ?? [];
      for (const { name, to } of lookups) {
        const parent = row[name];
        if (typeof parent !== 'string') continue;
        const object = await this.objectOf(parent, to);
        if (NEVER_ABOVE.has(object)) continue;
        const { childRelationships = [] } = await this.describe(object);
        const along = childRelationships.some(
          (relation) =>
            relation.childSObject === child &&
            relation.field === name &&
            relation.cascadeDelete === true,
        );
        if (!along) continue;
        this.held.set(
          keyOf(parent),
          new Set([...(this.held.get(keyOf(parent)) ?? []), child, ...under]),
        );
        parents.set(object, (parents.get(object) ?? new Set<string>()).add(parent));
      }
    }
    return parents;
  }
}
