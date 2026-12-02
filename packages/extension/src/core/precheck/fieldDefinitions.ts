import { sanitizeSoqlObjectName } from '@sandforge/shared';
import * as z from 'zod';

import { extractErrorMessage } from '../common/extractErrorMessage.js';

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
 * supported"), so each object is one statement of its own.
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
   * The org's answer when it refused the read: the fields are then unknown,
   * not unclassified, and nothing may be concluded from their absence.
   */
  refused?: string;
}

const rowSchema = z
  .object({
    QualifiedApiName: z.string(),
    ComplianceGroup: z.string().nullish(),
    SecurityClassification: z.string().nullish(),
    BusinessStatus: z.string().nullish(),
    IsFieldHistoryTracked: z.boolean().nullish(),
  })
  .loose();

/** The statement that asks `FieldDefinition` for every field of one object. */
export function fieldDefinitionStatement(objectApiName: string): string {
  return (
    'SELECT QualifiedApiName, ComplianceGroup, SecurityClassification, BusinessStatus, ' +
    'IsFieldHistoryTracked FROM FieldDefinition WHERE EntityDefinition.QualifiedApiName = ' +
    `'${sanitizeSoqlObjectName(objectApiName)}'`
  );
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

/**
 * Reads, for each object, what `FieldDefinition` says of its fields: one
 * statement an object, its pages followed when the caller can. An object
 * whose read the org refuses, or answers in more pages than the caller can
 * follow, is kept with the org's answer under `refused`, and the others are
 * read all the same.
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
  for (const objectApiName of new Set(objectApiNames)) {
    const fields = new Map<string, FieldDefinitionFacts>();
    try {
      requests++;
      let page = await read.query(fieldDefinitionStatement(objectApiName));
      const rows: unknown[] = [...page.records];
      while (!page.done) {
        if (page.nextRecordsUrl === undefined || read.more === undefined) {
          throw new Error('FieldDefinition answered more than one page');
        }
        requests++;
        page = await read.more(page.nextRecordsUrl);
        rows.push(...page.records);
      }
      for (const raw of rows) {
        const row = rowSchema.safeParse(raw);
        if (!row.success) throw new Error('FieldDefinition answered a row with no field name');
        const facts: FieldDefinitionFacts = {
          name: row.data.QualifiedApiName,
          complianceGroups: groupsOf(row.data.ComplianceGroup),
          historyTracked: row.data.IsFieldHistoryTracked === true,
        };
        const security = setOrUndefined(row.data.SecurityClassification);
        if (security !== undefined) facts.securityClassification = security;
        const status = setOrUndefined(row.data.BusinessStatus);
        if (status !== undefined) facts.businessStatus = status;
        fields.set(facts.name.toLowerCase(), facts);
      }
      objects.set(objectApiName, { fields });
    } catch (err: unknown) {
      objects.set(objectApiName, { fields: new Map(), refused: extractErrorMessage(err) });
    }
  }
  return { objects, requests };
}
