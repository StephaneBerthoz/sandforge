import React, { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useBridgeMutation } from '../../hooks/useBridgeMutation';
import { formatNumber } from '../../utils/formatters';

/** How long the read may take: the extension gives up after 60 seconds. */
const READ_TIMEOUT_MS = 90_000;

/** What `forge:undo-beside:request` answers. */
interface BesideAnswer {
  forgeId: string;
  under: Array<{ objectApiName: string; count: number; objects: string[] }>;
  unread: string[];
}

/** Props for {@link ForgeRemovalBeside}. */
export interface ForgeRemovalBesideProps {
  /** The run whose removal is being confirmed; nothing is read while there is none. */
  forgeId: string | undefined;
  /** The removal takes every record the run created. */
  again?: boolean;
  /** The removal takes the records changed since the run too: they are counted then. */
  includeChanged?: boolean;
}

/**
 * How many records of a run cut and taken up go from under those of its other
 * part someone changed since, read as the removal's confirmation opens. Only
 * the rule was said before: the part taken up removed first, the items it had
 * written went from under an order of the first part a colleague had changed,
 * never counted. Asked again as the records changed since the run are
 * included or left, which the removal keeps otherwise. Draws nothing for a run
 * of one part, or when none goes so.
 */
export const ForgeRemovalBeside: React.FC<ForgeRemovalBesideProps> = ({
  forgeId,
  again = false,
  includeChanged = false,
}) => {
  const { t } = useTranslation();
  const { mutate, reset, data, error } = useBridgeMutation<BesideAnswer>(
    'forge:undo-beside:request',
    {
      responseType: 'forge:undo-beside:response',
      errorType: 'forge:undo-beside:error',
      timeoutMs: READ_TIMEOUT_MS,
    },
  );
  useEffect(() => {
    reset();
    if (!forgeId) return;
    mutate({
      forgeId,
      ...(again ? { again: true } : {}),
      ...(includeChanged ? { includeChanged: true } : {}),
    });
  }, [forgeId, again, includeChanged, mutate, reset]);

  const answer = data?.forgeId === forgeId ? data : null;
  const lines = [
    ...(answer?.under ?? []).map(({ objectApiName, count, objects }) => ({
      id: objectApiName,
      text: t('runRemoval.besideUnder', {
        count,
        formatted: formatNumber(count),
        object: objectApiName,
        parents: objects.join(', '),
      }),
    })),
    ...(answer && answer.unread.length > 0
      ? [
          {
            id: 'unread',
            text: t('runRemoval.besideUnread', { parents: answer.unread.join(', ') }),
          },
        ]
      : []),
    ...(forgeId && error
      ? [{ id: 'error', text: t('runRemoval.besideError', { reason: error }) }]
      : []),
  ];
  // The region is there before its lines, which a screen reader then says.
  return (
    <div role="status" data-testid="forge-removal-beside">
      {lines.map(({ id, text }) => (
        <p
          key={id}
          data-testid={`forge-removal-beside-${id}`}
          className="mt-2 text-[11px] wrap-break-word text-status-warning"
        >
          {text}
        </p>
      ))}
    </div>
  );
};
