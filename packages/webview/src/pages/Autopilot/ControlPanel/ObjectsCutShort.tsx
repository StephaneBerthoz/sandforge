import React from 'react';
import { useTranslation } from 'react-i18next';
import type { AutopilotObjectCutShort } from '@sandforge/shared';
import { useAutopilotStore } from '../../../stores/useAutopilotStore';
import { formatNumber } from '../../../utils/formatters';
import { listWords } from '../../../utils/listWords';
import { useRunNoteText } from '../../../utils/useRunNotes';

/** Props for {@link ObjectsCutShort}. */
export interface ObjectsCutShortProps {
  /** The objects cut short by what their read or a call of theirs threw. */
  objects: readonly AutopilotObjectCutShort[];
  /** The target, by its name. */
  org: string;
  /**
   * Of a run the user stopped, or that died: its own lines say already which
   * calls no answer came for, and, of one that died, what it wrote.
   */
  saidOfTheRun?: 'stopped' | 'died';
}

/**
 * What a run that went on without the rest of an object says of it: why each
 * was cut short, what is in the target, object by object, and how many
 * records of each never went in.
 */
export const ObjectsCutShort: React.FC<ObjectsCutShortProps> = ({ objects, org, saidOfTheRun }) => {
  const { t } = useTranslation();
  const noteText = useRunNoteText();
  const nodes = useAutopilotStore((s) => s.graph?.nodes) ?? [];
  const counted = (entries: ReadonlyArray<readonly [string, number]>): string =>
    listWords(
      entries.map(([objectApiName, count]) => `${objectApiName} (${formatNumber(count)})`),
      (key) => t(key),
    );
  const written = nodes.flatMap(({ objectApiName, successCount = 0 }) =>
    successCount > 0 ? [[objectApiName, successCount] as const] : [],
  );
  const notSent = objects.flatMap(({ objectApiName, notSent: count = 0 }) =>
    count > 0 ? [[objectApiName, count] as const] : [],
  );
  const unanswered = objects.filter((object) => (object.unanswered ?? 0) > 0);
  const lines = [
    ...objects.map(({ objectApiName, reason }) =>
      t('autopilot.control.objectCutShort', { object: objectApiName, reason: noteText(reason) }),
    ),
    ...(saidOfTheRun !== 'died' && written.length > 0
      ? [t('autopilot.control.writtenStillThere', { org, objects: counted(written) })]
      : []),
    ...(notSent.length > 0
      ? [t('autopilot.control.recordsNotWritten', { objects: counted(notSent) })]
      : []),
    ...(saidOfTheRun === undefined && unanswered.length > 0
      ? [
          t('autopilot.control.cutShortUnanswered', {
            count: unanswered.length,
            objects: unanswered.map((object) => object.objectApiName).join(', '),
          }),
        ]
      : []),
  ];
  return (
    <div
      className="flex flex-col gap-1 px-4 py-2 text-xs text-text-primary border-b border-(--sf-border)"
      data-testid="control-objects-cut-short"
    >
      {lines.map((line) => (
        <p key={line} className="wrap-anywhere">
          {line}
        </p>
      ))}
    </div>
  );
};
