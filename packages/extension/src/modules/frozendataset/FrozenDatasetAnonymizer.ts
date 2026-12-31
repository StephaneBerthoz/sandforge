/**
 * Dataset anonymizer: turns the raw sas-only extraction into the frozen,
 * versionable dataset.
 *
 * Per record, in order:
 *   1. `Id` is dropped — the stable `referenceId` is the identity;
 *   2. `RecordTypeId` is replaced by the RecordType **Name** via rt-map,
 *      and the record keeps its record type's namespace and DeveloperName
 *      (`recordTypeDeveloperName`), which resolution back to an ID at load
 *      time goes by — see the RecordTypeIdResolver extension point; a post
 *      Salesforce wrote to a feed keeps which record it tells of (`tellsOf`);
 *   3. in-scope lookup values (source IDs of extracted records) are
 *      replaced by the target record's `referenceId`;
 *   4. every other field goes through its rules-file generator, default
 *      `clear` — never clear-text, but for the platform's own words a load
 *      needs, such as a feed item's type (`generatorOfValue`); a free text
 *      under `redact` goes last, with what the record's own names, addresses
 *      and numbers became (`knownValuesOf`), and the names of the people the
 *      dataset holds or its records point at (`DatasetNames`); what a generator writes for two
 *      records in a field the source holds unique is made up apart for the
 *      second (`ValuesApart`), or a load would have it refused;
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
import { takesOf, type FieldTakes } from '../dataops/fieldTakes.js';
import {
  RECORD_ID_TOKEN,
  isContactPointValue,
  withinLength,
  type KnownValue,
  type NamesAround,
} from '../dataops/textRedaction.js';
import {
  fieldsBesideInRecords,
  isAddressPartNamed,
  type FieldsBeside,
  isTypedByASender,
} from '../dataops/everyPersonalField.js';
import { numberAsTyped } from '../dataops/madeUpNumbers.js';
import { halvesOfEach, type HalvesOfRow } from '../dataops/personNameParts.js';
import { isNumberOfASender, NumbersOfPeople } from '../dataops/numbersOfPeople.js';
import { nameOfTheirRecord } from '../dataops/senderNames.js';
import type { TextsCutShort } from '../dataops/textsCut.js';
import { DatasetNames } from './datasetPeople.js';
import { PostsOfTheDataset } from './datasetPosts.js';
import { qualifiedRecordTypeName } from '../../core/metadata/recordTypeNames.js';
import {
  PERSONAL_BASES,
  generatorOfValue,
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

/** What a field takes for a value it held and what its generator wrote of it. */
type OwnValue = (field: string, held: unknown, written: unknown) => unknown;

/** What a field of numbers takes in place of the one it held: empty where none fits. */
type NumberOver = (field: string, held: number) => number | '';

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
   * redacted text is held to its field's length, and no two records are given
   * one value of a unique field. Absent, or a field it gives no length to, the
   * text is left as long as redact made it.
   */
  schema?: ReadonlyMap<string, readonly RuleSchemaField[]>;
  /** What counts the texts cut to that length, for the manifest to name. */
  textsCut?: TextsCutShort;
}

/**
 * Applies the pseudonymization rules to a whole extracted dataset.
 * Pure in-memory transform: no I/O, no org access.
 */
export class FrozenDatasetAnonymizer {
  /** Transform the extraction into a frozen dataset. */
  anonymize(options: AnonymizeOptions): FrozenDataset {
    const { rules, pseudonymizer } = options;

    // A query answers a file field with the address of its bytes in the source
    // org, and nothing reads the bytes: an approved `keep` wrote that address
    // into the dataset as if it were the file. So an object holding a file
    // goes, whatever its rule, as does one whose rule would empty the field:
    // its record is useless without it. Before any link to it is rewritten,
    // so nothing points at a record that is not there.
    const filesLeftOut = Object.entries(options.extracted.fileFields ?? {})
      .filter(([objectApiName, fields]) => {
        const records =
          options.extracted.objects.find((o) => o.objectApiName === objectApiName)?.records ?? [];
        return fields.some(
          (field) =>
            records.some((record) => (record.fields[field] ?? '') !== '') ||
            (records.length > 0 && resolveGenerator(rules, objectApiName, field) !== 'keep'),
        );
      })
      .map(([objectApiName]) => objectApiName)
      .sort();
    const extracted: ExtractedDataset = {
      ...options.extracted,
      objects: options.extracted.objects.filter((o) => !filesLeftOut.includes(o.objectApiName)),
    };

    // sourceId → referenceId across ALL objects (link rewriting needs the
    // full map before any per-record pass).
    const refBySourceId = new Map<string, string>();
    const posts = new PostsOfTheDataset();
    for (const { objectApiName, records } of extracted.objects) {
      for (const record of records) {
        refBySourceId.set(record.sourceId, record.referenceId);
        posts.add(objectApiName, record.sourceId, record.referenceId, record.fields);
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
    const apart = pseudonymizer.valuesApart();
    const names = new DatasetNames(extracted, rules, pseudonymizer);
    const numbers = new NumbersOfPeople();
    // Ahead of every record: a case may be extracted before its contact.
    for (const { objectApiName, records } of extracted.objects) {
      for (const { fields } of records) {
        for (const [field, held] of Object.entries(fields)) {
          if (typeof held !== 'string' || isNumberOfASender(field)) continue;
          if (resolveGenerator(rules, objectApiName, field) !== 'phoneE164') continue;
          numbers.note(objectApiName, held, pseudonymizer.oneOf('phoneE164', held));
        }
      }
    }
    for (const objectData of extracted.objects) {
      const { objectApiName } = objectData;
      const held = new Map<string, FieldTakes | undefined>(
        (options.schema?.get(objectApiName) ?? []).map((f) => [f.name, takesOf(f).takes]),
      );
      const ruleOn = (fieldApiName: string, takes: FieldTakes) => ({
        objectApiName,
        fieldApiName,
        method: 'fake' as const,
        config: {},
        takes,
      });
      const own: OwnValue = (fieldApiName, read, written) => {
        const takes = held.get(fieldApiName);
        if (takes?.unique !== true) return written;
        return apart.of(ruleOn(fieldApiName, takes), read, written);
      };
      // A phone held as a number takes another number: the text the generator
      // writes is no value of the field, and the load was refused for it. The
      // rule says it is a phone, `Telefono__c` as `Mobile__c`.
      const phoneNumber: NumberOver = (fieldApiName, read) =>
        apart.personalNumber(
          ruleOn(fieldApiName, { type: 'double', ...held.get(fieldApiName) }),
          read,
          false,
          0,
          'phone',
        ) ?? '';
      const lengths = new Map(
        (options.schema?.get(objectData.objectApiName) ?? [])
          .filter((f) => f.length !== undefined && f.length > 0)
          .map((f) => [f.name, f.length as number]),
      );
      const rows = objectData.records.map((record) => record.fields);
      const beside = fieldsBesideInRecords(objectApiName, rows);
      const halvesOfRow = halvesOfEach(objectApiName, rows);
      const lostItsEnd = options.textsCut?.of(objectApiName);
      const records: FrozenRecord[] = objectData.records.map((record) => {
        const fields = this.anonymizeRecordFields(
          objectData.objectApiName,
          record.fields,
          refBySourceId,
          rtById,
          rules,
          pseudonymizer,
          lengths,
          own,
          phoneNumber,
          names,
          beside,
          halvesOfRow,
          numbers,
          lostItsEnd,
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
          ...posts.of(record.sourceId),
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
   * What the name and the number whoever wrote in gave become: those of their
   * record in the dataset, or a name no record of it bears. Undefined for any
   * other field, or a rule that writes something else.
   */
  private ofWhoeverWroteIn(
    field: string,
    held: unknown,
    generator: PseudonymGenerator,
    pseudonymizer: DeterministicPseudonymizer,
    names: NamesAround | undefined,
    numbers: NumbersOfPeople,
  ): string | undefined {
    if (typeof held !== 'string' || held.trim() === '') return undefined;
    if (NAMES_DRAWN.has(generator) && isTypedByASender(field)) {
      return nameOfTheirRecord(field, held, names) ?? pseudonymizer.sender(held);
    }
    return generator === 'phoneE164' && isNumberOfASender(field) ? numbers.of(held) : undefined;
  }

  /**
   * Transform one record's fields (steps 1-5 of the file header).
   *
   * @param lengths - The most characters each text field of the object holds, by API name.
   * @param own - What a unique field takes in place of a value another record was given.
   * @param phoneNumber - What a field of numbers takes in place of the phone it holds.
   * @param names - The people a redacted text may name besides the record's own.
   * @param beside - What the fields of the object's records say together.
   * @param halvesOfRow - The first and the last name a record of the object holds.
   * @param numbers - What the people of the dataset are given for their numbers.
   * @param lostItsEnd - Told of a text cut to the length of its field.
   */
  private anonymizeRecordFields(
    objectApiName: string,
    sourceFields: Record<string, unknown>,
    refBySourceId: ReadonlyMap<string, string>,
    rtById: ReadonlyMap<string, { name: string }>,
    rules: PseudonymRulesFile,
    pseudonymizer: DeterministicPseudonymizer,
    lengths: ReadonlyMap<string, number>,
    own: OwnValue,
    phoneNumber: NumberOver,
    names: DatasetNames,
    beside: FieldsBeside,
    halvesOfRow: HalvesOfRow,
    numbers: NumbersOfPeople,
    lostItsEnd?: (field: string) => void,
  ): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    /** The free texts under `redact`, which go once the record's other fields are written. */
    const redacted: string[] = [];
    const around = names.around(sourceFields);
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
      // Step 4 — rules-file generator, default clear (see generatorOfValue).
      const generator = generatorOfValue(rules, objectApiName, field, value);
      if (generator === 'redact') {
        redacted.push(field);
        continue;
      }
      if (generator === 'phoneE164' && typeof value === 'number') {
        out[field] = phoneNumber(field, value);
        continue;
      }
      const halves = generator === 'fullName' ? halvesOfRow(sourceFields) : undefined;
      const written =
        this.ofWhoeverWroteIn(field, value, generator, pseudonymizer, around, numbers) ??
        pseudonymizer.pseudonymize(generator, value, lengths.get(field), halves);
      out[field] = generator === 'keep' ? written : own(field, value, written);
    }
    if (redacted.length > 0) {
      const known = knownValuesOf(objectApiName, sourceFields, out, rules, beside);
      for (const field of redacted) {
        out[field] = pseudonymizer.redact(sourceFields[field], known, around, lengths.get(field));
      }
    }
    // Step 5 — dead-ID sweep: any remaining checksum-valid Salesforce ID
    // is emptied (catches out-of-scope lookups and IDs in free text). A
    // redacted text keeps its words, and with them "duplicate of 500…" or a
    // record's link: each id in it is replaced where it stands. Then it is
    // held to its field's length, by the rule every module's redaction
    // follows (`withinLength`): cut before its ids were replaced, it could
    // have kept the start of one.
    for (const [field, value] of Object.entries(out)) {
      if (typeof value !== 'string') continue;
      if (isValidSalesforceId18(value)) {
        out[field] = '';
      } else if (redacted.includes(field)) {
        out[field] = withinLength(
          withRecordIdsReplaced(value, RECORD_ID_TOKEN),
          lengths.get(field),
          { everyForm: true, lostItsEnd: lostItsEnd && (() => lostItsEnd(field)) },
        );
        out[field] = own(field, sourceFields[field], out[field]);
      }
    }
    return out;
  }
}

/** The generators that draw a person's name among a few. */
const NAMES_DRAWN: ReadonlySet<PseudonymGenerator> = new Set(['firstName', 'lastName']);

/** The generators that write a value of their own in place of a name, an address or a number. */
const NAMING_GENERATORS: ReadonlySet<PseudonymGenerator> = new Set([
  'firstName',
  'lastName',
  'fullName',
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
 * describe (`personalBySchema`), or one whose name gives it to an address,
 * among the fields of its object's records.
 */
function isPersonalField(
  objectApiName: string,
  field: string,
  rules: PseudonymRulesFile,
  beside: FieldsBeside,
): boolean {
  const key = `${objectApiName}.${field}`;
  const basis = rules.rules[key]?.basis;
  return (
    (basis !== undefined && PERSONAL_BASES.has(basis)) ||
    rules.personalBySchema?.has(key) === true ||
    isAddressPartNamed(field, 'string', beside)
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
 * `[REDACTED]`; a mobile or a social security number held as a number, of the
 * one its field takes. A cleared value nothing names personal is left out: a status
 * or a code would be taken out of every sentence that holds the word.
 *
 * Read too by the non-reidentification control, which holds a redacted text
 * to none of them left.
 *
 * @param beside - What the fields of the object's records say together, read once for them all.
 */
export function knownValuesOf(
  objectApiName: string,
  source: Record<string, unknown>,
  out: Record<string, unknown>,
  rules: PseudonymRulesFile,
  beside: FieldsBeside,
): Array<KnownValue & { field: string }> {
  const known: Array<KnownValue & { field: string }> = [];
  for (const [field, held] of Object.entries(source)) {
    const value = typeof held === 'number' ? numberAsTyped(held) : held;
    if (typeof value !== 'string' || value === '' || !(field in out)) continue;
    const generator = generatorOfValue(rules, objectApiName, field, value);
    // A kept value is the field's own words, and a redacted text is no value of
    // the record's: what it held is what redact looks for.
    if (generator === 'keep' || generator === 'redact') continue;
    const named =
      NAMING_GENERATORS.has(generator) ||
      (generator === 'clear' && (isPersonNameField(field) || isContactPointValue(value)));
    const personal =
      value.trim().length >= SHORTEST_PERSONAL_VALUE &&
      isPersonalField(objectApiName, field, rules, beside);
    if (!named && !personal) continue;
    const written = typeof out[field] === 'number' ? numberAsTyped(out[field]) : out[field];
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
