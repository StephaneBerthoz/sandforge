/**
 * The `sf` line that signs in to an org, as a refusal gives it.
 *
 * `sf org login web` opens login.salesforce.com unless told otherwise, where
 * the users of a sandbox and of a scratch org cannot sign in: the line given
 * for one carries the host they do.
 */

import type { CliOrgPresumedKind } from '@sandforge/shared';
import { presumedKindOf } from './sfCliOrgs.js';

/** What the line takes for a sandbox or a scratch org. */
const SANDBOX_HOST = '--instance-url https://test.salesforce.com';

/** What to say beside the line of an org whose kind is not known. */
export const SANDBOX_HOST_WORDS = `with "${SANDBOX_HOST}" added for a sandbox or a scratch org`;

/** What `sf org display` showed of an org, as far as its kind goes. */
export interface ShownOrg {
  instanceUrl?: string | null;
  devHubId?: unknown;
}

/** The kind of an org by what `sf` shows of it: its Dev Hub, else its host. */
export function kindShown(shown: ShownOrg): CliOrgPresumedKind {
  if (typeof shown.devHubId === 'string' && shown.devHubId !== '') return 'scratch';
  return presumedKindOf({ instanceUrl: shown.instanceUrl ?? '' });
}

/**
 * The line that signs in to an org.
 *
 * @param alias - Its alias, as a shell takes it.
 * @param kind - What it is, when it is known, as the CLI's list or the
 *   registry (`OrgType`) calls it: any word but `sandbox` and `scratch` signs in
 *   where `sf` opens by itself.
 */
export function signInLine(alias: string, kind?: string): string {
  const line = `sf org login web --alias ${alias}`;
  return /^(?:sandbox|scratch)$/i.test(kind ?? '') ? `${line} ${SANDBOX_HOST}` : line;
}
