import React from 'react';
import { useTranslation } from 'react-i18next';
import type { CheckpointReplayChangedSince } from '@sandforge/shared';
import { dateTimeFormat, formatStoredDate } from '../../utils/formatters';
import { listWords } from '../../utils/listWords';

/** What DataOps masked and erased on this machine since, as the extension says it. */
export type ChangedSince = Pick<
  CheckpointReplayChangedSince,
  'maskedSince' | 'erasedSince' | 'erasedInTarget'
>;

/**
 * What the person accepts of it, each on its own box: when the last masking,
 * or erasure, of the list the box was ticked under ended. Another list, read
 * since, finds its box unticked.
 */
export interface SinceAcceptances {
  unmask?: string;
  erased?: string;
}

/** Nothing accepted: what an undo or a replay asks with until a box is ticked. */
export const NOTHING_ACCEPTED: SinceAcceptances = {};

/** When the last erasure it says ended, in either org: one box answers for both. */
function erasedAt({ erasedSince, erasedInTarget }: ChangedSince): string | undefined {
  const own = erasedSince?.at;
  const there = erasedInTarget?.at;
  if (own === undefined || there === undefined) return own ?? there;
  return Date.parse(there) > Date.parse(own) ? there : own;
}

/** Whether the box about what ended `at` is ticked for that very list; false with no list. */
function ticked(at: string | undefined, acceptedAt: string | undefined): boolean {
  return at !== undefined && at === acceptedAt;
}

/** Whether the box about what ended `at` was ticked for another list, and is unticked for it. */
function untickedSince(at: string | undefined, acceptedAt: string | undefined): boolean {
  return at !== undefined && acceptedAt !== undefined && at !== acceptedAt;
}

/**
 * Of what was accepted, what `since`, read again, no longer stands for: its
 * box is unticked, and says why. The rest is asked again.
 */
export function outdatedAcceptances(
  since: ChangedSince,
  accepted: SinceAcceptances,
): SinceAcceptances {
  return {
    ...(untickedSince(since.maskedSince?.at, accepted.unmask) ? { unmask: accepted.unmask } : {}),
    ...(untickedSince(erasedAt(since), accepted.erased) ? { erased: accepted.erased } : {}),
  };
}

/** Why a box the person ticked is no longer: a masking or an erasure ended since. */
export const BoxUnticked: React.FC<{ of: 'masked' | 'erased'; testId: string }> = ({
  of,
  testId,
}) => {
  const { t } = useTranslation();
  return (
    <p role="status" className="text-status-warning" data-testid={testId}>
      {of === 'masked'
        ? t('checkpoint.changedSince.maskedUnticked')
        : t('checkpoint.changedSince.erasedUnticked')}
    </p>
  );
};

/** Whether a box the undo or the replay is refused without is still unticked. */
export function sinceWaits(since: ChangedSince, accepted: SinceAcceptances): boolean {
  const masked = since.maskedSince?.at;
  const erased = erasedAt(since);
  return (
    (masked !== undefined && !ticked(masked, accepted.unmask)) ||
    (erased !== undefined && !ticked(erased, accepted.erased))
  );
}

/**
 * The acceptances as they are sent: of what was shown and ticked, nothing
 * else, each with the date of its list, past which the extension refuses.
 */
export function sinceAccepted(
  since: ChangedSince,
  accepted: SinceAcceptances,
): {
  acceptUnmask?: true;
  maskedShownAt?: string;
  acceptErased?: true;
  erasedShownAt?: string;
} {
  return {
    ...(ticked(since.maskedSince?.at, accepted.unmask)
      ? { acceptUnmask: true, maskedShownAt: accepted.unmask }
      : {}),
    ...(ticked(erasedAt(since), accepted.erased)
      ? { acceptErased: true, erasedShownAt: accepted.erased }
      : {}),
  };
}

/** Props for {@link ChangedSinceBoxes}. */
export interface ChangedSinceBoxesProps {
  since: ChangedSince;
  accepted: SinceAcceptances;
  onAccepted: (accepted: SinceAcceptances) => void;
  /** What each box says, in the words of what is asked: an undo's or a replay's. */
  words: {
    masked: (fields: string, at: string) => string;
    /** Of the fields an undo may bring back rather than would; a replay has none. */
    maskedMay?: (fields: string, at: string) => string;
    acceptUnmask: string;
    erased: (objects: string, at: string) => string;
    /** Of an erasure in the org a replay goes into; an undo has no other org. */
    erasedInTarget?: (objects: string, at: string) => string;
    acceptErased: string;
  };
  /** Leads the test ids. */
  testId: string;
  className?: string;
}

/**
 * What an undo or a replay would bring back from before a masking or an
 * erasure DataOps made since, each with the box it is refused without. Says
 * nothing when DataOps changed nothing it would bring back.
 */
export const ChangedSinceBoxes: React.FC<ChangedSinceBoxesProps> = ({
  since,
  accepted,
  onAccepted,
  words,
  testId,
  className = '',
}) => {
  const { t } = useTranslation();
  const { maskedSince, erasedSince, erasedInTarget } = since;
  const personErasedAt = erasedAt(since);
  const accept = (box: keyof SinceAcceptances, at: string, checked: boolean): void =>
    onAccepted({ ...accepted, [box]: checked ? at : undefined });
  const may = maskedSince?.mayComeBack ?? [];
  const sure = (maskedSince?.fields ?? []).filter((field) => !may.includes(field));
  /** When the last masking of `fields` ended: each has its own when the undo says so. */
  const maskedAt = (at: string, fields: readonly string[]): string => {
    const each = fields.map((field) => maskedSince?.maskedAt?.[field] ?? at);
    return when(each.reduce((last, one) => (Date.parse(one) > Date.parse(last) ? one : last)));
  };
  const when = (at: string): string =>
    formatStoredDate(at, (d) =>
      dateTimeFormat({ dateStyle: 'medium', timeStyle: 'short' }).format(d),
    ) ?? t('common.dateUnknown');

  return (
    <>
      {maskedSince && (
        <div
          className={`flex flex-col gap-1.5 ${className}`}
          data-testid={`${testId}-masked-since`}
        >
          {sure.length > 0 && (
            <p>{words.masked(listWords(sure, t), maskedAt(maskedSince.at, sure))}</p>
          )}
          {may.length > 0 && (
            <p>{words.maskedMay?.(listWords(may, t), maskedAt(maskedSince.at, may))}</p>
          )}
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              checked={ticked(maskedSince.at, accepted.unmask)}
              onChange={(event) => accept('unmask', maskedSince.at, event.target.checked)}
              data-testid={`${testId}-accept-unmask`}
            />
            <span>{words.acceptUnmask}</span>
          </label>
          {untickedSince(maskedSince.at, accepted.unmask) && (
            <BoxUnticked of="masked" testId={`${testId}-unmask-unticked`} />
          )}
        </div>
      )}
      {personErasedAt !== undefined && (
        <div
          className={`flex flex-col gap-1.5 ${className}`}
          data-testid={`${testId}-erased-since`}
        >
          {erasedSince && (
            <p>{words.erased(listWords(erasedSince.objects, t), when(erasedSince.at))}</p>
          )}
          {erasedInTarget && (
            <p>
              {words.erasedInTarget?.(
                listWords(erasedInTarget.objects, t),
                when(erasedInTarget.at),
              )}
            </p>
          )}
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              checked={ticked(personErasedAt, accepted.erased)}
              onChange={(event) => accept('erased', personErasedAt, event.target.checked)}
              data-testid={`${testId}-accept-erased`}
            />
            <span>{words.acceptErased}</span>
          </label>
          {untickedSince(personErasedAt, accepted.erased) && (
            <BoxUnticked of="erased" testId={`${testId}-erased-unticked`} />
          )}
        </div>
      )}
    </>
  );
};
