/**
 * Whether an org defines the fields a describe does not show: the fields
 * gone from an object's describe told deleted (or never there) from hidden
 * by field-level security, by the Tooling API's `FieldDefinition`.
 *
 * The describe, and every query of the data API, leave out both alike, View
 * All Data and Modify All Data notwithstanding: a custom field no permission
 * granted was absent from an administrator's describe too. Asked live of a
 * Standard User with View Setup, the Tooling API's `FieldDefinition` listed
 * a standard field the user's profile hid and a custom field no permission
 * granted, and no longer listed that custom field once deleted, where the
 * data API's `FieldDefinition` and `EntityParticle` followed field-level
 * security as the describe does.
 *
 * A rewind asks it of the fields its org's describe no longer lists since
 * a checkpoint; a clone, of the source's fields its target's describe does
 * not list.
 */

import { sanitizeSoqlObjectName } from '@sandforge/shared';
import * as z from 'zod';

import { extractErrorMessage } from '../common/extractErrorMessage.js';
import { CONTACT } from '../common/platformRecords.js';
import { MAX_STATEMENT_URI_CHARS } from '../common/wideRead.js';

/**
 * A custom field's name: `__c`, a person account's `__pc` — the contact's
 * own field, as its account lists it — or the `__s` of a part of a compound
 * custom field, a location's latitude or an address's city. Any other is a
 * standard field, which no one deletes: only custom fields go to Deleted
 * Fields.
 */
const CUSTOM_FIELD = /__(?:c|pc|s)$/i;

/** A part of a compound custom field, `Site__Latitude__s`, and the field it is part of. */
const COMPOUND_PART = /^(.+)__[A-Za-z]+__s$/i;

/** A person account's field, `Region__pc`: the contact's `Region__c`. */
const PERSON_FIELD = /^(.+)__pc$/i;

/** A field's name as it may go between quotes in a statement. */
const FIELD_NAME = /^[A-Za-z][A-Za-z0-9_]*$/;

/**
 * Names one statement asks `FieldDefinition` for at most, whatever the URI
 * leaves room for: each answers one row at most, so the whole answer fits
 * the first page of a query, which is all a Tooling read here takes.
 */
const DEFINITIONS_PER_STATEMENT = 200;

/** One page of a Tooling query, as far as the read of `FieldDefinition` needs it. */
export interface DefinitionsPage {
  /** Whether no page follows. */
  done: boolean;
  records: unknown[];
}

/** Where the statements go: the Tooling API of the org whose fields are asked about. */
export interface DefinitionsReader {
  tooling(soql: string): Promise<DefinitionsPage>;
}

/**
 * Where `FieldDefinition` lists a custom field: under its object and name;
 * a part of a compound field under the field it is part of, which is listed
 * where its parts are not; a person account's field under the contact.
 * Undefined for a standard field, and for a name no statement may quote.
 *
 * Of another org's field (`fromAnotherOrg`), a standard field is asked under
 * its object too, and a person account's field under the account, which
 * lists it (`PersonEmail`, `Region__pc`) only where person accounts are on:
 * an org without them may hold the contact's field all the same.
 */
export function definitionOf(
  objectApiName: string,
  field: string,
  fromAnotherOrg = false,
): { entity: string; name: string } | undefined {
  if (!FIELD_NAME.test(field)) return undefined;
  if (!CUSTOM_FIELD.test(field)) {
    return fromAnotherOrg ? { entity: objectApiName, name: field } : undefined;
  }
  const person = PERSON_FIELD.exec(field);
  if (person) {
    return fromAnotherOrg
      ? { entity: objectApiName, name: field }
      : { entity: CONTACT, name: `${person[1]}__c` };
  }
  const part = COMPOUND_PART.exec(field);
  if (part) return { entity: objectApiName, name: `${part[1]}__c` };
  return { entity: objectApiName, name: field };
}

/** How the fields gone from an object's describe came out. */
export interface FieldsGone {
  /**
   * Fields `FieldDefinition` does not list: custom fields deleted since, or,
   * of another org's describe, fields the org never had.
   */
  removed: string[];
  /** Standard fields, and custom fields `FieldDefinition` still lists: hidden by field-level security. */
  hidden: string[];
  /** Fields whose read of `FieldDefinition` the org refused, with its answer. */
  uncertain?: { fields: string[]; reason?: string };
}

/** What changes how the fields gone are asked about. */
export interface FieldsGoneOptions {
  /**
   * The describe the fields are gone from is another org's — a clone's
   * source's, set against its target's — rather than this org's own of
   * before: this org may never have had them. A standard field is then
   * asked about too, the org perhaps without the feature that gives it
   * (`CurrencyIsoCode`), and so is a person account's field under the
   * account (see {@link definitionOf}).
   */
  fromAnotherOrg?: boolean;
  /**
   * Whether an error the read throws is the caller's stop, which ends the
   * read rather than leaves its fields uncertain. Without it, nothing the
   * read meets ends it.
   */
  stops?: (err: unknown) => boolean;
}

const fieldDefinitionsSchema = z.array(z.object({ QualifiedApiName: z.string() }).loose());

/**
 * The statements that ask `FieldDefinition` whether each of `names` of
 * `entity` is defined, each with the names it asks for, held to the URI's
 * budget and {@link DEFINITIONS_PER_STATEMENT}: one object a statement, as
 * the Tooling API was asked it live.
 */
function definitionStatements(
  entity: string,
  names: readonly string[],
): Array<{ soql: string; names: string[] }> {
  const head =
    'SELECT QualifiedApiName FROM FieldDefinition WHERE EntityDefinition.QualifiedApiName = ' +
    `'${sanitizeSoqlObjectName(entity)}' AND QualifiedApiName IN (`;
  const statementOf = (list: readonly string[]): string =>
    `${head}${list.map((name) => `'${name}'`).join(', ')})`;
  const statements: Array<{ soql: string; names: string[] }> = [];
  let list: string[] = [];
  for (const name of names) {
    const next = [...list, name];
    const full =
      next.length > DEFINITIONS_PER_STATEMENT ||
      encodeURIComponent(statementOf(next)).length > MAX_STATEMENT_URI_CHARS;
    if (list.length > 0 && full) {
      statements.push({ soql: statementOf(list), names: list });
      list = [name];
    } else {
      list = next;
    }
  }
  if (list.length > 0) statements.push({ soql: statementOf(list), names: list });
  return statements;
}

/** A name `FieldDefinition` is asked for, and the fields gone it answers for. */
interface AskedDefinition {
  name: string;
  fields: Array<{ objectApiName: string; field: string }>;
}

/**
 * Of the fields each object's describe does not list, which the org does
 * not define and which field-level security hides from the user.
 *
 * Of the org's own describe of before, a standard field gone is hidden, with
 * no request: no one deletes one. A custom field is asked of
 * `FieldDefinition` through the Tooling API, one object a statement: listed,
 * it is hidden; not listed, deleted since; a read the org refuses leaves its
 * fields uncertain, with the org's answer. Of another org's describe
 * (`fromAnotherOrg`), every field is asked so. Nothing is refused for it,
 * and every field gone is named in one of the three.
 *
 * @param missing - By object, the fields its describe does not list.
 * @returns By object, how its fields came out; and the requests it sent.
 * @throws What the read threw that `options.stops` says is the caller's stop.
 */
export async function fieldsGoneOf(
  reader: DefinitionsReader,
  missing: ReadonlyMap<string, readonly string[]>,
  options: FieldsGoneOptions = {},
): Promise<{ gone: Map<string, FieldsGone>; requests: number }> {
  const gone = new Map<string, FieldsGone>();
  // By the object `FieldDefinition` is asked of, by name in lower case.
  const asked = new Map<string, Map<string, AskedDefinition>>();
  for (const [objectApiName, fields] of missing) {
    const told: FieldsGone = { removed: [], hidden: [] };
    gone.set(objectApiName, told);
    for (const field of fields) {
      const definition = definitionOf(objectApiName, field, options.fromAnotherOrg === true);
      if (definition === undefined) {
        told.hidden.push(field);
        continue;
      }
      const names = asked.get(definition.entity) ?? new Map<string, AskedDefinition>();
      asked.set(definition.entity, names);
      const key = definition.name.toLowerCase();
      const of = names.get(key) ?? { name: definition.name, fields: [] };
      names.set(key, of);
      of.fields.push({ objectApiName, field });
    }
  }
  let requests = 0;
  const uncertain = new Map<string, { fields: string[]; reasons: string[] }>();
  for (const [entity, names] of asked) {
    const listed = new Set<string>();
    const refused = new Map<string, string>();
    const statements = definitionStatements(
      entity,
      [...names.values()].map(({ name }) => name),
    );
    for (const statement of statements) {
      requests++;
      try {
        const page = await reader.tooling(statement.soql);
        if (!page.done) throw new Error('FieldDefinition answered more than one page');
        const rows = fieldDefinitionsSchema.safeParse(page.records);
        if (!rows.success) throw new Error('FieldDefinition answered rows with no field name');
        for (const row of rows.data) listed.add(row.QualifiedApiName.toLowerCase());
      } catch (err: unknown) {
        if (options.stops?.(err) === true) throw err;
        const reason = extractErrorMessage(err);
        for (const name of statement.names) refused.set(name.toLowerCase(), reason);
      }
    }
    for (const [key, { fields }] of names) {
      const reason = refused.get(key);
      for (const { objectApiName, field } of fields) {
        const told = gone.get(objectApiName);
        if (told === undefined) continue;
        if (reason !== undefined) {
          const held = uncertain.get(objectApiName) ?? { fields: [], reasons: [] };
          uncertain.set(objectApiName, held);
          held.fields.push(field);
          if (!held.reasons.includes(reason)) held.reasons.push(reason);
        } else if (listed.has(key)) {
          told.hidden.push(field);
        } else {
          told.removed.push(field);
        }
      }
    }
  }
  for (const [objectApiName, told] of gone) {
    told.removed.sort();
    told.hidden.sort();
    const held = uncertain.get(objectApiName);
    if (held !== undefined) {
      told.uncertain = {
        fields: held.fields.sort(),
        ...(held.reasons.length > 0 ? { reason: held.reasons.join('; ') } : {}),
      };
    }
  }
  return { gone, requests };
}
