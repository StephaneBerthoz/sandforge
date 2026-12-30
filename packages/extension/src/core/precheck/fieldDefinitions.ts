import { sanitizeSoqlObjectName } from '@sandforge/shared';
import * as z from 'zod';

import { extractErrorMessage } from '../common/extractErrorMessage.js';
import { MAX_STATEMENT_URI_CHARS, uriLength } from '../common/wideRead.js';

/**
 * What the org itself says about a field, beyond its describe: how an admin
 * classified its data in Setup, and whether field history keeps its changes.
 *
 * The describe of the data API says none of it. The Tooling API's
 * `FieldDefinition` does, one row per field, standard and custom alike:
 * `ComplianceGroup` (Compliance Categorization: GDPR, CCPA, HIPAA, PCI, PII,
 * COPPA, PersonalInfo), `SecurityClassification` (Data Sensitivity Level),
 * `BusinessStatus` (Field Usage) and `IsFieldHistoryTracked`. Asked live of a
 * scratch org, a statement on one object answered every field of the object
 * in one page; a statement with an `OR` was refused ("Disjunctions not
 * supported"), and one with no filter on the object too ("a filter on a
 * reified column is required"). A filter `EntityDefinition.QualifiedApiName
 * IN (...)` is accepted: several objects are read in one statement, each row
 * saying its object.
 */

/** One page of a Tooling query, as `conn.tooling.query` answers it. */
export interface ToolingPage {
  done: boolean;
  records: unknown[];
  nextRecordsUrl?: string;
}

/** Reads one Tooling statement; `more` follows a page's `nextRecordsUrl`, when the caller can. */
export interface ToolingRead {
  query(soql: string): Promise<ToolingPage>;
  more?(nextRecordsUrl: string): Promise<ToolingPage>;
}

/** What `FieldDefinition` says of one field. */
export interface FieldDefinitionFacts {
  /** The field's API name, as the org writes it. */
  name: string;
  /**
   * The compliance groups an admin put the field in (Compliance
   * Categorization), as the org writes them, `GDPR` or `PII`: empty when none.
   */
  complianceGroups: string[];
  /** The field's Data Sensitivity Level (`Confidential`, `Restricted`…), when one is set. */
  securityClassification?: string;
  /** The field's Field Usage (`Active`, `DeprecateCandidate`, `Hidden`), when one is set. */
  businessStatus?: string;
  /** Whether field history tracking keeps the field's changes, old value and new. */
  historyTracked: boolean;
}

/** What `FieldDefinition` says of the fields of one object. */
export interface ObjectFieldDefinitions {
  /** By field API name in lower case. */
  fields: Map<string, FieldDefinitionFacts>;
  /**
   * The org's answer when it refused the read, or {@link NO_FIELD_LISTED}: the
   * fields are then unknown, not unclassified, and nothing may be concluded
   * from their absence.
   */
  refused?: string;
}

const rowSchema = z
  .object({
    EntityDefinition: z.object({ QualifiedApiName: z.string() }).loose().nullish(),
    QualifiedApiName: z.string(),
    ComplianceGroup: z.string().nullish(),
    SecurityClassification: z.string().nullish(),
    BusinessStatus: z.string().nullish(),
    IsFieldHistoryTracked: z.boolean().nullish(),
  })
  .loose();

/** The columns a statement of several objects reads: each row says its object first. */
const COLUMNS =
  'SELECT EntityDefinition.QualifiedApiName, QualifiedApiName, ComplianceGroup, ' +
  'SecurityClassification, BusinessStatus, IsFieldHistoryTracked FROM FieldDefinition';

/**
 * The statement that asks `FieldDefinition` for every field of several
 * objects, by their names in one `IN` list.
 */
export function fieldDefinitionsStatement(objectApiNames: readonly string[]): string {
  const names = objectApiNames.map((name) => `'${sanitizeSoqlObjectName(name)}'`).join(', ');
  return `${COLUMNS} WHERE EntityDefinition.QualifiedApiName IN (${names})`;
}

/**
 * Objects one statement names, at most. Its rows are every field of each, and
 * the org answers a page of up to 2 000 rows: a standard object holds some
 * fifty to a hundred and twenty fields, so ten of them come back in one page,
 * and an object of hundreds of custom fields in a page or two more, followed.
 * Ten also keep a whole org's hundreds of objects to some tens of requests,
 * where one statement an object sent one each.
 */
export const OBJECTS_PER_STATEMENT = 10;

/** The objects in groups a statement each: at most {@link OBJECTS_PER_STATEMENT}, within the URI budget. */
function statementGroups(objectApiNames: readonly string[]): string[][] {
  const groups: string[][] = [];
  let group: string[] = [];
  for (const name of objectApiNames) {
    const next = [...group, name];
    const full =
      group.length >= OBJECTS_PER_STATEMENT ||
      uriLength(fieldDefinitionsStatement(next)) > MAX_STATEMENT_URI_CHARS;
    if (group.length > 0 && full) {
      groups.push(group);
      group = [name];
    } else {
      group = next;
    }
  }
  if (group.length > 0) groups.push(group);
  return groups;
}

/** A multi-select picklist's value, `GDPR;PII`, as its values. */
function groupsOf(value: string | null | undefined): string[] {
  if (value === null || value === undefined) return [];
  return value
    .split(';')
    .map((group) => group.trim())
    .filter((group) => group !== '');
}

/** A picklist's value, left out when blank. */
function setOrUndefined(value: string | null | undefined): string | undefined {
  return value === null || value === undefined || value.trim() === '' ? undefined : value;
}

/** The facts of one row of `FieldDefinition`. */
function factsOf(row: z.infer<typeof rowSchema>): FieldDefinitionFacts {
  const facts: FieldDefinitionFacts = {
    name: row.QualifiedApiName,
    complianceGroups: groupsOf(row.ComplianceGroup),
    historyTracked: row.IsFieldHistoryTracked === true,
  };
  const security = setOrUndefined(row.SecurityClassification);
  if (security !== undefined) facts.securityClassification = security;
  const status = setOrUndefined(row.BusinessStatus);
  if (status !== undefined) facts.businessStatus = status;
  return facts;
}

/**
 * What is said of an object the org answered without one field of it.
 *
 * `FieldDefinition` gives a row for each field, classified or not: asked live,
 * 54 for Contact and 586 for ten standard objects. No row is no answer, and
 * nothing says the user may not read it: taken for "nothing is classified", a
 * masking left the field an admin had marked and ended a success.
 */
export const NO_FIELD_LISTED = 'the org listed no field there';

/** The same of a search over the objects of the org, which found none where no object asked by name was answered. */
export const NO_FIELD_FOUND = 'the org listed no field of any object';

/** What the org says of an object from the fields it listed: none, and it did not answer. */
function definitionsOf(fields: Map<string, FieldDefinitionFacts>): ObjectFieldDefinitions {
  return fields.size > 0 ? { fields } : { fields, refused: NO_FIELD_LISTED };
}

/**
 * Reads one group of objects in one statement, its pages followed when the
 * caller can: by object as given, its fields. Throws when the org refuses the
 * statement, answers more pages than the caller can follow, or a row the read
 * cannot give to its object.
 */
async function readGroup(
  read: ToolingRead,
  group: readonly string[],
  sent: () => void,
): Promise<Map<string, Map<string, FieldDefinitionFacts>>> {
  sent();
  let page = await read.query(fieldDefinitionsStatement(group));
  const rows: unknown[] = [...page.records];
  while (!page.done) {
    if (page.nextRecordsUrl === undefined || read.more === undefined) {
      throw new Error('FieldDefinition answered more than one page');
    }
    sent();
    page = await read.more(page.nextRecordsUrl);
    rows.push(...page.records);
  }
  const byName = new Map(group.map((name) => [name.toLowerCase(), name]));
  const fields = new Map(group.map((name) => [name, new Map<string, FieldDefinitionFacts>()]));
  for (const raw of rows) {
    const row = rowSchema.safeParse(raw);
    if (!row.success) throw new Error('FieldDefinition answered a row with no field name');
    // A row of one object's statement is its own; of several, it says its object.
    const entity = row.data.EntityDefinition?.QualifiedApiName;
    const owner =
      entity !== undefined
        ? byName.get(entity.toLowerCase())
        : group.length === 1
          ? group[0]
          : undefined;
    if (owner === undefined)
      throw new Error('FieldDefinition answered a row of no object asked for');
    const facts = factsOf(row.data);
    fields.get(owner)?.set(facts.name.toLowerCase(), facts);
  }
  return fields;
}

/**
 * Reads, for each object, what `FieldDefinition` says of its fields: the
 * objects in groups of at most {@link OBJECTS_PER_STATEMENT}, one statement a
 * group, its pages followed when the caller can. A group the org refuses is
 * read again one object at a time, so that an object the org refuses does not
 * take the others with it; an object whose own read the org refuses, or
 * answers in more pages than the caller can follow, or without one field of
 * it, is kept with why under `refused`, and the others are read all the same.
 *
 * @param read - The Tooling reads of the org.
 * @param objectApiNames - The objects to read, each once.
 * @returns By object as given, what the org says of its fields; and the requests sent.
 */
export async function readFieldDefinitions(
  read: ToolingRead,
  objectApiNames: readonly string[],
): Promise<{ objects: Map<string, ObjectFieldDefinitions>; requests: number }> {
  const objects = new Map<string, ObjectFieldDefinitions>();
  let requests = 0;
  const sent = (): void => {
    requests++;
  };
  for (const group of statementGroups([...new Set(objectApiNames)])) {
    try {
      for (const [name, fields] of await readGroup(read, group, sent)) {
        objects.set(name, definitionsOf(fields));
      }
      continue;
    } catch (err: unknown) {
      if (group.length === 1) {
        objects.set(group[0], { fields: new Map(), refused: extractErrorMessage(err) });
        continue;
      }
    }
    // Refused whole: each object alone, so that one refusal stays its own.
    for (const name of group) {
      try {
        objects.set(
          name,
          definitionsOf((await readGroup(read, [name], sent)).get(name) ?? new Map()),
        );
      } catch (err: unknown) {
        objects.set(name, { fields: new Map(), refused: extractErrorMessage(err) });
      }
    }
  }
  return { objects, requests };
}
