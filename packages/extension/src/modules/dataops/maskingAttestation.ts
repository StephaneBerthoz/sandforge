/**
 * The attestation of a masking's verification: what a person hands on to
 * show an org was masked — the org, the template and its rules, the run, the
 * backup its values were kept in, and the counts the verification found — in
 * JSON, and in Markdown carrying the SHA-256 of that JSON. A Forge clone's
 * names the org it was copied from in place of a backup, and counts what a
 * clone's verification counts besides: copies whose source is gone or changed
 * since the run, contact points that still reach someone, and texts to read
 * again, which the verdict does not count.
 *
 * It holds no value read from the org and no record Id: the Ids of the
 * records with a value left are the page's, to open or mask them again, and
 * are left out here, whatever the verification carries.
 */

import { createHash } from 'node:crypto';

import type {
  MaskingFoundAs,
  MaskingHistoryLeft,
  MaskingPeopleNotRead,
  MaskingReachableAs,
  MaskingTiedField,
  MaskingTiedVerified,
  MaskingToReadAs,
  MaskingVerdict,
  MaskingVerification,
  MaskingVerifiedFrom,
  MaskingVerifiedReads,
  MaskingVerifiedRule,
  MaskingVerifiedSlices,
  MaskingVerifiedTotals,
  RunAnonymizationMode,
} from '@sandforge/shared';
import { AUTO_PERSONAL_TEMPLATE_ID, peopleNotLookedForWords } from '@sandforge/shared';

import { feedsNotFollowedSaid } from './namesElsewhere.js';
import { sendersApartWords } from './namesInTexts.js';
import { recognizedSinceKept, recognizedSinceWords } from './recognizedSince.js';
import { notReachedWords } from './slices/setReach.js';
import { tiedFieldWords, tiedVerdictWords } from './tiedWords.js';

/** The version of the attestation's JSON, under its first key. */
export const MASKING_ATTESTATION_VERSION = 1;

/** One object of an attestation: counts and names. */
export interface AttestedObject {
  objectApiName: string;
  kept: number;
  verified: number;
  gone: number;
  notRead: number;
  notReadCode?: string;
  /** Of a snapshot: records the run left as they were, as it holds no copy of them. */
  notKept?: number;
  fieldsUnseen?: string[];
  /** Texts no rule names that the org shows masked: read for no value left. */
  textsNotRead?: string[];
  /** Of a clone: fields to anonymize the target did not have, which no copy was written with. */
  fieldsNotWritten?: string[];
  /** Of a clone: fields its mode covers that the run did not anonymize, whose values are left. */
  fieldsNotAnonymized?: string[];
  textFields: number;
  fields: Array<{
    fieldApiName: string;
    method?: string;
    compared: number;
    left: number;
    asItsRuleWrites: number;
    /** Of a clone: of those, the numbers already fictional in the source, copied as they are. */
    alreadyFictional?: number;
  }>;
  elsewhere: Array<{ fieldApiName: string; as: MaskingFoundAs; records: number }>;
  /** Of a clone: copies whose source changed since the run, gone from the source. */
  changedInSource?: number;
  sourceGone?: number;
  /** Of a clone: contact points that still reach someone, per field. */
  reachable?: Array<{ fieldApiName: string; as: MaskingReachableAs; records: number }>;
  /** Of a clone: texts to read again, per field, which the verdict does not count. */
  toReadAgain?: Array<{ fieldApiName: string; as: MaskingToReadAs; records: number }>;
}

/** An attestation, as its JSON holds it. */
export interface MaskingAttestation {
  sandforgeMaskingAttestation: typeof MASKING_ATTESTATION_VERSION;
  verificationId: string;
  verifiedAt: string;
  verdict: MaskingVerdict;
  /** What the verification cannot see, in one sentence ({@link cannotSeeWords}). */
  cannotSee: string;
  org: { name: string; type?: string };
  /** Of a clone, the org it was copied from. */
  source?: { name: string; type?: string };
  template: { id?: string; name: string } | null;
  /**
   * What the masking anonymized by default: `everything` for the automatic
   * template, the fields of its objects SandForge recognizes as personal;
   * `standard` for the rules of a template. Null when the template was not recorded.
   */
  anonymizationMode: RunAnonymizationMode | null;
  /** Of a clone, the names whoever wrote in gave, looked for in the texts about their message alone. */
  sendersApart?: number;
  /** The people its records point at whose names could not be read, looked for in no text: never clean. */
  peopleNotRead?: MaskingPeopleNotRead[];
  /** Of a clone that kept the same owners, set: no text was read for the names of users. */
  ownersKept?: true;
  rules: MaskingVerifiedRule[];
  run: { id?: string };
  /** Of a snapshot whose run did not say every record it left as it was: never clean. */
  leftUnsaid?: true;
  /**
   * Of a run in the mode `everything` that a resume carried on, the fields
   * personal in the org since it began, which it did not mask, and whether
   * they could not all be told. Neither is there of a run no resume carried on.
   */
  recognizedSince?: string[];
  recognizedSinceUnread?: true;
  backup: { id: string; from: MaskingVerifiedFrom; keptAt?: string };
  totals: MaskingVerifiedTotals;
  objects: AttestedObject[];
  slices?: MaskingVerifiedSlices;
  reads: MaskingVerifiedReads;
  /** What the field history and the feed still hold of the masked values, per object: null when not read. */
  history: MaskingHistoryLeft[] | null;
  /**
   * Of a masking, the records of other objects tied to those it masked, which
   * no rule of it named and the verdict does not count: those that still hold
   * a value it took away. Absent where they were not looked for.
   */
  tied?: AttestedTied[];
  /** The objects the org does not follow in the feed now, whose posts of before were not read. */
  feedsNotFollowed?: string[];
}

/** One object tied of an attestation: counts and names, never an Id. */
export type AttestedTied = Omit<MaskingTiedVerified, 'fields' | 'toReadAgain'> & {
  fields: Array<Omit<MaskingTiedField, 'ids'>>;
  toReadAgain?: Array<{ fieldApiName: string; as: MaskingToReadAs; records: number }>;
};

/** The tied records of a verification, the Ids of its records left out. */
export function tiedWithoutIds(tied: readonly MaskingTiedVerified[]): AttestedTied[] {
  return tied.map(({ fields, toReadAgain, ...one }) => ({
    ...one,
    fields: fields.map(({ ids: _ids, ...field }) => field),
    ...(toReadAgain ? { toReadAgain: toReadAgain.map(({ ids: _ids, ...again }) => again) } : {}),
  }));
}

/** An attestation of a verification: its counts and names, never an Id of a record. */
export function attestationOf(verification: MaskingVerification): MaskingAttestation {
  return {
    sandforgeMaskingAttestation: MASKING_ATTESTATION_VERSION,
    verificationId: verification.verificationId,
    verifiedAt: verification.verifiedAt,
    verdict: verification.verdict,
    cannotSee: cannotSeeWords(verification),
    org: { ...verification.org },
    ...(verification.source ? { source: { ...verification.source } } : {}),
    template: verification.template ? { ...verification.template } : null,
    anonymizationMode:
      verification.anonymizationMode ??
      (verification.template
        ? verification.template.id === AUTO_PERSONAL_TEMPLATE_ID
          ? 'everything'
          : 'standard'
        : null),
    ...(verification.sendersApart !== undefined ? { sendersApart: verification.sendersApart } : {}),
    ...(verification.peopleNotRead
      ? { peopleNotRead: verification.peopleNotRead.map((p) => ({ ...p, from: [...p.from] })) }
      : {}),
    ...(verification.ownersKept ? { ownersKept: true as const } : {}),
    rules: verification.rules.map((rule) => ({ ...rule })),
    run: verification.runId !== undefined ? { id: verification.runId } : {},
    ...(verification.leftUnsaid ? { leftUnsaid: true as const } : {}),
    ...recognizedSinceKept(verification),
    backup: {
      id: verification.backupId,
      from: verification.from,
      ...(verification.keptAt !== undefined ? { keptAt: verification.keptAt } : {}),
    },
    totals: { ...verification.totals },
    objects: verification.objects.map((o) => ({
      objectApiName: o.objectApiName,
      kept: o.kept,
      verified: o.verified,
      gone: o.gone,
      notRead: o.notRead,
      ...(o.notReadCode !== undefined ? { notReadCode: o.notReadCode } : {}),
      ...(o.notKept !== undefined ? { notKept: o.notKept } : {}),
      ...(o.fieldsUnseen !== undefined ? { fieldsUnseen: [...o.fieldsUnseen] } : {}),
      ...(o.textsNotRead !== undefined ? { textsNotRead: [...o.textsNotRead] } : {}),
      ...(o.fieldsNotWritten !== undefined ? { fieldsNotWritten: [...o.fieldsNotWritten] } : {}),
      ...(o.fieldsNotAnonymized !== undefined
        ? { fieldsNotAnonymized: [...o.fieldsNotAnonymized] }
        : {}),
      textFields: o.textFields,
      fields: o.fields.map((f) => ({
        fieldApiName: f.fieldApiName,
        ...(f.method !== undefined ? { method: f.method } : {}),
        compared: f.compared,
        left: f.left,
        asItsRuleWrites: f.asItsRuleWrites,
        ...(f.alreadyFictional !== undefined ? { alreadyFictional: f.alreadyFictional } : {}),
      })),
      elsewhere: o.elsewhere.map((e) => ({
        fieldApiName: e.fieldApiName,
        as: e.as,
        records: e.records,
      })),
      ...(o.changedInSource !== undefined ? { changedInSource: o.changedInSource } : {}),
      ...(o.sourceGone !== undefined ? { sourceGone: o.sourceGone } : {}),
      // The fields and the counts: the Ids of the copies are the page's.
      ...(o.reachable
        ? {
            reachable: o.reachable.map((r) => ({
              fieldApiName: r.fieldApiName,
              as: r.as,
              records: r.records,
            })),
          }
        : {}),
      ...(o.toReadAgain
        ? {
            toReadAgain: o.toReadAgain.map((a) => ({
              fieldApiName: a.fieldApiName,
              as: a.as,
              records: a.records,
            })),
          }
        : {}),
    })),
    ...(verification.slices ? { slices: { ...verification.slices } } : {}),
    reads: { ...verification.reads },
    history: verification.history ? verification.history.map((h) => ({ ...h })) : null,
    ...(verification.tied ? { tied: tiedWithoutIds(verification.tied) } : {}),
    ...(verification.feedsNotFollowed
      ? { feedsNotFollowed: [...verification.feedsNotFollowed] }
      : {}),
  };
}

/** An attestation's JSON, as it is written to its file, and the SHA-256 of that text. */
export function attestationJson(verification: MaskingVerification): {
  text: string;
  sha256: string;
} {
  const text = `${JSON.stringify(attestationOf(verification), null, 2)}\n`;
  return { text, sha256: createHash('sha256').update(text, 'utf8').digest('hex') };
}

/**
 * What a verdict says of a masking: in its attestation, on the command line,
 * and in the note of an org put back into service ({@link verdictWordsOf}).
 */
const MASKING_VERDICT_WORDS: Readonly<Record<MaskingVerdict, string>> = {
  clean: 'No value left: every record kept was read, and no value looked for was found in one.',
  left:
    'Values left: records still hold a value they held before the masking, in a field, in ' +
    'their field history or in their feed.',
  incomplete:
    'Incomplete: no value was found left, but records or fields were not read, no copy of them ' +
    'was kept, the name of someone they point at could not be read, or the run did not say all ' +
    'it left.',
};

/**
 * What a verdict says of a clone, its copies set against the source they were
 * made from: in its attestation, and on the command line.
 */
const CLONE_VERDICT_WORDS: Readonly<Record<MaskingVerdict, string>> = {
  clean:
    'No value left: every copy was read and set against its source record, and no value looked ' +
    'for was found in one, nor an address or a number that reaches someone.',
  left:
    'Values left: copies still hold a value of their source record, in an anonymized field or ' +
    'in another text field, or an address or a number that reaches someone.',
  incomplete:
    'Incomplete: no value was found left, but copies were not read, their source record is ' +
    'gone or changed since the run, an anonymized field was not compared, or the name of someone ' +
    'or of a company they point at could not be read.',
};

/** The clean verdict of a clone that kept the owners by name: a user named in a text was looked for nowhere. */
const CLEAN_BUT_FOR_USERS =
  'No value left but the names of users: every copy was read and set against its source record, ' +
  'and none holds another personal value of it, nor an address or a number that reaches someone. ' +
  'The run kept the same owners: the texts keep the names of the users their records point at, ' +
  'and none was looked for.';

/**
 * What the verdict of a verification says, of a clone or of a masking. A
 * masking its resume left fields of is clean in those it masked alone: "none
 * holds a value it held before" was said with such a field in clear. The
 * records tied to those it masked are said after: "No value left" was said
 * alone while the emails and the tasks of the people masked held them all.
 */
export function verdictWordsOf(
  found: Pick<
    MaskingVerification,
    'from' | 'verdict' | 'ownersKept' | 'recognizedSince' | 'recognizedSinceUnread' | 'tied'
  >,
): string {
  if (found.from === 'clone') {
    return found.verdict === 'clean' && found.ownersKept
      ? CLEAN_BUT_FOR_USERS
      : CLONE_VERDICT_WORDS[found.verdict];
  }
  const beside = tiedVerdictWords(found.tied);
  if (found.verdict !== 'clean') return MASKING_VERDICT_WORDS[found.verdict] + beside;
  if (recognizedSinceWords(found).length > 0) {
    return (
      'No value left in the fields the run masked: every record kept was read, and none holds in ' +
      `them a value it held before. Those it did not mask are named apart.${beside}`
    );
  }
  return beside === ''
    ? MASKING_VERDICT_WORDS.clean
    : 'No value left in the records masked: every one kept was read, and no value looked for was ' +
        `found in one.${beside}`;
}

/**
 * What a verification cannot see, in one sentence, whatever its verdict: "no
 * copy keeps a personal value" was attested of copies whose texts named
 * someone the run did not copy, or called someone else's contact by their last
 * name alone, which is looked for after a title and in the texts about them;
 * in the mode `standard`, anyone so. Of a run in the mode `everything` and of
 * a masking by the automatic template, the people the records point at are
 * looked for too, copied or masked or not. So is the company a copy's record is
 * tied to, by a clone in that mode; the mode `standard` replaces none.
 */
export function cannotSeeWords({
  from,
  anonymizationMode,
  template,
}: Pick<MaskingVerification, 'from' | 'anonymizationMode'> &
  Partial<Pick<MaskingVerification, 'template'>>): string {
  const clone = from === 'clone';
  const [who, itsRecords] = clone
    ? ['the run did not copy', 'copied']
    : ['this masking did not mask', 'masked'];
  const readsWhomTheyPointAt = clone
    ? anonymizationMode === 'everything'
    : template?.id === AUTO_PERSONAL_TEMPLATE_ID;
  const whose =
    clone && anonymizationMode !== 'everything'
      ? ''
      : ' of someone the record is not about (but for a last name after a title)';
  const company = !clone
    ? ''
    : anonymizationMode === 'everything'
      ? ', nor that of a company the record is not tied to'
      : ', nor that of a company, which this mode copies as it is';
  return (
    `This verification cannot see, in a text, a first or a last name alone${whose}, nor the name ` +
    `of someone ${who}${readsWhomTheyPointAt ? ` and no record it ${itsRecords} points at` : ''}` +
    `${company}.`
  );
}

/** What a value found elsewhere was found as. */
const FOUND_AS_WORDS: Readonly<Record<MaskingFoundAs, string>> = {
  email: 'email address',
  phone: 'phone number (last 8 digits)',
  name: "person's name",
  company: 'company name',
};

/** What a contact point that still reaches someone was found as. */
const REACHABLE_AS_WORDS: Readonly<Record<MaskingReachableAs, string>> = {
  email: 'email address',
  phone: 'phone number',
};

/** What the texts to read again hold, before their table. */
const TO_READ_AS_WORDS: Readonly<Record<MaskingToReadAs, string>> = {
  sender:
    "To read again, not counted in the verdict: a name given on a web form or by an email's " +
    'sender, in a text about another message. It may be a person or a tool.',
  words:
    'To read again, not counted in the verdict: words that may be the name of someone ' +
    'anonymized, or say something else, "please mark stone as delivered", or that name in a ' +
    'link, which is left as it was.',
  number:
    "To read again, not counted in the verdict: a number that may be someone's, a phone, an " +
    'identity or an account number, that no other field of the record holds. It was typed since ' +
    'the run, or left by a version that did not read it, or is a code.',
};

/**
 * A cell of a Markdown table: its backslashes, then its pipes escaped, on one
 * line. A backslash left as it is would escape the pipe escaped after it, and
 * a text ending in one would close the cell it sits in.
 */
export function markdownCell(text: string | number): string {
  return String(text).replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\s+/g, ' ');
}

/** A Markdown table. */
function table(
  head: readonly string[],
  rows: ReadonlyArray<ReadonlyArray<string | number>>,
): string[] {
  return [
    `| ${head.map(markdownCell).join(' | ')} |`,
    `| ${head.map(() => '---').join(' | ')} |`,
    ...rows.map((row) => `| ${row.map(markdownCell).join(' | ')} |`),
  ];
}

/**
 * An attestation in Markdown, for a person to read: what the JSON holds, and
 * the SHA-256 of that JSON, which `sha256sum` of the JSON file gives back.
 */
export function attestationMarkdown(verification: MaskingVerification): string {
  const attested = attestationOf(verification);
  const { sha256 } = attestationJson(verification);
  const { totals, reads } = attested;
  const clone = attested.backup.from === 'clone';
  const named = (org: { name: string; type?: string }): string =>
    `${org.name}${org.type ? ` (${org.type})` : ''}`;
  const began = attested.backup.keptAt !== undefined ? `, on ${attested.backup.keptAt}` : '';
  const lines: string[] = [
    '# Masking attestation',
    '',
    `- Org: ${named(attested.org)}`,
    // A clone's copies are set against the org they were made from, which no
    // template masked: the run and the records it read again stand there.
    ...(clone
      ? [
          `- Copied from: ${attested.source ? named(attested.source) : 'not recorded'}`,
          `- Clone run: ${attested.run.id ?? attested.backup.id}` +
            `${attested.backup.keptAt ? `, begun ${attested.backup.keptAt}` : ''}`,
        ]
      : [`- Template: ${attested.template?.name ?? 'not recorded'}`]),
    `- Anonymization: ${
      attested.anonymizationMode === 'everything'
        ? 'everything: the fields named under Rules, those SandForge ' +
          // The rules of a masking are those of the org as it began, resumed or not.
          `${clone ? 'recognizes as personal' : `recognized as personal when the run began${began}`}. ` +
          'A field it does not recognize is not among them, and keeps its value'
        : attested.anonymizationMode === 'standard'
          ? clone
            ? 'standard, the personal fields its selection named'
            : "standard, the template's rules"
          : 'not recorded'
    }`,
    ...recognizedSinceWords(attested).map((words) => `- Not masked: ${words}`),
    ...(clone
      ? [
          '- Values compared with: the source record of each copy, read again by Id in the org ' +
            'copied from',
        ]
      : [
          `- Masking run: ${attested.run.id ?? 'not recorded'}`,
          `- Values kept in: ${attested.backup.from === 'slices' ? 'set of slices' : 'snapshot'} ` +
            `${attested.backup.id}${attested.backup.keptAt ? `, taken ${attested.backup.keptAt}` : ''}`,
        ]),
    `- Verified: ${attested.verifiedAt}, ${reads.requests} request(s) of at most ` +
      `${reads.maxRequests}, in ${Math.round(reads.durationMs / 1000)} s` +
      (reads.stoppedAtBound ? ', stopped at that bound' : ''),
    `- Verdict: ${verdictWordsOf(verification)}`,
    `- ${attested.cannotSee}`,
    '',
    '## Counts',
    '',
    ...(clone
      ? table(
          [
            'Records copied',
            'Verified',
            'Values left',
            'Found elsewhere',
            'Gone from the copy',
            'Not read',
            'Gone from the source',
            'Changed in the source',
            'Reaching someone',
          ],
          [
            [
              totals.kept,
              totals.verified,
              totals.valuesLeft,
              totals.foundElsewhere,
              totals.gone,
              totals.notRead,
              totals.sourceGone ?? 0,
              totals.changedInSource ?? 0,
              totals.reachable ?? 0,
            ],
          ],
        )
      : table(
          [
            'Records kept',
            'Verified',
            'Values left',
            'Found elsewhere',
            'Gone since',
            'Not read',
            'Not kept',
            'History lines left',
            ...(totals.feedLeft !== undefined ? ['Feed posts left'] : []),
          ],
          [
            [
              totals.kept,
              totals.verified,
              totals.valuesLeft,
              totals.foundElsewhere,
              totals.gone,
              totals.notRead,
              totals.notKept,
              attested.history ? totals.historyLeft : 'not read',
              ...(totals.feedLeft !== undefined ? [totals.feedLeft] : []),
            ],
          ],
        )),
    '',
  ];
  if (attested.sendersApart) {
    const said = sendersApartWords(attested.sendersApart);
    lines.push(`Looked for less widely: ${said}.`, '');
  }
  for (const words of peopleNotLookedForWords(attested)) {
    lines.push(`Not looked for: ${words}.`, '');
  }
  if (attested.leftUnsaid) {
    lines.push(
      'The masking run did not say, with its snapshot, every record it left as it was: it was ' +
        'stopped before its end, could not look for the records created while it went, or could ' +
        'not update the snapshot. Records may hold their values and not be counted here.',
      '',
    );
  }
  if (attested.slices) {
    lines.push(
      `Slices read: ${attested.slices.read}; restored since, not read: ` +
        `${attested.slices.restored}; never backed up: ${attested.slices.notTaken}.`,
      '',
    );
    const notReached = notReachedWords(attested.slices);
    if (notReached.length > 0) {
      lines.push(
        `The run stopped before the end of its set: ${notReached.join(', ')}. They were not ` +
          'masked, and are counted nowhere above.',
        '',
      );
    }
    if (attested.slices.lateNotCounted) {
      lines.push(
        `Not counted: the ${attested.slices.lateNotCounted.join(', ')} records created during ` +
          'the run in a range its slices had masked, or past the last. Any such record was not ' +
          'masked.',
        '',
      );
    }
  }
  lines.push(
    '## Rules',
    '',
    ...table(
      ['Object', 'Field', 'Method'],
      attested.rules.map((r) => [r.objectApiName, r.fieldApiName, r.method ?? 'not recorded']),
    ),
    '',
  );
  for (const object of attested.objects) {
    const notRead = `${object.notRead}${object.notReadCode ? ` (${object.notReadCode})` : ''}`;
    lines.push(
      `## ${object.objectApiName}`,
      '',
      clone
        ? `Copied ${object.kept}, verified ${object.verified}, gone from the copy ${object.gone}, ` +
            `not read ${notRead}, gone from the source ${object.sourceGone ?? 0}, changed in ` +
            `the source since the run ${object.changedInSource ?? 0}; ${object.textFields} text ` +
            'field(s) read for values found elsewhere.'
        : `Kept ${object.kept}, verified ${object.verified}, gone since ${object.gone}, not read ` +
            `${notRead}; ${object.textFields} text field(s) read for values found elsewhere.`,
      '',
    );
    if (object.notKept !== undefined && object.notKept > 0) {
      lines.push(
        `${object.notKept} record(s) of ${object.objectApiName} are not in the snapshot: the ` +
          'run left them as they were, not masked. Another run masks them, and the verification ' +
          'of its own snapshot says so: this one stays incomplete.',
        '',
      );
    }
    if (object.fieldsUnseen && object.fieldsUnseen.length > 0) {
      lines.push(
        'Masked fields the org no longer shows, or shows masked without View Encrypted Data, not ' +
          `compared: ${object.fieldsUnseen.join(', ')}.`,
        '',
      );
    }
    if (object.textsNotRead && object.textsNotRead.length > 0) {
      lines.push(
        'Other text fields the org shows masked without View Encrypted Data, where no value was ' +
          `looked for: ${object.textsNotRead.join(', ')}.`,
        '',
      );
    }
    if (object.fieldsNotWritten && object.fieldsNotWritten.length > 0) {
      lines.push(
        'Fields to anonymize that the target does not show, so the run wrote none of them: ' +
          `${object.fieldsNotWritten.join(', ')}.`,
        '',
      );
    }
    if (object.fieldsNotAnonymized && object.fieldsNotAnonymized.length > 0) {
      lines.push(
        'Fields the run did not anonymize, though its mode covers them, copied as the source ' +
          `holds them: ${object.fieldsNotAnonymized.join(', ')}.`,
        '',
      );
    }
    lines.push(
      ...table(
        ['Field', 'Method', 'Compared', 'Left', 'As its rule writes'],
        object.fields.map((f) => [
          f.fieldApiName,
          f.method ?? 'not recorded',
          f.compared,
          f.left,
          f.asItsRuleWrites,
        ]),
      ),
      '',
    );
    const fictional = object.fields.filter((f) => (f.alreadyFictional ?? 0) > 0);
    if (fictional.length > 0) {
      lines.push(
        'Already fictional: numbers the source held in the range kept for fiction, copied as ' +
          'they are, counted under "As its rule writes" above.',
        '',
        ...table(
          ['Field', 'Records'],
          fictional.map((f) => [f.fieldApiName, f.alreadyFictional ?? 0]),
        ),
        '',
      );
    }
    if (object.elsewhere.length > 0) {
      lines.push(
        'Found elsewhere:',
        '',
        ...table(
          ['Field', 'Found as', 'Records'],
          object.elsewhere.map((e) => [e.fieldApiName, FOUND_AS_WORDS[e.as], e.records]),
        ),
        '',
      );
    }
    if (object.reachable && object.reachable.length > 0) {
      lines.push(
        'Reaching someone:',
        '',
        ...table(
          ['Field', 'Found as', 'Records'],
          object.reachable.map((r) => [r.fieldApiName, REACHABLE_AS_WORDS[r.as], r.records]),
        ),
        '',
      );
    }
    for (const as of ['sender', 'words', 'number'] as const) {
      const again = (object.toReadAgain ?? []).filter((text) => text.as === as);
      if (again.length === 0) continue;
      lines.push(
        TO_READ_AS_WORDS[as],
        '',
        ...table(
          ['Field', 'Records'],
          again.map((a) => [a.fieldApiName, a.records]),
        ),
        '',
      );
    }
  }
  lines.push('## Field history', '');
  if (clone) {
    lines.push(
      'Not read: the copies were created by the run, and their field history holds only what ' +
        'was written in this org.',
      '',
    );
  } else if (attested.history) {
    const feeds = attested.history.filter((h) => h.feed === true);
    lines.push(
      'Lines of field history still holding a value of a masked field, for the records verified:',
      '',
      ...table(
        ['Object', 'History', 'Lines left'],
        attested.history
          .filter((h) => !h.feed)
          .map((h) => [
            h.objectApiName,
            h.notTracked ? 'not tracked' : (h.historyObject ?? ''),
            h.notTracked ? 0 : h.unread !== undefined ? `not read (${h.unread})` : (h.left ?? 0),
          ]),
      ),
      '',
    );
    if (feeds.length > 0) {
      lines.push(
        '## Feed',
        '',
        'Posts Salesforce made for a change of a masked field, still holding a value of it, for ' +
          'the records verified:',
        '',
        ...table(
          ['Object', 'Feed', 'Posts left', 'Commented on by people'],
          feeds.map((h) => [
            h.objectApiName,
            h.historyObject ?? '',
            h.unread !== undefined ? `not read (${h.unread})` : (h.left ?? 0),
            h.commented ?? 0,
          ]),
        ),
        '',
      );
    }
    const notFollowed = feedsNotFollowedSaid(attested.feedsNotFollowed);
    if (notFollowed) lines.push(notFollowed, '');
  } else {
    lines.push(
      'Not read: this attestation says nothing of what the field history and the feed keep.',
      '',
    );
  }
  if (attested.tied) {
    lines.push(
      '## Records tied to them',
      '',
      attested.tied.length === 0
        ? 'No record of another object is tied to those masked.'
        : 'Records of other objects tied to those masked: no rule of the masking named them, and ' +
            'the verdict does not count them. Those that still hold a name, an address or a ' +
            'number the masking took away:',
      '',
    );
    if (attested.tied.length > 0) {
      lines.push(
        ...table(
          ['Object', 'Records read', 'Still hold one', 'In', 'Not read to the end'],
          attested.tied.map((one) => [
            one.objectApiName,
            one.read,
            one.holding,
            one.fields.map(tiedFieldWords).join(', '),
            one.unread ?? '',
          ]),
        ),
        '',
      );
    }
  }
  lines.push(`SHA-256 of the JSON attestation: \`${sha256}\``, '');
  return lines.join('\n');
}
