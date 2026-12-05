/**
 * The fields of the source a clone's target took none of the values of, and
 * why: what the write of each object leaves out of its rows for the target.
 *
 * A run writes the fields createable in both orgs, and only those: a field the
 * source lets it write and the target does not is left out of every row, and
 * was left out without a word. Metadata pushed to a scratch org without the
 * permission set that grants its fields cloned as a success, every one of
 * those fields empty. So each object's write notes the fields its rows carry
 * a value of that the target will not take (`note`), and the run says them
 * at its end with why, from the target:
 *
 * - its describe lists the field, read only, for the user the run writes as:
 *   `not-creatable`, with no request;
 * - its describe leaves it out: the Tooling API's `FieldDefinition` says
 *   whether the target defines it (`fieldsGoneOf`), listed `hidden` by
 *   field-level security, not listed `absent`; a read it refuses leaves the
 *   field `unclassified`, with its answer, and the run goes on. A part of a
 *   standard address is asked under its address, which `FieldDefinition`
 *   lists where it never lists a part; where `FieldDefinition` cannot tell,
 *   the field is `unclassified`, never `absent`.
 *
 * The rows are those handed to the writer (`rowsSentIn`), written or refused
 * alike: a field the write leaves out of a row for its kind of account — a
 * person account's of a row the target takes as a business account — is not
 * the target's doing, and is not noted.
 *
 * `FieldDefinition` is asked once a run of each field, one statement an
 * object: of the rows the gate is shown (`ahead`), before it prices the run,
 * so that the read is among what it counts as sent; of the rows then written,
 * only what the gate's rows did not carry, at the run's end. A field only
 * asked about ahead, every row of it held back after, is never named: the
 * target took none of its rows at all.
 */

import type { ForgeFieldNotWritten } from '@sandforge/shared';

import {
  fieldsGoneOf,
  standardAddressOf,
  type DefinitionsReader,
} from '../../core/metadata/fieldDefinitions.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { accountKindOf, leftOutForAccountKind } from '../../core/common/platformRecords.js';

/** A row as the source gave it. */
type Row = Readonly<Record<string, unknown>>;

/** What the write of one object sends of its rows' fields, as the run decided it. */
export interface FieldsOfTheWrite {
  /** The fields the source lets the run write. */
  source: ReadonlySet<string>;
  /** The fields the target lets the user the run writes as create. */
  creatable: ReadonlySet<string>;
  /** The fields the target's describe lists for that user, creatable or not. */
  described: ReadonlyArray<{ name: string }>;
  /**
   * The fields the user's choices keep out of the write under their own
   * name: left out, read masked, or written under the name a field map gives.
   */
  leftOut: (field: string) => boolean;
  /**
   * Of an account's rows, those the target takes as business accounts: their
   * person account's fields are left out for their kind (`leftOutForAccountKind`).
   */
  asBusiness?: ReadonlySet<Row> | undefined;
}

/** What the gate asks of the run about an object it is shown (`beforeTheGate`). */
export interface WriteOfTheRun {
  /** The fields the source lets the run write; undefined for an object the run did not read. */
  sourceOf(objectApiName: string): ReadonlySet<string> | undefined;
  /** The target's describe of the object, as the run holds it, or why it failed. */
  targetOf(objectApiName: string): Promise<
    | {
        ok: true;
        sets: { creatable: ReadonlySet<string>; fields: ReadonlyArray<{ name: string }> };
      }
    | { ok: false; error: unknown }
  >;
  /** The user's choices: the fields left out, and those written under another name. */
  choices: {
    fieldExclusions: Readonly<Record<string, readonly string[] | undefined>>;
    fieldMappings: Readonly<Record<string, Readonly<Record<string, string>> | undefined>>;
  };
}

/** A value a row carries: anything but none, `null` and the empty text. */
function carries(value: unknown): boolean {
  return value !== undefined && value !== null && value !== '';
}

/** Of `rows`, by field the target will take none of: the rows that carry a value of it. */
function notTakenOf(
  objectApiName: string,
  rows: ReadonlyArray<Row>,
  fields: FieldsOfTheWrite,
): Map<string, number> {
  const found = new Map<string, number>();
  for (const field of fields.source) {
    if (fields.creatable.has(field) || fields.leftOut(field)) continue;
    let carried = 0;
    for (const row of rows) {
      if (!carries(row[field])) continue;
      const kind = accountKindOf(row, fields.asBusiness?.has(row) === true);
      if (!leftOutForAccountKind(objectApiName, field, kind)) carried++;
    }
    if (carried > 0) found.set(field, carried);
  }
  return found;
}

/** Of the parts of the address `address`, whether the target's describe shows it or one of them. */
export function addressShown(
  address: string,
  source: ReadonlySet<string>,
  described: ReadonlySet<string>,
): boolean {
  if (described.has(address)) return true;
  for (const field of described) {
    if (standardAddressOf(field, source) === address) return true;
  }
  return false;
}

/** What `FieldDefinition` said of a field the target's describe leaves out. */
interface Told {
  reason: 'absent' | 'hidden' | 'unclassified';
  because?: string;
}

/** The fields a run's target took none of the values of: see the module's comment. */
export class FieldsNotWritten {
  /** By object, by field: the rows written that carried a value, and whether the target's describe lists it. */
  private readonly noted = new Map<string, Map<string, { rows: number; described: boolean }>>();
  /** By object, the fields its next read of `FieldDefinition` asks about. */
  private readonly toAsk = new Map<string, Set<string>>();
  /** By object, by field: what `FieldDefinition` said. */
  private readonly told = new Map<string, Map<string, Told>>();
  /** By object, the fields the source lets the run write: which tell the address a part is of. */
  private readonly sources = new Map<string, Set<string>>();
  /** By object, the fields the target's describe lists for the user the run writes as. */
  private readonly described = new Map<string, Set<string>>();

  /** Keeps what both orgs' describes say of an object's fields. */
  private keep(objectApiName: string, fields: FieldsOfTheWrite): Set<string> {
    const source = this.sources.get(objectApiName) ?? new Set<string>();
    this.sources.set(objectApiName, source);
    for (const field of fields.source) source.add(field);
    const described = this.described.get(objectApiName) ?? new Set<string>();
    this.described.set(objectApiName, described);
    for (const { name } of fields.described) described.add(name);
    return described;
  }

  /** Notes the fields `rows`, as written, carry a value of that the target takes none of. */
  note(
    objectApiName: string,
    rows: ReadonlyArray<Readonly<Record<string, unknown>>>,
    fields: FieldsOfTheWrite,
  ): void {
    const found = notTakenOf(objectApiName, rows, fields);
    if (found.size === 0) return;
    const described = this.keep(objectApiName, fields);
    const of =
      this.noted.get(objectApiName) ?? new Map<string, { rows: number; described: boolean }>();
    this.noted.set(objectApiName, of);
    for (const [field, carried] of found) {
      of.set(field, {
        rows: (of.get(field)?.rows ?? 0) + carried,
        described: described.has(field),
      });
      if (!described.has(field)) this.ask(objectApiName, field);
    }
  }

  /**
   * Of the rows the gate is shown, the fields the next read asks about,
   * named only once rows written carry them (`note`).
   */
  ahead(
    objectApiName: string,
    rows: ReadonlyArray<Readonly<Record<string, unknown>>>,
    fields: FieldsOfTheWrite,
  ): void {
    const found = notTakenOf(objectApiName, rows, fields);
    if (found.size === 0) return;
    const described = this.keep(objectApiName, fields);
    for (const field of found.keys()) {
      if (!described.has(field)) this.ask(objectApiName, field);
    }
  }

  /**
   * Of the rows the gate is shown, object by object, the fields the target
   * will take none of, asked about at once (`ahead`, then `classify`). An
   * object the run did not read, or whose target describe failed — written
   * with the source's fields — is asked nothing. Never throws.
   */
  async beforeTheGate(
    objects: ReadonlyArray<{
      objectApiName: string;
      rows: ReadonlyArray<Readonly<Record<string, unknown>>>;
    }>,
    run: WriteOfTheRun,
    reader: DefinitionsReader | undefined,
  ): Promise<void> {
    for (const { objectApiName, rows } of objects) {
      const source = run.sourceOf(objectApiName);
      if (source === undefined || rows.length === 0) continue;
      const target = await run.targetOf(objectApiName);
      if (!target.ok) continue;
      const excluded = new Set(run.choices.fieldExclusions[objectApiName] ?? []);
      const renamed = run.choices.fieldMappings[objectApiName] ?? {};
      this.ahead(objectApiName, rows, {
        source,
        creatable: target.sets.creatable,
        described: target.sets.fields,
        leftOut: (field) => excluded.has(field) || renamed[field] !== undefined,
      });
    }
    await this.classify(reader);
  }

  private ask(objectApiName: string, field: string): void {
    if (this.told.get(objectApiName)?.has(field) === true) return;
    const fields = this.toAsk.get(objectApiName) ?? new Set<string>();
    this.toAsk.set(objectApiName, fields);
    fields.add(field);
  }

  /**
   * Asks the target's `FieldDefinition` about the fields not asked about yet,
   * one statement an object. Never throws: a read the org refuses, or no read
   * at all, leaves them `unclassified`.
   */
  async classify(reader: DefinitionsReader | undefined): Promise<void> {
    if (this.toAsk.size === 0) return;
    const missing = new Map(
      [...this.toAsk].map(([objectApiName, fields]) => [objectApiName, [...fields]]),
    );
    this.toAsk.clear();
    const tell = (objectApiName: string, fields: readonly string[], told: Told): void => {
      const of = this.told.get(objectApiName) ?? new Map<string, Told>();
      this.told.set(objectApiName, of);
      for (const field of fields) of.set(field, told);
    };
    if (reader === undefined) {
      for (const [objectApiName, fields] of missing) {
        tell(objectApiName, fields, { reason: 'unclassified' });
      }
      return;
    }
    try {
      const { gone } = await fieldsGoneOf(reader, missing, {
        fromAnotherOrg: { sourceFieldsOf: (objectApiName) => this.sources.get(objectApiName) },
      });
      for (const [objectApiName, { removed, hidden, uncertain, untold }] of gone) {
        tell(objectApiName, removed, { reason: 'absent' });
        tell(objectApiName, hidden, { reason: 'hidden' });
        tell(objectApiName, untold ?? [], { reason: 'unclassified' });
        if (uncertain) {
          tell(objectApiName, uncertain.fields, {
            reason: 'unclassified',
            ...(uncertain.reason !== undefined ? { because: uncertain.reason } : {}),
          });
        }
      }
    } catch (err: unknown) {
      const because = extractErrorMessage(err);
      for (const [objectApiName, fields] of missing) {
        tell(objectApiName, fields, { reason: 'unclassified', because });
      }
    }
  }

  /** Every field noted, by object as written and by field name, with why the target took none. */
  list(): ForgeFieldNotWritten[] {
    const out: ForgeFieldNotWritten[] = [];
    for (const [objectApiName, fields] of this.noted) {
      for (const field of [...fields.keys()].sort()) {
        const { rows, described } = fields.get(field) ?? { rows: 0, described: false };
        const told = described ? undefined : this.told.get(objectApiName)?.get(field);
        out.push({
          objectApiName,
          field,
          reason: described
            ? 'not-creatable'
            : told?.reason === 'hidden' && this.partOfAShownAddress(objectApiName, field)
              ? 'unclassified'
              : (told?.reason ?? 'unclassified'),
          rows,
          ...(told?.because !== undefined ? { unclassifiedBecause: told.because } : {}),
        });
      }
    }
    return out;
  }

  /**
   * Whether a field is a part of an address the target's describe shows, the
   * address or another of its parts: field-level security hides an address
   * whole, so a part missing beside it is not hidden with it, and
   * `FieldDefinition`, which lists the address alone, cannot tell why — a
   * state code where the target has no state and country picklists, or a
   * part hidden on its own.
   */
  private partOfAShownAddress(objectApiName: string, field: string): boolean {
    const source = this.sources.get(objectApiName) ?? new Set<string>();
    const address = standardAddressOf(field, source);
    return (
      typeof address === 'string' &&
      addressShown(address, source, this.described.get(objectApiName) ?? new Set<string>())
    );
  }

  /** The run summary's part: the fields noted, or nothing when there were none. */
  summary(): { fieldsNotWritten?: ForgeFieldNotWritten[] } {
    const fieldsNotWritten = this.list();
    return fieldsNotWritten.length > 0 ? { fieldsNotWritten } : {};
  }
}

/** The rows of the rounds a write hands its writer, in their order: what it sends. */
export function rowsSentIn(
  rounds: ReadonlyArray<{ cleaned: ReadonlyArray<{ source: Row }> }>,
): Row[] {
  return rounds.flatMap(({ cleaned }) => cleaned.map(({ source }) => source));
}

/**
 * The reads of `FieldDefinition` of an org through a run's Tooling query,
 * which answers a page's rows: a statement asks two hundred names at most,
 * and the org answers a row a name at most, which the first page holds.
 * Undefined when the run has no such query.
 */
export function definitionsOfOrg(
  query: ((orgId: string, soql: string) => Promise<Record<string, unknown>[]>) | undefined,
  orgId: string,
): DefinitionsReader | undefined {
  if (query === undefined) return undefined;
  return { tooling: async (soql) => ({ done: true, records: await query(orgId, soql) }) };
}
