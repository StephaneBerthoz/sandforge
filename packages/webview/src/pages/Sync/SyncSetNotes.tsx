import React from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/Button';

/** Props for {@link NotInSource}. */
export interface NotInSourceProps {
  /** The objects of the set the source does not hold. */
  objects: readonly string[];
  /** The source org, as the user knows it. */
  org: string;
  /** Take them off the set. */
  onRemove: () => void;
}

/**
 * The objects of the set the source org just picked does not hold: the set is
 * kept as it was made, and a run of it would find nothing of these.
 */
export const NotInSource: React.FC<NotInSourceProps> = ({ objects, org, onRemove }) => {
  const { t } = useTranslation();
  if (objects.length === 0) return null;
  return (
    <div
      className="flex flex-wrap items-center gap-(--sf-space-2) text-xs text-status-warning"
      role="status"
      data-testid="sync-not-in-source"
    >
      <p>{t('syncParts.notInSource', { org, objects: objects.join(', ') })}</p>
      <Button
        variant="secondary"
        size="sm"
        onClick={onRemove}
        data-testid="sync-not-in-source-remove"
      >
        {t('syncParts.notInSourceRemove')}
      </Button>
    </div>
  );
};

/** Props for {@link ConfigPutAway}. */
export interface ConfigPutAwayProps {
  /** The saved configuration that was open. */
  name: string;
  /** Open it again, on the step that runs it. */
  onReopen: () => void;
}

/**
 * Said on the wizard's own steps once a saved configuration was open: they
 * show the wizard's draft, whose orgs and objects are not the configuration's,
 * and read as though it had lost its own.
 */
export const ConfigPutAway: React.FC<ConfigPutAwayProps> = ({ name, onReopen }) => {
  const { t } = useTranslation();
  return (
    <div
      className="flex flex-wrap items-center gap-(--sf-space-2) rounded-sm border border-(--sf-border) p-(--sf-space-2) text-xs text-text-primary"
      role="status"
      data-testid="sync-config-put-away"
    >
      <p>{t('syncParts.savedConfigs.putAway', { name })}</p>
      <Button
        variant="secondary"
        size="sm"
        onClick={onReopen}
        data-testid="sync-config-put-away-reopen"
      >
        {t('syncParts.savedConfigs.reopen', { name })}
      </Button>
    </div>
  );
};
