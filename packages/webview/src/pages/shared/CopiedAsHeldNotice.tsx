import React from 'react';
import { useTranslation } from 'react-i18next';

import { useAnonymizationModeStore } from '../../stores/useAnonymizationModeStore';
import { cn } from '../../theme';

/** Props of {@link CopiedAsHeldNotice}. */
export interface CopiedAsHeldNoticeProps {
  /** The module that copies. */
  module: 'sync' | 'seedClone' | 'seedCsv' | 'realtime';
  /** The page's test id for the line. */
  testId: string;
  /** Where the page places the line, beside its own classes. */
  className?: string;
}

/** What each module says, by key: a literal per module, as the catalogue gate reads keys. */
const SAID: Readonly<Record<CopiedAsHeldNoticeProps['module'], string>> = {
  sync: 'anonymizationMode.copiedAsHeld.sync',
  seedClone: 'anonymizationMode.copiedAsHeld.seedClone',
  seedCsv: 'anonymizationMode.copiedAsHeld.seedCsv',
  realtime: 'anonymizationMode.copiedAsHeld.realtime',
};

/**
 * Said before a run that does not anonymize writes, while the setting says
 * every personal field is anonymized by default (`sandforge.anonymization.mode`
 * is `everything`): this module copies the personal data as the source holds
 * it, and the ways that do not — a Forge clone, or, for a sync unticked from
 * the mode, its own box — or a DataOps masking of the target afterwards with
 * Recognized personal fields. A CSV import writes the file's as it holds them, and a
 * real-time session each change's as the source holds them: the way that
 * anonymizes is the masking, the session once stopped. Nothing for a setting
 * that says otherwise, which promised no such thing.
 */
export const CopiedAsHeldNotice: React.FC<CopiedAsHeldNoticeProps> = ({
  module,
  testId,
  className,
}) => {
  const { t } = useTranslation();
  const everything = useAnonymizationModeStore((st) => st.setting === 'everything');
  if (!everything) return null;
  return (
    <p className={cn('text-xs text-status-warning', className)} role="note" data-testid={testId}>
      {t(SAID[module])}
    </p>
  );
};
