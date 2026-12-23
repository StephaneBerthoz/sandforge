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

/** What the person accepts of it, each on its own box. */
export interface SinceAcceptances {
  unmask: boolean;
  erased: boolean;
}

/** Nothing accepted: what an undo or a replay asks with until a box is ticked. */
export const NOTHING_ACCEPTED: SinceAcceptances = { unmask: false, erased: false };

/** Whether it says a person was erased, in either org: one box answers for both. */
function personErased(since: ChangedSince): boolean {
  return since.erasedSince !== undefined || since.erasedInTarget !== undefined;
}

/** Whether a box the undo or the replay is refused without is still unticked. */
export function sinceWaits(since: ChangedSince, accepted: SinceAcceptances): boolean {
  return (
    (since.maskedSince !== undefined && !accepted.unmask) ||
    (personErased(since) && !accepted.erased)
  );
}

/** The acceptances as they are sent: of what was shown and ticked, nothing else. */
export function sinceAccepted(
  since: ChangedSince,
  accepted: SinceAcceptances,
): { acceptUnmask?: true; acceptErased?: true } {
  return {
    ...(since.maskedSince && accepted.unmask ? { acceptUnmask: true } : {}),
    ...(personErased(since) && accepted.erased ? { acceptErased: true } : {}),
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
              checked={accepted.unmask}
              onChange={(event) => onAccepted({ ...accepted, unmask: event.target.checked })}
              data-testid={`${testId}-accept-unmask`}
            />
            <span>{words.acceptUnmask}</span>
          </label>
        </div>
      )}
      {personErased(since) && (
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
              checked={accepted.erased}
              onChange={(event) => onAccepted({ ...accepted, erased: event.target.checked })}
              data-testid={`${testId}-accept-erased`}
            />
            <span>{words.acceptErased}</span>
          </label>
        </div>
      )}
    </>
  );
};
