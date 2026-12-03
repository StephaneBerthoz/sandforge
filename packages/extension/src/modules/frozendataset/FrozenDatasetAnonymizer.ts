/**
 * Dataset anonymizer: turns the raw sas-only extraction into the frozen,
 * versionable dataset.
 *
 * Per record, in order:
 *   1. `Id` is dropped — the stable `referenceId` is the identity;
 *   2. `RecordTypeId` is replaced by the RecordType **Name** via rt-map,
 *      and the record keeps its record type's namespace and DeveloperName
 *      (`recordTypeDeveloperName`), which resolution back to an ID at load
 *      time goes by — see the RecordTypeIdResolver extension point;
 *   3. in-scope lookup values (source IDs of extracted records) are
 *      replaced by the target record's `referenceId`;
 *   4. every other field goes through its rules-file generator, default
 *      `clear` — never clear-text, but for the platform's own words a load
 *      needs, such as a feed item's type (`resolveGenerator`); a free text
 *      under `redact` goes last, with what the record's own names, addresses
 *      and numbers became (`knownValuesOf`);
 *   5. **dead-ID sweep**: any remaining string validating the Salesforce
 *      18-char checksum is emptied (the reliable discriminant — it catches
 *      RecordType IDs of other pods and IDs pasted into free-text fields),
 *      and a free text under `redact`, which keeps its words, has each record
 *      id it holds replaced where it stands by `[RECORD ID]`.
 *
 * The PersonContact sidecar is emitted here: Account →
 * PersonContact `referenceId → referenceId` pairs. The load maps each contact
 * it names onto the one the platform writes with its account, or, where the
 * target writes none, sends it as a contact of that account.
 */

import {
  DeterministicPseudonymizer,
  type PseudonymGenerator,
} from './DeterministicPseudonymizer.js';
import { isValidSalesforceId18, withRecordIdsReplaced } from '../../core/common/salesforceId.js';
import { isPersonNameField } from '../../core/precheck/PIIDetector.js';
import { isContactPointValue, type KnownValue } from '../dataops/textRedaction.js';
import { isAddressPartNamed } from '../dataops/everyPersonalField.js';
import { qualifiedRecordTypeName } from '../../core/metadata/recordTypeNames.js';
import {
  PERSONAL_BASES,
  resolveGenerator,
  type PseudonymRulesFile,
  type RuleSchemaField,
} from './rulesFile.js';
import type {
  ExtractedDataset,
  FrozenDataset,
  FrozenObjectData,
  FrozenRecord,
  FrozenRecordTypeRef,
  PersonContactLink,
} from './types.js';

/** Anonymization inputs. */
export interface AnonymizeOptions {
  /** Raw extraction (sas-only working data). */
  extracted: ExtractedDataset;
  /** Parsed rules file (source of truth). */
  rules: PseudonymRulesFile;
  /** Salt-derived deterministic pseudonymizer. */
  pseudonymizer: DeterministicPseudonymizer;
  /** Semver of the dataset being produced (mirrored into the manifest). */
  datasetVersion: string;
  /**
   * The fields of each object as the source's describe gives them: a
   * redacted text is held to its field's length. Absent, or a field it gives
   * no length to, the text is left as long as redact made it.
   */
  schema?: ReadonlyMap<string, readonly RuleSchemaField[]>;
}

/**
 * Applies the pseudonymization rules to a whole extracted dataset.
 * Pure in-memory transform: no I/O, no org access.
 */
export class FrozenDatasetAnonymizer {
  /** Transform the extraction into a frozen dataset. */
  anonymize(options: AnonymizeOptions): FrozenDataset {
    const { rules, pseudonymizer } = options;

    // A file the rules do not keep cannot be pseudonymized, and its record
    // is useless without it: the object is left out, before any link to it
    // is rewritten, so nothing points at a record that is not there.
    const filesLeftOut = Object.entries(options.extracted.fileFields ?? {})
      .filter(([objectApiName, fields]) =>
        fields.some((field) => resolveGenerator(rules, objectApiName, field) !== 'keep'),
      )
      .map(([objectApiName]) => objectApiName)
      .filter((objectApiName) =>
        options.extracted.objects.some(
          (o) => o.objectApiName === objectApiName && o.records.length > 0,
        ),
      )
      .sort();
    const extracted: ExtractedDataset = {
      ...options.extracted,
      objects: options.extracted.objects.filter((o) => !filesLeftOut.includes(o.objectApiName)),
    };

    // sourceId → referenceId across ALL objects (link rewriting needs the
    // full map before any per-record pass).
    const refBySourceId = new Map<string, string>();
    for (const objectData of extracted.objects) {
      for (const record of objectData.records) {
        refBySourceId.set(record.sourceId, record.referenceId);
      }
    }

    // RecordType Id → map entry.
    const rtById = new Map(extracted.recordTypeMap.map((e) => [e.id, e]));

    // RecordType refs per object (names only — safe to version).
    const recordTypes: Record<string, FrozenRecordTypeRef[]> = {};
    for (const objectData of extracted.objects) {
      recordTypes[objectData.objectApiName] = extracted.recordTypeMap
        .filter((e) => e.sobjectType === objectData.objectApiName)
        .map((e) => ({
          name: e.name,
          developerName: e.developerName,
          ...(e.namespacePrefix !== undefined ? { namespacePrefix: e.namespacePrefix } : {}),
        }));
    }

    const objects: FrozenObjectData[] = [];
    for (const objectData of extracted.objects) {
      const lengths = new Map(
        (options.schema?.get(objectData.objectApiName) ?? [])
          .filter((f) => f.length !== undefined && f.length > 0)
          .map((f) => [f.name, f.length as number]),
      );
      const records: FrozenRecord[] = objectData.records.map((record) => {
        const fields = this.anonymizeRecordFields(
          objectData.objectApiName,
          record.fields,
          refBySourceId,
          rtById,
          rules,
          pseudonymizer,
          lengths,
        );
        // Its record type by name, beside the label: two of the object
        // under one label — a package's and the org's own — left a load
        // nothing to tell which the record had, and the load was refused.
        const recordTypeId = record.fields.RecordTypeId;
        const rt = typeof recordTypeId === 'string' ? rtById.get(recordTypeId) : undefined;
        return {
          referenceId: record.referenceId,
          fields,
          ...(rt
            ? {
                recordTypeDeveloperName: qualifiedRecordTypeName(
                  rt.namespacePrefix,
                  rt.developerName,
                ),
              }
            : {}),
        };
      });
      objects.push({ objectApiName: objectData.objectApiName, records });
    }

    const standardPricebook = extracted.standardPricebookSourceId
      ? refBySourceId.get(extracted.standardPricebookSourceId)
      : undefined;
    return {
      datasetVersion: options.datasetVersion,
      objects,
      recordTypes,
      personContactSidecar: buildPersonContactSidecar(extracted, refBySourceId),
      ...(standardPricebook ? { standardPricebook } : {}),
      ...(filesLeftOut.length > 0 ? { filesLeftOut } : {}),
    };
  }

  /**
   * Transform one record's fields (steps 1-5 of the file header).
   *
   * @param lengths - The most characters each text field of the object holds, by API name.
   */
  private anonymizeRecordFields(
    objectApiName: string,
    sourceFields: Record<string, unknown>,
    refBySourceId: ReadonlyMap<string, string>,
    rtById: ReadonlyMap<string, { name: string }>,
    rules: PseudonymRulesFile,
    pseudonymizer: DeterministicPseudonymizer,
    lengths: ReadonlyMap<string, number>,
  ): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    /** The free texts under `redact`, which go once the record's other fields are written. */
    const redacted: string[] = [];
    for (const [field, value] of Object.entries(sourceFields)) {
      // Step 1 — the source ID is never carried over.
      if (field === 'Id') {
        continue;
      }
      // Nulls/absences pass through untouched: tree exports omit null
      // fields, so absence must not be turned into emptiness.
      if (value === null || value === undefined) {
        out[field] = value;
        continue;
      }
      // Step 2 — RecordTypeId becomes the RecordType Name.
      if (field === 'RecordTypeId' && typeof value === 'string') {
        const rt = rtById.get(value);
        out[field] = rt ? rt.name : '';
        continue;
      }
      // Step 3 — in-scope lookups become referenceIds.
      if (typeof value === 'string') {
        const referenceId = refBySourceId.get(value);
        if (referenceId !== undefined) {
          out[field] = referenceId;
          continue;
        }
      }
      // Step 4 — rules-file generator, default clear (see resolveGenerator).
      const generator = resolveGenerator(rules, objectApiName, field);
      if (generator === 'redact') {
        redacted.push(field);
        continue;
      }
      out[field] = pseudonymizer.pseudonymize(generator, value);
    }
    if (redacted.length > 0) {
      const known = knownValuesOf(objectApiName, sourceFields, out, rules);
      for (const field of redacted) out[field] = pseudonymizer.redact(sourceFields[field], known);
    }
    // Step 5 — dead-ID sweep: any remaining checksum-valid Salesforce ID
    // is emptied (catches out-of-scope lookups and IDs in free text). A
    // redacted text keeps its words, and with them "duplicate of 500…" or a
    // record's link: each id in it is replaced where it stands. Then it is
    // held to its field's length (`withinLength`): cut before its ids were
    // replaced, it could have kept the start of one.
    for (const [field, value] of Object.entries(out)) {
      if (typeof value !== 'string') continue;
      if (isValidSalesforceId18(value)) {
        out[field] = '';
      } else if (redacted.includes(field)) {
        out[field] = withinLength(
          withRecordIdsReplaced(value, RECORD_ID_TOKEN),
          lengths.get(field),
        );
      }
    }
    return out;
  }
}

/**
 * A redacted text held to its field's length, as Sync holds its own: an
 * address redact writes is longer than a short one it replaces, and a subject
 * near its limit was refused by the target as too long. Where the cut falls
 * within a word, the word is left out whole: what is left of an address cut
 * in two is no address, and one the control would take for a real one.
 *
 * @param length - The most characters the field holds; undefined, no bound.
 */
function withinLength(text: string, length: number | undefined): string {
  if (length === undefined || text.length <= length) return text;
  const cut = text.slice(0, length);
  return /\s/.test(text.charAt(length)) ? cut : cut.replace(/\s*\S*$/, '');
}

/** What a record id a redacted text holds becomes: it says what stood there, and nothing of it. */
const RECORD_ID_TOKEN = '[RECORD ID]';

/** The generators that write a value of their own in place of a name, an address or a number. */
const NAMING_GENERATORS: ReadonlySet<PseudonymGenerator> = new Set([
  'firstName',
  'lastName',
  'companyName',
  'email',
  'phoneE164',
  'registrationSIV',
  'contractNumber',
]);

/** The fewest characters a personal value is searched for in a text with: "FR" is in many a word. */
const SHORTEST_PERSONAL_VALUE = 3;

/**
 * Whether the rules take a field of the record for personal: one a draft gave
 * a rule for as the org classifies it, the detector names it or it is a part
 * of an address (`PERSONAL_BASES`), one the detector names from the source's
 * describe (`personalBySchema`), or one whose name gives it to an address.
 */
function isPersonalField(objectApiName: string, field: string, rules: PseudonymRulesFile): boolean {
  const key = `${objectApiName}.${field}`;
  const basis = rules.rules[key]?.basis;
  return (
    (basis !== undefined && PERSONAL_BASES.has(basis)) ||
    rules.personalBySchema?.has(key) === true ||
    isAddressPartNamed(field)
  );
}

/**
 * The values of a record a free text of it may name it by, and what the
 * dataset holds in their place: those a naming generator replaced, a name or
 * a contact point the rules clear, and each value of three characters or more
 * of a field the rules take for personal and do not keep — each part of its
 * address, its street, city, postal code, state and country, and what the org
 * classifies or the detector names, a loyalty code, a passport number. A text
 * that repeats the record's own name then speaks of the name the record was
 * given; its address, of what its address became: its Mailing fields cleared
 * and generalized, a contact's description kept "she lives at 3 rue des
 * Lilas, 69003 Lyon"; its passport number, emptied with its field, of
 * `[REDACTED]`. A cleared value nothing names personal is left out: a status
 * or a code would be taken out of every sentence that holds the word.
 *
 * Read too by the non-reidentification control, which holds a redacted text
 * to none of them left.
 */
export function knownValuesOf(
  objectApiName: string,
  source: Record<string, unknown>,
  out: Record<string, unknown>,
  rules: PseudonymRulesFile,
): Array<KnownValue & { field: string }> {
  const known: Array<KnownValue & { field: string }> = [];
  for (const [field, value] of Object.entries(source)) {
    if (typeof value !== 'string' || value === '' || !(field in out)) continue;
    const generator = resolveGenerator(rules, objectApiName, field);
    // A kept field holds its own words, and a redacted text is no value of
    // the record's: what it held is what redact looks for.
    if (generator === 'keep' || generator === 'redact') continue;
    const named =
      NAMING_GENERATORS.has(generator) ||
      (generator === 'clear' && (isPersonNameField(field) || isContactPointValue(value)));
    const personal =
      value.trim().length >= SHORTEST_PERSONAL_VALUE &&
      isPersonalField(objectApiName, field, rules);
    if (!named && !personal) continue;
    const written = out[field];
    known.push({
      field,
      original: value,
      masked: typeof written === 'string' && written !== '' ? written : null,
    });
  }
  return known;
}

/**
 * Build the PersonContact sidecar from the RAW extraction: for each
 * Account carrying a `PersonContactId` that resolves to an extracted
 * Contact, emit the referenceId pair. Source IDs never appear in it.
 */
function buildPersonContactSidecar(
  extracted: ExtractedDataset,
  refBySourceId: ReadonlyMap<string, string>,
): PersonContactLink[] {
  const links: PersonContactLink[] = [];
  const accounts = extracted.objects.find((o) => o.objectApiName === 'Account');
  if (!accounts) {
    return links;
  }
  for (const account of accounts.records) {
    const personContactId = account.fields.PersonContactId;
    if (typeof personContactId !== 'string' || personContactId === '') {
      continue;
    }
    const contactReferenceId = refBySourceId.get(personContactId);
    if (contactReferenceId !== undefined) {
      links.push({
        accountReferenceId: account.referenceId,
        contactReferenceId,
      });
    }
  }
  return links;
}
