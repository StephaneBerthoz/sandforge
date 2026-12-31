/**
 * Whether a masking left anything: the records whose values a masking kept
 * before it wrote — the snapshot a run takes when Keep the values first is
 * ticked, or the slices of a run in slices — read again from the org, by Id
 * and a batch at a time, and set against what was kept.
 *
 * A masking said what it wrote and what the org refused, and nothing after it
 * looked: a record a flow wrote back, a field the run's template left out, an
 * address copied into a description before the run went over its record,
 * all stayed in the org while the run read as complete. Two things are
 * counted, per object and per field:
 * - a value left: a masked field that still holds the value kept, not empty;
 * - a value found elsewhere: in any text field of the record, an address kept
 *   from a masked field, a phone number by its last eight digits as the
 *   search for a person compares one, or the person's full name, first name
 *   and last name, as a whole word. The full name of anyone the masking
 *   anonymized is looked for in every record it reads, and so is their last
 *   name after a civility, "Mme Lindqvist"; a first or a last name alone, in
 *   the records of its person and in those that point at them, read from
 *   the values it kept (`keptPeople`): a case's subject naming its contact, or
 *   another record's, kept the name; a clone's are read from its source.
 *   Anywhere else neither is looked for alone: too many records hold one that
 *   is nobody's. The
 *   name a record holds now is not one, nor is a field nobody writes read:
 *   a sandbox masked before holds names drawn from the names a masking
 *   writes, and a contact's composed `Name` read as another record's. Of a
 *   masking that replaces the recognized personal fields, the people its
 *   records point at and that it did not mask are read in the org, and looked
 *   for in the same texts (`PeopleAMaskingLeft`). In the texts it redacted of
 *   the records tied to an account it masked, or to any for such a masking,
 *   the company it is (`CompaniesAMaskingLeft`).
 * The words that may be such a name or a sentence's, "please mark stone", are
 * said for someone to read, and the verdict does not count them.
 * A record the org no longer gives back by Id, and one not read, are counted
 * apart, never as verified. A text the org shows masked, an encrypted field
 * read without View Encrypted Data, is looked in for none of them, and named
 * where a record holds a value in it.
 *
 * The rows are read as a restore reads them (`restoreDiff`): by Id, a few
 * columns at a time on a wide object, the values compared as a restore
 * compares them. Nothing read is kept past the batch it is in, and nothing
 * of a value leaves the comparison: what comes out is counts, names, and the
 * Ids of the records with a value left, for the page to show.
 *
 * The records of other objects tied to those verified, a task or an email of
 * someone masked, are read for the same values last (`tiedRecordsHeld.ts`),
 * and said apart: no rule of the masking named them, and the verdict, which
 * says whether it did its work, does not count them.
 */

import type {
  AnonymizationMethod,
  AnonymizationTemplateRule,
  AnonymizationTemplateRuleConfig,
  DataOpsAnonymizationRule,
  MaskingFoundAs,
  MaskingFoundElsewhere,
  MaskingHistoryLeft,
  MaskingTiedVerified,
  MaskingToReadAgain,
  MaskingVerdict,
  MaskingVerification,
  MaskingVerifiedField,
  MaskingVerifiedFrom,
  MaskingVerifiedObject,
  MaskingVerifiedRule,
  MaskingVerifiedTotals,
} from '@sandforge/shared';
import {
  AUTO_PERSONAL_TEMPLATE_ID,
  NOT_ON_THIS_MACHINE,
  personalNumberOf,
  phoneDigits,
  plainDigits,
  SUBJECT_PHONE_MATCH_DIGITS,
  TIED_PAST_BOUND,
} from '@sandforge/shared';

import { contactPointOf } from '../../core/precheck/PIIDetector.js';
import { COPY_FLAG } from '../../core/common/calendarRows.js';
import { ACCOUNT, PERSON_CONTACT_FIELD } from '../../core/common/platformRecords.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { holdsLetterOrDigit } from '../../core/common/redrawnText.js';
import { RequestBoundError } from '../../core/connection/requestTally.js';
import { AnonymizationEngine } from './AnonymizationEngine.js';
import { byIdReads } from './archivedActivities.js';
import { holdsNobodysNumber, numberAsTyped } from './madeUpNumbers.js';
import type { BackupRecord } from './BackupRecordStore.js';
import { RECORDS_PER_CALL, isRecordId, readRecordsById, type OrgSession } from './RecordRemoval.js';
import { PERSON_ACCOUNT_FLAG, personAccountRules } from './personAccountMasking.js';
import { isFilledValue } from './personalDataFields.js';
import { recognizedSinceKept, type RecognizedSinceKept } from './recognizedSince.js';
import type { MaskingRunKept } from './MaskingCheckpointStore.js';
import { columnGroups, sameValue } from './restoreDiff.js';
import { CompaniesAMaskingLeft } from './companiesAMaskingLeft.js';
import { namesItsCompany } from './companiesOfTheRows.js';
import { lengthsOf } from './namesCutShort.js';
import { keptPeople, type KeptPeople, type NamesFound } from './keptPeople.js';
import { holdsANumberOfSomeone } from './numbersLeftInTexts.js';
import { readsAsOneLine } from './oneLineTextsInPlace.js';
import { PeopleAMaskingLeft } from './peopleAMaskingLeft.js';
import { fieldsSomeoneWrites } from './runFullNames.js';
import { lateRowsOf, type BackupSet, type BackupSetObject } from './slices/backupSet.js';
import { shortOfSet, type SetShort } from './slices/setReach.js';
import { SNAPSHOT_DAMAGED, whatComesBack } from './snapshotRows.js';
import { feedNotFollowed, feedOf } from './maskingFeed.js';
import { countFeedLeft, countHistoryLeft, historyOf, type HistoryOrg } from './maskingHistory.js';
import { maskedEncryptedFields, viewsEncryptedDataOnce } from '../sync/encryptedFields.js';
import { withPlainSeparators, wordsOf } from './textRedaction.js';
import { readingsOf } from './textAsRead.js';
import { linksOf } from './webAddresses.js';
import type { MaskedAndRead, TiedLook } from './tiedRecordsHeld.js';
import type { WordsAsWritten } from './wordsAsWritten.js';

/**
 * The most requests a verification sends when it is not told otherwise. Each
 * reads two hundred records of an object, a column group at a time: a
 * thousand reads some two hundred thousand records of a narrow object.
 */
export const VERIFY_MAX_REQUESTS = 1_000;

/** Ids of the records with a value left, per field, that the page is given. */
export const VERIFY_IDS_SHOWN = 50;

/**
 * Fields one read names at most, the Id beside them: past a hundred columns,
 * a read by Id names fewer records per query (`readRecordsById`), and every
 * read here must cost one request, so the bound holds.
 */
const FIELDS_PER_READ = 99;

/** The text types a value kept from a masked field is looked for in. */
export const VERIFIED_TEXT_TYPES: ReadonlySet<string> = new Set([
  'string',
  'textarea',
  'email',
  'phone',
  'url',
  'combobox',
  'encryptedstring',
]);

/**
 * Whether a verification looks in a field for a value kept: a text, or a field
 * of another type that holds an address all the same — an email's
 * `ValidatedFromAddress`, a picklist, holds the address its `FromAddress` had.
 */
export function mayHoldAValueKept(field: { name: string; type?: string }): boolean {
  const type = field.type ?? '';
  return (
    VERIFIED_TEXT_TYPES.has(type.toLowerCase()) || contactPointOf(field.name, type) !== undefined
  );
}

/** The columns a backup keeps beside the masked fields. */
const NOT_MASKED_COLUMNS: ReadonlySet<string> = new Set([
  'id',
  'attributes',
  PERSON_ACCOUNT_FLAG.toLowerCase(),
  PERSON_CONTACT_FIELD.toLowerCase(),
  COPY_FLAG.toLowerCase(),
]);

/**
 * Where the addresses a masking writes are (`AnonymizationEngine`): one kept
 * there was written by a masking before, and is nobody's.
 */
const WRITTEN_BY_A_MASKING = '@example.invalid';

/** A value that is an address and nothing else. */
const EMAIL_VALUE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Addresses in a text. */
const EMAILS_IN_TEXT = /[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;

/** Numbers in a text, written with the spaces, dots, dashes and brackets a phone number takes. */
const NUMBERS_IN_TEXT = /\+?\d[\d\s().\-/]*\d/g;

/** A rule of a masking as its snapshot keeps it: the field, the method and its settings, never a salt. */
export interface MaskingRuleKept {
  objectApiName: string;
  fieldApiName: string;
  /** The method; absent when it is no longer known. */
  method?: string;
  /** Its settings, the salt left out; absent when they are no longer known. */
  config?: AnonymizationTemplateRuleConfig;
  /**
   * Of a clone, a field no copy was written with, as the target did not show
   * it: still not shown, there is nothing of it to compare. Its type in the
   * source, by which its value is looked for in the other texts.
   */
  notWritten?: { type: string };
}

/**
 * What the snapshot a masking run takes keeps of that run, in its metadata:
 * the run, its template, and each field it masks with the method.
 */
export interface MaskingOfSnapshot {
  runId: string;
  templateId: string;
  templateName: string;
  rules: MaskingRuleKept[];
  /** Per object, the records the run left because the snapshot holds no copy of them. */
  notInSnapshot?: NotInSnapshot[];
  /**
   * Set before the run's first write, and taken off as it says, once it read
   * every object to its end, all it left so (`heldBySnapshot.ts`): while it is
   * there, that list may fall short — the run was stopped, could not look for
   * the records created while it went, or the store took no more — and a
   * verification calls nothing clean. Absent from a snapshot taken before it
   * was kept.
   */
  leftUnsaid?: true;
  /**
   * Of a run of the automatic template that a resume carried on, what that
   * resume left as it is (`recognizedSince.ts`).
   */
  recognizedSince?: string[];
  recognizedSinceUnread?: true;
  /**
   * What the run is: what a resume needs to mask its objects from their first
   * record when nothing else says where it stopped (`maskingRebuilt.ts`).
   * Absent from a snapshot taken before it was kept.
   */
  run?: MaskingRunKept;
}

/** Of an object, the records a masking left because its snapshot holds no copy of them. */
export interface NotInSnapshot {
  objectApiName: string;
  records: number;
  /** Their Ids, the first of them (`heldBySnapshot.ts`). */
  ids: string[];
}

/**
 * What a masking run's snapshot keeps of the run, from the rules it masks
 * with as it resolved them in the org: every field once, the salt of a hash
 * rule never.
 */
export function maskingOfSnapshot(
  runId: string,
  template: { id: string; name: string },
  rules: readonly Pick<
    DataOpsAnonymizationRule,
    'objectApiName' | 'fieldApiName' | 'method' | 'config'
  >[],
): MaskingOfSnapshot {
  const kept: MaskingRuleKept[] = [];
  for (const rule of rules) {
    if (rule.fieldApiName === 'Id') continue;
    if (
      kept.some(
        (k) =>
          k.objectApiName.toLowerCase() === rule.objectApiName.toLowerCase() &&
          k.fieldApiName.toLowerCase() === rule.fieldApiName.toLowerCase(),
      )
    ) {
      continue;
    }
    // The salt is the window's key: kept, it would undo every hash it made.
    const config: AnonymizationTemplateRuleConfig = { ...rule.config };
    delete (config as { hashSalt?: string }).hashSalt;
    kept.push({
      objectApiName: rule.objectApiName,
      fieldApiName: rule.fieldApiName,
      method: rule.method,
      config,
    });
  }
  return { runId, templateId: template.id, templateName: template.name, rules: kept };
}

/**
 * Keep with an object of a set of slices what its masking writes: the fields
 * its snapshots read, and each field masked with its method, as the snapshot
 * of a run of whole objects keeps them. Read from the template at each
 * verification, a set was verified without its methods once the template was
 * edited or deleted.
 */
export function keepMaskedOfSet(
  object: BackupSetObject,
  select: string,
  rules: Parameters<typeof maskingOfSnapshot>[2],
): void {
  object.select = select;
  object.rules = maskingOfSnapshot('', { id: '', name: '' }, rules).rules.map(
    ({ fieldApiName, method, config }) => ({
      fieldApiName,
      ...(method !== undefined ? { method } : {}),
      ...(config !== undefined ? { config: { ...config } } : {}),
    }),
  );
}

/** One part of the values kept: an object of a snapshot, or a slice. */
export interface KeptPart {
  objectApiName: string;
  /** The snapshot the part is kept in. */
  snapshotId: string;
  /** Records the part holds, as its metadata counts them. */
  records: number;
}

/**
 * A masking to verify: where its values are kept, what it masked with, and,
 * of a run a resume carried on, the fields personal in the org since that it
 * did not mask.
 */
export interface MaskingToVerify extends RecognizedSinceKept {
  from: MaskingVerifiedFrom;
  backupId: string;
  template?: { id?: string; name: string };
  /**
   * The fields it masked. An object no rule names takes the columns its
   * values were kept in, the Id aside, methods unknown: a snapshot taken
   * before the run's rules were kept with it.
   */
  rules: MaskingRuleKept[];
  keptAt?: string;
  runId?: string;
  parts: KeptPart[];
  /** Of a set of slices: its slices not read, and its records no slice holds. */
  slices?: { restored: number; notTaken: number; notKept: number } & SetShort;
  /** Of a snapshot: the records its run left as they were, as it holds no copy of them. */
  notInSnapshot?: readonly NotInSnapshot[];
  /** Of a snapshot: its run did not say every one of those (`MaskingOfSnapshot.leftUnsaid`). */
  leftUnsaid?: true;
}

/** What a verification reads: the org's describes and records, and the kept values on this machine. */
export interface VerifyReads {
  describe(objectApiName: string): Promise<unknown>;
  query: OrgSession['query'];
  /**
   * The counts of field history, when the verification reads it: the lines
   * a masking wrote the values it masked into, as their old value; and the
   * posts of the feed, which say the value before and the one after.
   */
  history?: Pick<HistoryOrg, 'count' | 'ids' | 'rows'>;
  /** A part's kept records, `size` at a time; null when its file is not on this machine. */
  kept(
    snapshotId: string,
    objectApiName: string,
    size: number,
  ): Promise<AsyncIterable<BackupRecord[]> | null>;
  /**
   * Of a part, the records someone changed before they were masked, by
   * {@link idKey}, as they were first read: `kept` gives what they held last,
   * and a text can still hold the first number of someone whose number was
   * corrected since.
   */
  firstOfChanged?(
    snapshotId: string,
    objectApiName: string,
    size: number,
  ): Promise<ReadonlyMap<string, BackupRecord>>;
}

/** How a verification is run. */
export interface VerifyOptions {
  verificationId: string;
  org: { name: string; type?: string };
  maxRequests?: number;
  /**
   * The requests the org received for the verification so far, the connection
   * among them, where they are counted: `maxRequests` bounds those. Its own
   * calls are counted otherwise, which leaves out the connection, the further
   * pages of a read, and what a request weighs of the day.
   */
  sent?: () => number;
  /** Ids per field the page is given. */
  idsShown?: number;
  /** Stops the read between two batches: what was not read is counted so. */
  signal?: AbortSignal;
  now?: () => number;
  /**
   * Whether a field holds the value kept because its rule writes it so
   * ({@link asItsRuleWrites}, the default): told by a writer whose methods
   * write otherwise than a masking's of the same name — a Forge clone, whose
   * redaction replaces the whole value.
   */
  asItsRuleWrites?: (rule: MaskingRuleKept, kept: unknown) => boolean;
  /**
   * Whether a field still holds part of the value kept where the whole is not
   * there, told by a writer that replaced a part alone: the words a clone of an
   * earlier version left beside a phone number. Absent, the whole is compared.
   */
  stillHolds?: (rule: MaskingRuleKept, kept: unknown, now: unknown) => boolean;
  /**
   * Whether such a value is a phone number already of the range kept for
   * fiction, counted apart (`alreadyFictional`): what a clone copies as it is.
   */
  alreadyFictional?: (rule: MaskingRuleKept, kept: unknown) => boolean;
  /**
   * Whether what wrote the texts read every form one writes a name or an
   * address in (`textAsRead.ts`), its links among them: a clone that
   * anonymizes everything. None given, a masking of the recognized personal
   * fields did, and one of rules someone wrote did not: the full name of the
   * record within a link its redaction left is for someone to read again, and
   * no value the masking missed.
   */
  readsEveryForm?: boolean;
  /** Whether the run read a text it redacted as one of one line; told by the type of its field when omitted. */
  isOneLine?: (objectApiName: string, fieldApiName: string) => boolean;
  /**
   * Told the encrypted fields of an object the user reads masked, before its
   * records are read: what they answer is a mask, and no text to look in.
   */
  onReadMasked?: (objectApiName: string, fields: readonly string[]) => void;
  /**
   * Reads the records of other objects tied to those a masking masked
   * (`readTied`); absent, they are not looked for. A clone's are copies of its
   * run, verified with it.
   */
  readTied?: (look: TiedLook) => Promise<MaskingTiedVerified[]>;
}

/**
 * Whether a field holds the value kept because its rule writes it so, and
 * not because the masking left it: a constant that was the value already, a
 * truncation or a mask that leaves a value as short as it is, dashes a
 * shuffle can neither reorder nor redraw, text in which a redaction found
 * nothing to replace, a 0 in a field of phone numbers. Read on the rule's own
 * settings; a rule whose settings are no longer known says no.
 */
export function asItsRuleWrites(rule: MaskingRuleKept, kept: unknown): boolean {
  switch (rule.method) {
    case 'redact':
      return true;
    case 'fake':
      return holdsNobodysNumber(rule.fieldApiName, kept);
    case 'shuffle': {
      const text = String(kept);
      return !holdsLetterOrDigit(text) && [...text].every((character) => character === text[0]);
    }
    case 'mask':
    case 'truncate':
    case 'constant':
    case 'preserve_format': {
      if (rule.config === undefined) return false;
      // These four draw on no key: whatever the engine's, they write the same.
      const written = new AnonymizationEngine(undefined, 'verify').applyRule(kept, {
        objectApiName: rule.objectApiName,
        fieldApiName: rule.fieldApiName,
        method: rule.method as AnonymizationMethod,
        config: rule.config,
      });
      return sameValue(kept, written);
    }
    default:
      return false;
  }
}

/** A record by its first fifteen characters, whichever length its Id is written in. */
function keyOf(id: string): string {
  return id.slice(0, 15);
}

/** A field's value in a row, whatever the case of its name. */
function valueOf(row: Readonly<Record<string, unknown>>, field: string): unknown {
  if (field in row) return row[field];
  const lower = field.toLowerCase();
  const key = Object.keys(row).find((k) => k.toLowerCase() === lower);
  return key === undefined ? undefined : row[key];
}

/** Why the org refused a read, as a code and never as its message, which can quote a value. */
export function codeOf(err: unknown): string {
  if (typeof err === 'object' && err !== null) {
    const { errorCode, code } = err as { errorCode?: unknown; code?: unknown };
    if (typeof errorCode === 'string' && errorCode !== '') return errorCode;
    if (typeof code === 'string' && code !== '') return code;
  }
  return /^([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+):/.exec(extractErrorMessage(err))?.[1] ?? 'READ_REFUSED';
}

/** The fields of a describe, as far as they are read here. */
function fieldsOf(described: unknown): Array<{ name: string; type: string }> {
  const fields = (described as { fields?: unknown } | null)?.fields;
  if (!Array.isArray(fields)) return [];
  return fields.flatMap((field: unknown) => {
    const { name, type } = (field ?? {}) as { name?: unknown; type?: unknown };
    return typeof name === 'string' ? [{ name, type: typeof type === 'string' ? type : '' }] : [];
  });
}

/** `fields` in groups a read by Id names in one request each. */
export function readGroups(fields: readonly string[]): string[][] {
  return columnGroups(fields).flatMap((group) => {
    const parts: string[][] = [];
    for (let at = 0; at < group.length; at += FIELDS_PER_READ) {
      parts.push(group.slice(at, at + FIELDS_PER_READ));
    }
    return parts;
  });
}

/** What one record's kept values are looked for as, in its other text fields. */
interface Needles {
  emails: Set<string>;
  phones: Set<string>;
  /** Its full name; two when it changed before it was masked. */
  names: WordsAsWritten[];
}

/**
 * The addresses, numbers and full name a record's kept values give, a phone held as a number among them.
 *
 * @param everyForm - Whether the masking read every form a text writes a name in.
 */
function needlesOf(
  kept: Readonly<Record<string, unknown>>,
  masked: ReadonlyArray<{ name: string; type: string }>,
  everyForm: boolean,
): Needles {
  const needles: Needles = { emails: new Set(), phones: new Set(), names: [] };
  for (const field of masked) {
    const read = valueOf(kept, field.name);
    const number =
      personalNumberOf(field.name, field.type) === 'phone' ? numberAsTyped(read) : undefined;
    const value = number ?? read;
    if (typeof value !== 'string' || !isFilledValue(value)) continue;
    const text = value.trim();
    const kind =
      number !== undefined
        ? 'phone'
        : (contactPointOf(field.name, field.type) ??
          (EMAIL_VALUE.test(text) ? 'email' : undefined));
    if (kind === 'email' && EMAIL_VALUE.test(text)) {
      const address = text.toLowerCase();
      if (!address.endsWith(WRITTEN_BY_A_MASKING)) needles.emails.add(address);
    } else if (kind === 'phone') {
      const digits = phoneDigits(text);
      if (digits.length >= SUBJECT_PHONE_MATCH_DIGITS) {
        needles.phones.add(digits.slice(-SUBJECT_PHONE_MATCH_DIGITS));
      }
    }
  }
  const first = masked.find((f) => f.name.toLowerCase() === 'firstname');
  const last = masked.find((f) => f.name.toLowerCase() === 'lastname');
  if (first && last) {
    const firstName = valueOf(kept, first.name);
    const lastName = valueOf(kept, last.name);
    if (
      typeof firstName === 'string' &&
      typeof lastName === 'string' &&
      isFilledValue(firstName) &&
      isFilledValue(lastName)
    ) {
      needles.names.push(wordsOf(`${firstName} ${lastName}`, false, everyForm));
    }
  }
  return needles;
}

/** Whether a text holds one of some addresses, in lower case. */
const holdsAnAddress = (text: string, addresses: ReadonlySet<string>): boolean =>
  Array.from(text.matchAll(EMAILS_IN_TEXT)).some(([address]) =>
    addresses.has(address.replace(/\.+$/, '').toLowerCase()),
  );

/** Whether a text holds one of some numbers, by their last digits. */
const holdsANumber = (text: string, numbers: ReadonlySet<string>): boolean =>
  Array.from(text.matchAll(NUMBERS_IN_TEXT)).some(([number]) => {
    const digits = phoneDigits(number);
    return (
      digits.length >= SUBJECT_PHONE_MATCH_DIGITS &&
      numbers.has(digits.slice(-SUBJECT_PHONE_MATCH_DIGITS))
    );
  });

/** How the links of a text, and what it writes otherwise than by its letters, are read. */
interface HowItIsRead {
  /** Whether its rule left its links as they were: the name in one is told apart. */
  leavesLinks: boolean;
  /**
   * Whether every form of an address and of a number is ({@link readingsOf}).
   * The name in a link is then left to those who look for the people of the
   * run, which counts it.
   */
  everyForm: boolean;
}

/** What of a record's kept values a text holds, if any, and whether its links alone hold its name. */
function foundIn(
  written: string,
  needles: Needles,
  { leavesLinks, everyForm }: HowItIsRead,
): { found: MaskingFoundAs[]; inALink: boolean } {
  const text = plainDigits(written);
  const found: MaskingFoundAs[] = [];
  const isContactSought = needles.emails.size > 0 || needles.phones.size > 0;
  const texts = everyForm && isContactSought ? [text, ...readingsOf(text, needles.emails)] : [text];
  if (needles.emails.size > 0 && texts.some((read) => holdsAnAddress(read, needles.emails))) {
    found.push('email');
  }
  if (needles.phones.size > 0 && texts.some((read) => holdsANumber(read, needles.phones))) {
    found.push('phone');
  }
  if (needles.names.length === 0) return { found, inALink: false };
  const links = leavesLinks || everyForm ? linksOf(text) : [];
  let inALink = false;
  const plain = withPlainSeparators(text);
  for (const { index } of needles.names.flatMap((name) => [...name.in(plain)])) {
    inALink = links.some(([start, end]) => start <= index && index < end);
    if (!inALink) {
      found.push('name');
      break;
    }
  }
  return { found, inALink: inALink && !everyForm };
}

/** The batches of `rows`, then one more. */
async function* followedBy(
  rows: AsyncIterable<BackupRecord[]>,
  last: BackupRecord[],
): AsyncGenerator<BackupRecord[]> {
  yield* rows;
  yield last;
}

/** One object as it is counted while it is read. */
interface ObjectTally {
  out: MaskingVerifiedObject;
  fields: Map<string, MaskingVerifiedField>;
  elsewhere: Map<string, MaskingFoundElsewhere>;
  toReadAgain: Map<string, MaskingToReadAgain>;
}

/** What a text of a record holds of the values kept, the names of others apart. */
interface TextHolding {
  tally: ObjectTally;
  fieldApiName: string;
  id: string;
  found: MaskingFoundAs[];
  /** Whether one of its links holds the name of the record itself, and nothing else of it does. */
  inALink: boolean;
  names?: NamesFound;
  /** The words that may be one of their names, in a text that holds none for sure. */
  doubts?: NamesFound;
  /** Whether it holds words that may be the name of someone the masking did not mask. */
  mayName?: true;
}

/**
 * Verify a masking: every part of its kept values read, a batch at a time,
 * the records read again from the org by Id and compared.
 *
 * @returns What it found; never throws for what the org refuses, which is
 *   counted as not read, under its code.
 */
export async function verifyMasking(
  reads: VerifyReads,
  toVerify: MaskingToVerify,
  options: VerifyOptions,
): Promise<MaskingVerification> {
  const now = options.now ?? Date.now;
  const started = now();
  const maxRequests = options.maxRequests ?? VERIFY_MAX_REQUESTS;
  const idsShown = options.idsShown ?? VERIFY_IDS_SHOWN;
  const writesItSo = options.asItsRuleWrites ?? asItsRuleWrites;
  const isOfAClone = toVerify.from === 'clone';
  const everyForm =
    options.readsEveryForm ?? (!isOfAClone && toVerify.template?.id === AUTO_PERSONAL_TEMPLATE_ID);
  let calls = 0;
  let stoppedAtBound = false;
  const requests = (): number => options.sent?.() ?? calls;
  /** A read of the org, counted; one the bound held back stops the verification there. */
  const asked = async <T>(read: () => Promise<T>): Promise<T> => {
    calls += 1;
    try {
      return await read();
    } catch (err: unknown) {
      if (err instanceof RequestBoundError) {
        calls -= 1;
        stoppedAtBound = true;
      }
      throw err;
    }
  };
  /** Why records were not read: the org's code, none when the bound held the read back. */
  const unreadCodeOf = (err: unknown): string | undefined =>
    err instanceof RequestBoundError ? undefined : codeOf(err);
  const counted: VerifyReads['query'] = (soql, options) =>
    asked(() => (options === undefined ? reads.query(soql) : reads.query(soql, options)));

  /** Whether the user reads encrypted fields in clear, asked once, of an object that has one. */
  const viewsEncrypted = viewsEncryptedDataOnce(
    async (soql) => (await counted(soql)).records as Array<Record<string, unknown>>,
  );

  const objects = new Map<string, ObjectTally>();
  const rulesSaid: MaskingVerifiedRule[] = [];
  /** What the field history of each object, and its feed, still hold; read only when the reads can. */
  const history: MaskingHistoryLeft[] = [];
  /** The objects the org does not follow in the feed now. */
  const feedsNotFollowed: string[] = [];
  const objectNames = [
    ...new Set([...toVerify.parts, ...(toVerify.notInSnapshot ?? [])].map((p) => p.objectApiName)),
  ];
  /** What the records changed before they were masked held first; a damaged file gives none, and is said below. */
  const firstOf = async (
    snapshotId: string,
    objectApiName: string,
  ): Promise<ReadonlyMap<string, BackupRecord>> => {
    try {
      return (
        (await reads.firstOfChanged?.(snapshotId, objectApiName, RECORDS_PER_CALL)) ?? new Map()
      );
    } catch {
      return new Map();
    }
  };
  /** The kept values that come back: those a damaged file does not give are counted as records not read. */
  const readable: VerifyReads['kept'] = async (snapshotId, objectApiName, size) => {
    const batches = await reads.kept(snapshotId, objectApiName, size);
    if (!batches) return null;
    const first = await firstOf(snapshotId, objectApiName);
    const comesBack = whatComesBack(batches, objectApiName, undefined, () => undefined);
    return first.size === 0 ? comesBack : followedBy(comesBack, [...first.values()]);
  };
  const everyone = toVerify.from !== 'clone' && toVerify.template?.id === AUTO_PERSONAL_TEMPLATE_ID;
  /** The companies the texts it redacted are to name no more. */
  const companies = isOfAClone
    ? undefined
    : new CompaniesAMaskingLeft(
        {
          describe: (name) => asked(() => reads.describe(name)),
          rows: async (name, soql) => (await byIdReads(counted, name).query(soql)).records,
          hasRoom: () => requests() < maxRequests,
          onBound: () => {
            stoppedAtBound = true;
          },
        },
        everyone,
      );
  /** Of a masking of the recognized personal fields, those its records point at and that it did not mask. */
  const others = everyone
    ? new PeopleAMaskingLeft({
        companies: (accounts) => companies?.take(accounts),
        // Whom the case of a comment points at, among those it masked too.
        tie: (records) => people?.tie(records),
        describe: (objectApiName) => asked(() => reads.describe(objectApiName)),
        query: counted,
        byId: (objectApiName) => byIdReads(counted, objectApiName),
        hasRoom: () => requests() < maxRequests,
        onBound: () => {
          stoppedAtBound = true;
        },
        stopped: () => options.signal?.aborted === true,
      })
    : undefined;
  const people =
    toVerify.from === 'clone'
      ? undefined
      : await keptPeople(
          readable,
          toVerify.parts,
          (object) =>
            toVerify.rules
              .filter((r) => r.objectApiName.toLowerCase() === object.toLowerCase())
              .map((r) => r.fieldApiName),
          (object, id) => others?.masked(object, id),
          everyForm,
        );

  const overACompany = (rule: MaskingRuleKept): boolean =>
    rule.objectApiName.toLowerCase() === 'account' &&
    rule.fieldApiName.toLowerCase() === 'name' &&
    rule.method !== 'redact';
  if (toVerify.rules.some(overACompany)) {
    await companies?.takeKept(readable, toVerify.parts, (name, id) => others?.masked(name, id));
  }

  // The people first: what each is named now tells a name left from one the masking wrote.
  const inOrder = [
    ...objectNames.filter((name) => people?.holds(name)),
    ...objectNames.filter((name) => !people?.holds(name)),
  ];
  const say = <As extends string>(
    counts: Map<string, { fieldApiName: string; as: As; records: number; ids?: string[] }>,
    { fieldApiName, id }: { fieldApiName: string; id: string },
    as: As,
  ): void => {
    const key = `${fieldApiName}\u0000${as}`;
    const said = counts.get(key) ?? { fieldApiName, as, records: 0 };
    said.records += 1;
    if ((said.ids ??= []).length < idsShown) said.ids.push(id);
    counts.set(key, said);
  };
  const sayElsewhere = (text: TextHolding): void => {
    const { tally, found, inALink, names, doubts, mayName } = text;
    const isLeft = names !== undefined && people?.isLeft(names) === true;
    for (const as of isLeft ? [...found, 'name' as const] : found) say(tally.elsewhere, text, as);
    const mayBeLeft =
      inALink ||
      mayName === true ||
      (doubts !== undefined && people?.isLeft(doubts) === true) ||
      (names !== undefined && people?.mayBeLeft(names) === true);
    if (!isLeft && !found.includes('name') && mayBeLeft) say(tally.toReadAgain, text, 'words');
  };
  /** What the texts of the people themselves hold, said once all of them are read back. */
  const later: TextHolding[] = [];
  /** What the masking took away of the records read back, for those tied to them. */
  const tookAway: Needles = { emails: new Set(), phones: new Set(), names: [] };
  const readBack = new Map<string, MaskedAndRead>();
  for (const objectApiName of inOrder) {
    const parts = toVerify.parts.filter((p) => p.objectApiName === objectApiName);
    const notKept = (toVerify.notInSnapshot ?? []).reduce(
      (sum, left) => sum + (left.objectApiName === objectApiName ? left.records : 0),
      0,
    );
    const tally: ObjectTally = {
      out: {
        objectApiName,
        kept: parts.reduce((sum, p) => sum + p.records, 0),
        verified: 0,
        gone: 0,
        notRead: 0,
        ...(notKept > 0 ? { notKept } : {}),
        fields: [],
        elsewhere: [],
        textFields: 0,
      },
      fields: new Map(),
      elsewhere: new Map(),
      toReadAgain: new Map(),
    };
    objects.set(objectApiName, tally);
    const notRead = (records: number, code?: string): void => {
      tally.out.notRead += records;
      if (code !== undefined) tally.out.notReadCode ??= code;
    };

    const ruled = toVerify.rules.filter(
      (r) => r.objectApiName.toLowerCase() === objectApiName.toLowerCase(),
    );
    const sayRule = (rule: MaskingRuleKept): void => {
      rulesSaid.push({
        objectApiName,
        fieldApiName: rule.fieldApiName,
        ...(rule.method !== undefined ? { method: rule.method } : {}),
      });
    };
    // The attestation says the masking replaced the fields it names: those
    // of an object nothing could be read of are named with the others.
    const notDescribed = (code?: string): void => {
      notRead(tally.out.kept, code);
      for (const rule of ruled) if (!rule.notWritten) sayRule(rule);
    };

    if (requests() + 1 > maxRequests) {
      stoppedAtBound = true;
      notDescribed();
      continue;
    }
    let described: Array<{ name: string; type: string }>;
    /** The describe as the org gave it: its history relationship is read from it. */
    let describe: unknown;
    try {
      describe = await asked(() => reads.describe(objectApiName));
      described = fieldsOf(describe);
    } catch (err: unknown) {
      notDescribed(unreadCodeOf(err));
      continue;
    }
    const byName = new Map(described.map((f) => [f.name.toLowerCase(), f]));
    // A field nobody writes is read for no name of the run: a contact's Name.
    const written = fieldsSomeoneWrites(describe);

    // The fields masked: the rules', or the columns the values were kept in.
    let named = ruled;
    if (named.length === 0) {
      const columns = new Set<string>();
      for (const part of parts) {
        const batches = await readable(part.snapshotId, objectApiName, 1);
        if (!batches) continue;
        for await (const batch of batches) {
          for (const key of Object.keys(batch[0] ?? {})) {
            if (!NOT_MASKED_COLUMNS.has(key.toLowerCase())) columns.add(key);
          }
          break;
        }
      }
      named = [...columns].map((fieldApiName) => ({ objectApiName, fieldApiName }));
    }
    // Read masked, a field that still holds the value kept answers a mask that
    // differs from it: compared, it read as a value the masking took away.
    const readMasked = new Set(
      await maskedEncryptedFields(viewsEncrypted, async () => ({ fields: described }))(
        objectApiName,
      ),
    );
    const masked: Array<{ name: string; type: string; rule: MaskingRuleKept }> = [];
    /** Masked fields read masked: not compared, their values looked for in the texts all the same. */
    const behindMask: typeof masked = [];
    const unseen: string[] = [];
    /** Never written, and not shown: nothing to compare, their values looked for all the same. */
    const notWritten: Array<{ name: string; type: string; rule: MaskingRuleKept }> = [];
    for (const rule of named) {
      if (rule.notWritten && !byName.has(rule.fieldApiName.toLowerCase())) {
        notWritten.push({ name: rule.fieldApiName, type: rule.notWritten.type, rule });
        continue;
      }
      sayRule(rule);
      const field = byName.get(rule.fieldApiName.toLowerCase());
      if (!field) {
        unseen.push(rule.fieldApiName);
        continue;
      }
      if (readMasked.has(field.name)) {
        unseen.push(field.name);
        behindMask.push({ ...field, rule });
        continue;
      }
      masked.push({ ...field, rule });
      tally.fields.set(field.name, {
        fieldApiName: field.name,
        ...(rule.method !== undefined ? { method: rule.method } : {}),
        compared: 0,
        left: 0,
        asItsRuleWrites: 0,
      });
    }
    if (unseen.length > 0) tally.out.fieldsUnseen = unseen;
    if (notWritten.length > 0) tally.out.fieldsNotWritten = notWritten.map((f) => f.name);
    const text = described.filter((f) => mayHoldAValueKept(f) && !readMasked.has(f.name));
    const lengths = lengthsOf(describe);
    tally.out.textFields = text.length;
    // No rule names them, and the org shows them masked. A mask is answered for
    // a value alone: one empty on every record hid nothing from the look.
    const notInClear = [...readMasked].filter(
      (name) => written.has(name.toLowerCase()) && !unseen.includes(name),
    );
    const holdingAValue = new Set<string>();
    if (readMasked.size > 0) options.onReadMasked?.(objectApiName, [...readMasked]);
    // Whom a record is about: their first name alone is looked for in its texts.
    const about = people?.lookupsOf(describe) ?? [];
    // Whom its texts may name, though the masking did not mask them.
    const mayNameOthers =
      others !== undefined && text.some((f) => written.has(f.name.toLowerCase()));
    const redacts = masked.some(({ rule }) => rule.method === 'redact');
    const pointed = [
      ...(mayNameOthers ? others.lookupsOf(describe) : []),
      ...((redacts && companies?.lookupsOf(describe)) || []),
    ];
    const columns = [
      ...new Set([
        ...masked.map((f) => f.name),
        ...text.map((f) => f.name),
        ...about,
        ...pointed,
        ...notInClear,
      ]),
    ];
    // An object with no column to read is still read by Id: whether its
    // records are there is what the verification says of them.
    const read = readGroups(columns);
    const groups = read.length > 0 ? read : [[]];
    /** Set once the org refused a read of the object: the rest of it is counted, not read. */
    let refused = false;
    /** The records read back: those whose field history is counted. */
    const verifiedIds: string[] = [];
    readBack.set(objectApiName, { objectApiName, described: describe, ids: verifiedIds });

    for (const part of parts) {
      const batches = await reads.kept(part.snapshotId, objectApiName, RECORDS_PER_CALL);
      if (!batches) {
        notRead(part.records, NOT_ON_THIS_MACHINE);
        continue;
      }
      const first = await firstOf(part.snapshotId, objectApiName);
      const comesBack = whatComesBack(batches, objectApiName, part.records, (missing) => {
        if (missing > 0) notRead(missing, SNAPSHOT_DAMAGED);
      });
      for await (const batch of comesBack) {
        const ids = batch.map((row) => row.Id).filter(isRecordId);
        notRead(batch.length - ids.length);
        if (ids.length === 0) continue;
        if (refused || options.signal?.aborted) {
          notRead(ids.length);
          continue;
        }
        if (requests() + groups.length > maxRequests) {
          stoppedAtBound = true;
          notRead(ids.length);
          continue;
        }
        const held = new Map<string, Record<string, unknown>>();
        try {
          for (const group of groups) {
            const read = byIdReads(counted, objectApiName);
            for (const row of await readRecordsById(read, objectApiName, group, ids)) {
              if (typeof row.Id !== 'string') continue;
              held.set(keyOf(row.Id), { ...held.get(keyOf(row.Id)), ...row });
            }
          }
        } catch (err: unknown) {
          refused = true;
          notRead(ids.length, unreadCodeOf(err));
          continue;
        }
        const readBackRows = ids.flatMap((id) => {
          const current = held.get(keyOf(id));
          return current ? [{ ...current, Id: id }] : [];
        });
        if (mayNameOthers) await others.readFor(objectApiName, describe, readBackRows);
        if (redacts) await companies?.readFor(objectApiName, describe, readBackRows, others);
        for (const row of batch) {
          if (!isRecordId(row.Id)) continue;
          const id = row.Id;
          const current = held.get(keyOf(id));
          if (!current) {
            tally.out.gone += 1;
            continue;
          }
          tally.out.verified += 1;
          verifiedIds.push(id);
          for (const name of notInClear) {
            if (isFilledValue(current[name])) holdingAValue.add(name);
          }
          const leftHere = new Set<string>();
          // A value its rule writes as it was is not one the masking took
          // away, and is looked for nowhere else: a Forge clone keeps a
          // number of the range kept for fiction as its source holds it, and
          // found again in its own field or in a description, it read as
          // found elsewhere.
          const asWritten = new Set<string>();
          for (const field of masked) {
            const kept = valueOf(row, field.name);
            // An unticked box held nothing to take away: compared only where the
            // rule is told to write it so, as a clone's unticks every copy's.
            const unticked = kept === false && writesItSo(field.rule, kept);
            if (!isFilledValue(kept) && !unticked) continue;
            const said = tally.fields.get(field.name)!;
            said.compared += 1;
            const now = current[field.name];
            if (!sameValue(kept, now) && !options.stillHolds?.(field.rule, kept, now)) continue;
            if (writesItSo(field.rule, kept)) {
              said.asItsRuleWrites += 1;
              if (options.alreadyFictional?.(field.rule, kept)) {
                said.alreadyFictional = (said.alreadyFictional ?? 0) + 1;
              }
              asWritten.add(field.name);
              continue;
            }
            said.left += 1;
            leftHere.add(field.name);
            if ((said.leftIds ??= []).length < idsShown) said.leftIds.push(id);
          }
          people?.readBack(
            objectApiName,
            { ...current, Id: id },
            masked.flatMap(({ name }) =>
              isFilledValue(valueOf(row, name)) && !leftHere.has(name) && !asWritten.has(name)
                ? [name]
                : [],
            ),
            row,
          );
          const takenAway = [
            ...masked.filter((field) => !asWritten.has(field.name)),
            ...[...notWritten, ...behindMask].filter(
              (field) => !writesItSo(field.rule, valueOf(row, field.name)),
            ),
          ];
          const needles = needlesOf(row, takenAway, everyForm);
          const before = first.get(keyOf(id));
          const earlier = before && needlesOf(before, takenAway, everyForm);
          for (const address of earlier?.emails ?? []) needles.emails.add(address);
          for (const number of earlier?.phones ?? []) needles.phones.add(number);
          needles.names.push(...(earlier?.names ?? []));
          for (const address of needles.emails) tookAway.emails.add(address);
          for (const number of needles.phones) tookAway.phones.add(number);
          const named = people !== undefined && !people.empty;
          // The company a lead names itself, where the masking wrote over it.
          const itsCompany = takenAway.flatMap(({ name, rule }) => {
            if (!namesItsCompany(name) || rule.method === 'redact') return [];
            return [row, ...(before ? [before] : [])].flatMap((kept) => {
              const held = valueOf(kept, name);
              return typeof held === 'string' && held.trim() !== '' ? [held] : [];
            });
          });
          const isNothingSought =
            needles.emails.size === 0 &&
            needles.phones.size === 0 &&
            needles.names.length === 0 &&
            !named &&
            itsCompany.length === 0;
          const isReadForMore = redacts && (everyForm || companies?.areSought === true);
          if (isNothingSought && !others && !isReadForMore) continue;
          // Its own names, where its rules write them as they were.
          const keptAs = (name: string): unknown =>
            takenAway.some((field) => field.name.toLowerCase() === name.toLowerCase())
              ? undefined
              : valueOf(row, name);
          const asKept =
            needles.names.length > 0
              ? undefined
              : { first: keptAs('FirstName'), last: keptAs('LastName') };
          const heldNow = masked.flatMap(({ name, rule }) =>
            rule.method === 'redact' ? [] : [current[name]],
          );
          for (const field of text) {
            if (leftHere.has(field.name)) continue;
            const value = current[field.name];
            if (typeof value !== 'string' || value === '') continue;
            const rule = tally.fields.has(field.name)
              ? masked.find(({ name }) => name === field.name)?.rule
              : undefined;
            const { found, inALink } = foundIn(value, needles, {
              leavesLinks: !isOfAClone && rule?.method === 'redact',
              everyForm,
            });
            if (
              everyForm &&
              rule?.method === 'redact' &&
              !found.includes('phone') &&
              holdsANumberOfSomeone(value, {
                name: field.name,
                isOneLine:
                  options.isOneLine?.(objectApiName, field.name) ??
                  readsAsOneLine({
                    objectApiName,
                    fieldApiName: field.name,
                    takes: { type: field.type },
                  }),
                heldNow,
              })
            ) {
              say(tally.toReadAgain, { fieldApiName: field.name, id }, 'number');
            }
            // The full name of a person of the masking, or the first name of
            // one the record is about.
            const looked =
              named && !found.includes('name') && written.has(field.name.toLowerCase());
            const record = { ...current, Id: id };
            const length = lengths.get(field.name.toLowerCase());
            const beside = {
              ...(asKept ? { asWritten: asKept } : {}),
              ...(tally.fields.has(field.name)
                ? {
                    before: valueOf(row, field.name),
                    madeUp: () => others?.goneFrom(value, record, valueOf(row, field.name)) ?? 0,
                  }
                : {}),
            };
            const other = found.includes('name')
              ? undefined
              : tally.fields.has(field.name)
                ? others?.leftIn(value, record, valueOf(row, field.name), length)
                : written.has(field.name.toLowerCase())
                  ? others?.heldIn(value, record, length)
                  : undefined;
            const cut = looked
              ? people.cutShortIn(value, record, length, beside.before)
              : undefined;
            if (other === 'name' || cut === 'name') found.push('name');
            if (
              rule?.method === 'redact' &&
              companies?.leftIn(value, record, valueOf(row, field.name), itsCompany)
            ) {
              found.push('company');
            }
            const names = looked ? people.foundIn(value, record, beside) : undefined;
            const doubts = looked ? people.doubtsIn(value, record, beside) : undefined;
            const mayName = other === 'words' || cut === 'words';
            if (found.length === 0 && !inALink && !names && !doubts && !mayName) continue;
            const said = {
              tally,
              fieldApiName: field.name,
              id,
              found,
              inALink,
              ...(names ? { names } : {}),
              ...(doubts ? { doubts } : {}),
              ...(mayName ? { mayName: true as const } : {}),
            };
            if (people?.holds(objectApiName)) later.push(said);
            else sayElsewhere(said);
          }
        }
      }
    }
    if (holdingAValue.size > 0) {
      tally.out.textsNotRead = notInClear.filter((name) => holdingAValue.has(name));
    }
    if (reads.history) {
      if (feedNotFollowed(describe)) feedsNotFollowed.push(objectApiName);
      history.push(
        ...(await historyLeftOf(
          reads.history,
          describe,
          objectApiName,
          [...masked, ...behindMask],
          verifiedIds,
          { room: () => maxRequests - requests(), asked },
        )),
      );
    }
  }

  later.forEach(sayElsewhere);
  /** Of the records masked alone: what those tied to them hold changes no verdict. */
  const isCutShort = stoppedAtBound;
  const tied =
    options.readTied !== undefined && toVerify.from !== 'clone'
      ? await options.readTied({
          masked: objectNames.map((name) => readBack.get(name) ?? { objectApiName: name, ids: [] }),
          describe: (name) => asked(() => reads.describe(name)),
          query: counted,
          room: () => maxRequests - requests(),
          lookupsOf: (described) => people?.lookupsOf(described) ?? [],
          held: heldInTied(tookAway, people, everyForm),
          idsShown,
          ...(options.signal ? { signal: options.signal } : {}),
        })
      : undefined;
  if (tied?.some((one) => one.unread === TIED_PAST_BOUND)) stoppedAtBound = true;
  /** But a read of them the org did not answer: the next verification may read them. */
  const isTiedCut = tied?.some((one) => one.mayPass) === true;
  /** In the order the masking names its objects, not the one they were read in. */
  const place = ({ objectApiName }: { objectApiName: string }): number =>
    objectNames.indexOf(objectApiName);
  rulesSaid.sort((a, b) => place(a) - place(b));
  history.sort((a, b) => place(a) - place(b));
  feedsNotFollowed.sort((a, b) => objectNames.indexOf(a) - objectNames.indexOf(b));

  const said = objectNames
    .map((name) => objects.get(name)!)
    .map((tally) => ({
      ...tally.out,
      fields: [...tally.fields.values()],
      elsewhere: [...tally.elsewhere.values()],
      ...(tally.toReadAgain.size > 0 ? { toReadAgain: [...tally.toReadAgain.values()] } : {}),
    }));
  const toReadAgain = said.reduce(
    (sum, o) => sum + (o.toReadAgain ?? []).reduce((n, again) => n + again.records, 0),
    0,
  );
  const totals: MaskingVerifiedTotals = {
    kept: said.reduce((sum, o) => sum + o.kept, 0),
    verified: said.reduce((sum, o) => sum + o.verified, 0),
    valuesLeft: said.reduce((sum, o) => sum + o.fields.reduce((n, f) => n + f.left, 0), 0),
    foundElsewhere: said.reduce(
      (sum, o) => sum + o.elsewhere.reduce((n, e) => n + e.records, 0),
      0,
    ),
    gone: said.reduce((sum, o) => sum + o.gone, 0),
    notRead: said.reduce((sum, o) => sum + o.notRead, 0),
    notKept: toVerify.slices?.notKept ?? said.reduce((sum, o) => sum + (o.notKept ?? 0), 0),
    historyLeft: history.reduce((sum, h) => sum + (h.feed ? 0 : (h.left ?? 0)), 0),
    ...(history.some((h) => h.feed)
      ? { feedLeft: history.reduce((sum, h) => sum + (h.feed ? (h.left ?? 0) : 0), 0) }
      : {}),
    ...(toReadAgain > 0 ? { toReadAgain } : {}),
  };
  const unseen = said.some((o) => (o.fieldsUnseen ?? o.textsNotRead ?? []).length > 0);
  if (history.some((h) => h.unread === 'MAX_REQUESTS')) stoppedAtBound = true;
  const notNamed = [...(others?.notRead().peopleNotRead ?? []), ...(companies?.notRead ?? [])];
  const peopleNotRead = notNamed.length > 0 ? { peopleNotRead: notNamed } : {};
  const verdict: MaskingVerdict =
    totals.valuesLeft + totals.foundElsewhere + totals.historyLeft + (totals.feedLeft ?? 0) > 0
      ? 'left'
      : totals.gone + totals.notRead + totals.notKept > 0 ||
          unseen ||
          isCutShort ||
          isTiedCut ||
          peopleNotRead.peopleNotRead !== undefined ||
          toVerify.leftUnsaid === true ||
          history.some((h) => h.unread !== undefined) ||
          (toVerify.slices?.notTaken ?? 0) > 0 ||
          toVerify.slices?.notReached !== undefined ||
          toVerify.slices?.lateNotCounted !== undefined
        ? 'incomplete'
        : 'clean';
  return {
    verificationId: options.verificationId,
    backupId: toVerify.backupId,
    from: toVerify.from,
    org: options.org,
    ...(toVerify.template ? { template: toVerify.template } : {}),
    rules: rulesSaid,
    ...(toVerify.keptAt !== undefined ? { keptAt: toVerify.keptAt } : {}),
    ...(toVerify.runId !== undefined ? { runId: toVerify.runId } : {}),
    ...(toVerify.leftUnsaid ? { leftUnsaid: true as const } : {}),
    ...recognizedSinceKept(toVerify),
    ...peopleNotRead,
    objects: said,
    totals,
    reads: {
      requests: requests(),
      maxRequests,
      stoppedAtBound,
      durationMs: Math.max(0, now() - started),
    },
    ...(toVerify.slices
      ? {
          slices: {
            read: new Set(toVerify.parts.map((p) => p.snapshotId)).size,
            restored: toVerify.slices.restored,
            notTaken: toVerify.slices.notTaken,
            ...(toVerify.slices.notReached ? { notReached: toVerify.slices.notReached } : {}),
            ...(toVerify.slices.lateNotCounted
              ? { lateNotCounted: toVerify.slices.lateNotCounted }
              : {}),
          },
        }
      : {}),
    verdict,
    verifiedAt: new Date(now()).toISOString(),
    history: reads.history ? history : null,
    ...(tied !== undefined ? { tied } : {}),
    ...(feedsNotFollowed.length > 0 ? { feedsNotFollowed } : {}),
  };
}

/**
 * What a text of a record tied to those masked holds of what the masking took
 * away: an address or a number of any of them, and the name of one, as their
 * own texts are read for it.
 */
function heldInTied(
  tookAway: Needles,
  people: KeptPeople | undefined,
  everyForm: boolean,
): TiedLook['held'] {
  const written = new Map<unknown, ReadonlySet<string>>();
  const lengths = new Map<unknown, ReadonlyMap<string, number>>();
  let last: unknown;
  return (row, field, described) => {
    // A case read here, for the emails on it that are after it.
    if (row !== last) people?.tie([row]);
    last = row;
    const text = valueOf(row, field);
    if (typeof text !== 'string' || text === '') return { found: [], doubt: false };
    const { found } = foundIn(text, tookAway, { leavesLinks: false, everyForm });
    let someoneWrites = written.get(described);
    if (!someoneWrites) written.set(described, (someoneWrites = fieldsSomeoneWrites(described)));
    // A field nobody writes gives the name the record it points at holds now.
    if (!people || people.empty || !someoneWrites.has(field.toLowerCase())) {
      return { found, doubt: false };
    }
    const names = people.foundIn(text, row);
    let takes = lengths.get(described);
    if (!takes) lengths.set(described, (takes = lengthsOf(described)));
    const cut = people.cutShortIn(text, row, takes.get(field.toLowerCase()));
    if ((names && people.isLeft(names)) || cut === 'name') {
      return { found: [...found, 'name'], doubt: false };
    }
    const doubts = people.doubtsIn(text, row);
    const mayBeLeft = doubts !== undefined && people.isLeft(doubts);
    return { found, doubt: mayBeLeft || cut !== undefined };
  };
}

/**
 * What the field history of one object, and its feed, still hold of its masked
 * values, for the records read back: not tracked when the object keeps no
 * history, and nothing said of a feed the org does not follow; not read,
 * under the org's code, when it refused, or past the bound of requests, which
 * one read of two hundred records takes.
 */
async function historyLeftOf(
  org: Pick<HistoryOrg, 'count' | 'ids' | 'rows'>,
  describe: unknown,
  objectApiName: string,
  masked: ReadonlyArray<{ name: string }>,
  ids: readonly string[],
  bound: { room: () => number; asked: <T>(read: () => Promise<T>) => Promise<T> },
): Promise<MaskingHistoryLeft[]> {
  let heldBack = false;
  const read = <T>(ask: () => Promise<T>): Promise<T> =>
    bound.asked(ask).catch((err: unknown) => {
      heldBack ||= err instanceof RequestBoundError;
      throw err;
    });
  // The describe was read once already, with the records: asked again, it
  // would cost a request.
  const described = (): Promise<unknown> => Promise.resolve(describe);
  const fields = masked.map((field) => field.name);
  const reads = Math.ceil(ids.length / RECORDS_PER_CALL);
  const notRead = (unread: string): string =>
    heldBack ? 'MAX_REQUESTS' : codeOf(new Error(unread));
  const said: MaskingHistoryLeft[] = [];

  const of = historyOf(describe);
  if (!of) said.push({ objectApiName, notTracked: true });
  else if (reads > bound.room()) {
    said.push({ objectApiName, historyObject: of.historyObject, unread: 'MAX_REQUESTS' });
  } else {
    const counted = await countHistoryLeft(
      {
        describe: described,
        count: (soql) => read(() => org.count(soql)),
        ids: (soql) => read(() => org.ids(soql)),
      },
      objectApiName,
      fields,
      ids,
    );
    said.push(
      'none' in counted
        ? { objectApiName, notTracked: true }
        : 'unread' in counted
          ? {
              objectApiName,
              historyObject: of.historyObject,
              unread: notRead(counted.unread),
            }
          : { objectApiName, historyObject: counted.historyObject, left: counted.left },
    );
  }

  const feed = feedOf(describe);
  if (feed === undefined) return said;
  const about = { objectApiName, historyObject: feed, feed: true as const };
  if (reads > bound.room()) return [...said, { ...about, unread: 'MAX_REQUESTS' }];
  heldBack = false;
  const posts = await countFeedLeft(
    { describe: described, rows: (soql) => read(() => org.rows(soql)) },
    objectApiName,
    fields,
    ids,
  );
  if ('none' in posts) return said;
  if ('unread' in posts) return [...said, { ...about, unread: notRead(posts.unread) }];
  const { left, commented } = posts;
  return [...said, { ...about, left, ...(commented > 0 ? { commented } : {}) }];
}

/** The outcome a verification is recorded with in the audit trail: what it found. */
export function auditOutcomeOf(verdict: MaskingVerdict): 'success' | 'partial' | 'failure' {
  return verdict === 'clean' ? 'success' : verdict === 'incomplete' ? 'partial' : 'failure';
}

/** The code of a verification asked of a backup no masking kept. */
export const MASKING_NOT_VERIFIABLE = 'MASKING_NOT_VERIFIABLE';

/** The code of a verification asked of a backup this machine does not hold for the org. */
export const BACKUP_NOT_FOUND = 'BACKUP_NOT_FOUND';

/** A backup's metadata, as far as a verification reads it. */
interface KeptMeta {
  orgId?: string;
  objects?: Array<{ objectApiName: string; recordCount: number }>;
  timestamp?: string;
  origin?: string;
  masking?: MaskingOfSnapshot;
}

/** A template, as far as the method of each field of a set is read from it. */
export interface TemplateRead {
  id: string;
  name: string;
  rules: readonly AnonymizationTemplateRule[];
}

/** Where a verification reads what was kept: the backups' metadata, the sets' manifests, the templates. */
export interface KeptStores {
  meta(backupId: string): unknown;
  set(setId: string): BackupSet | undefined;
  template(templateId: string): TemplateRead | undefined;
}

/** A verification asked of a backup that cannot be verified: its code and why, in words. */
export interface VerifyRefused {
  code: string;
  message: string;
}

/** What the id of a masking run's snapshot ends with, after the run's id. */
const SNAPSHOT_SUFFIX = '-snapshot';

/** The masking run a backup is the snapshot of, by its id; undefined when it is another backup. */
export function runOfSnapshot(backupId: string): string | undefined {
  return backupId.endsWith(SNAPSHOT_SUFFIX) && backupId.length > SNAPSHOT_SUFFIX.length
    ? backupId.slice(0, -SNAPSHOT_SUFFIX.length)
    : undefined;
}

/** Whether a backup is the snapshot a masking run took, by its metadata or, taken before that was kept, by its id. */
function isMaskingSnapshot(backupId: string, meta: KeptMeta): boolean {
  return (
    meta.masking !== undefined || (meta.origin === undefined && backupId.endsWith(SNAPSHOT_SUFFIX))
  );
}

/**
 * What the listing of backups says of a masking run's snapshot: the template
 * it masked with, when the snapshot kept it; nothing for any other backup.
 */
export function maskingListedOf(
  backupId: string,
  meta: unknown,
): { masking?: { templateId?: string; templateName?: string } } {
  if (typeof meta !== 'object' || meta === null) return {};
  const kept = meta as KeptMeta;
  if (!isMaskingSnapshot(backupId, kept)) return {};
  return {
    masking: kept.masking
      ? { templateId: kept.masking.templateId, templateName: kept.masking.templateName }
      : {},
  };
}

/**
 * The rule a template gives a field of an object: its own rule naming the
 * object, or the one it derives for a person account's field of Account.
 * The method unknown when it names the field no more.
 */
function templateRuleOf(
  template: TemplateRead,
  objectApiName: string,
  fieldApiName: string,
): MaskingRuleKept {
  const wanted = `${objectApiName}.${fieldApiName}`.toLowerCase();
  const rules =
    objectApiName.toLowerCase() === ACCOUNT.toLowerCase()
      ? [...template.rules, ...personAccountRules(template.rules)]
      : template.rules;
  const rule = rules.find((r) => r.fieldPattern.toLowerCase() === wanted);
  return rule
    ? { objectApiName, fieldApiName, method: rule.ruleType, config: { ...rule.config } }
    : { objectApiName, fieldApiName };
}

/**
 * What a verification of `backupId` reads, or why there is none: the
 * snapshot a masking run took (Keep the values first), or the set of slices
 * of a run in slices. A backup of another kind — taken by hand, by a Sync
 * run, by a checkpoint, a backup in slices — holds every field of its
 * records, and nothing says which a masking wrote: it is refused, and so is
 * one of another org.
 */
export function maskingToVerifyOf(
  stores: KeptStores,
  ask: { orgId: string; backupId: string },
): { toVerify: MaskingToVerify } | { refused: VerifyRefused } {
  const { backupId, orgId } = ask;
  const notAMasking = (what: string): { refused: VerifyRefused } => ({
    refused: {
      code: MASKING_NOT_VERIFIABLE,
      message:
        `${what} keeps no masking: only the values a masking run kept before it wrote, whole ` +
        'or slice by slice, say what it masked. A masking typed on a command line always keeps ' +
        'them; on the page, leave Keep the values first ticked in its confirmation. Then ' +
        'verify the backup that run takes.',
    },
  });
  const notFound: { refused: VerifyRefused } = {
    refused: {
      code: BACKUP_NOT_FOUND,
      message:
        `No backup or set of slices "${backupId}" of this org is kept on this machine: ` +
        (runOfSnapshot(backupId) !== undefined ? 'the run may have kept no value, ' : '') +
        'the retention may have deleted it, or it was taken from another org.',
    },
  };
  const raw = stores.meta(backupId);
  if (typeof raw === 'object' && raw !== null) {
    const meta = raw as KeptMeta;
    if (meta.orgId !== orgId) return notFound;
    const masking = meta.masking;
    // A snapshot taken before a run kept its rules with it is one by its id
    // all the same, and holds the masked fields alone.
    if (!isMaskingSnapshot(backupId, meta)) return notAMasking(`Backup ${backupId}`);
    return {
      toVerify: {
        from: 'snapshot',
        backupId,
        ...(masking ? { template: { id: masking.templateId, name: masking.templateName } } : {}),
        rules: masking?.rules ?? [],
        ...(meta.timestamp ? { keptAt: meta.timestamp } : {}),
        runId: masking?.runId ?? backupId.slice(0, -SNAPSHOT_SUFFIX.length),
        ...(masking?.notInSnapshot ? { notInSnapshot: masking.notInSnapshot } : {}),
        ...(masking?.leftUnsaid ? { leftUnsaid: true as const } : {}),
        ...recognizedSinceKept(masking ?? {}),
        parts: (meta.objects ?? []).map((o) => ({
          objectApiName: o.objectApiName,
          snapshotId: backupId,
          records: o.recordCount,
        })),
      },
    };
  }
  const set = stores.set(backupId);
  if (!set || set.orgId !== orgId) return notFound;
  if (set.kind !== 'masking') return notAMasking(`Set ${backupId}, a backup in slices,`);
  const template = set.templateId !== undefined ? stores.template(set.templateId) : undefined;
  const rules: MaskingRuleKept[] = [];
  const parts: KeptPart[] = [];
  let restored = 0;
  let notTaken = 0;
  for (const object of set.objects) {
    const fields = (object.select ?? '')
      .split(',')
      .map((field) => field.trim())
      .filter((field) => field !== '' && !NOT_MASKED_COLUMNS.has(field.toLowerCase()));
    for (const field of fields) {
      const kept = object.rules?.find((r) => r.fieldApiName.toLowerCase() === field.toLowerCase());
      rules.push(
        kept
          ? {
              objectApiName: object.objectApiName,
              ...(kept as Omit<MaskingRuleKept, 'objectApiName'>),
            }
          : template
            ? templateRuleOf(template, object.objectApiName, field)
            : { objectApiName: object.objectApiName, fieldApiName: field },
      );
    }
    for (const slice of object.slices) {
      // A slice put back holds its values again, on purpose; one never
      // backed up kept nothing to compare.
      if (slice.state === 'restored') restored += 1;
      else if (slice.state === 'pending') notTaken += 1;
      else {
        parts.push({
          objectApiName: object.objectApiName,
          snapshotId: slice.snapshotId,
          records: slice.rows,
        });
      }
    }
  }
  return {
    toVerify: {
      from: 'slices',
      backupId,
      ...(set.templateId !== undefined
        ? { template: { id: set.templateId, name: template?.name ?? set.templateId } }
        : {}),
      rules,
      keptAt: set.startedAt,
      ...recognizedSinceKept(set),
      parts,
      slices: { restored, notTaken, notKept: lateRowsOf(set), ...shortOfSet(set) },
    },
  };
}
