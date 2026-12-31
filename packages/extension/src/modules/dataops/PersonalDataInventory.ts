import type {
  PiiInventoryField,
  PiiInventoryObjectResult,
  PiiInventoryResult,
} from '@sandforge/shared';
import { PII_SAMPLE_SIZE } from '@sandforge/shared';

import { articleReads } from '../../core/common/articleReads.js';
import { CONTACT } from '../../core/common/platformRecords.js';
import type { PIIDetector } from '../../core/precheck/PIIDetector.js';
import type { ToolingRead } from '../../core/precheck/fieldDefinitions.js';
import type { ObjectClassification } from '../../core/precheck/readOrgClassification.js';
import { describesNoField } from '../../core/metadata/describesNoField.js';
import { readOrgClassification } from '../../core/precheck/readOrgClassification.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { describedObjectSchema } from './DataQualityScanner.js';
import type { DescribedField } from './DataQualityScanner.js';
import { addressPartsOf, everyPersonalField, nameOfItsPeople } from './everyPersonalField.js';
import { suggestMaskingRule } from './maskingSuggestion.js';
import { hiddenNamesOf } from './hiddenNames.js';
import { masksDraftsAlone } from './neverChanged.js';
import { textsOfOneLine } from './oneLineTextsInPlace.js';
import type { OrgSession } from './RecordRemoval.js';
import {
  maskedEncryptedFields,
  viewsEncryptedDataOnce,
  type RowsQuery,
  type ViewsEncrypted,
} from '../sync/encryptedFields.js';
import {
  choicesLeftOf,
  detectPersonalData,
  detectPersonalDataIn,
  holdsText,
  isFilledValue,
  isWrittenByPeople,
  searchKindOf,
  hiddenClassifiedFields,
  subjectNameField,
  untickedFieldsOf,
  withFieldsNamedForAPerson,
  withOrgClassification,
  type PersonalDataField,
} from './personalDataFields.js';
import { isPersonObject } from './personObjects.js';

/** What an inventory needs of the detector: its verdict, and the patterns it reads values with, their checks included. */
export type InventoryDetector = Pick<PIIDetector, 'detectPII' | 'contentMatches'>;

/** What an inventory is asked to read. */
export interface InventoryRequest {
  orgId: string;
  objects: string[];
  /**
   * List, besides the fields the detector and the org name, every field the
   * mode `everything` anonymizes (`everyPersonalField`): names, companies,
   * addresses, birthdates, long texts, and the texts of one line it reads
   * (`textsOfOneLine`). What the automatic masking template is drawn from.
   */
  everything?: boolean;
  /**
   * Whether it lists the parts of an address too (`addressPartsOf`): a state,
   * a country, the coordinates, which the detector names nothing of; and the
   * `Name` of an admin's object whose records are people (`nameOfItsPeople`).
   */
  addressParts?: boolean;
}

/**
 * Fields one sample query selects. An object with more text fields is read in
 * several queries, the same records each time — they are taken by Id — so the
 * query text stays well short of what the org accepts in a URL.
 */
export const SAMPLE_FIELDS_PER_QUERY = 100;

/**
 * The last {@link PII_SAMPLE_SIZE} records of an object by Id, `fields` of
 * each. The Id order makes every query of a wide object return the same
 * records, which are then put back together.
 */
export async function readSample(
  conn: Pick<OrgSession, 'query'>,
  objectApiName: string,
  fields: ReadonlyArray<Pick<DescribedField, 'name'>>,
): Promise<Array<Record<string, unknown>>> {
  const byId = new Map<string, Record<string, unknown>>();
  const order: string[] = [];
  const names = fields.map((f) => assertSoqlIdentifier(f.name)).filter((n) => n !== 'Id');
  const chunks: string[][] = [];
  for (let at = 0; at < names.length; at += SAMPLE_FIELDS_PER_QUERY) {
    chunks.push(names.slice(at, at + SAMPLE_FIELDS_PER_QUERY));
  }
  if (chunks.length === 0) chunks.push([]);
  const reads = articleReads(conn);
  for (const chunk of chunks) {
    const answer = await reads.query(
      `SELECT ${['Id', ...chunk].join(', ')} FROM ${objectApiName} ` +
        `ORDER BY Id DESC LIMIT ${PII_SAMPLE_SIZE}`,
    );
    for (const raw of answer.records) {
      if (typeof raw !== 'object' || raw === null) continue;
      const record: Record<string, unknown> = { ...(raw as Record<string, unknown>) };
      delete record.attributes;
      const id = typeof record.Id === 'string' ? record.Id : undefined;
      if (!id) continue;
      const known = byId.get(id);
      if (known) Object.assign(known, record);
      else {
        byId.set(id, record);
        order.push(id);
      }
    }
  }
  return order.map((id) => byId.get(id) as Record<string, unknown>);
}

/** Every row a short statement of the org returns. */
function rowsOf(conn: Pick<OrgSession, 'query'>): RowsQuery {
  return async (soql) => (await conn.query(soql)).records as Array<Record<string, unknown>>;
}

/**
 * Read one object. A describe the org refuses fails the object, not the
 * inventory; a classification it refused to read leaves the detector alone.
 */
async function inventoryObject(
  conn: Pick<OrgSession, 'describe' | 'query'>,
  detector: InventoryDetector,
  requested: string,
  orgClassification?: ObjectClassification,
  everything = false,
  addressParts = false,
  viewsEncrypted: ViewsEncrypted = viewsEncryptedDataOnce(rowsOf(conn)),
): Promise<PiiInventoryObjectResult> {
  let described;
  let objectApiName: string;
  try {
    described = describedObjectSchema.parse(await conn.describe(assertSoqlIdentifier(requested)));
    objectApiName = assertSoqlIdentifier(described.name);
    if (described.queryable === false) throw new Error(`${objectApiName} cannot be queried.`);
    if (described.fields.length === 0) throw new Error(describesNoField(objectApiName));
  } catch (err: unknown) {
    return { status: 'failed', objectApiName: requested, message: extractErrorMessage(err) };
  }

  // Named from their names and types first: the sample reads those, and every
  // text field people write, whose values may give away what their names do not.
  // What an erasure writes over by the words of an API name alone, `Tel__c` or
  // a `Mobile__c` of type Number, is listed with what the detector names; the
  // mode `everything` reads those words for itself, and says which hold a number.
  const named = (found: PersonalDataField[]): PersonalDataField[] =>
    everything ? found : withFieldsNamedForAPerson(found, described.fields);
  const byNameAndType = named(detectPersonalData(detector, objectApiName, described.fields));
  const classified = orgClassification?.fields;
  // The checkboxes that say something of a person, which an erasure unticks too.
  const unticked = untickedFieldsOf(objectApiName, described.fields, classified);
  const notNamed = (found: readonly PersonalDataField[]): PersonalDataField[] =>
    addressParts
      ? [addressPartsOf, nameOfItsPeople].flatMap((read) =>
          read(objectApiName, described.fields, found),
        )
      : [];
  // The fields the org classifies are sampled too: how many records fill
  // them is said of them as of the others.
  const toSample = new Set([
    ...notNamed(byNameAndType).map((d) => d.field.name),
    ...byNameAndType.map((d) => d.field.name),
    ...described.fields.filter((f) => classified?.has(f.name.toLowerCase())).map((f) => f.name),
    ...unticked.map((d) => d.field.name),
  ]);
  const sampled = described.fields.filter(
    (f) => (holdsText(f) && isWrittenByPeople(f)) || toSample.has(f.name),
  );

  let sample: Array<Record<string, unknown>> = [];
  let sampleError: string | undefined;
  try {
    sample = await readSample(conn, objectApiName, sampled);
  } catch (err: unknown) {
    sampleError = extractErrorMessage(err);
  }

  const nameOrOrg = withOrgClassification(
    sampleError
      ? byNameAndType
      : named(await detectPersonalDataIn(detector, objectApiName, described.fields, sample)),
    described.fields,
    classified,
  );
  const detected = everything
    ? everyPersonalField(objectApiName, described.fields, nameOrOrg, classified)
    : [...nameOrOrg, ...unticked, ...notNamed(nameOrOrg)];
  // On an object the user may not edit, no text is read to be written back.
  const oneLine =
    everything && described.updateable !== false
      ? textsOfOneLine(
          objectApiName,
          described.fields,
          detected.map((d) => d.field.name),
          (contactFields) => detectPersonalData(detector, CONTACT, contactFields),
          await maskedEncryptedFields(viewsEncrypted, async () => described)(objectApiName),
        )
      : undefined;
  const fields: PiiInventoryField[] = [...detected, ...(oneLine?.read ?? [])]
    .map((d) => {
      const kind = searchKindOf(d.field);
      const values = sample.map((record) => record[d.field.name]);
      const pattern = d.detectedBy === 'content' ? d.pattern : undefined;
      // On an object the user may not edit, a rule would have the run refused.
      const suggestedRule =
        described.updateable === false ? undefined : suggestMaskingRule(d, everything);
      return {
        fieldApiName: d.field.name,
        label: d.field.label,
        classification: d.classification,
        detectedBy: d.detectedBy,
        pattern: d.pattern,
        filled: values.filter(isFilledValue).length,
        // A match whose check fails is no match: a part number is no IBAN.
        ...(pattern !== undefined
          ? {
              matched: values.filter(
                (v) => typeof v === 'string' && detector.contentMatches(pattern, v),
              ).length,
            }
          : {}),
        ...(kind ? { searchedFor: kind } : {}),
        ...(d.orgClassification ? { orgClassification: d.orgClassification } : {}),
        ...(suggestedRule ? { suggestedRule } : {}),
      };
    })
    // The fields the sample confirms first, the most filled first.
    .sort((a, b) => b.filled - a.filled || a.label.localeCompare(b.label));

  const nameField = subjectNameField(described);
  const hidden = hiddenClassifiedFields(described.fields, classified);
  const hiddenNames = hiddenNamesOf(
    requested,
    described.fields.map((field) => field.name),
  );
  const optOuts = everything
    ? choicesLeftOf(objectApiName, described.fields, classified).map((field) => field.name)
    : [];
  const listsTheNameOfItsPeople =
    fields.some((field) => field.fieldApiName === 'Name') &&
    isPersonObject(objectApiName, described.fields);
  return {
    status: 'scanned',
    objectApiName: requested,
    label: described.label,
    sampled: sample.length,
    fields,
    nameField: nameField ? { fieldApiName: nameField.name, label: nameField.label } : null,
    ...(sampleError !== undefined ? { sampleError } : {}),
    ...(orgClassification?.refused !== undefined
      ? { classificationError: orgClassification.refused }
      : {}),
    ...(hidden.length > 0 ? { hiddenClassified: hidden } : {}),
    ...(hiddenNames.length > 0 ? { hiddenNames } : {}),
    ...(optOuts.length > 0 ? { optOuts } : {}),
    ...(listsTheNameOfItsPeople ? { recordsArePeople: true as const } : {}),
    ...(oneLine && oneLine.keys.length > 0 ? { keysLeft: oneLine.keys } : {}),
    ...(oneLine && oneLine.readMasked.length > 0 ? { encryptedLeft: oneLine.readMasked } : {}),
    ...(masksDraftsAlone(objectApiName) ? { neverChanged: true as const } : {}),
  };
}

/**
 * Which fields of the objects asked for hold personal data.
 *
 * The detector the Seed and Sync pre-flight runs names the fields from their
 * names, labels and types. The inventory then reads a sample — the last
 * {@link PII_SAMPLE_SIZE} records of each object by Id — to see which of those
 * fields actually hold values, and hands the sample's text values to the same
 * detector, which names the fields whose values look like an email, a phone,
 * a card or a bank number whatever they are called. What an erasure writes
 * over besides is listed too: a text or a number its API name alone gives to a
 * person, and a checkbox that says something of them. Given the org's Tooling
 * reads, it also lists the fields an admin classified in Setup — Compliance
 * Categorization, Data Sensitivity Level — whether the detector names them or
 * not (`readOrgClassification`: one request for up to ten objects, counted). What comes
 * back is counts: no value read leaves the extension.
 *
 * @param conn - The org.
 * @param detector - The pre-flight PII detector.
 * @param request - The org and the objects to read.
 * @param now - When the inventory ran (injected by tests).
 * @param tooling - The org's Tooling reads, for its classification; without
 *   them, the detector alone.
 */
export async function inventoryPersonalData(
  conn: Pick<OrgSession, 'describe' | 'query'>,
  detector: InventoryDetector,
  request: InventoryRequest,
  now: () => Date = () => new Date(),
  tooling?: ToolingRead,
): Promise<PiiInventoryResult> {
  const scannedAt = now().toISOString();
  const classification = tooling
    ? await readOrgClassification(tooling, request.objects)
    : undefined;
  const objects: PiiInventoryObjectResult[] = [];
  const viewsEncrypted = viewsEncryptedDataOnce(rowsOf(conn));
  for (const objectApiName of request.objects) {
    objects.push(
      await inventoryObject(
        conn,
        detector,
        objectApiName,
        classification?.objects.get(objectApiName),
        request.everything === true,
        request.addressParts === true,
        viewsEncrypted,
      ),
    );
  }
  return {
    orgId: request.orgId,
    scannedAt,
    sampleSize: PII_SAMPLE_SIZE,
    objects,
    ...(classification ? { classificationRequests: classification.requests } : {}),
  };
}
