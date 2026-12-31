import React from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type {
  PipelineAct,
  PipelineDefinition,
  PipelineMaskingTemplateInfo,
  PipelineSyncConfigInfo,
  SalesforceOrg,
} from '@sandforge/shared';
import { orgDisplayName } from '@sandforge/shared';
import { DangerConfirm } from '../../components/ui/DangerConfirm';

/** Props of {@link RunConfirm}. */
export interface RunConfirmProps {
  /** The pipeline to run. */
  pipeline: PipelineDefinition;
  open: boolean;
  /** Its steps that write over or delete (`actsToConfirm`). */
  acts: readonly PipelineAct[];
  orgs: readonly SalesforceOrg[];
  syncConfigs: readonly PipelineSyncConfigInfo[] | undefined;
  maskingTemplates: readonly PipelineMaskingTemplateInfo[] | undefined;
  onClose: () => void;
  /** Run it: the orgs' names were typed. */
  onConfirm: () => void;
}

/** What one step will do to its org, in sentences. */
function actWords(
  t: TFunction,
  act: PipelineAct,
  org: string,
  { pipeline, syncConfigs, maskingTemplates }: RunConfirmProps,
): string {
  const config =
    pipeline.steps.find((step) => step.id === act.stepId && step.name === act.step)?.config ?? {};
  if (act.act === 'rewind') return t('automation.runConfirm.rewind', { org });
  if (act.act === 'sync') {
    const saved = syncConfigs?.find((each) => each.id === config['configId']);
    const { carried, byId } = act.deletes ?? {};
    const words = { org, name: saved?.name ?? '', objects: (byId ?? []).join(', ') };
    if (!carried) return t('automation.runConfirm.syncById', words);
    return [
      t('automation.runConfirm.sync', words),
      ...(byId ? [t('automation.runConfirm.syncAlsoById', words)] : []),
    ].join(' ');
  }
  const template = maskingTemplates?.find((each) => each.id === config['templateId']);
  const one = config['object'];
  const objects = typeof one === 'string' && one !== '' ? [one] : (template?.objects ?? []);
  const words = {
    org,
    objects: objects.join(', '),
    name: template?.name ?? String(config['templateId'] ?? ''),
  };
  const where = config['where'];
  return [
    objects.length > 0
      ? t('automation.runConfirm.mask', words)
      : t('automation.runConfirm.maskEvery', words),
    ...(typeof where === 'string' && where.trim() !== ''
      ? [t('automation.runConfirm.maskFiltered')]
      : []),
    ...(config['purgeHistory'] === true ? [t('automation.runConfirm.maskHistory')] : []),
  ].join(' ');
}

/**
 * What a click on Run asks before a pipeline that writes over records or
 * deletes some: each such step with what it will do, once for the whole run,
 * and the names of the orgs typed, as the DataOps page asks for one masking.
 * A pipeline that masks started at the click.
 */
export const RunConfirm: React.FC<RunConfirmProps> = (props) => {
  const { t } = useTranslation();
  const { pipeline, open, acts, orgs, onClose, onConfirm } = props;
  const nameOf = (orgId: string | undefined): string => {
    const org = orgs.find((each) => each.id === orgId);
    return org ? orgDisplayName(org) : (orgId ?? '');
  };
  const names = [...new Set(acts.map((act) => nameOf(act.orgId)).filter((name) => name !== ''))];
  const name = pipeline.name.trim() || t('automation.newPipeline');
  return (
    <DangerConfirm
      open={open}
      onClose={onClose}
      onConfirm={onConfirm}
      title={t('automation.runConfirm.title', { name })}
      description={t('automation.runConfirm.description')}
      confirmText={names.join(', ') || name}
      confirmLabel={t('automation.run')}
    >
      <ol className="flex list-decimal flex-col gap-2 pl-4" data-testid="run-confirm-steps">
        {acts.map((act, index) => (
          <li key={`${act.stepId}-${index}`} className="wrap-anywhere">
            <span className="font-semibold">{act.step}</span>
            <br />
            {actWords(t, act, nameOf(act.orgId), props)}
          </li>
        ))}
      </ol>
    </DangerConfirm>
  );
};
