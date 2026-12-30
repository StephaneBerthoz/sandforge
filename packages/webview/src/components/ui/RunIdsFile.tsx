import React from 'react';
import { useTranslation } from 'react-i18next';

/** Props for {@link RunIdsFile}. */
export interface RunIdsFileProps {
  /** The run's file, on this computer; absent when the run keeps none. */
  runFile: string | undefined;
  /** The org, as the user knows it. */
  org: string;
}

/**
 * Where the Ids of what a run created are written, under a removal
 * Production Guard refuses: told to delete the records in the org itself, and
 * no more, the person was given their count alone, and nothing to find them by.
 */
export const RunIdsFile: React.FC<RunIdsFileProps> = ({ runFile, org }) => {
  const { t } = useTranslation();
  if (runFile === undefined) return null;
  return (
    <div className="flex flex-col gap-0.5" data-testid="removal-run-ids-file">
      <p className="text-[11px] text-text-primary">
        {t('runRemoval.sync.refusedGuardIds', { org })}
      </p>
      <code className="text-[10px] font-mono text-text-primary wrap-break-word">{runFile}</code>
    </div>
  );
};
