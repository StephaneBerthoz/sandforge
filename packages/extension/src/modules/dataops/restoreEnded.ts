import type {
  DataOpsRollbackResponse,
  RestoreBroken,
  RestoreEndedShort,
  RestoreLeftMasked,
  RestoreNotice,
  RestoreShortObject,
} from '@sandforge/shared';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { firstRefusal } from './changedMeanwhile.js';

/** The counts of a restore, as its answer carries them. */
type RestoreTotals = Required<
  Pick<DataOpsRollbackResponse['payload'], 'totalRestored' | 'totalFailed' | 'totalUnchanged'>
>;

/** What a restore came to beside its counts. */
export interface RestoreEnding {
  /** Whether a Stop ended it before every batch was written. */
  cancelled: boolean;
  /** Of the rows not put back, those left as someone changed them while their update waited. */
  changedMeanwhile?: number;
  /** The first refusals, in the org's words. */
  errors: ReadonlyArray<{ objectApiName: string; message: string }>;
  /** The objects its backup held only part of. */
  shortfall: readonly RestoreShortObject[];
  /** The values the org no longer takes, as the answer lists them. */
  valuesRefused?: DataOpsRollbackResponse['payload']['valuesRefused'];
  /** Whether its page lists records changed since, set again by the org, or not read back. */
  leftRecords: boolean;
  /** Whether the masking the backup is of still counts. */
  maskingCounts: boolean;
  /** What it put back that stays masked until other slices follow. */
  leftMasked?: RestoreLeftMasked;
  /** Of each object, the records it took for what an update of the Sync run wrote late. */
  landedLate: NonNullable<RestoreEndedShort['landedLate']>;
  /** Of each object, the records it kept for a job of the Sync run it could not read back. */
  keptLate: NonNullable<RestoreEndedShort['keptLate']>;
  /** What else it says, by the codes of the notifications that say it alone; none for nothing. */
  notices: ReadonlyArray<Partial<RestoreNotice>>;
}

/** The notices that say something: what left nothing has no code. */
const noticesLeft = (notices: RestoreEnding['notices']): RestoreNotice[] =>
  notices.flatMap(({ code, params = {} }) => (code === undefined ? [] : [{ code, params }]));

/**
 * The error that broke a restore, or an erasure, part way, with what it had
 * told or written before: as it came when it had nothing to say.
 *
 * @param sentences - What it has to say, as the log has it; an empty one for nothing.
 * @param notices - The same by code, for the page, which has what broke it apart.
 */
export function brokenPartWay(
  err: unknown,
  sentences: readonly string[],
  notices: RestoreEnding['notices'],
): { error: unknown; restoreBroken?: RestoreBroken } {
  const told = sentences.filter((sentence) => sentence !== '').join(' ');
  if (told === '') return { error: err };
  const said = extractErrorMessage(err);
  return {
    // Its cause says whose session ended, for the page to offer Reconnect.
    error: new Error(`${said.replace(/\.?$/, '.')} ${told}`, { cause: err }),
    restoreBroken: { said, notices: noticesLeft(notices) },
  };
}

/**
 * What the notification of a restore says, for the panel to say it in the
 * interface language: it showed the sentence of the log, the org's refusal at
 * the end of it.
 */
export function restoreEndedOf(
  org: string,
  totals: RestoreTotals,
  ending: RestoreEnding,
): RestoreEndedShort {
  const { cancelled, errors, shortfall, valuesRefused, leftRecords, maskingCounts } = ending;
  const { leftMasked, landedLate, keptLate, changedMeanwhile = 0 } = ending;
  const refusal = firstRefusal(errors);
  const notices = noticesLeft(ending.notices);
  const listed =
    totals.totalFailed > 0 ||
    shortfall.length > 0 ||
    valuesRefused !== undefined ||
    leftRecords ||
    maskingCounts;
  return {
    org,
    ...(cancelled ? { cancelled: true as const } : {}),
    written: totals.totalRestored,
    unchanged: totals.totalUnchanged,
    failed: totals.totalFailed - changedMeanwhile,
    ...(changedMeanwhile > 0 ? { changedMeanwhile } : {}),
    ...(refusal
      ? { refusal: { objectApiName: refusal.objectApiName, said: refusal.message } }
      : {}),
    ...(shortfall.length > 0 ? { shortfall: [...shortfall] } : {}),
    ...(valuesRefused
      ? {
          valuesRefused: {
            total: valuesRefused.total,
            fields: valuesRefused.fields.map(({ ids: _onThePage, ...value }) => value),
          },
        }
      : {}),
    ...(maskingCounts ? { maskingCounts: true as const } : {}),
    ...(listed ? { listed: true as const } : {}),
    ...(leftMasked ? { leftMasked } : {}),
    ...(landedLate.length > 0 ? { landedLate } : {}),
    ...(keptLate.length > 0 ? { keptLate } : {}),
    ...(notices.length > 0 ? { notices } : {}),
  };
}
