/**
 * Non-reidentification control — the GATE before any frozen artifact is
 * written or versioned. Four checks compare the raw sas-only
 * extraction against the frozen dataset, record to record, matched by
 * `referenceId`:
 *
 *   1. **substitution** — every non-keep original value is gone from its
 *      field AND from every other field of the same record (TRANSVERSAL
 *      leak: e.g. a license plate typed into a "brand" free-text field) —
 *      but for a kept value and a redacted text, each its field's own
 *      words, for the record type's own name the dataset carries in
 *      `RecordTypeId`, and for what a field's own rule makes of its own
 *      value; and a redacted text holds none of the record's own
 *      values redact replaces — its names, contact points, address, and
 *      what the org classifies or the detector names (`knownValuesOf`) —, nor
 *      a name of the people the dataset holds or its records point at, where
 *      its source said it, full, after a title or in a login, in its links too,
 *      nor that of a company its record is tied to (`DatasetNames`), nor half
 *      of one, a real first name in front of a made-up last one
 *      (`holdsHalfAName`);
 *   2. **clear-empty** — fields under the `clear` generator hold zero
 *      residue (present values must be `''`; absence/null are acceptable
 *      because tree exports omit null fields), and a field kept without a
 *      rule holds a word of the platform's or the schema's: neither a value
 *      its picklist does not list, nor an address or a number that reaches
 *      someone (`generatorOfValue`);
 *   3. **formats** — SIV / E.164 / email still match their expected shape,
 *      a generalized value says no more of its original than its rule lets it
 *      (`isGeneralFormOf`), and a redacted text holds no email address but at
 *      `example.invalid`, nor a number that proves whose it is, an IBAN, a card
 *      or a phone among them, one its tags cut too (`provenNumbersLeftIn`);
 *   4. **no-residual-id** — no remaining string validates the Salesforce
 *      18-char checksum, and a redacted text holds no record id within it.
 *
 * A single failure fails the whole report; the FrozenDatasetWriter
 * refuses to write anything on FAIL.
 */

import type {
  DeterministicPseudonymizer,
  PseudonymGenerator,
} from './DeterministicPseudonymizer.js';
import { DatasetNames, holdsHalfAName } from './datasetPeople.js';
import { knownValuesOf, type AnonymizeOptions } from './FrozenDatasetAnonymizer.js';
import { fieldsBesideInRecords, type FieldsBeside } from '../dataops/everyPersonalField.js';
import { isKeptForFiction } from '../dataops/madeUpNumbers.js';
import { lengthsOf } from '../dataops/namesCutShort.js';
import { ownNamesLeftIn } from '../dataops/ownNames.js';
import { emailsIn } from '../dataops/emailsInText.js';
import { knownValuesLeftIn, provenNumbersLeftIn } from '../dataops/textRedaction.js';
import { keepsNoWord } from '../forge/stages/ContactPointNeutralizer.js';
import { isGeneralFormOf, isGeneralizing } from './generalForm.js';
import { generatorOfValue, resolveGenerator, type PseudonymRulesFile } from './rulesFile.js';
import { reachesSomeone } from './schemaWords.js';
import { atOnce, type RecordByRecord } from '../../core/common/recordByRecord.js';
import { holdsRecordId, isValidSalesforceId18 } from '../../core/common/salesforceId.js';
import type { ExtractedDataset, ExtractedRecord, FrozenDataset, FrozenRecord } from './types.js';

/** The four check names. */
export type ControlCheckName = 'substitution' | 'clear-empty' | 'formats' | 'no-residual-id';

/** One concrete violation found by a check. */
export interface ControlViolation {
  check: ControlCheckName;
  objectApiName: string;
  referenceId: string;
  /** Field concerned, when applicable. */
  field?: string;
  detail: string;
}

/** Outcome of one of the four checks. */
export interface FourPointCheckResult {
  name: ControlCheckName;
  passed: boolean;
  violations: ControlViolation[];
}

/** Full gate report, consigned in the manifest. */
export interface NonReidentificationReport {
  passed: boolean;
  checks: FourPointCheckResult[];
  /** Who ran the control (manifest `controls` author). */
  author: string;
  /** ISO timestamp of the control run. */
  checkedAt: string;
}

/** Options for a control run. */
export interface NonReidentificationControlOptions {
  /** Author recorded in the report. */
  author?: string;
  /** Clock injection for deterministic tests. */
  now?: () => Date;
  /**
   * What wrote the dataset, asked again what a field's own rule makes of the
   * field's own value: another value of the record equal to it by chance is no
   * leak. Absent, only a rule that takes no salt is asked.
   */
  pseudonymizer?: DeterministicPseudonymizer;
  /** The fields the dataset was written with, whose lengths say what the source had no room for. */
  schema?: AnonymizeOptions['schema'];
}

const SIV_REGEX = /^[A-Z]{2}-\d{3}-[A-Z]{2}$/;
/** Whether a phone field holds numbers that reach nobody and nothing else: one, or one for each a list held. */
const holdsNumbersOfNobody = (value: string): boolean => value.split('; ').every(keepsNoWord);
/** The least number that rings someone, held as a number: nine digits, its 0 dropped. */
const LEAST_PHONE_NUMBER = 100_000_000;
const EMAIL_REGEX = /^[a-z0-9-]+@example\.invalid(?:; [a-z0-9-]+@example\.invalid)*$/;

/** A number left in a redacted text, by what it proves to be: the number itself is not repeated. */
const NUMBER_LEFT: Readonly<Record<ReturnType<typeof provenNumbersLeftIn>[number], string>> = {
  iban: 'an IBAN',
  account: 'a bank account number',
  card: 'a card number',
  ssn: 'a social security number',
  identity: 'an identity number',
  phone: 'a phone number',
};

/**
 * Generators whose value is the field's own words, which the control does not
 * hold to their original: `keep`, approved by a person or a word of the
 * schema's, and `redact`, the text kept with what it names of a person replaced.
 */
const OWN_WORDS: ReadonlySet<PseudonymGenerator> = new Set(['keep', 'redact']);

/**
 * Minimum length for the transversal-leak comparison: shorter tokens
 * (1-2 chars) produce too many false positives against legitimate
 * pseudonyms to be a useful signal.
 */
const TRANSVERSAL_MIN_LENGTH = 3;

/**
 * Runs the four-point non-reidentification control. Pure in-memory
 * comparison; never touches an org.
 */
export class NonReidentificationControl {
  /**
   * Compare `extracted` (raw, sas-only) against `frozen` (pseudonymized)
   * under `rules` and return the gate report.
   */
  run(
    extracted: ExtractedDataset,
    frozen: FrozenDataset,
    rules: PseudonymRulesFile,
    options: NonReidentificationControlOptions = {},
  ): NonReidentificationReport {
    return atOnce(this.running(extracted, frozen, rules, options));
  }

  /** {@link run}, one record after the other: see `recordByRecord.ts`. */
  *running(
    extracted: ExtractedDataset,
    frozen: FrozenDataset,
    rules: PseudonymRulesFile,
    options: NonReidentificationControlOptions = {},
  ): RecordByRecord<NonReidentificationReport> {
    // All referenceIds of the dataset — structural link values are exempt
    // from the clear-empty check (they are joins, not residue).
    const referenceIds = new Set<string>();
    const frozenByRef = new Map<string, { objectApiName: string; record: FrozenRecord }>();
    for (const objectData of frozen.objects) {
      for (const record of objectData.records) {
        referenceIds.add(record.referenceId);
        frozenByRef.set(record.referenceId, { objectApiName: objectData.objectApiName, record });
      }
    }

    const violations: Record<ControlCheckName, ControlViolation[]> = {
      substitution: [],
      'clear-empty': [],
      formats: [],
      'no-residual-id': [],
    };

    // The names of each record type, by its source id: what `RecordTypeId`
    // holds in the dataset, on purpose.
    const recordTypeNames = new Map(
      extracted.recordTypeMap.map((entry) => [entry.id, [entry.name, entry.developerName]]),
    );

    const { pseudonymizer, schema } = options;
    const names = pseudonymizer && (yield* DatasetNames.read(extracted, rules, pseudonymizer));
    if (names) yield* names.lookingForThem();

    // Objects the anonymizer left out whole — those that hold files —
    // are absent on purpose: the manifest names them, and nothing of theirs
    // reached the dataset for the other checks to examine.
    const leftOut = new Set(frozen.filesLeftOut ?? []);
    for (const objectData of extracted.objects) {
      if (leftOut.has(objectData.objectApiName)) continue;
      const beside = fieldsBesideInRecords(
        objectData.objectApiName,
        objectData.records.map((record) => record.fields),
      );
      const lengths = lengthsOf(schema?.get(objectData.objectApiName));
      for (const sourceRecord of objectData.records) {
        const target = frozenByRef.get(sourceRecord.referenceId);
        if (!target) {
          violations.substitution.push({
            check: 'substitution',
            objectApiName: objectData.objectApiName,
            referenceId: sourceRecord.referenceId,
            detail: 'record missing from the frozen dataset',
          });
          continue;
        }
        const recordType = sourceRecord.fields.RecordTypeId;
        yield* this.checkSubstitution(
          objectData.objectApiName,
          sourceRecord,
          target.record,
          rules,
          violations.substitution,
          new Set(typeof recordType === 'string' ? (recordTypeNames.get(recordType) ?? []) : []),
          beside,
          pseudonymizer,
          names,
          lengths,
        );
        yield undefined;
      }
    }

    for (const objectData of frozen.objects) {
      for (const record of objectData.records) {
        this.checkClearEmpty(
          objectData.objectApiName,
          record,
          rules,
          referenceIds,
          violations['clear-empty'],
        );
        this.checkNoResidualId(
          objectData.objectApiName,
          record,
          rules,
          violations['no-residual-id'],
        );
        yield undefined;
      }
    }

    yield* this.checkFormats(extracted, frozen, rules, frozenByRef, violations.formats);

    const checks = (['substitution', 'clear-empty', 'formats', 'no-residual-id'] as const).map(
      (name) => ({
        name,
        passed: violations[name].length === 0,
        violations: violations[name],
      }),
    );

    return {
      passed: checks.every((c) => c.passed),
      checks,
      author: options.author ?? 'frozen-dataset-engine',
      checkedAt: (options.now?.() ?? new Date()).toISOString(),
    };
  }

  /**
   * Check 1 — effective substitution, transversal leak included.
   *
   * @param recordTypeNames - The name and developer name of the record's own
   *   record type: platform metadata the dataset keeps on purpose in
   *   `RecordTypeId`, and no leak of a field that repeats it.
   * @param beside - What the fields of the object's records say together.
   * @param pseudonymizer - What wrote the dataset, when the caller has it.
   * @param names - The people and the companies its texts were read for, when the caller has it.
   * @param lengths - How many characters each field takes, by its name in lower case.
   */
  private *checkSubstitution(
    objectApiName: string,
    source: ExtractedRecord,
    frozen: FrozenRecord,
    rules: PseudonymRulesFile,
    violations: ControlViolation[],
    recordTypeNames: ReadonlySet<string>,
    beside: FieldsBeside,
    pseudonymizer: DeterministicPseudonymizer | undefined,
    names: DatasetNames | undefined,
    lengths: ReadonlyMap<string, number>,
  ): RecordByRecord<void> {
    for (const [field, original] of Object.entries(source.fields)) {
      if (field === 'Id' || original === null || original === undefined || original === '') {
        continue;
      }
      const generator = generatorOfValue(rules, objectApiName, field, original);
      if (OWN_WORDS.has(generator)) {
        // Human-approved clear-text, or a text kept with what it names of a
        // person replaced: a text that names no one is the text it was.
        continue;
      }
      // A 0 in a field of numbers rings no one: the rule leaves it a 0.
      if (generator === 'phoneE164' && original === 0) continue;
      const anonymized = frozen.fields[field];
      if (valuesEqual(anonymized, original) && !isGeneralFormOf(generator, original, anonymized)) {
        violations.push({
          check: 'substitution',
          objectApiName,
          referenceId: source.referenceId,
          field,
          detail: 'original value still present in its own field',
        });
        continue;
      }
      // Transversal leak: the original value must not appear in ANY other
      // field of the same record — except kept fields, which hold their own
      // value and say nothing of this one, and the record type's name.
      if (typeof original === 'string' && original.length >= TRANSVERSAL_MIN_LENGTH) {
        for (const [otherField, otherValue] of Object.entries(frozen.fields)) {
          if (otherField === field || typeof otherValue !== 'string' || otherValue !== original) {
            continue;
          }
          const otherGenerator = resolveGenerator(rules, objectApiName, otherField);
          if (OWN_WORDS.has(otherGenerator)) {
            continue;
          }
          // A text field that mirrors the record type — its developer name
          // kept for formulas, its label for reports — holds what the dataset
          // carries in `RecordTypeId` by design. Run against a real org, three
          // such fields made fifty "leaks" and refused the extraction.
          if (otherField === 'RecordTypeId' && recordTypeNames.has(otherValue)) {
            continue;
          }
          // What the other field's own rule makes of that field's own value
          // says nothing of this one, equal to it by chance: a start date
          // shifted onto the end date the contract had, or a last name drawn
          // for the assistant that is the contact's own.
          const itsOwn = source.fields[otherField];
          if (
            isGeneralFormOf(otherGenerator, itsOwn, otherValue) ||
            (itsOwn !== undefined &&
              pseudonymizer?.pseudonymize(otherGenerator, itsOwn) === otherValue)
          ) {
            continue;
          }
          violations.push({
            check: 'substitution',
            objectApiName,
            referenceId: source.referenceId,
            field: otherField,
            detail: `transversal leak: original value of "${field}" found in "${otherField}"`,
          });
        }
      }
    }
    // A redacted text keeps its own words, and none of the record's values
    // redact replaces: a classified loyalty code, cleared in its field and
    // repeated whole by the description, went into the dataset with nothing
    // to check it.
    let known: ReturnType<typeof knownValuesOf> | undefined;
    for (const [field, text] of Object.entries(frozen.fields)) {
      if (typeof text !== 'string' || text === '') continue;
      if (resolveGenerator(rules, objectApiName, field) !== 'redact') continue;
      known ??= knownValuesOf(objectApiName, source.fields, frozen.fields, rules, beside);
      // A long text is read in several ways, each as long as its masking was.
      yield undefined;
      const left = new Set([
        ...knownValuesLeftIn(text, known, true),
        ...ownNamesLeftIn(text, known, true),
      ]);
      for (const { field: from } of left) {
        violations.push({
          check: 'substitution',
          objectApiName,
          referenceId: source.referenceId,
          field,
          detail: `transversal leak: original value of "${from}" left in the redacted text "${field}"`,
        });
      }
      const said = source.fields[field];
      if (typeof said !== 'string') continue;
      yield undefined;
      const isSomeoneLeft = names?.isLeftIn(
        source.fields,
        said,
        text,
        known,
        lengths.get(field.toLowerCase()),
      );
      yield undefined;
      if (isSomeoneLeft) {
        violations.push({
          check: 'substitution',
          objectApiName,
          referenceId: source.referenceId,
          field,
          detail: `transversal leak: the name of someone the dataset holds or points at left in the redacted text "${field}"`,
        });
      } else if (
        left.size === 0 &&
        holdsHalfAName({ fields: source.fields, source: said, redacted: text }, known, names)
      ) {
        violations.push({
          check: 'substitution',
          objectApiName,
          referenceId: source.referenceId,
          field,
          detail: `transversal leak: a first or a last name, of a full name its source says, left in the redacted text "${field}"`,
        });
      }
      if (typeof said === 'string' && names?.isACompanyLeftIn(source.fields, said, text)) {
        violations.push({
          check: 'substitution',
          objectApiName,
          referenceId: source.referenceId,
          field,
          detail: `transversal leak: the name of a company its record is tied to left in the redacted text "${field}"`,
        });
      }
    }
  }

  /**
   * Check 2 — fields under the clear generator must hold zero residue, and
   * one kept without a rule nothing but words of the platform's or the schema's.
   */
  private checkClearEmpty(
    objectApiName: string,
    record: FrozenRecord,
    rules: PseudonymRulesFile,
    referenceIds: ReadonlySet<string>,
    violations: ControlViolation[],
  ): void {
    for (const [field, value] of Object.entries(record.fields)) {
      // Structural joins and resolved RecordType names are not residue.
      if (field === 'RecordTypeId') {
        continue;
      }
      if (typeof value === 'string' && referenceIds.has(value)) {
        continue;
      }
      if (generatorOfValue(rules, objectApiName, field, value) !== 'clear') {
        continue;
      }
      const kept = resolveGenerator(rules, objectApiName, field) === 'keep';
      // Absence is fine (tree exports omit null fields); a present value
      // must be empty.
      if (value !== '' && value !== null && value !== undefined) {
        violations.push({
          check: 'clear-empty',
          objectApiName,
          referenceId: record.referenceId,
          field,
          // The value is not repeated: it may be the source's.
          detail: !kept
            ? 'residual value under "clear" generator'
            : typeof value === 'string' && reachesSomeone(value) !== undefined
              ? 'an address or a phone number kept without a rule'
              : 'a value its picklist does not list, kept without a rule',
        });
      }
    }
  }

  /** Check 3 — pseudonym formats are conserved. */
  private *checkFormats(
    extracted: ExtractedDataset,
    frozen: FrozenDataset,
    rules: PseudonymRulesFile,
    frozenByRef: ReadonlyMap<string, { objectApiName: string; record: FrozenRecord }>,
    violations: ControlViolation[],
  ): RecordByRecord<void> {
    void frozen;
    const formatValidators: Partial<Record<PseudonymGenerator, (anonymized: string) => boolean>> = {
      registrationSIV: (v) => SIV_REGEX.test(v),
      phoneE164: holdsNumbersOfNobody,
      email: (v) => EMAIL_REGEX.test(v),
      redact: (v) =>
        emailsIn(v).every(({ addresses }) =>
          addresses.every((address) => address.toLowerCase().endsWith('@example.invalid')),
        ),
    };

    for (const objectData of extracted.objects) {
      for (const sourceRecord of objectData.records) {
        yield undefined;
        const target = frozenByRef.get(sourceRecord.referenceId);
        if (!target) {
          continue;
        }
        for (const [field, original] of Object.entries(sourceRecord.fields)) {
          const generator = resolveGenerator(rules, objectData.objectApiName, field);
          if (field !== 'RecordTypeId' && isGeneralizing(generator)) {
            const written = target.record.fields[field];
            if (
              written === undefined ||
              written === null ||
              (typeof written === 'string' && frozenByRef.has(written)) ||
              isGeneralFormOf(generator, original, written)
            ) {
              continue;
            }
            violations.push({
              check: 'formats',
              objectApiName: objectData.objectApiName,
              referenceId: sourceRecord.referenceId,
              field,
              detail: `${generator} left in the value more than it lets the dataset say`,
            });
            continue;
          }
          // A phone held as a number takes one kept for fiction, or one of
          // too few digits to ring anyone, where its field has no room.
          const asNumber = target.record.fields[field];
          if (
            generator === 'phoneE164' &&
            typeof original === 'number' &&
            typeof asNumber === 'number' &&
            !isKeptForFiction(asNumber) &&
            asNumber >= LEAST_PHONE_NUMBER
          ) {
            violations.push({
              check: 'formats',
              objectApiName: objectData.objectApiName,
              referenceId: sourceRecord.referenceId,
              field,
              detail: `format not conserved for ${generator}`,
            });
            continue;
          }
          if (typeof original !== 'string' || original === '') {
            continue;
          }
          const validator = formatValidators[generator];
          if (!validator) {
            continue;
          }
          const anonymized = target.record.fields[field];
          // Cleared/absent values have no format to conserve.
          if (typeof anonymized !== 'string' || anonymized === '') {
            continue;
          }
          if (generator === 'redact') {
            const kinds = provenNumbersLeftIn(anonymized);
            if (kinds.length > 0) {
              violations.push({
                check: 'formats',
                objectApiName: objectData.objectApiName,
                referenceId: sourceRecord.referenceId,
                field,
                detail: `${kinds.map((kind) => NUMBER_LEFT[kind]).join(', ')} left in the redacted text`,
              });
            }
          }
          if (!validator(anonymized)) {
            violations.push({
              check: 'formats',
              objectApiName: objectData.objectApiName,
              referenceId: sourceRecord.referenceId,
              field,
              // The value is not repeated, a text or any other: what failed in
              // it is what the report must not carry.
              detail:
                generator === 'redact'
                  ? 'an email address outside example.invalid is left in the redacted text'
                  : `format not conserved for ${generator}`,
            });
          }
        }
      }
    }
  }

  /**
   * Check 4 — no checksum-valid Salesforce ID remains anywhere, and no record
   * id within a redacted text, which keeps its words.
   */
  private checkNoResidualId(
    objectApiName: string,
    record: FrozenRecord,
    rules: PseudonymRulesFile,
    violations: ControlViolation[],
  ): void {
    for (const [field, value] of Object.entries(record.fields)) {
      if (typeof value !== 'string') continue;
      if (isValidSalesforceId18(value)) {
        violations.push({
          check: 'no-residual-id',
          objectApiName,
          referenceId: record.referenceId,
          field,
          detail: 'checksum-valid Salesforce ID survived the sweep',
        });
      } else if (
        resolveGenerator(rules, objectApiName, field) === 'redact' &&
        holdsRecordId(value)
      ) {
        violations.push({
          check: 'no-residual-id',
          objectApiName,
          referenceId: record.referenceId,
          field,
          // The text is not repeated: the id in it is what the report must not carry.
          detail: 'a record id is left within the redacted text',
        });
      }
    }
  }
}

/** Loose equality for substitution comparison (string/number/boolean). */
function valuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true;
  }
  if (a === null || a === undefined || b === null || b === undefined) {
    return false;
  }
  return String(a) === String(b);
}
