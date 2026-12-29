import type { SalesforceOrg } from '@sandforge/shared';
import { scratchExpiredOn } from '../utils/orgFormatters';

/** What {@link orgToOpenOn} reads. */
export interface OrgToOpenOn {
  /** The registered orgs. */
  orgs: readonly SalesforceOrg[];
  /** The org the page is on, picked there or chosen before; none for one it took for want of a choice. */
  held: string | null;
  /** The org chosen in SandForge, registered still or not, as the extension keeps it. */
  chosen: string | null | undefined;
}

/**
 * The org a page is on: the one picked there, else the one chosen in
 * SandForge, whatever its status, which the page then shows. Null when that
 * one was removed: the page asks for an org, rather than go on with one nobody
 * chose. Undefined when none was ever chosen: `firstConnected` is for then.
 */
export function orgToOpenOn({ orgs, held, chosen }: OrgToOpenOn): string | null | undefined {
  const registered = (id: string): boolean => orgs.some((org) => org.id === id);
  if (held && registered(held)) return held;
  if (chosen) return registered(chosen) ? chosen : null;
  return held ? null : undefined;
}

/**
 * The org a page starts on while none was ever chosen: the first connected of
 * the list, as the status bar names. Never a scratch org past its date, which
 * Salesforce deleted.
 */
export function firstConnected(orgs: readonly SalesforceOrg[]): string | null {
  return (
    orgs.find((org) => org.status === 'connected' && scratchExpiredOn(org) === undefined)?.id ??
    null
  );
}
