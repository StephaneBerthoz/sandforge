import type { z } from 'zod';

import type {
  DataOpsAnonymizeResponse,
  DataOpsWriteAccord,
  GuardTier,
  MaskingHistoryObject,
  MaskingTiedObject,
  MaskingHistoryRun,
  MaskingHistoryRunObject,
  MaskingVerification,
} from '@sandforge/shared';
import { historyHoldsValues, pipelineWriteVerdict } from '@sandforge/shared';

import type { GivenAnswer } from '../../core/precheck/ProductionGuard.js';
import { FEED_SETUP_WAY, POSTS_MADE_ALL_THE_SAME } from '../../modules/dataops/maskingHistory.js';
import { lateNotCountedWords, notReachedWords } from '../../modules/dataops/slices/setReach.js';
import { tiedVerdictWords } from '../../modules/dataops/tiedWords.js';
import { dataOpsAnonymizePayloadSchema } from '../validatePayload.js';

/**
 * What a pipeline's Anonymize step is held to before it masks, beside what a
 * masking run of the DataOps page is held to (`DataOpsHandler.anonymizeForPipeline`).
 * A pipeline runs where nobody watches, on a trigger as often as from its
 * page, and a masked value is not given back:
 * - the org is one SandForge knows, and never a production org, whatever an
 *   Approval step before the step answered; a sandbox marked Staging needs
 *   that Approval (`pipelineWriteVerdict`);
 * - the step is never tried again: a second try masks again what the first
 *   one masked, another way;
 * - a condition comes with the one object whose rows it filters, as on the
 *   page;
 * - the template is one DataOps ships or the page saved;
 * - every field the template names on the objects it masks is one the org
 *   shows the user SandForge connects as, and the run masks something: the
 *   page's run ends partial on such a field after it wrote the others, a
 *   pipeline's is refused before it writes;
 * - a snapshot of what the run writes over is always taken, whole, before the
 *   first value is masked;
 * - what the org runs as the run writes over the records is read, as for the
 *   page's run, and the run is refused for what fires, the emails the org
 *   delivers or a mute that cannot be, unless the step's own settings accept
 *   it (`acceptAutomation`, `acceptEmails`, `muteAutomation`);
 * - asked to delete the field history of what it masks (`purgeHistory`), and
 *   the posts of its feed with it, the run is refused before it writes where
 *   the org or the user does not allow it, as the page's run is, and a line or
 *   a post it leaves holding a value fails the step;
 * - asked to verify the masking (`verify`), the step reads the masked records
 *   again against its snapshot once the run ended, as Verify the masking
 *   does, and fails on a value left or a record not read: a masking after a
 *   refresh that left a value in a field, in a Description, in the field
 *   history or in the feed went on as done.
 */

/** A masking run as it is asked for, before anything is read of its org: what a run of the page is read as. */
export type MaskingAsked = z.output<typeof dataOpsAnonymizePayloadSchema>;

/** What a pipeline's Anonymize step asks for. */
export interface PipelineMaskingRequest {
  /** The org it masks, by its id in SandForge. */
  orgId: string;
  /** The template: one DataOps ships (`tpl-*`), or one the DataOps page saved. */
  templateId: string;
  /** The one object it masks; absent, every object the template's rules name. */
  object?: string;
  /** A SOQL condition, without its `WHERE`, the rows of `object` are held to. */
  where?: string;
  /** The retries the step is given: none, or the step is refused. */
  retries?: number;
  /**
   * Delete, for good, the lines of field history of the fields it masks, for
   * the records it masks, and the posts of their feed that hold a value of
   * them, as the page's box does: refused before it writes where the user may
   * not (`HISTORY_NOT_DELETABLE`).
   */
  purgeHistory?: boolean;
  /**
   * With `purgeHistory`, delete the feed posts people commented on too, their
   * comments with them.
   */
  purgeCommentedPosts?: boolean;
  /**
   * What the step's settings accept of what the org runs as it masks, as a
   * Rewind step's do: each absent is no. An Approval stands for none of it.
   */
  accord?: DataOpsWriteAccord;
  /** The pipeline the step is a step of, which Live Operations names. */
  pipeline: { name: string };
  /**
   * The answer of the Approval step before this one, or that nobody approved:
   * what Production Guard's question is answered with.
   */
  answer: GivenAnswer;
}

/** The result of a masking run, as the DataOps page is answered it. */
export type MaskingResult = DataOpsAnonymizeResponse['payload'];

/**
 * What a pipeline's masking would do, read from its org as its run reads it
 * before Production Guard is asked, nothing written
 * (`DataOpsHandler.previewMaskingForPipeline`): the rows of each object it
 * would mask, and the fields its rules mask there.
 */
export interface PipelineMaskingPreview {
  /** Each object the run addresses, its rows counted as the run counts them, under its condition. */
  objects: Array<{
    objectApiName: string;
    records: number;
    /** Of a task or an event, those of `records` the org archived; null when it would not say. */
    archived?: number | null;
    /** Of the emails, those sent or received, which no one may change: not among `records`. */
    neverChanged?: number;
    /** Of an event, those of `records` that are copies in invitees' calendars; null when it would not say. */
    copies?: number | null;
    /** Set when the filter of the run may leave out the event of one, which then keeps what it holds. */
    copiesUnderFilter?: true;
    fields: string[];
  }>;
  /** The rows of every object together: what the run's snapshot would hold before its first write. */
  records: number;
  /**
   * What field history keeps of the fields the run would write, per object
   * whose history tracks one, as the page and `anonymize --dry-run` say it;
   * absent when none does or it was not read.
   */
  history?: MaskingHistoryObject[];
  /** The records of other objects tied to those it would mask, which it leaves as they are; absent when none is. */
  tied?: MaskingTiedObject[];
}

/** How a pipeline's masking ended, once it ran. */
export interface PipelineMaskingOutcome {
  /** The id its operation went under, in Live Operations and in the audit trail. */
  operationId: string;
  /**
   * Its result, whole, as the page is answered: the rows masked, refused and
   * left by object, and the snapshot taken before the first write. A run a
   * cancel stopped says `cancelled`, with what it masked before the stop.
   */
  result: MaskingResult;
}

/**
 * The codes a pipeline's masking is refused with before it writes, beside the
 * page's. The last two are a page's run's too: neither run leaves a value in clear.
 */
export const PIPELINE_MASKING_REFUSAL = {
  /** The org is not one SandForge knows. */
  orgUnknown: 'ORG_NOT_FOUND',
  /** A production org, or one SandForge cannot type: never masked by a pipeline. */
  production: 'PIPELINE_WRITE_REFUSED',
  /** A sandbox marked Staging, with no Approval step approved before the step. */
  needsApproval: 'PIPELINE_WRITE_NEEDS_APPROVAL',
  /** The step is given retries. */
  retries: 'PIPELINE_WRITE_NO_RETRIES',
  /** A condition with no object to filter. */
  filterNeedsObject: 'MASKING_FILTER_NEEDS_OBJECT',
  /** The object or the condition is not one the page's request takes. */
  invalid: 'INVALID_PAYLOAD',
  /** No template a pipeline masks with is under the id, the automatic one's included: the page's code. */
  templateMissing: 'TEMPLATE_NOT_FOUND',
  /** A field the template names is not one the org shows the user SandForge connects as. */
  fieldsUnseen: 'MASKING_FIELDS_UNSEEN',
  /** No rule of the template masks anything on the objects the run reads. */
  masksNothing: 'MASKING_MASKS_NOTHING',
} as const;

/** A refusal of a pipeline's masking: its message, and its code for whoever keys off the kind of refusal. */
export function pipelineMaskingRefusal(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}

/**
 * Why a pipeline may not mask an org of `tier`, or undefined when it may:
 * a production org whatever the answer, a sandbox marked Staging without an
 * approval.
 * @param tier - The org's tier, as `guardTierOf` reads it
 * @param answer - The Approval step's answer, or that nobody approved
 * @param org - The org, as the user knows it
 */
export function pipelineMaskingTierRefusal(
  tier: GuardTier,
  answer: GivenAnswer,
  org: string,
): (Error & { code: string }) | undefined {
  const verdict = pipelineWriteVerdict(tier);
  if (verdict === 'refused') {
    return pipelineMaskingRefusal(
      PIPELINE_MASKING_REFUSAL.production,
      `${org} is a production org, or one SandForge cannot tell is not: a pipeline never masks ` +
        'one, whatever an Approval step answers. Mask a sandbox, a scratch org or a Developer ' +
        'Edition org. Nothing was masked.',
    );
  }
  if (verdict === 'needsApproval' && !answer.approved) {
    return pipelineMaskingRefusal(
      PIPELINE_MASKING_REFUSAL.needsApproval,
      `${org} is a sandbox marked Staging, which a pipeline masks only once an Approval step ` +
        'before the masking has approved the run, and none did: put an Approval step before it. ' +
        'Nothing was masked.',
    );
  }
  return undefined;
}

/**
 * The masking run a pipeline's step asks for, read as a run of the DataOps
 * page is read, with a snapshot always: refused, before the org is read, for
 * retries, a condition with no object, an object or a condition the page's
 * request would not take, or a template neither shipped nor saved.
 * @param exists - Whether a template a pipeline masks with is under an id
 */
export function pipelineMaskingAsked(
  request: Pick<
    PipelineMaskingRequest,
    'orgId' | 'templateId' | 'object' | 'where' | 'retries' | 'purgeHistory' | 'purgeCommentedPosts'
  >,
  exists: (templateId: string) => boolean,
): { asked: MaskingAsked } | { refusal: Error & { code: string } } {
  if (request.retries !== undefined && request.retries > 0) {
    return {
      refusal: pipelineMaskingRefusal(
        PIPELINE_MASKING_REFUSAL.retries,
        'A masking step is never tried again: a second try masks again what the first one ' +
          'masked — an address it hashed is hashed once more, and no longer gives the same ' +
          'pseudonym on Contact and on Lead. Set its retries to 0. Nothing was masked.',
      ),
    };
  }
  const where = request.where?.trim();
  if (where && request.object === undefined) {
    return {
      refusal: pipelineMaskingRefusal(
        PIPELINE_MASKING_REFUSAL.filterNeedsObject,
        'A masking condition filters the rows of one object: name the object it holds, or ' +
          'remove the condition. Nothing was masked.',
      ),
    };
  }
  const parsed = dataOpsAnonymizePayloadSchema.safeParse({
    orgId: request.orgId,
    templateId: request.templateId,
    ...(request.object !== undefined ? { objects: [request.object] } : {}),
    ...(where ? { where } : {}),
    // What the run writes over is kept before its first write, whole, or
    // nothing is masked: a pipeline's run is undone by nothing else.
    snapshot: true,
    ...(request.purgeHistory === true ? { purgeHistory: true } : {}),
    ...(request.purgeCommentedPosts === true ? { purgeCommentedPosts: true } : {}),
  });
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return {
      refusal: pipelineMaskingRefusal(
        PIPELINE_MASKING_REFUSAL.invalid,
        `The masking step is not one the DataOps page would run (${issue.path.join('.')}: ` +
          `${issue.message}). Nothing was masked.`,
      ),
    };
  }
  if (!exists(parsed.data.templateId)) {
    return {
      refusal: pipelineMaskingRefusal(
        PIPELINE_MASKING_REFUSAL.templateMissing,
        `No masking template a pipeline can use is under ${parsed.data.templateId}: deleted ` +
          'since, or for DataOps alone. Choose another. Nothing was masked.',
      ),
    };
  }
  return { asked: parsed.data };
}

/** `count` and `noun`, the noun in the plural unless the count is one. */
function counted(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

/**
 * What a step's dry run says of field history, as `anonymize --dry-run` says
 * it: of each object whose history tracks a field the masking would write,
 * those fields, the lines that already hold their values for its records, and
 * what the masking adds; then whether the step deletes them, or the two
 * gestures in Setup that let it; and the posts of its feed that already hold
 * their values, the same way. Nothing when neither keeps what it writes.
 *
 * @param asked - What the step deletes of them (`purgeHistory`,
 *   `purgeCommentedPosts`).
 * @param setupWay - The two gestures in Setup, in the words the run refuses with.
 */
export function historyPlanWords(
  history: readonly MaskingHistoryObject[] | undefined,
  asked: { purgeHistory: boolean; purgeCommentedPosts: boolean },
  setupWay: string,
): string {
  const purge = asked.purgeHistory;
  return (history ?? [])
    .map((o) => {
      if (o.feed) return feedPlanWords(o, asked);
      const head = `${o.objectApiName}'s field history (${o.historyObject})`;
      const rows =
        o.rows === undefined
          ? ''
          : `, ${o.atLeast ? 'at least ' : ''}${o.rows} line(s) already holding their values ` +
            'for these records';
      const valueless = o.withoutValue ?? [];
      const bare =
        valueless.length > 0
          ? ` ${valueless.join(', ')} ${valueless.length > 1 ? 'are' : 'is'} tracked without ` +
            `${valueless.length > 1 ? 'their' : 'its'} value: those lines hold none.`
          : '';
      const said =
        o.trackedFields.length > 0
          ? `${head} keeps ${o.trackedFields.join(', ')}${rows}: the masking adds a line per ` +
            `record and field it changes, the original value with it.${bare}`
          : `${head}${rows}.${bare}`;
      const unread = o.unread !== undefined ? ` Not read: ${o.unread}` : '';
      // A history that keeps no value of what the run writes has nothing to delete.
      if (!historyHoldsValues(o)) return `${said}${unread}`;
      const purgeWords = o.deletable
        ? purge
          ? ' The step deletes those lines of the records it masks, for good, as it goes.'
          : ' purgeHistory would delete those lines of the records it masks, for good.'
        : ` They cannot be deleted by this user: ${setupWay}`;
      return `${said}${unread}${purgeWords}`;
    })
    .filter((words) => words !== '')
    .join(' ');
}

/** What a step's dry run says of the feed of an object: nothing where no post holds a value. */
function feedPlanWords(
  o: MaskingHistoryObject,
  asked: { purgeHistory: boolean; purgeCommentedPosts: boolean },
): string {
  if (!historyHoldsValues(o)) return '';
  const commented = o.commented ?? 0;
  const posts =
    o.rows === undefined || o.rows === 0
      ? ' may hold values it writes over'
      : `, ${o.atLeast ? 'at least ' : ''}${o.rows} post(s) already holding values of ` +
        `${o.trackedFields.join(', ')} for these records` +
        (commented > 0 ? `, ${commented} of them commented on by people` : '');
  const unread = o.unread !== undefined ? ` Not read: ${o.unread}` : '';
  const kept =
    commented > 0 && !asked.purgeCommentedPosts
      ? ' Those people commented on are kept: purgeCommentedPosts deletes them too, their ' +
        'comments with them.'
      : '';
  const purgeWords = !o.deletable
    ? ` They cannot be deleted by this user: ${FEED_SETUP_WAY}`
    : asked.purgeHistory
      ? ` The step deletes those posts of the records it masks, for good, as it goes.${kept}`
      : ' purgeHistory would delete those posts of the records it masks, for good.';
  return (
    `${o.objectApiName}'s feed (${o.historyObject})${posts}: the masking asks for no post of ` +
    `what it writes; ${POSTS_MADE_ALL_THE_SAME}.${unread}${purgeWords}`
  );
}

/**
 * Why a step asked to delete field history fails all the same, or undefined:
 * lines of the fields it masked, or posts of the feed, that still hold a
 * value — refused by the org, counted after, kept because people commented on
 * them, or of masked records a stop came before —, or a history the org would
 * not say.
 */
export function historyStillHeld(history: MaskingHistoryRun | undefined): string | undefined {
  if (history?.purge !== true) return undefined;
  const held = [
    stillHeld(
      history.objects.filter((o) => !o.feed),
      'history',
    ),
    stillHeld(
      history.objects.filter((o) => o.feed === true),
      'feed',
    ),
  ].filter((words) => words !== undefined);
  return held.length > 0 ? held.join('. And ') : undefined;
}

/** What the histories, or the feeds, of a run asked to delete them still hold. */
function stillHeld(
  objects: readonly MaskingHistoryRunObject[],
  what: 'history' | 'feed',
): string | undefined {
  const sum = (key: 'refused' | 'left' | 'notReached' | 'notRead' | 'commented'): number =>
    objects.reduce((total, o) => total + (o[key] ?? 0), 0);
  const whose = what === 'feed' ? 'feed' : 'field history';
  const refused = sum('refused');
  const left = sum('left');
  const notReached = sum('notReached');
  const commented = sum('commented');
  const notRead = sum('notRead');
  const unread = objects.find((o) => o.unread !== undefined)?.unread;
  const said = unread !== undefined ? `; the org said: ${unread}` : '';
  const notKnown =
    `whether its ${whose} still holds a value it masked is not known for ${notRead} masked ` +
    'record(s)';
  if (refused + left + notReached === 0) {
    if (notRead > 0) return `${notKnown}${said}`;
    if (unread === undefined) return undefined;
  }
  return (
    `its ${whose} still holds values it masked: ${refused} refused by the org, ${left} left` +
    (commented > 0
      ? `, ${commented} of them posts people commented on, which purgeCommentedPosts deletes too`
      : '') +
    (notReached > 0 ? `, the ${what} of ${notReached} masked record(s) not reached` : '') +
    (notRead > 0 ? `, and ${notKnown}` : '') +
    said
  );
}

/** What a value found elsewhere was found as, in a step's words. */
const FOUND_AS: Readonly<Record<string, string>> = {
  email: 'an email address',
  phone: 'a phone number',
  name: 'a full name',
};

/**
 * What a step says of the verification of its masking: its verdict, then,
 * of a value left, each masked field still holding one and each text field
 * holding one kept from a masked field, by object and in counts, and the
 * lines of field history still holding one; of records not read, how many
 * and why. Counts and names alone: the records' Ids are the DataOps page's,
 * whose Backups tab verifies the same snapshot and opens them. What records of
 * other objects tied to those masked still hold comes after, and fails no step:
 * its masking was not asked for them.
 */
export function verificationWords(verification: MaskingVerification): string {
  return verdictSaid(verification) + tiedVerdictWords(verification.tied);
}

/** What the verdict of a verification says of the records masked. */
function verdictSaid(verification: MaskingVerification): string {
  const { totals } = verification;
  const against =
    `Verified against the ${verification.from === 'slices' ? 'set of slices' : 'snapshot'} ` +
    verification.backupId;
  const readAgain = `${totals.verified} of ${counted(totals.kept, 'record')}`;
  const historyRead = (verification.history ?? []).filter(
    (h) => h.notTracked !== true && h.unread === undefined,
  );
  if (verification.verdict === 'clean') {
    return (
      `${against}: no value left, ${readAgain} read again` +
      (historyRead.length === 0
        ? '.'
        : `, and no ${historyRead.some((h) => !h.feed) ? 'line of field history' : ''}` +
          `${historyRead.some((h) => !h.feed) && historyRead.some((h) => h.feed) ? ' or ' : ''}` +
          `${historyRead.some((h) => h.feed) ? 'post of the feed' : ''} holds one.`)
    );
  }
  if (verification.verdict === 'left') {
    const found = [
      ...verification.objects.flatMap((o) =>
        o.fields
          .filter((f) => f.left > 0)
          .map((f) => `${o.objectApiName}.${f.fieldApiName} on ${counted(f.left, 'record')}`),
      ),
      ...verification.objects.flatMap((o) =>
        o.elsewhere.map(
          (e) =>
            `${FOUND_AS[e.as] ?? e.as} kept from a masked field in ${o.objectApiName}.` +
            `${e.fieldApiName} on ${counted(e.records, 'record')}`,
        ),
      ),
      ...historyRead
        .filter((h) => (h.left ?? 0) > 0)
        .map(
          (h) =>
            `${counted(h.left ?? 0, h.feed ? 'post' : 'line')} of ` +
            `${h.historyObject ?? `${h.objectApiName}'s history`} still hold a value of a masked field`,
        ),
    ];
    return (
      `${against}: values left — ${found.join('; ')}. The DataOps page's Backups tab verifies ` +
      `${verification.backupId} again and opens those records; on a command line, sandforge ` +
      `dataops verify --org <alias> --backup ${verification.backupId} reads them again.`
    );
  }
  const missed = [
    ...(totals.gone > 0 ? [`${totals.gone} gone since`] : []),
    ...(totals.notRead > 0
      ? [
          `${totals.notRead} not read` +
            (verification.reads.stoppedAtBound
              ? ` (the bound of ${verification.reads.maxRequests} requests came first)`
              : ''),
        ]
      : []),
    ...(totals.notKept > 0
      ? [
          verification.from === 'slices'
            ? `${totals.notKept} no slice kept`
            : `${counted(totals.notKept, 'more record')} left as they were, the snapshot ` +
              'holding no copy of them',
        ]
      : []),
    ...(verification.leftUnsaid
      ? ['the run did not say, with its snapshot, every record it left as it was']
      : []),
    ...notReachedWords(verification.slices),
    ...lateNotCountedWords(verification.slices),
    ...(verification.history ?? [])
      .filter((h) => h.unread !== undefined)
      .map(
        (h) =>
          `the ${h.feed ? 'feed' : 'field history'} of ${h.objectApiName} not read (${h.unread})`,
      ),
  ];
  return (
    `${against}: no value found left, but ${readAgain} were read again` +
    (missed.length > 0 ? ` — ${missed.join(', ')}.` : '.')
  );
}
