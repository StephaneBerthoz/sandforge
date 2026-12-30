import React from 'react';
import { useTranslation } from 'react-i18next';
import { Loader2, Sprout } from 'lucide-react';
import { cn } from '../../theme';
import { heldButton } from '../../hooks/useOutcomeFocus';
import { orgFailureWords } from '../../utils/orgFailure';
import { NEW_CLI_ORG_KIND_KEYS, type NewCliOrg, type NewCliOrgImport } from './useNewCliOrgImport';

/** Props for {@link FirstOrgFillButton}. */
interface FirstOrgFillButtonProps {
  /** The scratch org or Developer Edition of the CLI to import and fill. */
  org: NewCliOrg;
  /** The import of one org of the CLI, held by the launcher for the card and the line. */
  cliImport: Pick<NewCliOrgImport, 'importing' | 'start'>;
}

/**
 * The first card's way in when the Salesforce CLI holds an empty org of the
 * developer's own: "Import and fill <name>", which imports that org alone and
 * opens Seed on its fill. A developer with a scratch org had to import every
 * org of the CLI from Organizations, then come back to fill one. Nothing is
 * written before Seed's own Start; an org that says, once imported, it is
 * neither a scratch org nor a Developer Edition is selected and not filled.
 */
export const FirstOrgFillButton: React.FC<FirstOrgFillButtonProps> = ({ org, cliImport }) => {
  const { t } = useTranslation();
  const { importing, start } = cliImport;
  const busy = importing?.state === 'importing';
  const failed = importing?.state === 'failed' ? importing : undefined;

  return (
    <>
      <button
        type="button"
        className={cn(
          'w-full flex items-center justify-center gap-2 rounded-md px-3 py-2 text-xs font-medium',
          'bg-(--sf-button-bg) text-(--sf-button-fg) hover:bg-(--sf-button-hover)',
          'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--sf-accent)',
          'transition-colors aria-disabled:opacity-60 aria-disabled:cursor-not-allowed',
        )}
        title={t('sidePanel.newCliOrg.hint')}
        {...heldButton(() => start(org), { busy })}
        data-testid="sidepanel-first-org-fill"
      >
        {busy ? (
          <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin" aria-hidden="true" />
        ) : (
          <Sprout className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        )}
        <span className="truncate">
          {busy
            ? t('sidePanel.newCliOrg.importing', { name: org.name })
            : t('sidePanel.firstOrg.importAndFill', { name: org.name })}
        </span>
        {/* In the label's own colour: its contrast is the label's. */}
        <span className="shrink-0 rounded-sm border border-current px-1 text-[10px] font-bold uppercase leading-tight">
          {t(NEW_CLI_ORG_KIND_KEYS[org.presumed])}
        </span>
      </button>
      {failed && (
        <p
          className="text-xs text-status-error wrap-anywhere"
          role="alert"
          data-testid="sidepanel-first-org-fill-failed"
        >
          {t('sidePanel.newCliOrg.failed', {
            name: failed.name,
            reason: orgFailureWords(failed.facts ?? {}, t) ?? failed.reason,
          })}
        </p>
      )}
    </>
  );
};
