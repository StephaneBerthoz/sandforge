import type { SalesforceOrg } from '@sandforge/shared';

/**
 * The orgs a picker lists: the connected ones, and the one it holds whatever
 * became of it since. An org whose session ends once it is picked stays the
 * one the page reads or writes: listed no more, the picker said to select an
 * org while the button beside it was about to run on that one.
 *
 * @param orgs - The orgs that can be picked, connected or not.
 * @param pickedId - The id of the one picked, if any.
 */
export function orgsToPick(
  orgs: readonly SalesforceOrg[],
  pickedId: string | null | undefined,
): SalesforceOrg[] {
  return orgs.filter((org) => org.status === 'connected' || org.id === pickedId);
}
