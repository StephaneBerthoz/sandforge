import React, { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { CheckCircle } from 'lucide-react';
import {
  blindedBy,
  firedOnRemovalStepsOf,
  mutedAutomationOf,
  mutePermissionsOf,
  mutePlanOf,
  remadeRefused,
  removalStepsBypassesOf,
  removalStepsWrites,
  orgDisplayName,
} from '@sandforge/shared';
import type {
  CheckpointEmails,
  CheckpointPlanSelectionResponse,
  CheckpointPreviewResponse,
  CheckpointRefusalCode,
  ForgeRemovalStep,
  OrgCheckpoint,
  RewindDiff,
  RewindDiffObject,
  RewindSelectionLeftReason,
  RewindSelectionPlan,
  RewindUndoCannotReason,
  SalesforceOrg,
} from '@sandforge/shared';
import { useBridgeMutation } from '../../hooks/useBridgeMutation';
import { useBridgeQuery } from '../../hooks/useBridgeQuery';
import { useFocusOnChange } from '../../hooks/useFocusOnChange';
import { Button } from '../../components/ui/Button';
import { DangerConfirm } from '../../components/ui/DangerConfirm';
import { ErrorBanner } from '../../components/ui/ErrorBanner';
import { Skeleton } from '../../components/ui/Skeleton';
import { UnreadJobsEnded } from '../../components/ui/UnreadJobsEnded';
import { muteOffered, type MuteOffer } from '../../utils/muteOffer';
import { listWords } from '../../utils/listWords';
import {
  dateTimeFormat,
  formatDate,
  formatDurationSec,
  formatFileSize,
  formatNumber,
  formatStoredDate,
} from '../../utils/formatters';
import { withoutItsStatement } from '../../utils/quotedStatement';
import {
  DELETE_WHEN_KEYS,
  RemovalAutomationView,
  type RemovalAutomationShown,
  type RemovalAutomationWords,
} from '../Forge/ForgeRemovalAutomation';
import { roughSeconds, undoCannotReasonOf } from './checkpointFacts';
import { checkpointErrorText, checkpointRefusalText } from './checkpointRefusal';
import { CheckpointsLink } from './CheckpointsLink';
import { DataChangedSince } from './DataChangedSince';
import { RemadeRequired } from './RemadeRequired';
import { RewindDeliverability, rewindEmailsAskOf } from './RewindDeliverability';
import {
  DUPLICATE_SET_OBJECT,
  FILE_LINK_OBJECT,
  FILE_OBJECT,
  cannotUndoLines,
  carriersOf,
  carriersTotal,
  deletedAgain,
  deletesPicked,
  filesBroughtBack,
  goneWith,
  heldAsItWas,
  lastChangers,
  linkWrites,
  madeAsDraftObjects,
  outsideLines,
  platformRowLines,
  pickedDiff,
  recreateLines,
  rewindSteps,
  rewindTotals,
  rewindUndoEnds,
  rewindWrites,
  rowOf,
  selectionDiff,
  unseenChildren,
  wholeCompared,
  type CannotUndoLine,
  type RewindRow,
} from './rewindPreviewFacts';
import { RewindPlatformRows } from './RewindPlatformRows';
import { RefusedText } from '../../components/ui/RefusedText';
import { keyboardGoesOn } from '../../hooks/useOutcomeFocus';

/** What `checkpoint:preview` answers. */
type PreviewAnswer = CheckpointPreviewResponse['payload'];

/** What `checkpoint:plan-selection` answers. */
type PlanAnswer = CheckpointPlanSelectionResponse['payload'];

/**
 * How long the ticks of the Rewind column rest before the plan of what is
 * ticked is asked for: made on this machine from the preview's reads, the
 * org not read, it comes back quickly, and a click is rarely the last one.
 */
const SELECTION_SETTLE_MS = 400;

/**
 * How long the plan of a selection is waited for: read from the preview's
 * folder and the checkpoint on this machine's disk, as long as the command
 * line waits for it.
 */
const PLAN_TIMEOUT_MS = 5 * 60_000;

/** What the preview says a rewind of some objects leaves of them, by reason. */
const SELECTION_LEFT_KEYS: Readonly<Record<RewindSelectionLeftReason, string>> = {
  needsUnpickedParent: 'checkpoint.preview.selection.left.needsUnpickedParent',
  heldByUnpicked: 'checkpoint.preview.selection.left.heldByUnpicked',
  outsideNotAccepted: 'checkpoint.preview.selection.left.outsideNotAccepted',
  holdsLeft: 'checkpoint.preview.selection.left.holdsLeft',
  contactKept: 'checkpoint.preview.selection.left.contactKept',
  keyTaken: 'checkpoint.preview.selection.left.keyTaken',
};

/**
 * The reasons a rewind keeps a record it would delete for what hangs from it,
 * counted together under its numbers, as the command line counts them.
 */
const KEPT_FOR_OUTSIDE: ReadonlySet<RewindSelectionLeftReason> = new Set([
  'outsideNotAccepted',
  'holdsLeft',
  'contactKept',
]);

/** `value`, once it has stopped changing for `ms`. */
function useSettled<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

/**
 * How long a preview is waited for. It reads the org, writing nothing: a
 * describe of each object again, a one-row check of each, what moved since
 * and the values of what moved, the automation on the objects a rewind
 * writes — about forty seconds on a Developer Edition, more on an org of
 * many objects or changes. It has no Stop and sends no progress.
 */
const PREVIEW_TIMEOUT_MS = 10 * 60_000;

/**
 * The refusals the preview's boxes lift: what the org runs as a rewind
 * writes, the emails it sends that an org on All email delivers, the records
 * Undo could not bring back, the records made again with new Ids, and what
 * the deletions take along out of the user's sight. Any other the preview
 * names — a SandForge run writing to the org, too few API requests left
 * today, more emails than the org has left today (`EMAILS`) — holds the
 * rewind whatever is ticked: the box that mutes reads the preview again, and
 * the answer counts only the emails of what still runs.
 */
const LIFTED_BY: Partial<
  Record<
    CheckpointRefusalCode,
    'automation' | 'emails' | 'noUndo' | 'recreate' | 'unseen' | 'erased'
  >
> = {
  AUTOMATION: 'automation',
  EMAILS_DELIVERED: 'emails',
  NO_UNDO: 'noUndo',
  RECREATE: 'recreate',
  UNSEEN: 'unseen',
  REWIND_PREDATES_ERASURE: 'erased',
};

/** What the preview's automation section says, as a rewind writes. */
const AUTOMATION_WORDS: RemovalAutomationWords = {
  title: 'checkpoint.preview.automation.title',
  loading: 'checkpoint.preview.automation.loading',
  intro: 'checkpoint.preview.automation.intro',
  none: 'checkpoint.preview.automation.none',
  error: 'checkpoint.preview.automation.error',
};

/**
 * Why a step of a rewind other than its delete writes the record it fires on.
 * A rewind's delete sets an activated order created since back to Draft
 * first, as a removal does, and says it of the rewind.
 */
const STEP_KEYS: Readonly<Record<Exclude<ForgeRemovalStep, 'delete'>, string>> = {
  bringBack: 'checkpoint.preview.automation.broughtBack',
  recreate: 'runRemoval.automation.recreated',
  giveBack: 'checkpoint.preview.automation.givenBack',
  setToDraft: 'checkpoint.preview.automation.drafted',
};

/** What each class of an object's diff says beside the table, in the order the rewind acts. */
const DETAIL_LINES: ReadonlyArray<{ key: string; count: (object: RewindDiffObject) => number }> = [
  {
    key: 'checkpoint.preview.detail.deletedWhileTaken',
    count: (o) => o.toBringBack.deletedWhileTaken,
  },
  { key: 'checkpoint.preview.detail.withParent', count: (o) => o.toBringBack.withParent },
  // What brings them back: a record the checkpoint does not hold, back for a
  // moment and deleted again, in none of the numbers.
  { key: 'checkpoint.preview.detail.carriers', count: carriersOf },
  { key: 'checkpoint.preview.detail.fields', count: (o) => o.toGiveBack.fields },
  { key: 'checkpoint.preview.detail.clearedLookups', count: (o) => o.toGiveBack.clearedLookups },
  { key: 'checkpoint.preview.detail.broughtBackSince', count: (o) => o.toDelete.broughtBackSince },
  {
    key: 'checkpoint.preview.detail.comesBackWithParent',
    count: (o) => o.toDelete.comesBackWithParent,
  },
  { key: 'checkpoint.preview.detail.touched', count: (o) => (wholeCompared(o) ? o.touched : 0) },
  // One a masking wrote over since, say, holds them in the other fields alone.
  {
    key: 'checkpoint.preview.detail.touchedCompared',
    count: (o) => (wholeCompared(o) ? 0 : o.touched),
  },
  { key: 'checkpoint.preview.detail.unexplained', count: (o) => o.unexplained },
];

/** What the preview says a rewind cannot take back, by reason. */
const CANNOT_UNDO_KEYS: Readonly<Record<CannotUndoLine['reason'], string>> = {
  goneForGood: 'checkpoint.preview.cannot.goneForGood',
  deletedWithCreatedParent: 'checkpoint.preview.cannot.deletedWithCreatedParent',
  deletedWithParentOutside: 'checkpoint.preview.cannot.deletedWithParentOutside',
  convertedLead: 'checkpoint.preview.cannot.convertedLead',
  activatedContract: 'checkpoint.preview.cannot.activatedContract',
  newFileVersion: 'checkpoint.preview.cannot.newFileVersion',
  deletedByOther: 'checkpoint.preview.cannot.deletedByOther',
  outOfReach: 'checkpoint.preview.cannot.outOfReach',
  deletedBeforeMasking: 'checkpoint.preview.cannot.deletedBeforeMasking',
};

/** What the preview says Undo could not bring back of what a rewind deletes, by reason. */
const UNDO_CANNOT_KEYS: Readonly<Record<RewindUndoCannotReason, string>> = {
  onlyWithParent: 'checkpoint.preview.undoCannot.line',
  deletedBeforeParent: 'checkpoint.preview.undoCannot.beforeParent',
};

/** What the user ticked in a preview, for the rewind it confirms. */
export interface RewindAcceptances {
  /** The preview the rewind acts on: what it confirmed that still differs. */
  previewId: string;
  acceptAutomation: boolean;
  acceptNoUndo: boolean;
  acceptRecreate: boolean;
  acceptOutside: boolean;
  /**
   * Delete records whose delete takes along what the user, read object by
   * object, is not proven to see (`RewindDiff.unseen`): unaccepted, such a
   * rewind is refused (`UNSEEN`), writing nothing.
   */
  acceptUnseen: boolean;
  /**
   * The objects the rewind is limited to, those ticked in the Rewind column,
   * in the checkpoint's reading order; absent when every object is, a rewind
   * of every object.
   */
  objects?: string[];
  /**
   * Mute the org's automation for the rewind, through its own bypass, as the
   * box beside what it fires was ticked; absent, nothing is muted.
   */
  muteAutomation?: true;
  /**
   * Let the org send the emails what still runs sends as the rewind writes,
   * on All email or an org that would not say, as their own box was ticked:
   * unaccepted, such a rewind is refused (`EMAILS_DELIVERED`), writing
   * nothing. Never given by the automation's box; absent, not accepted.
   */
  acceptEmails?: true;
  /**
   * Give back the fields DataOps masked since the checkpoint, as the preview
   * read with their box ticked compared them (`RewindDiff.maskedSince`);
   * false or absent, they are left masked — false once the person unticked
   * it, whatever the rewind this one takes up was asked.
   */
  acceptUnmask?: boolean;
  /** When the last masking of the list that box was ticked under ended: one ended later refuses the rewind. */
  maskedShownAt?: string;
  /**
   * Rewind although DataOps erased a person since the checkpoint, as its box
   * was ticked; absent, such a rewind is refused (`REWIND_PREDATES_ERASURE`).
   */
  acceptErased?: true;
  /** As {@link maskedShownAt}, of the erasures. */
  erasedShownAt?: string;
}

/** Starts a rewind, given what its preview counted, and the API requests it said the rewind takes, about. */
export type OnRewind = (
  acceptances: RewindAcceptances,
  diff: RewindDiff,
  estimatedRequests: number,
) => void;

/** Props for {@link RewindPreview}. */
export interface RewindPreviewProps {
  /** The org the checkpoint is of: a sandbox, a scratch org or a Developer Edition. */
  org: SalesforceOrg;
  /** The checkpoint to rewind the org to: a usable one. */
  checkpoint: OrgCheckpoint;
  /** Back to the org's checkpoints. */
  onClose: () => void;
  /**
   * Rewind, with what the preview's boxes accepted, once the org's name was
   * typed to confirm it, and the diff the user confirmed: the run goes on
   * from there. Without it the preview offers no Rewind.
   */
  onRewind?: OnRewind;
  /**
   * The box that mutes what the rewind fires, beside it, drawn by the page
   * that starts the rewind (`AutomationMuteBox`) from the offer this preview
   * plans of its read: whether it is ticked, and its toggle. Without it, no
   * box is offered, and the rewind is not asked to mute: the Automation
   * page's Rewind step that does not mute shows this preview so. Ticked or
   * unticked, the preview is read again, for what still runs.
   */
  muteBox?: MuteBoxOf;
  /**
   * Open with the box that mutes ticked: the preview opened from the result
   * of a run that muted the org's automation, whose checkpoint it rewinds
   * to, and whose rewind fires the same automation. The box stays the
   * user's to untick, and a read again keeps what it was left at.
   */
  startMuted?: boolean;
  /**
   * The objects the rewind is limited to, as a Rewind step's configuration
   * saved them, and whether its deletions take along what of the others was
   * made since under a record they delete (`acceptOutside`): the preview is of
   * that rewind, read and planned as one limited in the Rewind column is, and
   * what it is limited to is not changed here. Absent, every object.
   */
  limitedTo?: RewindLimit;
  /**
   * Its way out is "← Checkpoints" over its heading, as the take's and the
   * replay's are on the Checkpoints page; without it, Back under it, for the
   * page that opened it elsewhere.
   */
  backLink?: boolean;
}

/** What a rewind is limited to: see {@link RewindPreviewProps.limitedTo}. */
export interface RewindLimit {
  objects: readonly string[];
  acceptOutside: boolean;
}

/** Draws the box that mutes a rewind's automation from the offer of a preview. */
export type MuteBoxOf = (
  offer: MuteOffer | null,
  checked: boolean,
  onChange: (mute: boolean) => void,
) => React.ReactNode;

/**
 * The boxes of a preview, ticked for that preview alone: one read again starts
 * unticked, but for what was accepted when the rewind it takes up began
 * (`RewindDiff.acceptedBefore`), which starts ticked.
 */
interface Ticked {
  automation: boolean;
  emails: boolean;
  noUndo: boolean;
  recreate: boolean;
  outside: boolean;
  unseen: boolean;
  erased: boolean;
}

/** Each box of a preview as it starts. */
const NOTHING_TICKED: Ticked = {
  automation: false,
  emails: false,
  noUndo: false,
  recreate: false,
  outside: false,
  unseen: false,
  erased: false,
};

/**
 * What a rewind of the org to a checkpoint would do, read from the org as the
 * preview opens and written nowhere: how many records it deletes, gives back
 * and brings back, who last changed them, object by object; what it cannot
 * undo, what its Undo could not bring back, what its deletions take along
 * outside the checkpoint, the fields it does not compare, what the org runs
 * as it writes and what it costs — or that the org is as it was, with
 * nothing to rewind.
 *
 * Every number is the extension's diff's: the page adds an object's classes
 * into a column and the objects into a total, and counts nothing itself.
 *
 * What Undo could not bring back, the records the recycle bin no longer gives
 * back, which the rewind makes again with new Ids, the automation the org
 * runs as the rewind writes, the emails what still runs sends where the org
 * delivers them all or would not say (their own box: the automation's never
 * stands for it), and, for a user without View All Data and Modify
 * All Data, what the rewind's deletions take along that the user is not
 * proven to see, are each accepted with a box before Rewind can be pressed;
 * in a checkpoint of
 * picked objects, the records outside it that its deletions take along go
 * only when their box is ticked, and their parents stay otherwise. A box is
 * ticked for the preview it was read with: read again, the org may differ.
 * The box that mutes reads it again itself, with what still runs: what the
 * mute keeps quiet then counts against no daily limit and refuses nothing.
 * The box that gives masked values back reads it again too, and stays ticked
 * unless a masking ended since the list it was ticked under.
 * The last answer stays up as the org is read, and Rewind waits for the new
 * one; a read that fails leaves it off, what is up no longer being what was
 * asked. The objects ticked in the table stay what they were through a read.
 * Rewind then asks for the org's name, typed, under what it deletes, gives
 * back and brings back, as every removal that deletes does.
 *
 * Read object by object, the preview says so: what another user deleted
 * since stays in the recycle bin, and an object the user no longer holds
 * whole is among those it could not read, named with the user.
 *
 * The table's Rewind column, every object ticked to begin with, limits the
 * rewind to some objects. As the ticks settle, the page asks the extension
 * for the plan of the objects ticked (`checkpoint:plan-selection`), made on
 * this machine from the preview's reads by the rewind's own plan, the org not
 * read: the numbers, the boxes and the confirmation are then that plan's,
 * with what it leaves of the objects ticked and why, and the objects it needs
 * to rewind those too, each with a button that ticks it. A dependency is
 * proposed, never added; Rewind waits for the plan of what is ticked.
 */
export const RewindPreview: React.FC<RewindPreviewProps> = ({
  org,
  checkpoint,
  onClose,
  onRewind,
  muteBox,
  startMuted = false,
  limitedTo,
  backLink = false,
}) => {
  const { t } = useTranslation();
  const orgName = orgDisplayName(org);
  // The box beside what the rewind fires: mute it, through the org's own
  // bypass. Not among the boxes that lift a refusal, which a read again
  // unticks: ticked, it asks something more of the org, which may refuse it,
  // and the preview is of what still runs.
  const [mute, setMute] = useState(startMuted);
  // The box beside the fields DataOps masked since: give their values from
  // before back. Ticked or not, the preview is read again, as it compares
  // them or not. Kept with the list it was ticked under: a masking that ended
  // after it is not one it says yes to. Null until the person touches it: the
  // rewind this one takes up may have been asked to give them back.
  const [unmask, setUnmask] = useState<UnmaskAccepted | false | null>(null);
  // The Bulk API jobs of another run said to have ended, the org not letting
  // them be read: the preview is read again with them, and keeps them.
  const [endedJobs, setEndedJobs] = useState<readonly string[]>([]);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const headingId = useId();
  useFocusOnChange(headingRef, checkpoint.checkpointId, { onMount: true });

  const preview = useBridgeQuery<PreviewAnswer>(
    'checkpoint:preview',
    {
      checkpointId: checkpoint.checkpointId,
      // A step limited to some objects is previewed as its rewind runs: what
      // the org runs, the emails and the refusal are those of its objects, and
      // so is the mute it plans, which was planned on the whole checkpoint.
      // Whether its deletions take along what of the others hangs from them
      // too: asked without it, the preview counted the emails of a rewind
      // that keeps those records, where the step's deletes them.
      ...(limitedTo ? { objects: limitedTo.objects, acceptOutside: limitedTo.acceptOutside } : {}),
      ...(muteBox && mute ? { muteAutomation: true } : {}),
      ...(unmask ? { acceptUnmask: true, maskedShownAt: unmask.shownAt } : {}),
      ...(unmask === false ? { acceptUnmask: false } : {}),
      ...(endedJobs.length > 0 ? { acceptUnreadJobs: endedJobs } : {}),
    },
    { timeoutMs: PREVIEW_TIMEOUT_MS },
  );
  const takenFrom =
    formatStoredDate(checkpoint.readFrom, (d) =>
      dateTimeFormat({ dateStyle: 'medium', timeStyle: 'short' }).format(d),
    ) ?? t('common.dateUnknown');

  const refusedAct = { orgName, kind: 'rewind' } as const;
  let body: React.ReactNode;
  if (preview.data === null && preview.error) {
    body = (
      <div className="flex flex-col items-start gap-2">
        <ErrorBanner
          message={checkpointErrorText(t, preview.error, preview.errorCode, refusedAct)}
          code={preview.errorCode}
          data-testid="checkpoint-preview-error"
        />
        <Button
          ref={keyboardGoesOn}
          variant="secondary"
          size="sm"
          onClick={preview.refetch}
          data-testid="checkpoint-preview-retry"
        >
          {t('common.retry')}
        </Button>
      </div>
    );
  } else if (preview.data === null) {
    body = (
      <div className="flex flex-col gap-2" aria-busy="true">
        <p
          ref={keyboardGoesOn}
          role="status"
          tabIndex={-1}
          className="text-sm text-text-primary focus:outline-hidden"
          data-testid="checkpoint-preview-reading"
        >
          {t('checkpoint.preview.reading', { org: orgName, name: checkpoint.name })}
        </p>
        <Skeleton variant="rect" height="48px" />
        <Skeleton variant="rect" height="96px" />
      </div>
    );
  } else {
    body = (
      <PreviewBody
        key={checkpoint.checkpointId}
        org={org}
        checkpoint={checkpoint}
        takenFrom={takenFrom}
        answer={preview.data}
        readingAgain={preview.loading}
        readFailed={preview.error !== null}
        onReadAgain={preview.refetch}
        onRewind={onRewind}
        {...(muteBox ? { muteBox } : {})}
        mute={mute}
        onMute={setMute}
        unmask={unmask}
        onUnmask={setUnmask}
        onJobsEnded={(jobs) => setEndedJobs([...endedJobs, ...jobs])}
        {...(limitedTo ? { limitedTo } : {})}
      />
    );
  }

  return (
    <section
      className="flex flex-col gap-4 rounded-sm border border-subtle bg-surface-1 p-4"
      aria-labelledby={headingId}
      data-testid="checkpoint-preview"
    >
      {backLink && <CheckpointsLink onClick={onClose} testId="checkpoint-preview-back" />}
      <h2
        id={headingId}
        ref={headingRef}
        tabIndex={-1}
        className="text-base font-semibold text-text-primary break-words"
      >
        {t('checkpoint.preview.title', { org: orgName, name: checkpoint.name, date: takenFrom })}
      </h2>
      {/* A read again that failed leaves the last answer up, and says why. */}
      {preview.data !== null && preview.error && (
        <div className="flex flex-col items-start gap-2">
          <ErrorBanner
            message={checkpointErrorText(t, preview.error, preview.errorCode, refusedAct)}
            code={preview.errorCode}
            data-testid="checkpoint-preview-error"
          />
          <Button
            ref={keyboardGoesOn}
            variant="secondary"
            size="sm"
            onClick={preview.refetch}
            data-testid="checkpoint-preview-retry"
          >
            {t('common.retry')}
          </Button>
        </div>
      )}
      {body}
      {!backLink && (
        <div>
          <Button variant="secondary" onClick={onClose} data-testid="checkpoint-preview-back">
            {t('common.back')}
          </Button>
        </div>
      )}
    </section>
  );
};

/**
 * The emails the rewind's writes make the org send, per daily limit, against
 * what it has left today: past them, the rewind is refused whatever is
 * accepted, as the refusal above says, unless what sends them is muted.
 */
const Emails: React.FC<{ emails: readonly CheckpointEmails[]; orgName: string }> = ({
  emails,
  orgName,
}) => {
  const { t } = useTranslation();
  return (
    <ul className="ml-4 list-disc" data-testid="checkpoint-preview-emails">
      {emails.map((check) => {
        const senders = [...new Set(check.objects.flatMap((object) => object.sentBy))];
        const values = {
          limit: t(
            check.limit === 'SingleEmail'
              ? 'common.emailLimit.single'
              : 'common.emailLimit.workflow',
          ),
          // A language that agrees with one email says it in the singular.
          count: check.emails,
          emails: formatNumber(check.emails),
          org: orgName,
          senders: listWords(senders, t),
          remaining: formatNumber(check.remaining ?? 0),
          max: formatNumber(check.max ?? 0),
          reason: check.unread ?? '',
        };
        return (
          <li key={check.limit} data-testid={`checkpoint-preview-emails-${check.limit}`}>
            {check.verdict === 'unread'
              ? t('checkpoint.preview.emails.unread', values)
              : check.verdict === 'exceeds'
                ? t('checkpoint.preview.emails.exceeds', values)
                : t('checkpoint.preview.emails.fits', values)}
            {check.alertsCounted &&
              ` ${t('checkpoint.preview.emails.alertsCounted', { org: orgName })}`}
          </li>
        );
      })}
    </ul>
  );
};

/** The list of masked fields the person said to give back: when its last masking ended, and its preview. */
interface UnmaskAccepted {
  shownAt: string;
  previewId: string;
}

/** Props for the preview once the org answered. */
interface PreviewBodyProps {
  org: SalesforceOrg;
  checkpoint: OrgCheckpoint;
  /** When its take began, as the heading says it. */
  takenFrom: string;
  answer: PreviewAnswer;
  /** The preview is being read again: what is shown is the last answer. */
  readingAgain: boolean;
  /** The last read again failed: what is shown may not be what is ticked. */
  readFailed: boolean;
  onReadAgain: () => void;
  onRewind?: OnRewind;
  muteBox?: MuteBoxOf;
  /** Whether the box that mutes is ticked, and its toggle. */
  mute: boolean;
  onMute: (mute: boolean) => void;
  /**
   * Whether the fields DataOps masked since are to be given back, under which
   * list, and its toggle: null until it is touched.
   */
  unmask: UnmaskAccepted | false | null;
  onUnmask: (unmask: UnmaskAccepted | false) => void;
  /** Read again, these Bulk API jobs the refusal names said to have ended. */
  onJobsEnded: (jobs: string[]) => void;
  limitedTo?: RewindLimit;
}

/** What a rewind would do, as the org answered: see {@link RewindPreview}. */
const PreviewBody: React.FC<PreviewBodyProps> = ({
  org,
  checkpoint,
  takenFrom,
  answer,
  readingAgain,
  readFailed,
  onReadAgain,
  onRewind,
  muteBox,
  mute,
  onMute,
  unmask,
  onUnmask,
  onJobsEnded,
  limitedTo,
}) => {
  const { t } = useTranslation();
  const orgName = orgDisplayName(org);
  const {
    diff,
    automation,
    emails,
    emailsKeepingOutside,
    emailsUncounted,
    deliverability,
    estimate,
    refusal,
  } = answer;
  const settings = customSettingsOf(checkpoint);
  const undoCannotId = useId();
  const recreateId = useId();
  const unseenId = useId();
  // Each box a Rewind waits for, by id: the line under a Rewind still off
  // takes the keyboard to it.
  const boxIds = {
    noUndo: useId(),
    recreate: useId(),
    unseen: useId(),
    automation: useId(),
    emails: useId(),
    erased: useId(),
  } as const;
  const rewindNeedsId = useId();
  const [touched, setTouched] = useState<Partial<Ticked>>({});
  // What Rewind accepted as it was pressed, while the org's name is typed.
  const [confirming, setConfirming] = useState<RewindAcceptances | null>(null);
  // Read again, what was accepted of the last answer goes with it. The page
  // stays: the box that asked the read keeps the keyboard, and the objects
  // left unticked stay out, where one ticked back unasked would widen the
  // rewind.
  const [tickedFor, setTickedFor] = useState(diff.previewId);
  if (tickedFor !== diff.previewId) {
    setTickedFor(diff.previewId);
    setTouched({});
    setConfirming(null);
  }
  const tick = (box: keyof Ticked, value: boolean): void =>
    setTouched((was) => ({ ...was, [box]: value }));
  // The masked values are given back on a list the person read. Another, read
  // since, gives them back only when the yes stands for it too: the extension,
  // which knows what ended when, says so, and the box says why it is unticked.
  const unmaskOutdated =
    unmask !== null &&
    unmask !== false &&
    unmask.previewId !== diff.previewId &&
    diff.maskedSince !== undefined &&
    diff.maskedSince.givenBack !== true;

  // The objects left unticked in the Rewind column: none, a rewind of every
  // object, which asks for no plan.
  const [unticked, setUnticked] = useState<readonly string[]>([]);
  const rowNames = diff.objects.map((object) => object.objectApiName);
  // A step's objects, by name whatever its case, as the step's rewind takes them.
  const limited = limitedTo
    ? new Set(limitedTo.objects.map((name) => name.toLowerCase()))
    : undefined;
  const picks = rowNames.filter((name) =>
    limited ? limited.has(name.toLowerCase()) : !unticked.includes(name),
  );
  const selecting = picks.length < rowNames.length;
  // What was accepted when the rewind this one takes up began, of the whole
  // rewind: one of some of its objects may ask about what that one did not.
  const answered = selecting && !limitedTo ? [] : (diff.acceptedBefore ?? []);
  const ticked: Ticked = {
    ...NOTHING_TICKED,
    ...Object.fromEntries(answered.map((box) => [box, true])),
    ...touched,
  };
  const pickRow = (name: string, value: boolean): void =>
    setUnticked((was) =>
      value ? was.filter((each) => each !== name) : was.includes(name) ? was : [...was, name],
    );
  // The plan of what is ticked, asked once the ticks have settled, by what it
  // is asked: the same choice is asked once, and an answer is the plan of
  // the choice it was asked for alone.
  const askedKey =
    selecting && picks.length > 0
      ? JSON.stringify({
          checkpointId: diff.checkpointId,
          previewId: diff.previewId,
          objects: picks,
          acceptOutside: limitedTo ? limitedTo.acceptOutside : ticked.outside,
        })
      : '';
  const settledKey = useSettled(askedKey, SELECTION_SETTLE_MS);
  const planning = useBridgeMutation<PlanAnswer>('checkpoint:plan-selection', {
    timeoutMs: PLAN_TIMEOUT_MS,
  });
  const askPlan = planning.mutate;
  const [sentKey, setSentKey] = useState('');
  const sent = useRef('');
  useEffect(() => {
    if (settledKey === '' || settledKey === sent.current) return;
    sent.current = settledKey;
    setSentKey(settledKey);
    askPlan(JSON.parse(settledKey) as Record<string, unknown>);
  }, [settledKey, askPlan]);
  const asked = askedKey !== '' && sentKey === askedKey;
  const plan: RewindSelectionPlan | null =
    asked && planning.data !== null ? planning.data.plan : null;
  const planError = asked && planning.error !== null;
  // What the rewind writes, by which every number, box and step is counted:
  // the whole diff, or the plan of what is ticked — the diff of those objects
  // until it comes.
  const counted = !selecting ? diff : plan ? selectionDiff(diff, plan) : pickedDiff(diff, picks);

  // The table stays while a rewind of every object writes anything: what is
  // unticked is ticked again there.
  const writesAny = rewindWrites(diff);
  const writes = rewindWrites(counted);
  const steps = rewindSteps(counted);
  const fired = automation
    ? firedOnRemovalStepsOf(automation, steps).map((each) => ({
        part: each.step,
        fired: each,
        whyKey: each.step === 'delete' ? DELETE_WHEN_KEYS[each.when] : STEP_KEYS[each.step],
      }))
    : [];
  const shown: RemovalAutomationShown | undefined = automation
    ? { automation, entries: fired, bypasses: removalStepsBypassesOf(automation, steps) }
    : undefined;
  // What the rewind's writes fire that a bypass silences, planned as the
  // extension plans it: offered beside what fires.
  const muteOffer = automation ? mutePlanOf(automation, removalStepsWrites(steps)) : null;
  const muting = muteBox !== undefined && mute && muteOffer !== null && muteOffered(muteOffer);
  // Muted, the rewind asks acceptance only for what still runs, as its gate
  // does: what the bypasses keep quiet is read as held.
  const gated =
    automation && muteOffer && muting
      ? mutedAutomationOf(automation, mutePermissionsOf(muteOffer))
      : automation;
  const stillFires = gated ? firedOnRemovalStepsOf(gated, steps) : [];
  // A part of the automation the org would not let be read may run as well
  // as what was read: it is accepted as automation found. So is what sends
  // emails that could not be counted, as Sync and Autopilot ask for it.
  const automationFound =
    automation !== undefined &&
    (stillFires.length > 0 || blindedBy(automation.unread) || emailsUncounted !== undefined);
  // The emails what still runs sends, which an org on All email — or one
  // that would not say — delivers: accepted with their own box, which the
  // automation's never stands for, as the rewind's gate refuses them without
  // it. What the mute keeps quiet sends none.
  const emailsAsk = rewindEmailsAskOf({
    deliverability,
    automation,
    steps,
    ...(muting && muteOffer ? { mute: muteOffer } : {}),
    refused: refusal?.code === 'EMAILS_DELIVERED',
  });
  const emailsAsked = emailsAsk.verdict === 'asks';
  const outside = outsideLines(counted);
  const platformRows = platformRowLines(counted);
  const remade = recreateLines(counted);
  // An order or a contract past Draft is made again as a draft, then given
  // its status: an update, which what runs on its update fires on.
  const madeAsDrafts = madeAsDraftObjects(counted);
  // Read object by object: what the deletions take along out of the user's
  // sight, which no read counts.
  const unseen = counted.unseen ?? [];
  // Salesforce lists a record emptied from the bin as deleted: only the
  // undelete's answer says it is gone. The box is offered whenever records
  // come back, and required only for those counted to make again.
  const bringsBack = rewindTotals(counted).toBringBack > 0;
  const picked = checkpoint.scope.mode === 'picked';
  // Of a rewind of some objects, records of an object not ticked made since
  // under a record it deletes are outside it too: the plan keeps that record
  // unless deleting them is accepted, by the same box as what goes along
  // outside a checkpoint of picked objects, offered where that one is not.
  const outsideBoxed = picked && outside.length > 0;
  // Its box unticked, a rewind of every object keeps what the records outside
  // hang from, which sends nothing: its emails are those the preview counted
  // for that rewind, as the command line's preview counts them. Counted for
  // the rewind that deletes it, the page said the emails of an account the
  // rewind kept.
  const keepsOutside = !selecting && outsideBoxed && !ticked.outside;
  const emailsSent = keepsOutside && emailsKeepingOutside ? emailsKeepingOutside : emails;
  const leftForOutside = plan?.left.some((entry) => entry.reason === 'outsideNotAccepted') ?? false;
  const unpickedBox =
    !limitedTo && selecting && !outsideBoxed && (leftForOutside || ticked.outside);
  // What the plan of the objects ticked keeps of what it would delete for
  // records outside them that hang from it, said under its numbers with the
  // box that deletes it: read on a client's org, a rewind of a run's objects
  // led with "0 to delete", a feed item its automation made holding the
  // contact, and that the account, and said both further down alone.
  const keptForOutside =
    !limitedTo && plan && leftForOutside && !ticked.outside
      ? plan.left
          .filter((entry) => KEPT_FOR_OUTSIDE.has(entry.reason))
          .reduce((sum, entry) => sum + entry.count, 0)
      : 0;

  const refusedAct = { orgName, kind: 'rewind' } as const;
  const refusalSaid = refusal
    ? (checkpointRefusalText(t, refusal, refusedAct) ?? withoutItsStatement(refusal.message))
    : null;
  const lifted = refusal ? LIFTED_BY[refusal.code] : undefined;
  const refused = refusal !== undefined && (lifted === undefined || !ticked[lifted]);
  const canRewind =
    writes &&
    !readingAgain &&
    !readFailed &&
    !refused &&
    (!selecting || plan !== null) &&
    (counted.undoCannot.length === 0 || ticked.noUndo) &&
    (remade.length === 0 || ticked.recreate) &&
    (unseen.length === 0 || ticked.unseen) &&
    (!automationFound || ticked.automation) &&
    (!emailsAsked || ticked.emails);

  // The boxes still to tick, each with the words it is ticked by. The
  // labels are the Automation Rewind step's, so both places say the same.
  const boxLabels: Readonly<Record<keyof typeof boxIds, string>> = {
    noUndo: t('checkpoint.preview.undoCannot.accept'),
    recreate: t('checkpoint.preview.recreate.accept'),
    unseen: t('checkpoint.preview.unseen.accept'),
    automation: t('checkpoint.preview.automation.accept'),
    emails: t('checkpoint.preview.deliverability.accept', { org: orgName }),
    erased: t('checkpoint.preview.erasedSince.accept'),
  };
  const untickedBoxes = (
    [
      ['noUndo', counted.undoCannot.length > 0],
      ['recreate', remade.length > 0],
      ['unseen', unseen.length > 0],
      ['automation', writes && shown !== undefined && automationFound],
      ['emails', writes && emailsAsked],
      ['erased', diff.erasedSince !== undefined],
    ] as const
  )
    .filter(([box, asked]) => asked && !ticked[box])
    .map(([box]) => box);
  // Why Rewind is off, said under it: it was off with nothing near it to say
  // which of up to four boxes, a refusal or a plan still read held it.
  const rewindNeeds: React.ReactNode =
    canRewind || !onRewind ? null : readingAgain ? (
      t('checkpoint.preview.readingAgain', { org: orgName })
    ) : readFailed ? (
      t('checkpoint.preview.rewindNeeds.readFailed', { org: orgName })
    ) : selecting && picks.length === 0 ? (
      t('checkpoint.preview.selection.none')
    ) : selecting && plan === null ? (
      planError ? (
        t('checkpoint.preview.rewindNeeds.planFailed')
      ) : (
        t('checkpoint.preview.rewindNeeds.plan')
      )
    ) : !writes ? (
      t('checkpoint.preview.nothingToWrite')
    ) : refused && lifted === undefined ? (
      refusalSaid
    ) : untickedBoxes.length > 0 ? (
      <>
        <span>{t('checkpoint.preview.rewindNeeds.tick')}</span>
        <ul className="ml-4 list-disc">
          {untickedBoxes.map((box) => (
            <li key={box}>
              <button
                type="button"
                className="text-left text-(--sf-text-link) underline hover:no-underline"
                onClick={() => document.getElementById(boxIds[box])?.focus()}
                data-testid={`checkpoint-preview-needs-box-${box}`}
              >
                {boxLabels[box]}
              </button>
            </li>
          ))}
        </ul>
      </>
    ) : (
      // A refusal a box lifts, its box not offered for what is ticked: said
      // as the org said it.
      refusalSaid
    );

  const rewind = (): void => {
    if (!canRewind || !onRewind) return;
    setConfirming({
      previewId: diff.previewId,
      acceptAutomation: automationFound && ticked.automation,
      acceptNoUndo: counted.undoCannot.length > 0 && ticked.noUndo,
      acceptRecreate: (remade.length > 0 || bringsBack) && ticked.recreate,
      // A checkpoint of everything people work in takes them along, as the
      // preview said: only a checkpoint of picked objects asks — and a rewind
      // of some objects, for the records of the others, as its plan was asked.
      acceptOutside: selecting ? ticked.outside : outside.length > 0 && (!picked || ticked.outside),
      acceptUnseen: unseen.length > 0 && ticked.unseen,
      ...(selecting ? { objects: picks } : {}),
      ...(muting ? { muteAutomation: true as const } : {}),
      ...(emailsAsked && ticked.emails ? { acceptEmails: true as const } : {}),
      // What the preview read: the masked values compared, on the list their
      // box was ticked under.
      ...(unmask !== false && diff.maskedSince?.givenBack === true
        ? { acceptUnmask: true, maskedShownAt: unmask?.shownAt ?? diff.maskedSince.at }
        : {}),
      ...(unmask === false ? { acceptUnmask: false } : {}),
      ...(diff.erasedSince !== undefined && ticked.erased
        ? { acceptErased: true as const, erasedShownAt: diff.erasedSince.at }
        : {}),
    });
  };
  const confirmed = (): void => {
    if (confirming && onRewind) onRewind(confirming, counted, estimate.apiRequests);
    setConfirming(null);
  };

  return (
    <div className="flex flex-col gap-4 text-xs text-text-primary">
      {readingAgain && (
        <p
          ref={keyboardGoesOn}
          role="status"
          tabIndex={-1}
          className="text-text-secondary focus:outline-hidden"
          data-testid="checkpoint-preview-reading-again"
        >
          {t('checkpoint.preview.readingAgain', { org: orgName })}
        </p>
      )}
      {refusal && (
        <p role="alert" className="text-sm font-medium" data-testid="checkpoint-preview-refusal">
          {refusalSaid}
        </p>
      )}
      {!readingAgain && (
        <UnreadJobsEnded
          jobs={refusal?.unreadJobs}
          orgName={orgName}
          act="read"
          onEnded={onJobsEnded}
        />
      )}
      {diff.access.kind === 'perObject' && (
        <p data-testid="checkpoint-preview-per-object">
          {t('checkpoint.preview.access.perObject', { user: org.username })}
        </p>
      )}

      {writesAny ? (
        <>
          <Numbers diff={counted} />
          {answered.length > 0 && (
            <p data-testid="checkpoint-preview-answered-before">
              {t('checkpoint.preview.answeredBefore')}
            </p>
          )}
          {keptForOutside > 0 && (
            <p data-testid="checkpoint-preview-kept-for-outside">
              {t('checkpoint.preview.keptForOutside', {
                count: keptForOutside,
                formatted: formatNumber(keptForOutside),
                box: outsideBoxed
                  ? t('checkpoint.preview.outside.accept')
                  : t('checkpoint.preview.selection.acceptOutside'),
              })}
            </p>
          )}
          <People diff={counted} checkpoint={checkpoint} org={org} />
          {/* The words of its columns are wider than a narrow panel, which scrolls to them. */}
          <div className="overflow-x-auto">
            <ObjectTable
              diff={diff}
              counted={counted}
              settings={settings}
              {...(onRewind && rowNames.length > 1 ? { unticked, onPick: pickRow } : {})}
            />
          </div>
          {selecting && (
            <Selection
              picks={picks}
              // A step's objects are its configuration's: none is added here.
              rows={limitedTo ? [] : rowNames}
              plan={plan}
              planning={picks.length > 0 && plan === null && !planError}
              error={
                planning.error !== null && planError
                  ? checkpointErrorText(t, planning.error, planning.errorCode, refusedAct)
                  : null
              }
              errorCode={planError ? planning.errorCode : null}
              onRetry={() => askPlan(JSON.parse(sentKey) as Record<string, unknown>)}
              onAdd={(name) => pickRow(name, true)}
              writes={writes}
              {...(unpickedBox
                ? {
                    outsideBox: {
                      checked: ticked.outside,
                      onChange: (value: boolean) => tick('outside', value),
                    },
                  }
                : {})}
            />
          )}
        </>
      ) : (
        <p
          role="status"
          className="flex items-start gap-2 text-sm"
          data-testid="checkpoint-preview-nothing"
        >
          {heldAsItWas(diff) && (
            <CheckCircle
              className="mt-0.5 h-4 w-4 shrink-0 text-status-success"
              aria-hidden="true"
            />
          )}
          <span>
            {heldAsItWas(diff)
              ? t(
                  diff.objects.every(wholeCompared)
                    ? 'checkpoint.preview.nothing'
                    : 'checkpoint.preview.nothingCompared',
                  { org: orgName, name: checkpoint.name },
                )
              : t('checkpoint.preview.nothingToWrite')}
          </span>
        </p>
      )}

      <Details diff={counted} />
      <Unread diff={diff} />
      <Files diff={counted} orgName={orgName} username={org.username} />
      <CannotUndo
        diff={counted}
        orgName={orgName}
        user={org.username}
        writes={writes}
        holdsFiles={diff.files !== undefined}
      />

      {counted.undoCannot.length > 0 && (
        <section
          aria-labelledby={undoCannotId}
          className="flex flex-col gap-1.5"
          data-testid="checkpoint-preview-undo-cannot"
        >
          <h3 id={undoCannotId} className="text-sm font-semibold">
            {t('checkpoint.preview.undoCannot.title')}
          </h3>
          <ul className="ml-4 list-disc">
            {counted.undoCannot.map((item) => {
              // Each reason its own sentence: a record deleted before a
              // record it points at is said apart from one Salesforce
              // undeletes only with a parent that stays.
              const reason = undoCannotReasonOf(item);
              const named =
                reason === 'onlyWithParent'
                  ? item.objectApiName
                  : `${item.objectApiName}-${reason}`;
              return (
                <li key={named} data-testid={`checkpoint-preview-undo-cannot-${named}`}>
                  {t(UNDO_CANNOT_KEYS[reason], {
                    count: item.count,
                    formatted: formatNumber(item.count),
                    object: item.objectApiName,
                  })}
                </li>
              );
            })}
          </ul>
          <Box
            id={boxIds.noUndo}
            checked={ticked.noUndo}
            onChange={(value) => tick('noUndo', value)}
            label={boxLabels.noUndo}
            testId="checkpoint-preview-accept-no-undo"
          />
        </section>
      )}

      {(remade.length > 0 || bringsBack) && (
        <section
          aria-labelledby={recreateId}
          className="flex flex-col gap-1.5"
          data-testid="checkpoint-preview-recreate"
        >
          <h3 id={recreateId} className="text-sm font-semibold">
            {remade.length > 0
              ? t('checkpoint.preview.recreate.title')
              : t('checkpoint.preview.recreate.ifEmptiedTitle')}
          </h3>
          {remade.length > 0 && (
            <ul className="ml-4 list-disc">
              {remade.map((line) => (
                <li
                  key={line.objectApiName}
                  data-testid={`checkpoint-preview-recreate-${line.objectApiName}`}
                >
                  {t('checkpoint.preview.recreate.line', {
                    count: line.count,
                    formatted: formatNumber(line.count),
                    object: line.objectApiName,
                  })}
                  <RemadeRequired
                    objectApiName={line.objectApiName}
                    required={line.required}
                    maskedSince={counted.maskedSince}
                  />
                </li>
              ))}
            </ul>
          )}
          {bringsBack && (
            <p data-testid="checkpoint-preview-recreate-if-emptied">
              {t('checkpoint.preview.recreate.ifEmptied')}
            </p>
          )}
          {madeAsDrafts.length > 0 && (
            <p data-testid="checkpoint-preview-recreate-as-draft">
              {t('checkpoint.preview.recreate.asDraft', {
                objects: listWords(madeAsDrafts, t),
                org: orgName,
              })}
            </p>
          )}
          <p>{t('checkpoint.preview.recreate.newIds')}</p>
          <Box
            id={boxIds.recreate}
            checked={ticked.recreate}
            onChange={(value) => tick('recreate', value)}
            label={boxLabels.recreate}
            testId="checkpoint-preview-accept-recreate"
          />
        </section>
      )}

      {unseen.length > 0 && (
        <section
          aria-labelledby={unseenId}
          className="flex flex-col gap-1.5"
          data-testid="checkpoint-preview-unseen"
        >
          <h3 id={unseenId} className="text-sm font-semibold">
            {t('checkpoint.preview.unseen.title')}
          </h3>
          <ul className="ml-4 list-disc">
            {unseen.map((line) => (
              <li
                key={line.objectApiName}
                data-testid={`checkpoint-preview-unseen-${line.objectApiName}`}
              >
                {t('checkpoint.preview.unseen.line', {
                  count: line.records,
                  formatted: formatNumber(line.records),
                  object: line.objectApiName,
                  user: org.username,
                  children: listWords(line.children, t),
                })}
              </li>
            ))}
          </ul>
          <p>{t('checkpoint.preview.unseen.why', { user: org.username })}</p>
          <Box
            id={boxIds.unseen}
            checked={ticked.unseen}
            onChange={(value) => tick('unseen', value)}
            label={boxLabels.unseen}
            testId="checkpoint-preview-accept-unseen"
          />
        </section>
      )}

      {outside.length > 0 && (
        <OutsideBox
          lines={outside}
          picked={picked}
          checked={ticked.outside}
          onChange={(value) => tick('outside', value)}
        />
      )}
      <RewindPlatformRows
        lines={platformRows}
        keeps={keepsOutside || (leftForOutside && !ticked.outside)}
      />

      {checkpoint.ignoredFields.length > 0 && (
        <p data-testid="checkpoint-preview-not-compared">
          {t('checkpoint.preview.notCompared', {
            fields: listWords(checkpoint.ignoredFields, t),
          })}
        </p>
      )}

      <DataChangedSince
        {...(diff.maskedSince ? { maskedSince: diff.maskedSince } : {})}
        {...(diff.erasedSince ? { erasedSince: diff.erasedSince } : {})}
        offer={onRewind !== undefined}
        // Another list, read since, gives them back only when the yes stands
        // for it too: the extension, which knows what ended when, says so.
        unmask={
          unmask !== false &&
          (diff.maskedSince?.givenBack === true || unmask?.previewId === diff.previewId)
        }
        unmaskOutdated={unmaskOutdated}
        onUnmask={(on) =>
          onUnmask(
            on && diff.maskedSince
              ? { shownAt: diff.maskedSince.at, previewId: diff.previewId }
              : false,
          )
        }
        erasedBoxId={boxIds.erased}
        erased={ticked.erased}
        onErased={(value) => tick('erased', value)}
      />

      {writes && shown && (
        <div className="flex flex-col gap-1.5">
          <RemovalAutomationView
            testId="checkpoint-preview-automation"
            org={orgName}
            targetOrgId={org.id}
            words={AUTOMATION_WORDS}
            shown={shown}
            error={null}
            reading={readingAgain}
            onReadAgain={onReadAgain}
            {...(muteBox ? { after: muteBox(muteOffer, mute, onMute) } : {})}
          />
          {emailsSent && emailsSent.length > 0 && <Emails emails={emailsSent} orgName={orgName} />}
          {/* Said whether or not anything else sends: a package's flow is never read. */}
          {emailsUncounted !== undefined && (
            <p data-testid="checkpoint-preview-emails-uncounted">
              {t('checkpoint.preview.emails.uncounted', {
                org: orgName,
                reason: emailsUncounted,
              })}
            </p>
          )}
          {automationFound && (
            <Box
              id={boxIds.automation}
              checked={ticked.automation}
              onChange={(value) => tick('automation', value)}
              label={boxLabels.automation}
              testId="checkpoint-preview-accept-automation"
            />
          )}
        </div>
      )}

      {/* Apart from what fires: the automation's box lets it run, and never
          lets the org send its emails out. */}
      {writes && emailsAsk.verdict !== 'none' && (
        <div className="flex flex-col gap-1.5" data-testid="checkpoint-preview-emails-out">
          <RewindDeliverability
            ask={emailsAsk}
            reading={deliverability?.reading}
            orgName={orgName}
            testId="checkpoint-preview-deliverability"
          />
          {emailsAsked && (
            <Box
              id={boxIds.emails}
              checked={ticked.emails}
              onChange={(value) => tick('emails', value)}
              label={boxLabels.emails}
              testId="checkpoint-preview-accept-emails"
            />
          )}
        </div>
      )}

      {writes && (
        <div className="flex flex-col gap-1">
          <p data-testid="checkpoint-preview-cost">
            {t('checkpoint.preview.cost', {
              time: formatDurationSec(roughSeconds(estimate.seconds)),
              requests: formatNumber(estimate.apiRequests),
              left: formatNumber(estimate.apiRequestsLeft),
            })}
          </p>
          <p data-testid="checkpoint-preview-journal">
            {t('checkpoint.preview.journal', {
              date: formatDate(rewindUndoEnds(Date.now(), checkpoint.expiresAt)),
            })}
          </p>
          {counted.objects.some((object) => object.toGiveBack.records > 0) && (
            <p data-testid="checkpoint-preview-meanwhile">
              {t('checkpoint.preview.meanwhile', { org: orgName })}
            </p>
          )}
        </div>
      )}

      {writesAny && onRewind && (
        <div className="flex flex-col items-start gap-1.5">
          <Button
            variant="danger"
            onClick={rewind}
            disabled={!canRewind}
            aria-describedby={rewindNeeds !== null ? rewindNeedsId : undefined}
            data-testid="checkpoint-preview-rewind"
          >
            {t('checkpoint.preview.rewind', { org: orgName })}
          </Button>
          {rewindNeeds !== null && (
            <div id={rewindNeedsId} data-testid="checkpoint-preview-rewind-needs">
              {rewindNeeds}
            </div>
          )}
        </div>
      )}

      <DangerConfirm
        open={confirming !== null}
        onClose={() => setConfirming(null)}
        onConfirm={confirmed}
        title={
          selecting
            ? t('checkpoint.preview.confirm.titleObjects', {
                objects: listWords(picks, t),
                org: orgName,
                name: checkpoint.name,
              })
            : t('checkpoint.preview.confirm.title', { org: orgName, name: checkpoint.name })
        }
        description={confirmDescription(
          t,
          counted,
          orgName,
          takenFrom,
          settings,
          org.username,
          selecting
            ? {
                objects: picks,
                deletesAgain: plan ? deletedAgain(plan).length > 0 : false,
                goesWith: plan ? goneWith(plan).length > 0 : false,
              }
            : undefined,
          platformRows
            .filter((line) => line.outside === DUPLICATE_SET_OBJECT)
            .reduce((sum, line) => sum + line.count, 0),
        )}
        confirmText={orgName}
      />
    </div>
  );
};

/**
 * The custom settings a checkpoint keeps, by name: their rows are the org's
 * configuration, which a rewind sets back as the checkpoint holds them.
 */
function customSettingsOf(checkpoint: Pick<OrgCheckpoint, 'objects'>): ReadonlySet<string> {
  return new Set(
    checkpoint.objects
      .filter((object) => object.customSetting !== undefined)
      .map((object) => object.objectApiName),
  );
}

/** The rows of custom settings a rewind writes: deletes, gives back, brings back or makes again. */
function settingRowsWritten(diff: RewindDiff, settings: ReadonlySet<string>): number {
  return diff.objects
    .filter((object) => settings.has(object.objectApiName))
    .map(rowOf)
    .reduce(
      (sum, row) => sum + row.toDelete + row.toGiveBack + row.toBringBack + row.toRecreate,
      0,
    );
}

/**
 * What the typed confirmation of a rewind of some objects says it does to
 * the others: nothing; delete again what comes back with a record it brings
 * back; delete what goes with a record it deletes; or both.
 */
function othersKeyOf(limited: { deletesAgain: boolean; goesWith: boolean }): string {
  if (limited.deletesAgain && limited.goesWith) {
    return 'checkpoint.preview.confirm.othersDeletedAgainAndGoWith';
  }
  if (limited.deletesAgain) return 'checkpoint.preview.confirm.othersDeletedAgain';
  if (limited.goesWith) return 'checkpoint.preview.confirm.othersGoWith';
  return 'checkpoint.preview.confirm.othersLeft';
}

/**
 * What the typed confirmation of a rewind says it does: to what moment it
 * returns the org, and only the parts of it that apply — the records it
 * deletes, gives back, brings back and makes again, those it brings back
 * for a moment to delete again, and the links between files and records it
 * removes, puts back or gives their sharing back — whoever made the changes;
 * then, of those records, the rows of custom settings: configuration, which
 * the user named at the take, and which the rewind sets back too; and, read
 * object by object, what its deletions take along that `user` can't see,
 * which no number counts. A rewind of some objects names them, and says what
 * it does to the others (`othersKeyOf`). The duplicate record sets it
 * deletes with what goes along outside the checkpoint (`sets`) are said with
 * what an undo leaves of them: Salesforce brings a deleted set back without
 * its items.
 */
function confirmDescription(
  t: TFunction,
  diff: RewindDiff,
  orgName: string,
  takenFrom: string,
  settings: ReadonlySet<string>,
  user: string,
  limited?: { objects: readonly string[]; deletesAgain: boolean; goesWith: boolean },
  sets = 0,
): string {
  const totals = rewindTotals(diff);
  const parts: Array<[count: number, key: string]> = [
    [totals.toDelete, 'checkpoint.preview.confirm.delete'],
    [totals.toGiveBack, 'checkpoint.preview.confirm.giveBack'],
    [totals.toBringBack, 'checkpoint.preview.confirm.bringBack'],
    // Those Salesforce will refuse are not made: said under the records to make again.
    [totals.toRecreate - remadeRefused(diff.objects), 'checkpoint.preview.confirm.recreate'],
    [carriersTotal(diff), 'checkpoint.preview.confirm.carriers'],
    [linkWrites(diff), 'checkpoint.preview.confirm.links'],
  ];
  const changes = parts
    .filter(([count]) => count > 0)
    .map(([count, key]) => t(key, { count, formatted: formatNumber(count) }));
  const description = limited
    ? t('checkpoint.preview.confirm.descriptionObjects', {
        objects: listWords(limited.objects, t),
        org: orgName,
        date: takenFrom,
        changes: listWords(changes, t),
      })
    : t('checkpoint.preview.confirm.description', {
        org: orgName,
        date: takenFrom,
        changes: listWords(changes, t),
      });
  const rows = settingRowsWritten(diff, settings);
  const unseen = unseenChildren(diff);
  return [
    description,
    ...(limited ? [t(othersKeyOf(limited))] : []),
    ...(rows > 0
      ? [
          t('checkpoint.preview.confirm.customSettings', {
            count: rows,
            formatted: formatNumber(rows),
          }),
        ]
      : []),
    ...(unseen.length > 0
      ? [t('checkpoint.preview.confirm.unseen', { user, children: listWords(unseen, t) })]
      : []),
    ...(sets > 0
      ? [
          t('checkpoint.preview.confirm.duplicateSets', {
            count: sets,
            formatted: formatNumber(sets),
          }),
        ]
      : []),
  ].join(' ');
}

/** A box the user ticks to accept what the preview names. */
const Box: React.FC<{
  /** Its input's id, for a box the line under Rewind can take the keyboard to. */
  id?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  testId: string;
}> = ({ id, checked, onChange, label, testId }) => (
  <label className="flex items-start gap-2 text-xs font-medium">
    <input
      id={id}
      type="checkbox"
      checked={checked}
      onChange={(event) => onChange(event.target.checked)}
      data-testid={testId}
    />
    <span>{label}</span>
  </label>
);

/** The preview's three numbers: to delete, to restore the values of, to undelete. */
const Numbers: React.FC<{ diff: RewindDiff }> = ({ diff }) => {
  const { t } = useTranslation();
  const totals = rewindTotals(diff);
  const numbers = [
    {
      key: 'checkpoint.preview.toDelete',
      hint: 'checkpoint.preview.toDeleteHint',
      count: totals.toDelete,
      testId: 'delete',
    },
    {
      key: 'checkpoint.preview.toGiveBack',
      hint: 'checkpoint.preview.toGiveBackHint',
      count: totals.toGiveBack,
      testId: 'give-back',
    },
    {
      key: 'checkpoint.preview.toBringBack',
      hint: 'checkpoint.preview.toBringBackHint',
      count: totals.toBringBack,
      testId: 'bring-back',
    },
    // Only when some are: most rewinds bring everything back from the bin.
    ...(totals.toRecreate > 0
      ? [
          {
            key: 'checkpoint.preview.toRecreate',
            hint: 'checkpoint.preview.toRecreateHint',
            count: totals.toRecreate,
            testId: 'recreate',
          },
        ]
      : []),
  ];
  return (
    <ul className="flex flex-wrap gap-2" data-testid="checkpoint-preview-numbers">
      {numbers.map((number) => (
        <li
          key={number.key}
          className="flex min-w-32 flex-1 flex-col rounded-sm border border-subtle p-2"
        >
          <span
            className="text-base font-semibold"
            data-testid={`checkpoint-preview-number-${number.testId}`}
          >
            {t(number.key, { count: number.count, formatted: formatNumber(number.count) })}
          </span>
          <span className="text-text-secondary">{t(number.hint)}</span>
        </li>
      ))}
    </ul>
  );
};

/**
 * Who last changed the records a rewind deletes or gives back, and who
 * worked in the org in the hour before the preview read it: a tester who
 * signs in as the user the rewind writes as cannot be told from the rewind.
 */
const People: React.FC<{ diff: RewindDiff; checkpoint: OrgCheckpoint; org: SalesforceOrg }> = ({
  diff,
  checkpoint,
  org,
}) => {
  const { t } = useTranslation();
  const orgName = orgDisplayName(org);
  const changers = lastChangers(diff);
  const active = diff.activeLastHour.map((userId) => diff.userNames[userId] ?? userId);
  const sharedUser = diff.activeLastHour.includes(checkpoint.takenBy.userId);
  if (changers.length === 0 && active.length === 0) return null;
  // "Alice Martin 120" was a name and a number, which no noun followed: the
  // number read as part of the name.
  const people = changers
    .map(({ name, userId, count: changed }) => {
      const formatted = formatNumber(changed);
      return t('checkpoint.preview.person', { name: name ?? userId, count: changed, formatted });
    })
    .join(' · ');
  return (
    <div className="flex flex-col gap-1">
      {changers.length > 0 && (
        <p data-testid="checkpoint-preview-last-changed">
          {t('checkpoint.preview.lastChangedBy', { people })}
        </p>
      )}
      {active.length > 0 && (
        <p data-testid="checkpoint-preview-active">
          {t('checkpoint.preview.activeLastHour', { org: orgName, people: listWords(active, t) })}
        </p>
      )}
      {sharedUser && (
        <p data-testid="checkpoint-preview-shared-user">
          {t('checkpoint.preview.sharedUser', { user: org.username })}
        </p>
      )}
    </div>
  );
};

/** Props for the preview's table. */
interface ObjectTableProps {
  /** The whole diff: a row for each of its objects, ticked or not. */
  diff: RewindDiff;
  /** What the rewind writes: its numbers are each row's. */
  counted: RewindDiff;
  settings: ReadonlySet<string>;
  /** The objects left unticked in the Rewind column; the column is offered with {@link onPick}. */
  unticked?: readonly string[];
  /** Tick an object for the rewind, or untick it. */
  onPick?: (objectApiName: string, picked: boolean) => void;
}

/**
 * Object by object: what a rewind deletes, gives back, brings back, makes
 * again and cannot take back; a custom setting named as one, configuration. With
 * a Rewind column, every object ticked to begin with, each object can be
 * left out of the rewind: its row then says it is not rewound, and its
 * numbers are what the rewind of the others does to it — nothing, or the
 * records made since it deletes again with a record it brings back.
 */
const ObjectTable: React.FC<ObjectTableProps> = ({
  diff,
  counted,
  settings,
  unticked = [],
  onPick,
}) => {
  const { t } = useTranslation();
  const rewindHeaderId = useId();
  const nameId = useId();
  const writtenTo = new Map(counted.objects.map((object) => [object.objectApiName, object]));
  const rows = diff.objects.map((object): RewindRow => {
    const written = writtenTo.get(object.objectApiName);
    return written
      ? rowOf(written)
      : {
          objectApiName: object.objectApiName,
          toDelete: 0,
          toGiveBack: 0,
          toBringBack: 0,
          toRecreate: 0,
          cannotUndo: 0,
        };
  });
  // A column of its own only when the rewind makes any record again.
  const remakes = rows.some((row) => row.toRecreate > 0);
  const cell = 'py-1 pr-3';
  const header = `${cell} font-medium text-text-secondary`;
  const number = `${cell} text-right tabular-nums`;
  return (
    <table className="w-full text-xs" data-testid="checkpoint-preview-table">
      <caption className="sr-only">{t('checkpoint.preview.table.caption')}</caption>
      <thead>
        <tr className="border-b border-subtle">
          <th scope="col" className={`${header} text-left`}>
            {t('checkpoint.preview.table.object')}
          </th>
          <th scope="col" className={`${header} text-right`}>
            {t('checkpoint.preview.table.delete')}
          </th>
          <th scope="col" className={`${header} text-right`}>
            {t('checkpoint.preview.table.giveBack')}
          </th>
          <th scope="col" className={`${header} text-right`}>
            {t('checkpoint.preview.table.bringBack')}
          </th>
          {remakes && (
            <th scope="col" className={`${header} text-right`}>
              {t('checkpoint.preview.table.recreate')}
            </th>
          )}
          <th scope="col" className={`${header} text-right`}>
            {t('checkpoint.preview.table.cannotUndo')}
          </th>
          {onPick && (
            <th scope="col" id={rewindHeaderId} className={`${header} text-center`}>
              {t('checkpoint.preview.table.rewind')}
            </th>
          )}
        </tr>
      </thead>
      <tbody>
        {rows.map((row, at) => {
          const left = unticked.includes(row.objectApiName);
          return (
            <tr
              key={row.objectApiName}
              className="border-b border-subtle last:border-0"
              data-testid={`checkpoint-preview-row-${row.objectApiName}`}
            >
              <th scope="row" className={`${cell} text-left font-mono font-normal break-all`}>
                <span id={`${nameId}-${at}`}>{row.objectApiName}</span>
                {settings.has(row.objectApiName) && (
                  <span
                    className="block font-sans text-text-secondary"
                    data-testid={`checkpoint-preview-setting-${row.objectApiName}`}
                  >
                    {t('checkpoint.preview.table.customSetting')}
                  </span>
                )}
                {left && (
                  <span
                    className="block font-sans text-text-secondary"
                    data-testid={`checkpoint-preview-not-rewound-${row.objectApiName}`}
                  >
                    {t('checkpoint.preview.table.notRewound')}
                  </span>
                )}
              </th>
              <td className={number}>{formatNumber(row.toDelete)}</td>
              <td className={number}>{formatNumber(row.toGiveBack)}</td>
              <td className={number}>{formatNumber(row.toBringBack)}</td>
              {remakes && <td className={number}>{formatNumber(row.toRecreate)}</td>}
              <td className={number}>{formatNumber(row.cannotUndo)}</td>
              {onPick && (
                <td className={`${cell} text-center`}>
                  {/* Named by its column and its object, as the row reads. */}
                  <input
                    type="checkbox"
                    checked={!left}
                    onChange={(event) => onPick(row.objectApiName, event.target.checked)}
                    aria-labelledby={`${rewindHeaderId} ${nameId}-${at}`}
                    data-testid={`checkpoint-preview-pick-${row.objectApiName}`}
                  />
                </td>
              )}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
};

/** Props for what a rewind of some objects would do and leave. */
interface SelectionProps {
  /** The objects ticked, in the checkpoint's reading order. */
  picks: readonly string[];
  /** The objects of the table: those a dependency can be ticked among. */
  rows: readonly string[];
  /** The plan of what is ticked, once the extension answered it. */
  plan: RewindSelectionPlan | null;
  /** The plan of what is ticked is being asked for. */
  planning: boolean;
  error: string | null;
  errorCode: string | null;
  onRetry: () => void;
  /** Tick an object a record ticked needs. */
  onAdd: (objectApiName: string) => void;
  /** Whether the rewind of what is ticked writes anything. */
  writes: boolean;
  /**
   * The box that accepts deleting the records of objects not ticked made
   * since under a record the rewind deletes, when no other box offers it.
   */
  outsideBox?: { checked: boolean; onChange: (checked: boolean) => void };
}

/**
 * What a rewind limited to the objects ticked would do and leave, as its own
 * plan says it: the objects it is limited to, and that the others are left
 * as they are; what it deletes again of the others, and what of them goes
 * with a record it deletes; the records of the objects ticked it leaves, by
 * why; the objects those need, each with a button that ticks it; and that a
 * lookup of another object to a record it deletes is emptied by Salesforce.
 */
const Selection: React.FC<SelectionProps> = ({
  picks,
  rows,
  plan,
  planning,
  error,
  errorCode,
  onRetry,
  onAdd,
  writes,
  outsideBox,
}) => {
  const { t } = useTranslation();
  const headingId = useId();
  const objects = listWords(picks, t);
  const counted = (count: number): { count: number; formatted: string } => ({
    count,
    formatted: formatNumber(count),
  });
  const lines: Array<{ id: string; text: string }> = plan
    ? [
        ...deletedAgain(plan).map((again) => ({
          id: `again-${again.objectApiName}`,
          text: t('checkpoint.preview.selection.deletedAgain', {
            ...counted(again.records),
            object: again.objectApiName,
          }),
        })),
        ...goneWith(plan).map((along) => ({
          id: `with-${along.objectApiName}`,
          text: t('checkpoint.preview.selection.goneWith', {
            ...counted(along.records),
            object: along.objectApiName,
          }),
        })),
        ...plan.left.map((entry) => ({
          id: `left-${entry.objectApiName}-${entry.reason}`,
          text: t(SELECTION_LEFT_KEYS[entry.reason], {
            ...counted(entry.count),
            object: entry.objectApiName,
          }),
        })),
        ...(deletesPicked(plan)
          ? [{ id: 'lookups', text: t('checkpoint.preview.selection.lookupsEmptied') }]
          : []),
      ]
    : [];
  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-1.5"
      data-testid="checkpoint-preview-selection"
    >
      <h3 id={headingId} className="text-sm font-semibold">
        {picks.length > 0
          ? t('checkpoint.preview.selection.title', { objects })
          : t('checkpoint.preview.selection.noneTitle')}
      </h3>
      {picks.length > 0 ? (
        <p>
          {t(
            plan && deletedAgain(plan).length + goneWith(plan).length > 0
              ? 'checkpoint.preview.selection.limitedBut'
              : 'checkpoint.preview.selection.limited',
          )}
        </p>
      ) : (
        <p role="status" data-testid="checkpoint-preview-selection-none">
          {t('checkpoint.preview.selection.none')}
        </p>
      )}
      {planning && (
        <p
          ref={keyboardGoesOn}
          role="status"
          tabIndex={-1}
          className="text-text-secondary focus:outline-hidden"
          data-testid="checkpoint-preview-selection-planning"
        >
          {t('checkpoint.preview.selection.planning', { objects })}
        </p>
      )}
      {error !== null && (
        <div className="flex flex-col items-start gap-2">
          <ErrorBanner
            message={error}
            code={errorCode}
            data-testid="checkpoint-preview-selection-error"
          />
          <Button
            ref={keyboardGoesOn}
            variant="secondary"
            size="sm"
            onClick={onRetry}
            data-testid="checkpoint-preview-selection-retry"
          >
            {t('common.retry')}
          </Button>
        </div>
      )}
      {lines.length > 0 && (
        <ul className="ml-4 list-disc" data-testid="checkpoint-preview-selection-lines">
          {lines.map((line) => (
            <li key={line.id} data-testid={`checkpoint-preview-selection-${line.id}`}>
              {line.text}
            </li>
          ))}
        </ul>
      )}
      {plan && plan.needs.length > 0 && (
        <ul className="flex flex-col gap-1" data-testid="checkpoint-preview-selection-needs">
          {plan.needs.map((need) => (
            <li
              key={need.objectApiName}
              className="flex flex-wrap items-center gap-2"
              data-testid={`checkpoint-preview-needs-${need.objectApiName}`}
            >
              <span>
                {t('checkpoint.preview.selection.needs', {
                  ...counted(need.records),
                  object: need.objectApiName,
                })}
              </span>
              {rows.includes(need.objectApiName) && (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => onAdd(need.objectApiName)}
                  data-testid={`checkpoint-preview-add-${need.objectApiName}`}
                >
                  {t('checkpoint.preview.selection.add', { object: need.objectApiName })}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {outsideBox && (
        <Box
          checked={outsideBox.checked}
          onChange={outsideBox.onChange}
          label={t('checkpoint.preview.selection.acceptOutside')}
          testId="checkpoint-preview-accept-outside-unpicked"
        />
      )}
      {plan && !writes && (
        <p data-testid="checkpoint-preview-selection-writes-nothing">
          {t('checkpoint.preview.selection.writesNothing')}
        </p>
      )}
    </section>
  );
};

/**
 * What each object's numbers hold beyond the table, and the objects whose
 * fields the preview did not describe, nothing having moved in them: only the
 * lines that apply.
 */
const Details: React.FC<{ diff: RewindDiff }> = ({ diff }) => {
  const { t } = useTranslation();
  const notChecked = diff.fieldsNotChecked ?? 0;
  const lines = [
    ...diff.objects.flatMap((object) =>
      DETAIL_LINES.flatMap(({ key, count }) => {
        const n = count(object);
        return n > 0
          ? [
              {
                id: `${object.objectApiName}-${key}`,
                text: t(key, {
                  count: n,
                  formatted: formatNumber(n),
                  object: object.objectApiName,
                }),
              },
            ]
          : [];
      }),
    ),
    ...(notChecked > 0
      ? [
          {
            id: 'fieldsNotChecked',
            text: t('checkpoint.preview.detail.fieldsNotChecked', {
              count: notChecked,
              formatted: formatNumber(notChecked),
            }),
          },
        ]
      : []),
  ];
  if (lines.length === 0) return null;
  return (
    <ul className="ml-4 list-disc" data-testid="checkpoint-preview-details">
      {lines.map((line) => (
        <li key={line.id}>{line.text}</li>
      ))}
    </ul>
  );
};

/** The objects the preview could not read: never read as unchanged, so a rewind leaves them as they are. */
const Unread: React.FC<{ diff: RewindDiff }> = ({ diff }) => {
  const { t } = useTranslation();
  const headingId = useId();
  if (diff.unread.length === 0) return null;
  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-1"
      data-testid="checkpoint-preview-unread"
    >
      <h3 id={headingId} className="text-sm font-semibold text-status-warning">
        {t('checkpoint.preview.unread', {
          count: diff.unread.length,
          formatted: formatNumber(diff.unread.length),
        })}
      </h3>
      <ul className="ml-4 list-disc">
        {diff.unread.map((object) => (
          <li key={object.objectApiName}>
            <span className="font-mono">{object.objectApiName}</span>
            {' — '}
            <RefusedText text={object.reason} />
          </li>
        ))}
      </ul>
    </section>
  );
};

/**
 * What a rewind of a checkpoint that holds files does to the links between
 * its files and its records, and what it leaves of the org's files, only the
 * lines that apply: the links it removes, puts back and gives their sharing
 * back; the files added or deleted since that no record of the checkpoint
 * links to, left as they are; the file storage the files it brings back take
 * against what the org has left, and what Undo would take again; and what the
 * user cannot see without Query All Files. The files it deletes, brings back
 * and gives their fields back are in the table, as `ContentDocument`.
 */
const Files: React.FC<{ diff: RewindDiff; orgName: string; username: string }> = ({
  diff,
  orgName,
  username,
}) => {
  const { t } = useTranslation();
  const headingId = useId();
  const files = diff.files;
  if (files === undefined) return null;
  const counted = (key: string, count: number, extra: Record<string, string> = {}): string =>
    t(key, { count, formatted: formatNumber(count), ...extra });
  const back = filesBroughtBack(diff);
  const { storage } = files;
  const lines: Array<{ id: string; text: string }> = [
    ...(files.unlink > 0
      ? [{ id: 'unlink', text: counted('checkpoint.preview.files.unlink', files.unlink) }]
      : []),
    ...(files.relink > 0
      ? [{ id: 'relink', text: counted('checkpoint.preview.files.relink', files.relink) }]
      : []),
    // The org refuses to change the sharing type of a link to an account: a
    // link of which only that changed is named once the rewind is through.
    ...(files.updateLinks > 0
      ? [
          {
            id: 'update-links',
            text:
              counted('checkpoint.preview.files.updateLinks', files.updateLinks) +
              ' ' +
              t('checkpoint.preview.files.shareTypeFixed'),
          },
        ]
      : []),
    ...(files.outsideAdded > 0
      ? [
          {
            id: 'outside-added',
            text: counted('checkpoint.preview.files.outsideAdded', files.outsideAdded),
          },
        ]
      : []),
    ...(files.outsideDeleted > 0
      ? [
          {
            id: 'outside-deleted',
            text: counted('checkpoint.preview.files.outsideDeleted', files.outsideDeleted),
          },
        ]
      : []),
    ...(back > 0 && storage.bringBack > 0
      ? [
          {
            id: 'storage',
            text:
              storage.remaining === undefined
                ? counted('checkpoint.preview.files.storageUnsaid', back, {
                    size: formatFileSize(storage.bringBack),
                    org: orgName,
                  })
                : counted('checkpoint.preview.files.storage', back, {
                    size: formatFileSize(storage.bringBack),
                    remaining: formatFileSize(storage.remaining),
                    org: orgName,
                  }),
          },
        ]
      : []),
    ...(storage.undo > 0
      ? [
          {
            id: 'undo-storage',
            text: t('checkpoint.preview.files.undoStorage', {
              size: formatFileSize(storage.undo),
            }),
          },
        ]
      : []),
    ...(files.blindSpot
      ? [{ id: 'blind-spot', text: t('checkpoint.preview.files.blindSpot', { user: username }) }]
      : []),
  ];
  if (lines.length === 0) return null;
  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-1"
      data-testid="checkpoint-preview-files"
    >
      <h3 id={headingId} className="text-sm font-semibold">
        {t('checkpoint.preview.files.title')}
      </h3>
      <ul className="ml-4 list-disc">
        {lines.map((line) => (
          <li key={line.id} data-testid={`checkpoint-preview-files-${line.id}`}>
            {line.text}
          </li>
        ))}
      </ul>
    </section>
  );
};

/**
 * What a rewind cannot undo, only the lines that apply: records the recycle
 * bin no longer holds and the like, by reason; the fields deleted, hidden
 * from `user` by field-level security, either of the two, added or changed
 * since; and, when the rewind writes anything, what the org keeps itself,
 * what already left it, and its metadata.
 */
const CannotUndo: React.FC<{
  diff: RewindDiff;
  orgName: string;
  /** The user the preview read the org as: who field-level security hides a field from. */
  user: string;
  writes: boolean;
  /**
   * Whether the checkpoint holds files, which `diff` does not say when it is
   * of a rewind of some objects that leaves the files out.
   */
  holdsFiles: boolean;
}> = ({ diff, orgName, user, writes, holdsFiles }) => {
  const { t } = useTranslation();
  const headingId = useId();
  const field = (object: string, name: string): string => `${object}.${name}`;
  const removed = diff.objects.flatMap((object) =>
    (object.schemaDrift?.removed ?? []).map((name) => field(object.objectApiName, name)),
  );
  // Gone from the describe as a deleted field is, but still there: Deleted
  // Fields gives nothing back, an access given does.
  const hidden = diff.objects.flatMap((object) =>
    (object.schemaDrift?.hidden ?? []).map((name) => field(object.objectApiName, name)),
  );
  const uncertain = diff.objects.flatMap((object) =>
    (object.schemaDrift?.uncertain?.fields ?? []).map((name) => field(object.objectApiName, name)),
  );
  const added = diff.objects.flatMap((object) =>
    (object.schemaDrift?.added ?? []).map((name) => field(object.objectApiName, name)),
  );
  const changed = diff.objects.flatMap((object) =>
    (object.schemaDrift?.changed ?? []).map((name) => field(object.objectApiName, name)),
  );
  const lines: Array<{ id: string; text: string }> = [
    ...cannotUndoLines(diff).map((line) => ({
      id: line.reason,
      text: t(CANNOT_UNDO_KEYS[line.reason], {
        count: line.count,
        formatted: formatNumber(line.count),
        objects: listWords(line.objects, t),
      }),
    })),
    ...removed.map((name) => ({
      id: `removed-${name}`,
      text: t('checkpoint.preview.cannot.fieldRemoved', { field: name }),
    })),
    ...hidden.map((name) => ({
      id: `hidden-${name}`,
      text: t('checkpoint.preview.cannot.fieldHidden', { field: name, user }),
    })),
    ...uncertain.map((name) => ({
      id: `uncertain-${name}`,
      text: t('checkpoint.preview.cannot.fieldRemovedOrHidden', {
        field: name,
        org: orgName,
        user,
      }),
    })),
    ...(added.length > 0
      ? [
          {
            id: 'added',
            text: t('checkpoint.preview.cannot.fieldsAdded', {
              count: added.length,
              fields: listWords(added, t),
            }),
          },
        ]
      : []),
    ...(changed.length > 0
      ? [
          {
            id: 'changed',
            text: t('checkpoint.preview.cannot.fieldsChanged', {
              count: changed.length,
              fields: listWords(changed, t),
            }),
          },
        ]
      : []),
    ...(writes
      ? [
          { id: 'computed', text: t('checkpoint.preview.cannot.computed') },
          { id: 'left', text: t('checkpoint.preview.cannot.leftTheOrg', { org: orgName }) },
          { id: 'metadata', text: t('checkpoint.preview.cannot.metadata') },
          // A checkpoint taken before files were held, or whose scope left
          // them out, rewinds as SandForge 1.69 did: what was attached since
          // stays.
          ...(!holdsFiles
            ? [{ id: 'filesNotHeld', text: t('checkpoint.preview.cannot.filesNotHeld') }]
            : []),
        ]
      : []),
  ];
  if (lines.length === 0) return null;
  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-1"
      data-testid="checkpoint-preview-cannot"
    >
      <h3 id={headingId} className="text-sm font-semibold">
        {t('checkpoint.preview.cannot.title')}
      </h3>
      <ul className="ml-4 list-disc">
        {lines.map((line) => (
          <li key={line.id} data-testid={`checkpoint-preview-cannot-${line.id}`}>
            {line.text}
          </li>
        ))}
      </ul>
    </section>
  );
};

/**
 * Whether a line of what goes along outside the checkpoint is of files the
 * rewind deletes that are attached outside it too: their links to a library,
 * a group or a record of another object, which their deletion takes along.
 */
function isFileShared(
  line: Pick<ReturnType<typeof outsideLines>[number], 'objectApiName' | 'outside'>,
): boolean {
  return line.objectApiName === FILE_OBJECT && line.outside === FILE_LINK_OBJECT;
}

/** Props for what a rewind's deletions take along outside the checkpoint. */
interface OutsideBoxProps {
  lines: ReturnType<typeof outsideLines>;
  /** A checkpoint of picked objects: they go only once their box is ticked. */
  picked: boolean;
  checked: boolean;
  onChange: (checked: boolean) => void;
}

/**
 * The records outside the checkpoint created under records a rewind deletes,
 * that go with them. A checkpoint of everything people work in takes them
 * along; one of picked objects only once they are accepted, and keeps their
 * parents otherwise.
 */
const OutsideBox: React.FC<OutsideBoxProps> = ({ lines, picked, checked, onChange }) => {
  const { t } = useTranslation();
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-1.5"
      data-testid="checkpoint-preview-outside"
    >
      <h3 id={headingId} className="text-sm font-semibold">
        {t('checkpoint.preview.outside.title')}
      </h3>
      <ul className="ml-4 list-disc">
        {lines.map((line) => {
          const parents = t('checkpoint.preview.outside.parents', {
            count: line.parents,
            formatted: formatNumber(line.parents),
            object: line.objectApiName,
          });
          return (
            <li
              key={`${line.objectApiName}-${line.outside}`}
              data-testid={`checkpoint-preview-outside-${line.objectApiName}-${line.outside}`}
            >
              {/* A file to delete attached outside the checkpoint too leaves
                  it as well: its links there are what goes along, said as
                  the file's, not as records created under it. */}
              {isFileShared(line)
                ? t('checkpoint.preview.outside.files', {
                    count: line.parents,
                    formatted: formatNumber(line.parents),
                    links: t('checkpoint.take.fileLinks', {
                      count: line.count,
                      formatted: formatNumber(line.count),
                    }),
                  })
                : t('checkpoint.preview.outside.line', {
                    count: line.count,
                    formatted: formatNumber(line.count),
                    outside: line.outside,
                    parents,
                  })}
            </li>
          );
        })}
      </ul>
      {picked ? (
        <>
          <Box
            checked={checked}
            onChange={onChange}
            label={t('checkpoint.preview.outside.accept')}
            testId="checkpoint-preview-accept-outside"
          />
          {!checked && (
            <p className="text-text-secondary" data-testid="checkpoint-preview-outside-otherwise">
              {t('checkpoint.preview.outside.otherwise')}
            </p>
          )}
        </>
      ) : (
        <p className="text-text-secondary">{t('checkpoint.preview.outside.everything')}</p>
      )}
    </section>
  );
};
