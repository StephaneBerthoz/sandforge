import React from 'react';
import { useTranslation } from 'react-i18next';
import type { ForgeRedatedByAutomation } from '@sandforge/shared';
import { formatNumber } from '../../utils/formatters';

/** What wrote the records a removal, a sweep or an undo takes, as its result calls it. */
export type WrittenBy = 'run' | 'load' | 'replay' | 'rewind';

/**
 * What the line says, by what wrote the records: of changes made as it wrote
 * alone (`during`), or within 10 s of the last records it created too (`after`).
 */
const KEYS: Record<WrittenBy, { during: string; after: string }> = {
  run: {
    during: 'runRemoval.resultRedatedByAutomation',
    after: 'runRemoval.resultRedatedByAutomationAfter',
  },
  load: {
    during: 'runRemoval.load.resultRedatedByAutomation',
    after: 'runRemoval.load.resultRedatedByAutomationAfter',
  },
  replay: {
    during: 'runRemoval.replay.resultRedatedByAutomation',
    after: 'runRemoval.replay.resultRedatedByAutomationAfter',
  },
  rewind: {
    during: 'runRemoval.rewindUndo.resultRedatedByAutomation',
    after: 'runRemoval.rewindUndo.resultRedatedByAutomationAfter',
  },
};

/** Props for {@link RedatedByAutomationLine}. */
export interface RedatedByAutomationLineProps {
  redated: ForgeRedatedByAutomation | undefined;
  /** What the users are called, by Id: named by their Id where the org did not say. */
  userNames: Readonly<Record<string, string>> | undefined;
  /** What wrote the records: a run unless said. */
  of?: WrittenBy;
  testId: string;
}

/**
 * Of one object's records, those someone else than the run's user was the
 * last to modify that go all the same, or get their values back, with who:
 * only the reader knows that user for a colleague rather than an integration's.
 */
export const RedatedByAutomationLine: React.FC<RedatedByAutomationLineProps> = ({
  redated,
  userNames,
  of = 'run',
  testId,
}) => {
  const { t } = useTranslation();
  if (!redated || redated.count === 0) return null;
  const { during, after } = KEYS[of];
  return (
    <p data-testid={testId} className="ml-3 mt-0.5 wrap-break-word">
      {t((redated.afterRun ?? 0) > 0 ? after : during, {
        count: redated.count,
        formatted: formatNumber(redated.count),
        users: redated.users.map((user) => userNames?.[user] ?? user).join(', '),
      })}
    </p>
  );
};
