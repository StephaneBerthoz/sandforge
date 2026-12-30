import React from 'react';
import { useTranslation } from 'react-i18next';
import { SEED_MAX_RECORDS_PER_OBJECT, orgDisplayName } from '@sandforge/shared';
import type { OrgOwnObject } from '@sandforge/shared';
import { useOrgStore } from '../../stores/useOrgStore';
import { useSeedWizardStore } from '../../stores/useSeedWizardStore';
import { Select } from '../../components/ui/Select';
import { Input } from '../../components/ui/Input';
import { AwaitedRead } from '../../components/ui/AwaitedRead';
import { Skeleton } from '../../components/ui/Skeleton';
import { InfoTooltip } from '../../components/ui/InfoTooltip';
import { orgOptionLabel } from '../../utils/orgFormatters';
import { uiLocale } from '../../utils/formatters';
import { Step2SelectObjects } from './Step2_SelectObjects';
import type { SeedObjectInfo } from './Step2_SelectObjects';
import type { SeedWizardStart } from './useSeedWizardState';

/** Props for the SeedSelectStep section. */
export interface SeedSelectStepProps {
  /** List of objects available for seeding from the org describe. */
  availableObjects: SeedObjectInfo[];
  /** Whether the describe-global query is in flight. */
  loadingObjects: boolean;
  /** Why the objects could not be read, and the code that came with it. */
  objectsError: string | null;
  objectsErrorCode: string | null;
  /** Read the objects again. */
  onReadObjectsAgain: () => void;
  /** Volume configuration per object. */
  volumes: Record<string, { count: number; batchSize: number }>;
  /** Update the record count for an object. */
  onChangeVolume: (objectApiName: string, count: number) => void;
  /** The org's own objects with the records each holds, pinned under the common ones. */
  ownObjects?: readonly OrgOwnObject[];
  /** The org and objects a fill opened the wizard on: said above the list while that org is picked. */
  filled?: SeedWizardStart;
}

/**
 * Step 1 (Select) of the Seed wizard: org selector, then the object
 * multi-select with inline volumes.
 * Subscribes to org/object selection slices from `useSeedWizardStore`.
 *
 * It also showed a natural-language SOQL helper, whose query nothing in the
 * seed read — it could only be copied — and a warning that the objects held
 * personal data to anonymize before seeding, on a run whose every value is
 * generated. Both stood between the objects and the counts; both are gone.
 */
export const SeedSelectStep: React.FC<SeedSelectStepProps> = ({
  availableObjects,
  loadingObjects,
  objectsError,
  objectsErrorCode,
  onReadObjectsAgain,
  volumes,
  onChangeVolume,
  ownObjects,
  filled,
}) => {
  const { t } = useTranslation();
  const orgs = useOrgStore((s) => s.orgs);
  const selectedOrgId = useSeedWizardStore((s) => s.selectedOrgId);
  const handleOrgSelect = useSeedWizardStore((s) => s.handleOrgSelect);
  const selectedObjects = useSeedWizardStore((s) => s.selectedObjects);
  const handleToggleObject = useSeedWizardStore((s) => s.handleToggleObject);

  return (
    <div className="flex flex-col gap-(--sf-space-3)" data-testid="seed-step-select-content">
      <div className="flex items-center gap-1.5">
        <InfoTooltip id="seed.stepHelp.selectObjects" content={t('seed.stepHelp.selectObjects')} />
      </div>
      {/* Org selector */}
      <Select
        label={t('seed.selectOrg')}
        options={orgs.map((org) => ({
          value: org.id,
          label: orgOptionLabel(org, t),
        }))}
        value={selectedOrgId}
        onChange={(e) => handleOrgSelect(e.target.value)}
        placeholder={t('seed.selectOrg')}
        data-testid="org-selector"
      />

      {selectedOrgId && (
        <AwaitedRead
          reading={loadingObjects}
          readingText={t('common.readingObjects', {
            org: orgDisplayName(
              orgs.find((org) => org.id === selectedOrgId),
              selectedOrgId,
            ),
          })}
          error={objectsError}
          errorCode={objectsErrorCode}
          onRetry={onReadObjectsAgain}
          testId="seed-objects"
        />
      )}

      {/* Object multi-select with inline volume: a list that could not be
          read read as an org with nothing to pick. */}
      {selectedOrgId &&
        (loadingObjects ? (
          <div className="flex flex-col gap-(--sf-space-2)" data-testid="seed-objects-skeleton">
            <Skeleton variant="text" width="30%" height="1em" />
            <Skeleton variant="rect" height="120px" />
            <Skeleton variant="text" width="50%" height="1em" />
          </div>
        ) : objectsError !== null ? null : (
          <>
            {/* Why objects are ticked that nobody ticked here: the fill of the
                org, on the objects of its own that hold no record. */}
            {filled && filled.orgId === selectedOrgId && filled.objects.length > 0 && (
              <p className="text-xs text-text-secondary" data-testid="seed-fill-ticked">
                {t('seed.fill.ticked', {
                  count: filled.objects.length,
                  org: orgDisplayName(
                    orgs.find((org) => org.id === filled.orgId),
                    filled.orgId,
                  ),
                })}
              </p>
            )}
            <Step2SelectObjects
              availableObjects={availableObjects}
              selectedObjects={selectedObjects}
              onToggle={handleToggleObject}
              ownObjects={ownObjects}
            />

            {/* Inline volume inputs for selected objects */}
            {selectedObjects.length > 0 && (
              <div className="flex flex-col gap-1">
                <span className="text-xs font-medium text-text-primary">
                  {t('common.recordCountLabel')}
                </span>
                {selectedObjects.map((obj) => {
                  const count = volumes[obj]?.count ?? 100;
                  // Past what the host takes, the run was refused once sent,
                  // as a payload it did not take: said here, by the field.
                  const tooMany = count > SEED_MAX_RECORDS_PER_OBJECT;
                  const tooManyId = `volume-${obj}-too-many`;
                  return (
                    <div key={obj} className="flex flex-col gap-0.5">
                      <div className="flex items-center gap-2 text-xs">
                        <span className="w-40 truncate text-text-primary">{obj}</span>
                        <Input
                          type="number"
                          min={1}
                          max={SEED_MAX_RECORDS_PER_OBJECT}
                          // "Record count" heads the whole list; each row's own
                          // name is the object in the span beside the field.
                          aria-label={t('a11y.recordCountFor', { object: obj })}
                          aria-invalid={tooMany || undefined}
                          aria-describedby={tooMany ? tooManyId : undefined}
                          value={count}
                          onChange={(e) => onChangeVolume(obj, parseInt(e.target.value, 10) || 0)}
                          className="w-24"
                          data-testid={`volume-${obj}`}
                        />
                      </div>
                      {tooMany && (
                        <p
                          id={tooManyId}
                          className="text-xs text-status-error"
                          data-testid={tooManyId}
                        >
                          {t('seed.volumeTooMany', {
                            object: obj,
                            most: SEED_MAX_RECORDS_PER_OBJECT.toLocaleString(uiLocale()),
                          })}
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </>
        ))}
    </div>
  );
};
