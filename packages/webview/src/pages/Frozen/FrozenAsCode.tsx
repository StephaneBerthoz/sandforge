import React from 'react';
import { useTranslation } from 'react-i18next';
import { ALIAS_PLACEHOLDER, aliasWordOf, orgDisplayName } from '@sandforge/shared';
import type { FrozenAsCodeResult, FrozenMachineKey } from '@sandforge/shared';
import { useBridgeQuery } from '../../hooks/useBridgeQuery';
import { useOrgStore } from '../../stores/useOrgStore';
import { AdminCopy } from '../../components/ui/AdminCopy';
import { AsCodeCopy } from '../../components/ui/AsCodeCopy';
import { Button } from '../../components/ui/Button';
import { FrozenConfigExportNote, useFrozenConfigExport } from './FrozenConfigFile';

/** The flag of the command line each folder of this machine is named by. */
const PLACE_FLAGS: Readonly<Record<FrozenMachineKey, string>> = {
  sasDir: '--sas-dir',
  datasetDir: '--dataset',
};

/** Props of {@link FrozenAsCode}. */
export interface FrozenAsCodeProps {
  /** The org the line loads into; none, the resource alone. */
  targetOrgId?: string;
  /** What the test ids begin with. */
  testId: string;
}

/**
 * The dataset frozen on this machine as code, under an extraction's result
 * and a load's report: Export configuration…, the line that loads the dataset
 * from a terminal as a dry run, and the frozen resource of `sandforge.yaml`.
 *
 * The host reads the dataset — the version its manifest stamps, the digest of
 * the files a load reads — and the resource pins it so, its folder read from
 * `SANDFORGE_FROZEN_DATASET`: the dataset lives outside the repository. The
 * line and the resource read the configuration's file, which Export writes;
 * the line names a folder of this machine only where the panel's is not the
 * default, and goes to the clipboard alone, never into a file.
 */
export const FrozenAsCode: React.FC<FrozenAsCodeProps> = ({ targetOrgId, testId }) => {
  const { t } = useTranslation();
  const query = useBridgeQuery<FrozenAsCodeResult>(
    'frozen:asCode',
    targetOrgId ? { targetOrgId } : {},
    { errorType: 'frozen:asCode:error' },
  );
  const exporting = useFrozenConfigExport();
  // The host names an org with no alias of its own `<alias>` on the line.
  const target = useOrgStore((s) => s.orgs.find((org) => org.id === targetOrgId));
  const unaliased =
    target && aliasWordOf(target) === ALIAS_PLACEHOLDER ? [orgDisplayName(target)] : [];
  if (query.error) {
    return (
      <p role="alert" className="text-xs text-status-error" data-testid={`${testId}-error`}>
        {query.error}
      </p>
    );
  }
  const code = query.data;
  if (!code || 'missing' in code) return null;
  const note = [
    t('frozen.asCode.note', {
      file: code.configFile,
      dataset: code.datasetDir,
      version: code.dataset.version,
    }),
    ...(code.places.length > 0
      ? [
          t('frozen.asCode.places', {
            flags: code.places.map((key) => PLACE_FLAGS[key]).join(', '),
          }),
        ]
      : []),
  ].join(' ');
  return (
    <div className="flex flex-col gap-2" data-testid={testId}>
      <div>
        <Button
          variant="secondary"
          size="sm"
          loading={exporting.busy}
          onClick={exporting.exportConfig}
          data-testid={`${testId}-export`}
        >
          {t('frozen.configFile.export')}
        </Button>
      </div>
      <FrozenConfigExportNote
        answer={exporting.answer}
        error={exporting.error}
        testId={`${testId}-export`}
      />
      {code.line !== undefined ? (
        <AsCodeCopy
          line={code.line}
          yaml={code.yaml}
          testId={`${testId}-code`}
          note={note}
          unaliased={unaliased}
        />
      ) : (
        <div className="flex flex-col gap-1 text-xs">
          <div>
            <AdminCopy
              text={code.yaml}
              testId={`${testId}-yaml`}
              labelKey="asCode.copyYaml"
              copiedKey="asCode.copied"
            />
          </div>
          <p className="text-text-secondary" data-testid={`${testId}-no-target`}>
            {`${t('frozen.asCode.noTarget')} ${note}`}
          </p>
        </div>
      )}
    </div>
  );
};
