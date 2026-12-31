import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import type { TFunction } from 'i18next';
import type {
  SalesforceOrg,
  SeedExecutionResult,
  SeedTemplate,
  FieldRuleType,
  PersonaMsg,
  OrgOwnObject,
} from '@sandforge/shared';
import { SEED_MAX_RECORDS_PER_OBJECT, orgDisplayName } from '@sandforge/shared';
import { useNotificationStore } from '../../stores/useNotificationStore';
import { noticeFailure } from '../../bridge/offerReconnect';
import { useClearsOnReconnect } from '../../hooks/useReconnectOffers';
import { useOrgStore } from '../../stores/useOrgStore';
import { useSeedWizardStore } from '../../stores/useSeedWizardStore';
import { useLatestRef } from '../../hooks/useLatestRef';
import type { SeedRelationDraft, SeedRelationDraftPatch } from '../../stores/useSeedWizardStore';
import { useWebviewPersistedState } from '../../hooks/useWebviewPersistedState';
import type { SeedObjectInfo } from './Step2_SelectObjects';
import type { ObjectFieldConfig } from './Step3_ConfigureFields';
import type { ObjectProgress } from './Step7_Execute';
import { useSeedOrgSelection } from './useSeedOrgSelection';
import { useSeedObjectSelection } from './useSeedObjectSelection';
import { useSeedFieldConfig } from './useSeedFieldConfig';
import { useSeedRelations } from './useSeedRelations';
import type { CheckedRelation, RelationLookup } from './seedRelationDrafts';
import { useSeedExecution, type SeedExecutionState } from './useSeedExecution';
import { recordTypesMixed } from './seedRecordTypeChoices';

/** Draft state safe to persist (no credentials, no execution results, no PII). */
interface SeedDraftState {
  selectedOrgId: string;
  selectedObjects: string[];
  volumes: Record<string, { count: number; batchSize: number }>;
}

/**
 * What the wizard opens on in place of the draft kept: a fill of an org whose
 * own objects hold no record, on its first step with those objects ticked.
 */
export interface SeedWizardStart {
  orgId: string;
  objects: readonly string[];
  /** The org's own objects as the fill read them: pinned on that org without a second read. */
  ownObjects?: readonly OrgOwnObject[];
}

/** Return type for the useSeedWizardState hook. */
export interface SeedWizardState {
  /* Navigation */
  currentStep: number;
  setCurrentStep: (step: number) => void;
  canGoNext: boolean;
  isFinished: boolean;

  /* Org */
  selectedOrgId: string;
  handleOrgSelect: (orgId: string) => void;
  selectedOrg: SalesforceOrg | undefined;

  /* Objects */
  availableObjects: SeedObjectInfo[];
  loadingObjects: boolean;
  /** Why the objects could not be read, and the code that came with it. */
  objectsError: string | null;
  objectsErrorCode: string | null;
  /** Read the objects again. */
  readObjectsAgain: () => void;
  /** The org's own objects with the records each holds, pinned under the common ones. */
  ownObjects: readonly OrgOwnObject[];
  selectedObjects: string[];
  handleToggleObject: (apiName: string) => void;

  /* Volumes */
  volumes: Record<string, { count: number; batchSize: number }>;
  handleChangeVolume: (objectApiName: string, count: number) => void;
  handleChangeBatchSize: (objectApiName: string, size: number) => void;

  /* Fields */
  fieldConfigs: ObjectFieldConfig[];
  /** Whether every selected object has been described; the run waits for it. */
  fieldsReady: boolean;
  /** Why the last describe failed, while an object still waits for one; null otherwise. */
  fieldsError: string | null;
  /** Ask again for the objects not described yet. */
  retryFieldDescribes: () => void;
  handleChangeFieldRule: (
    objectApiName: string,
    fieldApiName: string,
    ruleType: FieldRuleType,
  ) => void;
  handleChangeFieldConfig: (
    objectApiName: string,
    fieldApiName: string,
    key: string,
    value: string,
  ) => void;

  /* Relations */
  relations: SeedRelationDraft[];
  lookups: RelationLookup[];
  checked: CheckedRelation[];
  /** Whether every relation row can be sent; the wizard does not move on otherwise. */
  relationsReady: boolean;
  handleAddRelation: () => void;
  handleRemoveRelation: (index: number) => void;
  handleChangeRelation: (index: number, patch: SeedRelationDraftPatch) => void;

  /* Execution */
  isRunning: boolean;
  executionResult: SeedExecutionResult | undefined;
  /** The template the last run was built from, saved by "Save as template". */
  lastTemplate: SeedTemplate | null;
  /** Whether the run mutes the target's automation, as the Execute step's box is left. */
  muteAutomation: boolean;
  setMuteAutomation: (mute: boolean) => void;
  /** Whether the run takes a checkpoint first, as the Execute step's box is left. */
  checkpointFirst: boolean;
  setCheckpointFirst: (first: boolean) => void;
  /** Whether the run keeps the addresses and numbers its rules set, as that box is left. */
  keepContactPoints: boolean;
  setKeepContactPoints: (keep: boolean) => void;
  /** What became of the checkpoint the last run took first, when its error says. */
  stoppedCheckpoint: SeedExecutionState['stoppedCheckpoint'];
  /** The last run, when an error ended it once it had created records: they are deleted by it. */
  stoppedRunId: SeedExecutionState['stoppedRunId'];
  /** Why the last run stopped with no result, once it did. */
  executionError: string | undefined;
  handleExecute: () => void;
  objectProgress: ObjectProgress[];
  /** Overall completion 0-100, from the live operation:progress stream. */
  overallPercent: number;
  /** Wall-clock since the run started, or 0 when idle. */
  elapsedMs: number;
  /** Step label reported by the extension, e.g. "Bulk insert Contact". */
  progressLabel: string | null;
  /** Id of this wizard's running seed once it has reported progress, else null. */
  operationId: string | null;
  /** The counts that fit, carried by the refusal of the last run for its org's storage or API requests. */
  fitProposal: SeedExecutionState['fitProposal'];
  /** The fit the last run's counts came from, or null. */
  fitApplied: SeedExecutionState['fitApplied'];
  /** Send the refused run again at the counts that fit. */
  seedFitted: () => void;
  /** Forget the run that ended, so another can be started. */
  startAgain: () => void;

  /* Persona */
  /** Currently selected AI persona, or null. */
  selectedPersona: PersonaMsg | null;
  /** Set the selected persona (from PersonaGallery callback). */
  setSelectedPersona: (persona: PersonaMsg | null) => void;
  /** Apply the selected persona's data patterns to field configs. Returns matched count. */
  applySelectedPersona: () => number;

  /* Error */
  error: string | null;
  setError: (e: string | null) => void;
}

/**
 * Composite hook orchestrating all Seed wizard state by composing
 * focused sub-hooks for org selection, object selection, field config,
 * relations, and execution.
 *
 * Pure-UI wizard state (org/objects/relations/persona/error) lives in
 * `useSeedWizardStore` so step sections can subscribe to their own
 * slices; this hook stays the single facade used by SeedPage. The store
 * is reset on mount/unmount — same lifecycle as component-local state —
 * and the persisted draft is re-applied right after the reset.
 */
export function useSeedWizardState(t: TFunction, start?: SeedWizardStart): SeedWizardState {
  const addNotification = useNotificationStore((s) => s.addNotification);

  const defaultSeedDraft: SeedDraftState = {
    selectedOrgId: '',
    selectedObjects: [],
    volumes: {},
  };

  const [draft, setDraft] = useWebviewPersistedState<SeedDraftState>('seedDraft', defaultSeedDraft);
  // A fill asked for an org and its objects: the wizard opens on them, at its
  // first step, rather than on the draft left by an earlier visit.
  const initialDraft = useRef<SeedDraftState>(
    start
      ? {
          selectedOrgId: start.orgId,
          selectedObjects: [...start.objects],
          volumes: {},
        }
      : draft,
  );

  // A draft reopens on the first step, whatever step it was left on: it keeps
  // neither the field rules nor the relations, record types and locale, and
  // reopened on Run it was one press from writing without them.
  const [currentStep, setCurrentStep] = useState(0);
  const error = useSeedWizardStore((s) => s.error);
  const setError = useSeedWizardStore((s) => s.setError);
  const selectedPersona = useSeedWizardStore((s) => s.selectedPersona);
  const setSelectedPersona = useSeedWizardStore((s) => s.setSelectedPersona);
  const recordTypeChoices = useSeedWizardStore((s) => s.recordTypeChoices);
  const locale = useSeedWizardStore((s) => s.locale);

  /* ------------------------------------------------------------------ */
  /* Sub-hooks                                                           */
  /* ------------------------------------------------------------------ */
  const orgSelection = useSeedOrgSelection();
  const objectSelection = useSeedObjectSelection(
    orgSelection.selectedOrgId,
    start && start.orgId === orgSelection.selectedOrgId ? start.ownObjects : undefined,
  );
  const fieldConfig = useSeedFieldConfig(
    orgSelection.selectedOrgId,
    objectSelection.selectedObjects,
    currentStep,
    initialDraft.current.volumes,
  );
  const relations = useSeedRelations(fieldConfig.fieldConfigs, fieldConfig.volumes);
  const execution = useSeedExecution(
    orgSelection.selectedOrgId,
    objectSelection.selectedObjects,
    fieldConfig.volumes,
    fieldConfig.fieldConfigs,
    t,
    relations.checked,
    recordTypeChoices,
    locale,
  );

  /* ------------------------------------------------------------------ */
  /* Store lifecycle + draft persistence — reset & restore on mount      */
  /* ------------------------------------------------------------------ */
  const restoreDraft = useLatestRef(() => {
    const store = useSeedWizardStore.getState();
    // Fresh wizard on every page mount (the store mirrors component-local
    // state), then re-apply the persisted draft.
    store.resetSeedWizard();
    const saved = initialDraft.current;
    if (saved.selectedOrgId) {
      store.handleOrgSelect(saved.selectedOrgId);
    }
    for (const objName of saved.selectedObjects) {
      store.handleToggleObject(objName);
    }
  });
  useEffect(() => {
    restoreDraft.current();
    return () => {
      useSeedWizardStore.getState().resetSeedWizard();
    };
  }, [restoreDraft]);

  /* Draft persistence — save on form state changes */
  useEffect(() => {
    setDraft({
      selectedOrgId: orgSelection.selectedOrgId,
      selectedObjects: objectSelection.selectedObjects,
      volumes: fieldConfig.volumes,
    });
  }, [orgSelection.selectedOrgId, objectSelection.selectedObjects, fieldConfig.volumes, setDraft]);

  /* ------------------------------------------------------------------ */
  /* Error aggregation                                                   */
  /* ------------------------------------------------------------------ */
  // Why the objects could not be read goes once they are read again.
  const objectsFailure = useRef<string | undefined>(undefined);
  useEffect(() => {
    const before = objectsFailure.current;
    objectsFailure.current = objectSelection.describeError;
    if (before !== undefined && objectSelection.describeError === undefined && error === before) {
      setError(null);
    }
  }, [objectSelection.describeError, error, setError]);

  // And why a run was refused, or failed, goes as another is sent: seeded
  // again and written whole, its results still said the first had failed.
  const runFailure = useRef<string | undefined>(undefined);
  useEffect(() => {
    const before = runFailure.current;
    runFailure.current = execution.executionError;
    if (before !== undefined && execution.executionError === undefined && error === before) {
      setError(null);
    }
  }, [execution.executionError, error, setError]);

  useEffect(() => {
    const bridgeError = objectSelection.describeError ?? execution.executionError;
    if (bridgeError) {
      setError(bridgeError);
      noticeFailure(t('nav.seed'), bridgeError);
    }
  }, [objectSelection.describeError, execution.executionError, setError, t]);
  useClearsOnReconnect(error, () => {
    setError(null);
    if (objectSelection.describeError !== undefined) objectSelection.describeAgain();
  });

  /* Navigate to results step when execution completes */
  useEffect(() => {
    if (execution.executionCompletedStep !== null) {
      setCurrentStep(execution.executionCompletedStep);
    }
  }, [execution.executionCompletedStep]);

  /* ------------------------------------------------------------------ */
  /* What was set for an org goes with it                                */
  /* ------------------------------------------------------------------ */
  const orgs = useOrgStore((s) => s.orgs);
  const settingsMade =
    relations.relations.length > 0 ||
    Object.values(recordTypeChoices).some((ids) => ids.length > 0) ||
    fieldConfig.fieldConfigs.some((c) => c.fields.some((f) => f.setByUser === true));
  const lastSettings = useRef({ orgId: '', made: false });
  useEffect(() => {
    const last = lastSettings.current;
    const orgId = orgSelection.selectedOrgId;
    lastSettings.current = { orgId, made: settingsMade };
    if (!last.made || last.orgId === '' || last.orgId === orgId) return;
    const nameOf = (id: string): string =>
      orgDisplayName(
        orgs.find((o) => o.id === id),
        id,
      );
    addNotification({
      level: 'info',
      title: t('nav.seed'),
      message: t('seed.settingsOfOtherOrg', { last: nameOf(last.orgId), org: nameOf(orgId) }),
    });
  }, [orgSelection.selectedOrgId, settingsMade, orgs, addNotification, t]);

  /* ------------------------------------------------------------------ */
  /* Persona application                                                 */
  /* ------------------------------------------------------------------ */
  // The deps below name specific fields of `fieldConfig` instead of the full
  // object. `useSeedFieldConfig` rebuilds its return object on every render
  // even when the underlying state is unchanged, so depending on `fieldConfig`
  // itself would trigger a re-run on every parent render. Taking the method
  // and the length out of it first lets the dependency arrays say so.
  const { applyPersona } = fieldConfig;
  const fieldConfigCount = fieldConfig.fieldConfigs.length;
  const applySelectedPersona = useCallback((): number => {
    if (!selectedPersona) return 0;
    return applyPersona(selectedPersona);
  }, [selectedPersona, applyPersona]);

  /* Auto-apply a newly picked persona to the objects already described.
     Objects described later receive it in useSeedFieldRules as they arrive. */
  const personaAppliedRef = useRef<string | null>(null);
  // Same rationale as applySelectedPersona above: depend on the specific
  // method + length scalar, not the full fieldConfig object.
  useEffect(() => {
    if (
      selectedPersona &&
      fieldConfigCount > 0 &&
      personaAppliedRef.current !== selectedPersona.id
    ) {
      personaAppliedRef.current = selectedPersona.id;
      applyPersona(selectedPersona);
    }
  }, [selectedPersona, fieldConfigCount, applyPersona]);

  /* ------------------------------------------------------------------ */
  /* Navigation guards                                                   */
  /* ------------------------------------------------------------------ */
  // A relation row with a problem would be left out of the run, and its child
  // seeded with parents picked at random or none: the wizard waits for it.
  const { relationsReady } = relations;
  // The rules of an object come from its describe. Sent before it arrived,
  // the object carried none and the run refused it: below five objects the
  // configure step is skipped, and every such run was sent that way.
  const { fieldsReady } = fieldConfig;
  // A person account record type and a business one chosen together: the run
  // would be refused, as the command line refuses it. The wizard waits.
  const recordTypesReady = useMemo(
    () =>
      !objectSelection.selectedObjects.some((objectApiName) =>
        recordTypesMixed(
          fieldConfig.fieldConfigs.find((c) => c.objectApiName === objectApiName)?.recordTypes ??
            [],
          recordTypeChoices[objectApiName] ?? [],
        ),
      ),
    [objectSelection.selectedObjects, fieldConfig.fieldConfigs, recordTypeChoices],
  );
  // A count past what the host takes is said by its field, and holds the
  // wizard: sent, the run was refused as a payload the host did not take.
  const volumesTaken = objectSelection.selectedObjects.every(
    (objectApiName) =>
      (fieldConfig.volumes[objectApiName]?.count ?? 100) <= SEED_MAX_RECORDS_PER_OBJECT,
  );
  const canGoNext = useMemo((): boolean => {
    switch (currentStep) {
      case 0:
        return (
          !!orgSelection.selectedOrgId && objectSelection.selectedObjects.length > 0 && volumesTaken
        );
      case 1:
        return relationsReady && recordTypesReady;
      // The last step sends the run, and its button stayed live while the run
      // was in flight: a second press sent the whole template again.
      case 2:
      case 3:
        return !execution.isRunning && relationsReady && fieldsReady && recordTypesReady;
      default:
        return true;
    }
  }, [
    currentStep,
    orgSelection.selectedOrgId,
    objectSelection.selectedObjects.length,
    volumesTaken,
    execution.isRunning,
    relationsReady,
    fieldsReady,
    recordTypesReady,
  ]);

  const isFinished = currentStep === 3 && !!execution.executionResult;

  return {
    currentStep,
    setCurrentStep,
    canGoNext,
    isFinished,
    ...orgSelection,
    ...objectSelection,
    objectsError: objectSelection.describeError ?? null,
    objectsErrorCode: objectSelection.describeErrorCode,
    readObjectsAgain: objectSelection.describeAgain,
    ...fieldConfig,
    ...relations,
    ...execution,
    selectedPersona,
    setSelectedPersona,
    applySelectedPersona,
    error,
    setError,
  };
}
