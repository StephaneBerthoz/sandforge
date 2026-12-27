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

import { sanitizeSoqlObjectName, type UnreadWhy } from '@sandforge/shared';
import * as z from 'zod';

import { extractErrorMessage } from '../common/extractErrorMessage.js';
import { CONTACT } from '../common/platformRecords.js';
import { MAX_STATEMENT_URI_CHARS } from '../common/wideRead.js';

/**
 * A custom field's name: `__c`, a person account's `__pc` — the contact's
 * own field, as its account lists it — or the `__s` of a part of a compound
 * custom field, a location's latitude or an address's city, `__ps` on a person
 * account. Any other is a standard field, which no one deletes: only custom
 * fields go to Deleted Fields.
 */
const CUSTOM_FIELD = /__p?[cs]$/i;

/** A part of a compound custom field, `Site__Latitude__s`, and the field it is part of. */
const COMPOUND_PART = /^(.+)__[A-Za-z]+__s$/i;

/** A person account's field, `Region__pc` or a part `Home__City__ps`: the contact's `Region__c`, `Home__c`. */
const PERSON_FIELD = /^(.+?)(?:__pc|__[A-Za-z]+__ps)$/i;

/** A field's name as it may go between quotes in a statement. */
const FIELD_NAME = /^[A-Za-z][A-Za-z0-9_]*$/;

/**
 * A part of a standard address, after the prefix it shares with its address:
 * `Billing` of `BillingCity`, none of a lead's `City`.
 */
const ADDRESS_PART =
  /^(.*?)(Street|City|State|PostalCode|Country|StateCode|CountryCode|Latitude|Longitude|GeocodeAccuracy)$/;

/** The parts an address has that a location, whose parts are its latitude and longitude, has not. */
const ADDRESS_ONLY_PARTS = ['Street', 'City', 'State', 'PostalCode', 'Country'];

/** The objects whose custom fields are an activity's, defined once for both. */
const ACTIVITIES = new Set(['Task', 'Event']);

/**
 * Names one statement asks `FieldDefinition` for at most, whatever the URI
 * leaves room for: each answers one row at most, so the whole answer fits
 * the first page of a query, which is all a Tooling read here takes.
 */
const DEFINITIONS_PER_STATEMENT = 200;

/**
 * Why the fields of a statement are not told when its answer says more pages
 * follow: a field the next page lists, taken for one the org lacks, was said
 * absent.
 */
const MORE_THAN_ONE_PAGE = 'FieldDefinition answered more than one page';

/** {@link MORE_THAN_ONE_PAGE} by its code, for the page to say it. */
const MORE_PAGES: UnreadWhy = { code: 'MORE_PAGES' };

/** Why the fields of a statement are not told when its answer's rows name no field. */
const ROWS_WITHOUT_NAME = 'FieldDefinition answered rows with no field name';

/** {@link ROWS_WITHOUT_NAME} by its code, for the page to say it. */
const UNNAMED_ROWS: UnreadWhy = { code: 'UNNAMED_ROWS' };

/**
 * Why the fields of a statement are not told when the reader it was handed
 * to answered it neither way: no rows, no refusal.
 */
const NO_ANSWER = 'FieldDefinition gave no answer to its statement';

/** {@link NO_ANSWER} by its code, for the page to say it. */
const UNANSWERED: UnreadWhy = { code: 'UNANSWERED' };

/** One page of a Tooling query, as far as the read of `FieldDefinition` needs it. */
export interface DefinitionsPage {
  /** Whether no page follows. */
  done: boolean;
  records: unknown[];
}

/** A statement of a read handed over with the others, and what becomes of its answer. */
export interface DefinitionStatement {
  soql: string;
  /**
   * The rows the org answered it with; `more` when it said more pages
   * follow, the rows its first page alone, and the statement is not told.
   */
  take(records: readonly unknown[], more?: true): void;
  /**
   * Why it was not read: the org's answer, or why it was not sent; and
   * `unread`, the code of a reason of SandForge's own, for the page.
   */
  refused(reason: string, unread?: UnreadWhy): void;
}

/** Where the statements go: the Tooling API of the org whose fields are asked about. */
export interface DefinitionsReader {
  tooling(soql: string): Promise<DefinitionsPage>;
  /**
   * Every statement of a read at once, sent as the reader can — several a
   * request, a few requests at a time, within a bound of requests and of
   * time — each answered through `take` or `refused`; and the requests it
   * sent. Without it, the statements go a request each, one after the other:
   * a clone's hundred objects then took a hundred requests in a row.
   */
  readAll?(statements: readonly DefinitionStatement[]): Promise<number>;
}

/** Whether a field is a custom one: `__c`, a person account's `__pc`, or a part of a compound one, `__s` or `__ps`. */
export function isCustomField(field: string): boolean {
  return CUSTOM_FIELD.test(field);
}

/**
 * Where `FieldDefinition` lists a custom field: under its object and name;
 * a part of a compound field under the field it is part of, which is listed
 * where its parts are not; a person account's field under the contact.
 * Undefined for a standard field, and for a name no statement may quote.
 */
export function definitionOf(
  objectApiName: string,
  field: string,
): { entity: string; name: string } | undefined {
  if (!FIELD_NAME.test(field) || !CUSTOM_FIELD.test(field)) return undefined;
  const person = PERSON_FIELD.exec(field);
  if (person) return { entity: CONTACT, name: `${person[1]}__c` };
  const part = COMPOUND_PART.exec(field);
  if (part) return { entity: objectApiName, name: `${part[1]}__c` };
  return { entity: objectApiName, name: field };
}

/**
 * The standard address a standard field is a part of — `BillingAddress` of
 * `BillingCity`, `Address` of a lead's `City` — read from its name and the
 * fields the source holds beside it. Undefined for a field whose name is no
 * part's; null for one whose name is, where the source holds no street, city,
 * state, postal code nor country of the same prefix: a `LastKnownLatitude`
 * is a part of a location, and of which compound field is not known.
 *
 * `FieldDefinition` lists an address and never its parts: asked live, it
 * listed no `BillingCity` on either org probed, a field every account has.
 */
export function standardAddressOf(
  field: string,
  sourceFields: ReadonlySet<string>,
): string | null | undefined {
  if (CUSTOM_FIELD.test(field)) return undefined;
  const part = ADDRESS_PART.exec(field);
  if (!part) return undefined;
  const [, prefix, name] = part;
  return ADDRESS_ONLY_PARTS.some((other) => other !== name && sourceFields.has(`${prefix}${other}`))
    ? `${prefix}Address`
    : null;
}

/** Where `FieldDefinition` is asked about a field, and whether its not listing it says anything. */
interface Definition {
  entity: string;
  name: string;
  /** Set where `FieldDefinition` not listing the name tells nothing, not yet probed. */
  unlistedUntold?: true;
}

/**
 * Where `FieldDefinition` is asked about a field of another org's describe,
 * a clone's source's, the target asked:
 * - a standard field under its object, as a custom one: the target may lack
 *   the feature that gives it, and then does not list it (`CurrencyIsoCode`,
 *   `RecordTypeId` without record types, as probed);
 * - a part of a standard address under its address ({@link standardAddressOf});
 * - a part of a compound custom field under the field it is part of;
 * - a person account's field under the account, which lists `PersonEmail`
 *   only where person accounts are on, and an activity's custom field under
 *   its task or event: listed, each is hidden; not listed, it is untold, as
 *   no probe has said where `FieldDefinition` lists them.
 *
 * Undefined where nothing can be asked: a name no statement may quote, or a
 * part of a compound field whose compound is not known.
 */
function crossOrgDefinitionOf(
  objectApiName: string,
  field: string,
  sourceFields: ReadonlySet<string>,
): Definition | undefined {
  if (!FIELD_NAME.test(field)) return undefined;
  if (!CUSTOM_FIELD.test(field)) {
    const address = standardAddressOf(field, sourceFields);
    if (address === null) return undefined;
    return { entity: objectApiName, name: address ?? field };
  }
  if (PERSON_FIELD.test(field)) {
    return { entity: objectApiName, name: field, unlistedUntold: true };
  }
  const part = COMPOUND_PART.exec(field);
  if (part) return { entity: objectApiName, name: `${part[1]}__c` };
  return ACTIVITIES.has(objectApiName)
    ? { entity: objectApiName, name: field, unlistedUntold: true }
    : { entity: objectApiName, name: field };
}

/** Fields whose read of `FieldDefinition` the org refused, or that was not made, and why. */
export interface UncertainFields {
  fields: string[];
  /** The org's answer, or SandForge's own reason in English. */
  reason: string;
  /** When the reason is SandForge's own, its code, for a page to say it. */
  unread?: UnreadWhy;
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
  /**
   * Fields whose read of `FieldDefinition` the org refused, or that was not
   * made, by why: those of an object past two hundred names go in several
   * statements, each answered on its own. Joined, two reasons were said of
   * every field of the object, in English in every language.
   */
  uncertain?: UncertainFields[];
  /**
   * Of another org's describe, the fields `FieldDefinition` cannot tell of:
   * a part of a compound field whose compound is not known, a name no
   * statement may quote, a person account's or an activity's custom field it
   * does not list (see `crossOrgDefinitionOf`).
   */
  untold?: string[];
}

/** What changes how the fields gone are asked about. */
export interface FieldsGoneOptions {
  /**
   * The describe the fields are gone from is another org's — a clone's
   * source's, set against its target's — rather than this org's own of
   * before: this org may never have had them. Every field is then asked
   * about, standard ones too, as `crossOrgDefinitionOf` says; `sourceFieldsOf`
   * gives the fields the source holds of an object, which tell the address a
   * part of one is of.
   */
  fromAnotherOrg?: { sourceFieldsOf: (objectApiName: string) => ReadonlySet<string> | undefined };
  /**
   * Whether an error the read throws is the caller's stop, which ends the
   * read rather than leaves its fields uncertain. Without it, nothing the
   * read meets ends it. A reader that takes the statements together
   * (`readAll`) stops its own read, and says why of each it did not send.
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
  /** Set where its not being listed tells nothing (`Definition.unlistedUntold`). */
  unlistedUntold?: true;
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
 * The statements go a request each, one after the other, or all to a reader
 * that sends them together (`DefinitionsReader.readAll`): a statement it did
 * not read, or answered with no rows to take, leaves its fields uncertain
 * with why.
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
  const across = options.fromAnotherOrg;
  for (const [objectApiName, fields] of missing) {
    const told: FieldsGone = { removed: [], hidden: [] };
    gone.set(objectApiName, told);
    const sourceFields = across?.sourceFieldsOf(objectApiName) ?? new Set<string>();
    for (const field of fields) {
      const definition: Definition | undefined = across
        ? crossOrgDefinitionOf(objectApiName, field, sourceFields)
        : definitionOf(objectApiName, field);
      if (definition === undefined) {
        // Of this org's own describe, a standard field, which no one deletes.
        if (across) (told.untold ??= []).push(field);
        else told.hidden.push(field);
        continue;
      }
      const names = asked.get(definition.entity) ?? new Map<string, AskedDefinition>();
      asked.set(definition.entity, names);
      const key = definition.name.toLowerCase();
      const of: AskedDefinition = names.get(key) ?? {
        name: definition.name,
        fields: [],
        ...(definition.unlistedUntold ? { unlistedUntold: true as const } : {}),
      };
      names.set(key, of);
      of.fields.push({ objectApiName, field });
    }
  }
  // Each object's statements, and what their answers list or why they were not read.
  const reads = [...asked].map(([entity, names]) => ({
    names,
    statements: definitionStatements(
      entity,
      [...names.values()].map(({ name }) => name),
    ),
    listed: new Set<string>(),
    refused: new Map<string, { reason: string; unread?: UnreadWhy }>(),
  }));
  let requests = 0;
  if (reader.readAll) {
    // Handed over together: the reader sends them as it can, and says why of
    // each it did not read. One it answers neither way stays uncertain too,
    // never absent for want of an answer.
    const answered = new Set<string>();
    const statements: DefinitionStatement[] = reads.flatMap(
      ({ statements: own, listed, refused }) =>
        own.map(({ soql, names }) => {
          const refuse = (reason: string, unread?: UnreadWhy): void => {
            answered.add(soql);
            for (const name of names) {
              refused.set(name.toLowerCase(), { reason, ...(unread ? { unread } : {}) });
            }
          };
          return {
            soql,
            take: (records, more) => {
              if (more === true) return refuse(MORE_THAN_ONE_PAGE, MORE_PAGES);
              const rows = fieldDefinitionsSchema.safeParse(records);
              if (!rows.success) return refuse(ROWS_WITHOUT_NAME, UNNAMED_ROWS);
              answered.add(soql);
              for (const row of rows.data) listed.add(row.QualifiedApiName.toLowerCase());
            },
            refused: refuse,
          };
        }),
    );
    requests = await reader.readAll(statements);
    for (const statement of statements) {
      if (!answered.has(statement.soql)) {
        statement.refused(NO_ANSWER, UNANSWERED);
      }
    }
  } else {
    for (const { statements, listed, refused } of reads) {
      for (const statement of statements) {
        requests++;
        try {
          const page = await reader.tooling(statement.soql);
          if (!page.done) throw new Error(MORE_THAN_ONE_PAGE);
          const rows = fieldDefinitionsSchema.safeParse(page.records);
          if (!rows.success) throw new Error(ROWS_WITHOUT_NAME);
          for (const row of rows.data) listed.add(row.QualifiedApiName.toLowerCase());
        } catch (err: unknown) {
          if (options.stops?.(err) === true) throw err;
          const reason = extractErrorMessage(err);
          for (const name of statement.names) refused.set(name.toLowerCase(), { reason });
        }
      }
    }
  }
  // By object, then by reason.
  const uncertain = new Map<string, Map<string, UncertainFields>>();
  for (const { names, listed, refused } of reads) {
    for (const [key, { fields, unlistedUntold }] of names) {
      const why = refused.get(key);
      for (const { objectApiName, field } of fields) {
        const told = gone.get(objectApiName);
        if (told === undefined) continue;
        if (why !== undefined) {
          const held = uncertain.get(objectApiName) ?? new Map<string, UncertainFields>();
          uncertain.set(objectApiName, held);
          const alike = held.get(why.reason) ?? { fields: [], ...why };
          held.set(why.reason, alike);
          alike.fields.push(field);
        } else if (listed.has(key)) {
          told.hidden.push(field);
        } else if (unlistedUntold) {
          (told.untold ??= []).push(field);
        } else {
          told.removed.push(field);
        }
      }
    }
  }
  for (const [objectApiName, told] of gone) {
    told.removed.sort();
    told.hidden.sort();
    told.untold?.sort();
    const held = uncertain.get(objectApiName);
    if (held !== undefined) {
      told.uncertain = [...held.values()].map((alike) => ({
        ...alike,
        fields: alike.fields.sort(),
      }));
    }
  }
  return { gone, requests };
}

/** Every uncertain field of an object at once, with each reason once, as the checkpoint's diff keeps them. */
export function uncertainTogether(uncertain: readonly UncertainFields[]): {
  fields: string[];
  reason: string;
} {
  return {
    fields: uncertain.flatMap(({ fields }) => fields).sort(),
    reason: uncertain.map(({ reason }) => reason).join('; '),
  };
}
