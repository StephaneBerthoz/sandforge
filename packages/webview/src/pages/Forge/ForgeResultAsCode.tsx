import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ALIAS_PLACEHOLDER,
  FORGE_FILE_CHECKPOINT_KEY,
  FORGE_RESOURCE_MAX_TOTAL,
  aliasWordOf,
  forgeAsCode,
  orgDisplayName,
} from '@sandforge/shared';
import { useForgeStore } from '../../stores/useForgeStore';
import { useOrgStore } from '../../stores/useOrgStore';
import { useFileSave } from '../../hooks/useFileSave';
import { AsCodeCopy } from '../../components/ui/AsCodeCopy';
import { Button } from '../../components/ui/Button';
import { formatNumber } from '../../utils/formatters';
import { clonesWholeOrg, excludedOn, fieldsAsReadOn, templateFromRun } from './forgeRunConfig';
import { templateFileContent, templateFileName } from './forgeTemplateFile';

/**
 * A clone as code, on its results: Export template…, the line that clones it
 * again from a terminal, and the forge resource of `sandforge.yaml` it is.
 *
 * What the run decided beyond what it cloned from — the decisions taken on its
 * gaps, what it left out, its filters, mappings, depth, caps and anonymization
 * down to the fields and its mode — goes in its template, the one Save as
 * template keeps: the line (`--template`) and the resource
 * (`template: { file, id }`) read it from the file Export writes. A clone of
 * the whole org takes no template: its line says its anonymization, contact
 * points, owners and sample, and reads the choices Review made, the objects
 * left out on the graph, the method of each category and the personal fields
 * copied as they are among them, from the file Export choices… writes
 * (`--config`). Its resource is copied only where it says all the run did.
 * A run given no resource says why: what it did that no key holds, or more
 * records than a resource lets one write, whatever it cloned from.
 *
 * The files, the mute and the checkpoint Review chose are on the line alone,
 * whichever run it was: the note says so beside a resource.
 */
export const ForgeResultAsCode: React.FC<{ recordCount: number }> = ({ recordCount }) => {
  const { t } = useTranslation();
  const config = useForgeStore((s) => s.config);
  const graph = useForgeStore((s) => s.graph);
  const anonymizationRules = useForgeStore((s) => s.anonymizationRules);
  const anonymizationPresetId = useForgeStore((s) => s.anonymizationPresetId);
  const fileCopy = useForgeStore((s) => s.fileCopy);
  const muteAutomation = useForgeStore((s) => s.muteAutomation);
  const checkpointFirst = useForgeStore((s) => s.checkpointFirst);
  const orgs = useOrgStore((s) => s.orgs);
  const { save, saving } = useFileSave();

  const root = graph?.nodes[0]?.objectApiName ?? 'Forge';
  // One template per results shown: the id the resource names is the one the
  // file Export writes holds.
  const template = useMemo(
    () =>
      config && !clonesWholeOrg(config)
        ? templateFromRun({
            id: `tpl-${Date.now()}`,
            name: `${root} clone`,
            description: '',
            config,
            anonymizationRules,
            anonymizationPresetId,
            objectCount: (graph?.nodes ?? []).filter((node) => node.included).length,
            recordCount,
            savedAt: new Date().toISOString(),
            graph,
            fileCopy,
          })
        : null,
    [config, graph, anonymizationRules, anonymizationPresetId, fileCopy, recordCount, root],
  );
  if (!config) return null;
  const sourceOrg = orgs.find((org) => org.id === config.sourceOrgId);
  const targetOrg = orgs.find((org) => org.id === config.targetOrgId);
  if (sourceOrg === undefined || targetOrg === undefined) return null;
  const source = aliasWordOf(sourceOrg);
  const target = aliasWordOf(targetOrg);
  const unaliased = [sourceOrg, targetOrg]
    .filter((org) => aliasWordOf(org) === ALIAS_PLACEHOLDER)
    .map((org) => orgDisplayName(org));
  const fileName = template ? templateFileName(template) : '';
  const code = forgeAsCode({
    // The objects left out on the graph go with those the config names, as
    // the run left them out.
    config: template ? config : { ...config, excludedObjects: excludedOn(config, graph) },
    template: { fileName, id: template?.id ?? '' },
    source,
    target,
    name: root,
    recordCount,
    anonymization: { rules: anonymizationRules, fieldsAsRead: fieldsAsReadOn(graph) },
    // What Execute sent beside the config, which holds none of the three.
    ...(fileCopy.enabled
      ? {
          files: { maxFileSizeMB: fileCopy.maxFileSizeMB, acceptedAsIs: fileCopy.acceptedAsIs },
        }
      : {}),
    muteAutomation,
    checkpointFirst,
  });
  if (!code) return null;
  const choices = code.choices;
  const note = [
    ...(choices ? [t('forgeRun.asCode.choicesNote', { file: choices.fileName })] : []),
    code.readsTemplate
      ? code.noResource === undefined
        ? t('forgeRun.asCode.templateNote', { file: fileName })
        : t('forgeRun.asCode.templateLineNote', { file: fileName })
      : code.noResource === undefined
        ? t('forgeRun.asCode.wholeOrgNote')
        : t('forgeRun.asCode.wholeOrgLineNote'),
    ...(code.noResource === 'records'
      ? [
          t('forgeRun.asCode.pastResourceNote', {
            most: formatNumber(FORGE_RESOURCE_MAX_TOTAL),
          }),
        ]
      : []),
    ...(code.noResource === 'settings' ? [t('forgeRun.asCode.noKeyNote')] : []),
    // What a resource leaves out is said beside one alone.
    ...(code.lineOnly.length > 0 && code.noResource === undefined
      ? [
          t('forgeRun.asCode.lineOnlyNote', {
            flags: code.lineOnly.join(', '),
            key: FORGE_FILE_CHECKPOINT_KEY,
          }),
        ]
      : []),
    ...(code.lineOnly.includes('--files-as-is') ? [t('forgeRun.asCode.filesAsIsNote')] : []),
    ...(config.sample !== undefined ? [t('forgeRun.asCode.sampleFilesNote')] : []),
  ].join(' ');
  return (
    <div className="flex flex-col gap-2" data-testid="forge-result-as-code">
      {template && (
        <div>
          <Button
            variant="secondary"
            size="md"
            disabled={saving}
            focusableWhenDisabled
            onClick={() => save(fileName, templateFileContent(template), ['json'])}
            data-testid="forge-export-run-template"
          >
            {t('forgeRun.asCode.exportTemplate')}
          </Button>
        </div>
      )}
      {choices && (
        <div>
          <Button
            variant="secondary"
            size="md"
            disabled={saving}
            focusableWhenDisabled
            onClick={() => save(choices.fileName, choices.content, ['json'])}
            data-testid="forge-export-run-choices"
          >
            {t('forgeRun.asCode.exportChoices')}
          </Button>
        </div>
      )}
      <AsCodeCopy
        line={code.line}
        {...(code.yaml !== undefined ? { yaml: code.yaml } : {})}
        testId="forge-result-code"
        note={note}
        unaliased={unaliased}
      />
    </div>
  );
};
