/**
 * A masking's verification in words a person reads on a terminal, and read
 * back from what a command answered: the lines `sandforge dataops verify`
 * says, and those `--verify` says once a run ended; the verification an
 * answer carries, held to its shape; and the same verification with the Ids
 * of its records left out, for whatever is read beyond this machine — an
 * apply's answer, an agent's tool.
 *
 * Its imports are light: the MCP server reads it, and loads no connection.
 */

import { z } from 'zod';
import {
  FIELDS_NOT_RECORDED,
  NOT_ON_THIS_MACHINE,
  type MaskingToReadAs,
  peopleNotLookedForWords,
  type MaskingVerification,
} from '@sandforge/shared';

import {
  cannotSeeWords,
  verdictWordsOf,
  tiedWithoutIds,
} from '../src/modules/dataops/maskingAttestation.js';
import { feedsNotFollowedSaid } from '../src/modules/dataops/namesElsewhere.js';
import { sendersApartWords } from '../src/modules/dataops/namesInTexts.js';
import { recognizedSinceWords } from '../src/modules/dataops/recognizedSince.js';
import { notReachedWords } from '../src/modules/dataops/slices/setReach.js';
import { tiedVerifiedLines } from '../src/modules/dataops/tiedWords.js';

/** What a value found elsewhere was found as, in a line. */
const FOUND_AS: Readonly<Record<string, string>> = {
  email: 'email address',
  phone: 'phone number',
  name: "person's name",
  company: 'company name',
};

/** What a text to read again holds, in a line. */
const TO_READ_AS: Readonly<Record<MaskingToReadAs, string>> = {
  sender: "holds a name given on a web form or by an email's sender",
  words: 'holds words that may be the name of someone anonymized',
  number: "holds a number that may be someone's, a phone, an identity or an account number",
};

/** The Ids a line shows, the first ones: the page shows them to open, the line to find. */
function idsWords(ids: readonly string[] | undefined, count: number): string {
  if (!ids || ids.length === 0) return '';
  const shown = ids.slice(0, 10);
  return ` — ${shown.join(', ')}${count > shown.length ? ', …' : ''}`;
}

/**
 * What a verification found, line by line: per object its counts, each
 * value left by field and each value found elsewhere with the Ids of their
 * first records, what was read, what it cannot see, and the verdict last. Exported so it can be
 * tested.
 */
export function verificationLines(verification: MaskingVerification): string[] {
  const kept = verification.from === 'slices' ? 'set of slices' : 'snapshot';
  // A clone's copies are set against the org they were made from: its lines
  // say so, and count what a clone counts besides.
  const clone = verification.from === 'clone';
  const lines = [
    clone
      ? `verify the values of ${verification.backupId} (a clone of ` +
        `${verification.source?.name ?? 'an org not recorded'}` +
        `${verification.anonymizationMode ? `, mode ${verification.anonymizationMode}` : ''}) ` +
        `in ${verification.org.name}`
      : `verify ${verification.backupId} (${kept}` +
        `${verification.template ? ` of ${verification.template.name}` : ''}` +
        `${verification.keptAt ? `, kept ${verification.keptAt}` : ''}) in ${verification.org.name}`,
  ];
  for (const object of verification.objects) {
    const notRead = `${object.notRead} not read${object.notReadCode ? ` (${object.notReadCode})` : ''}`;
    lines.push(
      clone
        ? `  ${object.objectApiName}: ${object.kept} copied, ${object.verified} verified, ` +
            `${object.gone} gone from the copy, ${notRead}, ${object.sourceGone ?? 0} gone from ` +
            `the source, ${object.changedInSource ?? 0} changed in the source since the run`
        : `  ${object.objectApiName}: ${object.kept} kept, ${object.verified} verified, ` +
            `${object.gone} gone since, ${notRead}`,
    );
    if (object.notReadCode === NOT_ON_THIS_MACHINE) {
      lines.push(
        `    the values the ${kept} kept of these records are no longer on this machine: there is ` +
          'nothing to compare them with',
      );
    }
    if (object.notKept !== undefined && object.notKept > 0) {
      lines.push(
        `    not masked by this run: ${object.notKept} record(s) the snapshot holds no copy of, ` +
          'left as they were; another run of it masks them: verify the snapshot of that run, ' +
          'as this one stays incomplete',
      );
    }
    for (const field of object.fields.filter((f) => f.left > 0)) {
      lines.push(
        `    ${field.fieldApiName}: ${field.left} value(s) left of ${field.compared} compared` +
          idsWords(field.leftIds, field.left),
      );
    }
    if (object.fieldsNotAnonymized && object.fieldsNotAnonymized.length > 0) {
      lines.push(
        '    not anonymized: this run was to anonymize these fields and copied them as the source ' +
          `holds them: ${object.fieldsNotAnonymized.join(', ')}. Unless you had left them ` +
          'yourself, delete what it created with --remove and clone again: a new clone ' +
          'anonymizes them',
      );
    }
    for (const field of object.fields.filter((f) => (f.alreadyFictional ?? 0) > 0)) {
      lines.push(
        `    already fictional: ${field.fieldApiName} held a number of the range kept for ` +
          `fiction (+33 6 39 98 …) in the source on ${field.alreadyFictional ?? 0} record(s), ` +
          'copied as it is',
      );
    }
    for (const found of object.elsewhere) {
      lines.push(
        `    found elsewhere: ${found.fieldApiName} (${FOUND_AS[found.as] ?? found.as}) on ` +
          `${found.records} record(s)${idsWords(found.ids, found.records)}`,
      );
    }
    for (const reaches of object.reachable ?? []) {
      lines.push(
        `    reaches someone: ${reaches.fieldApiName} (${FOUND_AS[reaches.as] ?? reaches.as}) on ` +
          `${reaches.records} record(s)${idsWords(reaches.ids, reaches.records)}`,
      );
    }
    for (const again of object.toReadAgain ?? []) {
      lines.push(
        `    to read again: ${again.fieldApiName} ${TO_READ_AS[again.as]}, on ` +
          `${again.records} record(s)${idsWords(again.ids, again.records)}`,
      );
    }
    if (object.fieldsUnseen && object.fieldsUnseen.length > 0) {
      lines.push(
        '    not compared, the org no longer shows them, or shows them masked without View ' +
          `Encrypted Data: ${object.fieldsUnseen.join(', ')}`,
      );
    }
    if (object.textsNotRead && object.textsNotRead.length > 0) {
      lines.push(
        '    not read, shown masked without View Encrypted Data: ' +
          `${object.textsNotRead.join(', ')}. No value was looked for there`,
      );
    }
    if (object.fieldsNotWritten && object.fieldsNotWritten.length > 0) {
      lines.push(
        '    not shown by the target, so the run wrote none of them: ' +
          object.fieldsNotWritten.join(', '),
      );
    }
    if (clone && object.notReadCode === FIELDS_NOT_RECORDED) {
      lines.push(
        '    not compared: the summary does not name the fields the run anonymized of it as it ' +
          'wrote it, which a summary names from SandForge 1.88.0 on',
      );
    }
  }
  if (verification.sendersApart) {
    lines.push(`  ${sendersApartWords(verification.sendersApart)}`);
  }
  for (const words of peopleNotLookedForWords(verification)) {
    lines.push(`  not looked for: ${words}`);
  }
  const toRead = new Set(
    verification.objects.flatMap((object) => (object.toReadAgain ?? []).map(({ as }) => as)),
  );
  if (toRead.has('words')) {
    lines.push(
      '  to read again: these words may be the name of someone anonymized, or say something ' +
        'else, "please mark stone as delivered" where a contact is named Mark Stone; or the name ' +
        'is in a link, which is left as it was. The verdict does not count them. Open these ' +
        'records, and change by hand what is a name',
    );
  }
  if (toRead.has('sender')) {
    lines.push(
      '  to read again: no address given with such a name says it is theirs, so the run looks for ' +
        'it in the texts about its own message alone; ' +
        'elsewhere it may be a tool\'s, "Install Microsoft Teams". The verdict does not count it. ' +
        "Open these records, and change by hand a name that is a person's",
    );
  }
  if (toRead.has('number')) {
    lines.push(
      '  to read again: no other field of these records holds these numbers: they were typed since ' +
        'the run, or left by a version of SandForge that did not read them, and one may be a ' +
        'code. The verdict does not count them. Open these records, and change by hand a number ' +
        "that is someone's",
    );
  }
  for (const history of verification.history ?? []) {
    lines.push(
      `  ${history.feed ? 'feed' : 'field history'} of ${history.objectApiName}: ` +
        (history.notTracked
          ? 'none kept'
          : history.unread !== undefined
            ? `not read (${history.unread})`
            : `${history.left ?? 0} ${history.feed ? 'post(s)' : 'line(s)'} of ` +
              `${history.historyObject ?? 'its history'} still hold a value of a masked field` +
              (history.commented ? `, ${history.commented} of them commented on by people` : '')),
    );
    if (history.feed && (history.left ?? 0) > 0) {
      lines.push(
        '    another run asked with --purge-history deletes those posts' +
          (history.commented
            ? ', and with --purge-commented-posts beside it those people commented on, their ' +
              'comments with them'
            : ''),
      );
    }
  }
  const notFollowed = feedsNotFollowedSaid(verification.feedsNotFollowed);
  if (notFollowed) lines.push(`  ${notFollowed}`);
  if (verification.leftUnsaid) {
    lines.push(
      '  the run did not say, with this snapshot, every record it left as it was: it was stopped ' +
        'before its end, could not look for the records created while it went, or could not ' +
        'update the snapshot. A --resume that goes to the end says it, or a new run, verified ' +
        'with a snapshot of its own',
    );
  }
  if (verification.slices) {
    lines.push(
      `  slices: ${verification.slices.read} read, ${verification.slices.restored} restored ` +
        `since, ${verification.slices.notTaken} never backed up; ` +
        `${verification.totals.notKept} record(s) no slice kept`,
    );
    const notReached = notReachedWords(verification.slices);
    if (notReached.length > 0) {
      lines.push(
        `  not masked: ${notReached.join(', ')}. A --resume of the set to its end masks them; ` +
          'given up, a new run does',
      );
    }
    if (verification.slices.lateNotCounted) {
      lines.push(
        `  not counted: the ${verification.slices.lateNotCounted.join(', ')} records created ` +
          'during the run in a range its slices had masked, or past the last; any such record ' +
          'was not masked. A --resume of the set counts them and masks them; given up, a new ' +
          'run does',
      );
    }
  }
  const { reads } = verification;
  lines.push(
    `  read: ${reads.requests} request(s) of at most ${reads.maxRequests}, ` +
      `${(reads.durationMs / 1000).toFixed(1)} s` +
      (reads.stoppedAtBound ? ' — stopped at that bound: --max-requests reads further' : ''),
  );
  const compared = verification.objects.reduce(
    (sum, o) => sum + o.fields.reduce((n, f) => n + f.compared, 0),
    0,
  );
  if (compared > 0 && verification.totals.valuesLeft === compared) {
    lines.push(
      clone
        ? '  Every value compared is still there: the run anonymized none of these fields.'
        : '  Every value compared is still there: the run wrote nothing, or the backup was ' +
            'restored since.',
    );
  }
  for (const words of recognizedSinceWords(verification)) lines.push(`  not masked: ${words}`);
  lines.push(...tiedVerifiedLines(verification.tied, idsWords));
  lines.push(`  ${cannotSeeWords(verification)}`);
  lines.push(verdictWordsOf(verification));
  return lines;
}

/** A count, as a verification gives one. */
const countSchema = z.number().int().nonnegative();

/**
 * A verification as a command answers it: what its lines and its attestation
 * are made of is held to its shape, the rest kept as it came.
 */
const verificationSchema = z
  .object({
    verificationId: z.string().min(1),
    backupId: z.string().min(1),
    from: z.enum(['snapshot', 'slices', 'clone']),
    org: z.object({ name: z.string() }).loose(),
    rules: z.array(z.object({}).loose()),
    objects: z.array(
      z
        .object({
          objectApiName: z.string().min(1),
          fields: z.array(z.object({}).loose()),
          elsewhere: z.array(z.object({}).loose()),
        })
        .loose(),
    ),
    totals: z.object({ verified: countSchema, valuesLeft: countSchema }).loose(),
    reads: z.object({}).loose(),
    verdict: z.enum(['clean', 'left', 'incomplete']),
    verifiedAt: z.string().min(1),
    history: z.array(z.object({}).loose()).nullable(),
    tied: z
      .array(
        z
          .object({
            objectApiName: z.string().min(1),
            read: countSchema,
            holding: countSchema,
            fields: z.array(z.object({}).loose()),
          })
          .loose(),
      )
      .optional(),
    feedsNotFollowed: z.array(z.string()).optional(),
  })
  .loose();

/** Whether a value a command answered is a verification of a masking. */
export function isMaskingVerification(value: unknown): value is MaskingVerification {
  return verificationSchema.safeParse(value).success;
}

/**
 * A verification with the Ids of its records left out: those a value is left
 * on, those a value was found elsewhere on, and, of a clone, those a contact
 * point still reaches someone on and those to read again. The page and the
 * terminal list them, to open or mask them again; nothing read beyond this
 * machine names a record.
 */
export function withoutRecordIds(verification: MaskingVerification): MaskingVerification {
  return {
    ...verification,
    objects: verification.objects.map((object) => ({
      ...object,
      fields: object.fields.map(({ leftIds: _leftIds, ...field }) => field),
      elsewhere: object.elsewhere.map(({ ids: _ids, ...found }) => found),
      ...(object.reachable
        ? { reachable: object.reachable.map(({ ids: _ids, ...reaches }) => reaches) }
        : {}),
      ...(object.toReadAgain
        ? { toReadAgain: object.toReadAgain.map(({ ids: _ids, ...again }) => again) }
        : {}),
    })),
    ...(verification.tied ? { tied: tiedWithoutIds(verification.tied) } : {}),
  };
}
