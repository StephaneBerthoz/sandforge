import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { CliOrgChoice, CliOrgPresumedKind } from '@sandforge/shared';
import { Button } from '../ui/Button';

/** The kinds an org of the CLI may be taken for, as the host tells them. */
const KINDS: readonly CliOrgPresumedKind[] = ['scratch', 'sandbox', 'developer', 'production'];

/** The badge word of each kind, the one the org cards use. */
const KIND_KEYS: Record<CliOrgPresumedKind, string> = {
  scratch: 'common.orgType.scratch',
  sandbox: 'common.orgType.sandbox',
  developer: 'common.orgType.developer',
  production: 'common.orgType.prod',
};

/**
 * The orgs `org:cli-orgs` carries, each with the fields the list reads;
 * undefined when it is not one, the whole of it.
 */
export function cliOrgChoicesOf(payload: unknown): CliOrgChoice[] | undefined {
  const orgs = (payload as { orgs?: unknown } | null | undefined)?.orgs;
  if (!Array.isArray(orgs)) return undefined;
  const read: CliOrgChoice[] = [];
  for (const org of orgs as unknown[]) {
    const { username, alias, host, presumed, registered } = (org ?? {}) as Record<string, unknown>;
    if (typeof username !== 'string' || username === '' || typeof host !== 'string') {
      return undefined;
    }
    if (!(KINDS as readonly unknown[]).includes(presumed) || typeof registered !== 'boolean') {
      return undefined;
    }
    read.push({
      username,
      ...(typeof alias === 'string' && alias !== '' ? { alias } : {}),
      host,
      presumed: presumed as CliOrgPresumedKind,
      registered,
    });
  }
  return read;
}

/**
 * Whether an org starts ticked: one SandForge does not hold yet, taken for a
 * scratch org, a sandbox or a Developer Edition. One taken for production
 * never is: it is ticked by hand, or not imported.
 */
export function tickedAtFirst(org: CliOrgChoice): boolean {
  return org.presumed !== 'production' && !org.registered;
}

/** Props for {@link CliOrgPicker}. */
interface CliOrgPickerProps {
  orgs: readonly CliOrgChoice[];
  /** Import the orgs of these users, and no other. */
  onImport: (usernames: string[]) => void;
  onCancel: () => void;
}

/**
 * The orgs the Salesforce CLI holds, to tick before an import: alias, user and
 * host of each, with what its file and host take it for. An import brought in
 * every org of the CLI at one click, production orgs included, which the first
 * view then called one by one. Production orgs start unticked; what each org
 * really is is read from it as it is imported.
 */
export const CliOrgPicker: React.FC<CliOrgPickerProps> = ({ orgs, onImport, onCancel }) => {
  const { t } = useTranslation();
  const [ticked, setTicked] = useState<ReadonlySet<string>>(
    () => new Set(orgs.filter(tickedAtFirst).map((org) => org.username)),
  );
  const titleRef = useRef<HTMLHeadingElement>(null);

  // The list replaces nothing the focus was on: it is taken to the list, so
  // a screen reader says what the click on Import opened.
  useEffect(() => {
    titleRef.current?.focus();
  }, []);

  const toggle = (username: string): void => {
    setTicked((current) => {
      const next = new Set(current);
      if (next.has(username)) next.delete(username);
      else next.add(username);
      return next;
    });
  };
  const chosen = orgs.filter((org) => ticked.has(org.username)).map((org) => org.username);

  return (
    <section
      className="border-t border-(--sf-border) bg-(--sf-bg-secondary) px-4 py-3 flex flex-col gap-2"
      aria-labelledby="cli-org-picker-title"
      data-testid="cli-org-picker"
    >
      <h2
        id="cli-org-picker-title"
        ref={titleRef}
        tabIndex={-1}
        className="text-xs font-semibold text-text-primary focus-visible:outline-none"
      >
        {t('orgManager.import.title')}
      </h2>
      <p className="text-xs text-text-secondary">
        {t('orgManager.import.desc', { count: orgs.length })}
      </p>
      <ul className="flex flex-col gap-1 max-h-72 overflow-y-auto">
        {orgs.map((org) => {
          const id = `cli-org-${org.username}`;
          return (
            <li key={org.username}>
              <label
                htmlFor={id}
                className="flex items-start gap-2 rounded-md px-2 py-1.5 hover:bg-(--sf-bg-primary) cursor-pointer"
              >
                <input
                  id={id}
                  type="checkbox"
                  className="mt-0.5 shrink-0"
                  checked={ticked.has(org.username)}
                  onChange={() => toggle(org.username)}
                  data-testid={`cli-org-option-${org.username}`}
                />
                <span className="flex-1 min-w-0 flex flex-col">
                  <span className="flex items-center gap-2 min-w-0">
                    <span className="text-xs font-semibold text-text-primary truncate">
                      {org.alias ?? org.username}
                    </span>
                    <span className="shrink-0 text-[10px] font-bold uppercase text-text-secondary">
                      {t(KIND_KEYS[org.presumed])}
                    </span>
                    {org.registered && (
                      <span className="shrink-0 text-[10px] text-text-secondary">
                        {t('orgManager.import.registered')}
                      </span>
                    )}
                  </span>
                  <span className="text-[11px] text-text-secondary wrap-anywhere">
                    {org.alias !== undefined ? `${org.username} · ${org.host}` : org.host}
                  </span>
                </span>
              </label>
            </li>
          );
        })}
      </ul>
      <div className="flex items-center gap-2 flex-wrap">
        <Button
          size="sm"
          disabled={chosen.length === 0}
          onClick={() => onImport(chosen)}
          data-testid="cli-org-picker-import"
        >
          {t('orgManager.import.submit', { count: chosen.length })}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onClick={onCancel}
          data-testid="cli-org-picker-cancel"
        >
          {t('common.cancel')}
        </Button>
      </div>
    </section>
  );
};
