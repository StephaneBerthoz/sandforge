import { useMemo } from 'react';
import type { OrgOwnObject } from '@sandforge/shared';
import { useBridgeQuery } from '../../hooks/useBridgeQuery';

/** What {@link useOwnObjects} hands over. */
export interface OwnObjectsState {
  /** The org's own objects with the records each holds; undefined until read, or when the org would not say. */
  objects: readonly OrgOwnObject[] | undefined;
  /** Whether the read is over, answered or failed. */
  settled: boolean;
}

/** The answer of `seed:own-objects`. */
interface OwnObjectsPayload {
  orgId: string;
  objects: OrgOwnObject[];
}

/**
 * The objects the org `orgId` names built of its own, with the records each
 * holds (`seed:own-objects`): pinned in the wizard's list, and what a fill of
 * the org opens the wizard on when they hold none. Nothing is asked while no
 * org is named.
 */
export function useOwnObjects(orgId: string): OwnObjectsState {
  const payload = useMemo(() => (orgId ? { orgId } : undefined), [orgId]);
  const query = useBridgeQuery<OwnObjectsPayload>('seed:own-objects', payload, {
    skip: !orgId,
  });
  const answered = query.data?.orgId === orgId ? query.data.objects : undefined;
  return {
    objects: answered,
    settled: orgId !== '' && (answered !== undefined || query.error !== null),
  };
}
