import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Loader2, Sparkles, X } from 'lucide-react';
import { cn } from '../../theme';
import { heldButton } from '../../hooks/useOutcomeFocus';
import { orgFailureWords } from '../../utils/orgFailure';
import { getPersistedItem, setPersistedItem } from '../../utils/webviewStorage';
import { NEW_CLI_ORG_KIND_KEYS, type NewCliOrgImport } from './useNewCliOrgImport';

/** Where the orgs a "Not now" hid are kept, in the launcher's own state. */
const NOT_NOW_KEY = 'sf-new-cli-org-not-now';

/** At most this many hidden orgs are kept: the oldest go first. */
const NOT_NOW_KEPT = 50;

/** The usernames a "Not now" hid, as this launcher kept them. */
function readNotNow(): string[] {
  try {
    const parsed: unknown = JSON.parse(getPersistedItem(NOT_NOW_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

/** Props for {@link NewCliOrgLine}. */
interface NewCliOrgLineProps {
  /** Whether an org is registered: with none, the launcher's first card offers the import. */
  shown: boolean;
  /** The orgs of the CLI and the import of one, held by the launcher for the card and the line. */
  cliImport: NewCliOrgImport;
}

/**
 * "New in your CLI": an org the Salesforce CLI holds and SandForge does not,
 * under the org switcher, with "Import and fill". Each scratch org created
 * came in empty, and SandForge ignored it until it was imported from
 * Organizations.
 *
 * The extension reads the CLI's files and compares them with the registry. It
 * tells only scratch orgs and Developer Editions: never a sandbox, which may
 * be a copy of production, nor a production org, nor a Dev Hub, nor a scratch
 * org past its date. Nothing is imported until the click, which imports that org alone,
 * selects it, and opens Seed on its fill when it said it is a scratch org or
 * a Developer Edition — nothing is written before Seed's own Start.
 * "Not now" hides an org in this launcher for good; the next one shows.
 */
export const NewCliOrgLine: React.FC<NewCliOrgLineProps> = ({ shown, cliImport }) => {
  const { t } = useTranslation();
  const { orgs, importing, start: importOrg, dismiss } = cliImport;
  const [notNow, setNotNow] = useState<string[]>(readNotNow);

  const offered = orgs.find((org) => !notNow.includes(org.username));
  if (!shown || (offered === undefined && importing === null)) return null;

  const hide = (username: string): void => {
    const next = [...notNow.filter((kept) => kept !== username), username].slice(-NOT_NOW_KEPT);
    setNotNow(next);
    setPersistedItem(NOT_NOW_KEY, JSON.stringify(next));
  };

  // What was started stays said until it is read: the org may be gone from the list.
  if (importing !== null && importing.state !== 'importing') {
    return (
      <div className="px-3 pt-2" data-testid="sidepanel-new-cli-org">
        <div
          className={cn(
            'flex items-start gap-2 rounded-md border border-subtle bg-surface-1 px-2.5 py-2 text-xs',
            importing.state === 'failed' ? 'text-status-error' : 'text-text-primary',
          )}
          role={importing.state === 'failed' ? 'alert' : 'status'}
          data-testid={`sidepanel-new-cli-org-${importing.state === 'failed' ? 'failed' : 'not-filled'}`}
        >
          <span className="flex-1 min-w-0 wrap-anywhere">
            {importing.state === 'failed'
              ? t('sidePanel.newCliOrg.failed', {
                  name: importing.name,
                  reason: orgFailureWords(importing.facts ?? {}, t) ?? importing.reason,
                })
              : t('sidePanel.newCliOrg.notFilled', { name: importing.name })}
          </span>
          <button
            type="button"
            className="shrink-0 rounded-sm p-0.5 text-text-secondary hover:text-text-primary focus-visible:outline-2 focus-visible:outline-(--sf-accent)"
            aria-label={t('common.close')}
            onClick={dismiss}
            data-testid="sidepanel-new-cli-org-close"
          >
            <X className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>
    );
  }

  const org =
    importing !== null
      ? (orgs.find((candidate) => candidate.username === importing.username) ?? {
          username: importing.username,
          name: importing.name,
          presumed: 'scratch' as const,
        })
      : offered;
  if (org === undefined) return null;
  const busy = importing !== null;

  return (
    <div className="px-3 pt-2">
      <section
        className="rounded-md border border-subtle bg-surface-1 px-2.5 py-2 flex flex-col gap-1.5"
        aria-labelledby="sidepanel-new-cli-org-title"
        data-testid="sidepanel-new-cli-org"
      >
        <div className="flex items-center gap-1.5">
          <Sparkles className="w-3.5 h-3.5 text-hue-green shrink-0" aria-hidden="true" />
          <h2
            id="sidepanel-new-cli-org-title"
            className="flex-1 min-w-0 text-[11px] font-semibold text-text-secondary"
          >
            {t('sidePanel.newCliOrg.title')}
          </h2>
          {!busy && (
            <button
              type="button"
              className="shrink-0 rounded-sm p-0.5 text-text-secondary hover:text-text-primary focus-visible:outline-2 focus-visible:outline-(--sf-accent)"
              aria-label={t('sidePanel.newCliOrg.notNow', { name: org.name })}
              title={t('sidePanel.newCliOrg.notNow', { name: org.name })}
              onClick={() => hide(org.username)}
              data-testid="sidepanel-new-cli-org-not-now"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
        <div className="flex items-center gap-2 min-w-0">
          <span
            className="flex-1 min-w-0 truncate text-xs font-semibold text-text-primary"
            title={org.name}
            data-testid="sidepanel-new-cli-org-name"
          >
            {org.name}
          </span>
          <span className="shrink-0 text-[10px] font-bold uppercase text-text-secondary">
            {t(NEW_CLI_ORG_KIND_KEYS[org.presumed])}
          </span>
        </div>
        <button
          type="button"
          className={cn(
            'w-full flex items-center justify-center gap-2 rounded-md px-3 py-1.5 text-xs font-medium',
            'bg-(--sf-button-bg) text-(--sf-button-fg) hover:bg-(--sf-button-hover)',
            'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--sf-accent)',
            'aria-disabled:opacity-60 aria-disabled:cursor-not-allowed',
          )}
          title={t('sidePanel.newCliOrg.hint')}
          {...heldButton(() => importOrg(org), { busy })}
          data-testid="sidepanel-new-cli-org-import"
        >
          {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
          <span className="truncate">
            {busy
              ? t('sidePanel.newCliOrg.importing', { name: org.name })
              : t('sidePanel.newCliOrg.importAndFill')}
          </span>
        </button>
      </section>
    </div>
  );
};
