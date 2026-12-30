import { useMemo } from 'react';
import type { OrgOwnObject } from '@sandforge/shared';
import { useBridgeQuery } from '../../hooks/useBridgeQuery';
import { useOwnObjects } from './useOwnObjects';
import { useSeedWizardStore } from '../../stores/useSeedWizardStore';
import type { SeedObjectInfo } from './Step2_SelectObjects';

/** Return type for the useSeedObjectSelection hook. */
export interface SeedObjectSelectionState {
  /** List of objects available for seeding from the org describe. */
  availableObjects: SeedObjectInfo[];
  /** Whether the describe-global query is in flight. */
  loadingObjects: boolean;
  /** API names of currently selected objects. */
  selectedObjects: string[];
  /** Toggle an object in/out of the selection. */
  handleToggleObject: (apiName: string) => void;
  /** Error from the describe-global query, if any. */
  describeError: string | undefined;
  /** The code that came with it. */
  describeErrorCode: string | null;
  /** Read the objects of the org again. */
  describeAgain: () => void;
  /**
   * The org's own objects with the records each holds, pinned under the
   * common ones; none while they are read, or when the org would not say.
   */
  ownObjects: readonly OrgOwnObject[];
}

/** None, the same array each render while nothing is read. */
const NO_OWN_OBJECTS: readonly OrgOwnObject[] = [];

/**
 * Hook managing object selection state for the Seed wizard.
 * Fetches the list of available objects when an org is selected, and the
 * org's own objects with their records unless `ownObjectsRead` gives them.
 * Selection state lives in `useSeedWizardStore`.
 */
export function useSeedObjectSelection(
  selectedOrgId: string,
  ownObjectsRead?: readonly OrgOwnObject[],
): SeedObjectSelectionState {
  const selectedObjects = useSeedWizardStore((s) => s.selectedObjects);
  const handleToggleObject = useSeedWizardStore((s) => s.handleToggleObject);

  const describeGlobalQuery = useBridgeQuery<{ objects: SeedObjectInfo[] }>(
    'seed:describe-global',
    selectedOrgId ? { orgId: selectedOrgId } : undefined,
    {
      responseType: 'seed:describe-global:response',
      skip: !selectedOrgId,
      // Another org's objects are not this one's, read or not.
      dropOnChange: true,
    },
  );

  // Memoised fallback keeps referential stability when no data is loaded.
  const availableObjects = useMemo(
    () => describeGlobalQuery.data?.objects ?? [],
    [describeGlobalQuery.data?.objects],
  );
  const loadingObjects = describeGlobalQuery.loading;

  // Read beside the list, which does not wait for it: the records of the
  // org's own objects take a few calls more than their names. A fill read
  // them already for the org it opened the wizard on.
  const ownObjectsQuery = useOwnObjects(ownObjectsRead ? '' : selectedOrgId);
  const ownObjects = ownObjectsRead ?? ownObjectsQuery.objects ?? NO_OWN_OBJECTS;

  return {
    availableObjects,
    loadingObjects,
    selectedObjects,
    handleToggleObject,
    describeError: describeGlobalQuery.error ?? undefined,
    describeErrorCode: describeGlobalQuery.errorCode,
    describeAgain: describeGlobalQuery.refetch,
    ownObjects,
  };
}
