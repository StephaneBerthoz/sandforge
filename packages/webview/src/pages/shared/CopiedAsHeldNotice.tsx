import React from 'react';
import { useTranslation } from 'react-i18next';

import { useAnonymizationModeStore } from '../../stores/useAnonymizationModeStore';

/** Props of {@link CopiedAsHeldNotice}. */
export interface CopiedAsHeldNoticeProps {
  /** The module that copies. */
  module: 'sync' | 'seedClone';
  /** The page's test id for the line. */
  testId: string;
}

/** What each module says, by key: a literal per module, as the catalogue gate reads keys. */
const SAID: Readonly<Record<CopiedAsHeldNoticeProps['module'], string>> = {
  sync: 'anonymizationMode.copiedAsHeld.sync',
  seedClone: 'anonymizationMode.copiedAsHeld.seedClone',
};

/**
 * Said before a module that does not anonymize writes, while the setting says
 * every personal field is anonymized by default (`sandforge.anonymization.mode`
 * is `everything`): this module copies the personal data as the source holds
 * it, and the two ways that do not — a Forge clone, or a DataOps masking of
 * the target afterwards with Every personal field. Nothing for a setting that
 * says otherwise, which promised no such thing.
 */
export const CopiedAsHeldNotice: React.FC<CopiedAsHeldNoticeProps> = ({ module, testId }) => {
  const { t } = useTranslation();
  const everything = useAnonymizationModeStore((st) => st.setting === 'everything');
  if (!everything) return null;
  return (
    <p className="text-xs text-status-warning" role="note" data-testid={testId}>
      {t(SAID[module])}
    </p>
  );
};
