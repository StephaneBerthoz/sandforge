import React, { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ALIAS_PLACEHOLDER,
  SYNC_CONFIG_FILE_MAX_CHARS,
  TRANSFORM_RULE_BAD_PATTERN,
  TRANSFORM_RULE_NO_FIELD,
  aliasWordOf,
  freeSyncConfigName,
  orgDisplayName,
  readSyncConfigFile,
  syncConfigFileLine,
  syncConfigFileName,
  syncConfigFileText,
  syncConfigFromFile,
} from '@sandforge/shared';
import type { SyncConfigLoadResponse, SyncConfigSaveResponse } from '@sandforge/shared';
import { useBridgeMutation } from '../../hooks/useBridgeMutation';
import { useFileSave } from '../../hooks/useFileSave';
import { useOrgStore } from '../../stores/useOrgStore';
import { useAnonymizationModeStore } from '../../stores/useAnonymizationModeStore';
import { orgOptionLabel } from '../../utils/orgFormatters';
import { formatNumber } from '../../utils/formatters';
import { withoutItsStatement } from '../../utils/quotedStatement';
import { AdminCopy } from '../../components/ui/AdminCopy';
import { Button } from '../../components/ui/Button';
import { Select } from '../../components/ui/Select';

/** A saved configuration as the Saved tab lists it, with the orgs it runs between. */
export interface SyncConfigFileRow {
  id: string;
  name: string;
  sourceOrgId?: string;
  targetOrgId?: string;
}

/** The text of a file the user picked. */
function fileText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error ?? new Error('unreadable'));
    reader.readAsText(file);
  });
}

/**
 * A saved configuration's Export… and its command line. Export reads the
 * configuration back from the host and writes it through the Save dialog, as
 * `*.sandforge-sync.json`, its orgs as their roles; the line runs that file
 * from a terminal as a dry run, between the two orgs by their aliases, kept
 * in the project's `.sandforge/sync` between runs, in the editor's mode
 * everything when it is set. An org with no alias of its own is `<alias>` on
 * the line (`aliasWordOf`), and the row says how to give it one: the registry
 * keeps the username for its alias, and the line is copied to a team or a CI
 * job. Neither writes anything to an org.
 */
export const SyncConfigFileActions: React.FC<{ config: SyncConfigFileRow; disabled: boolean }> = ({
  config,
  disabled,
}) => {
  const { t } = useTranslation();
  const orgs = useOrgStore((s) => s.orgs);
  const { save, saving } = useFileSave();
  const load = useBridgeMutation<SyncConfigLoadResponse['payload']>('sync:config:load', {
    responseType: 'sync:config:load:response',
  });
  const fileName = syncConfigFileName(config.name);

  // Each answer is written once: the configuration as the host holds it.
  const written = useRef<SyncConfigLoadResponse['payload'] | null>(null);
  const loaded = load.data;
  useEffect(() => {
    if (!loaded || written.current === loaded) return;
    written.current = loaded;
    if (loaded.config) save(fileName, syncConfigFileText(loaded.config), ['json']);
  }, [loaded, save, fileName]);

  const source = orgs.find((org) => org.id === config.sourceOrgId);
  const target = orgs.find((org) => org.id === config.targetOrgId);
  const unaliased =
    source && target
      ? [source, target].filter((org) => aliasWordOf(org) === ALIAS_PLACEHOLDER)
      : [];
  // The mode the editor's runs go in, which the line carries: the file of a
  // configuration that follows the mode says nothing of it.
  const mode = useAnonymizationModeStore((st) =>
    st.setting === 'everything' ? 'everything' : 'standard',
  );
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        disabled={disabled}
        loading={load.loading || saving}
        onClick={() => load.mutate({ id: config.id })}
        aria-label={t('syncParts.savedConfigs.exportNamed', { name: config.name })}
        data-testid={`export-config-${config.id}`}
      >
        {t('syncParts.savedConfigs.export')}
      </Button>
      {source !== undefined && target !== undefined && (
        <AdminCopy
          text={syncConfigFileLine(fileName, aliasWordOf(source), aliasWordOf(target), mode)}
          testId={`copy-config-line-${config.id}`}
          labelKey="asCode.copyLine"
          copiedKey="asCode.copied"
        />
      )}
      {unaliased.length > 0 && (
        <span
          className="basis-full text-text-secondary"
          data-testid={`copy-config-line-${config.id}-no-alias`}
        >
          {unaliased.map((org) => t('asCode.noAlias', { org: orgDisplayName(org) })).join(' ')}
        </span>
      )}
      {load.error && (
        <span
          role="alert"
          className="basis-full text-status-error"
          data-testid={`export-config-error-${config.id}`}
        >
          {load.error}
        </span>
      )}
      {loaded && !loaded.config && (
        <span
          role="alert"
          className="text-status-error"
          data-testid={`export-config-gone-${config.id}`}
        >
          {t('syncParts.savedConfigs.gone')}
        </span>
      )}
    </>
  );
};

/** A file read, waiting for the two orgs it runs between. */
interface PickedFile {
  fileName: string;
  config: Record<string, unknown>;
}

/** What the extension refuses a configuration by before it keeps anything of it. */
const REFUSED: ReadonlySet<string> = new Set([
  'INVALID_PAYLOAD',
  TRANSFORM_RULE_NO_FIELD,
  TRANSFORM_RULE_BAD_PATTERN,
]);

/**
 * Import…: a configuration's file, read and saved among the saved
 * configurations between the two orgs picked here, whatever orgs the file
 * names: its orgs are roles, or another machine's ids. The host checks it with
 * the schema a save and a run check, and refuses it, saving nothing, with
 * where it is wrong. A file whose id a saved configuration has replaces it,
 * as `sandforge sync --config-file` takes the file as it is: the file wins.
 * A name another configuration has is numbered.
 */
export const SyncConfigImport: React.FC<{
  saved: ReadonlyArray<{ id: string; name: string }>;
  disabled: boolean;
}> = ({ saved, disabled }) => {
  const { t } = useTranslation();
  const orgs = useOrgStore((s) => s.orgs);
  const orgOptions = orgs.map((org) => ({ value: org.id, label: orgOptionLabel(org, t) }));
  const input = useRef<HTMLInputElement>(null);
  const formId = useId();
  const [picked, setPicked] = useState<PickedFile | null>(null);
  const [notRead, setNotRead] = useState<string | null>(null);
  const [sourceOrgId, setSourceOrgId] = useState('');
  const [targetOrgId, setTargetOrgId] = useState('');
  /** The name the configuration was saved under, and whether it replaced a saved one. */
  const [sent, setSent] = useState<{ name: string; replaced: boolean } | null>(null);
  const saving = useBridgeMutation<SyncConfigSaveResponse['payload']>('sync:config:save', {
    responseType: 'sync:config:save:response',
    errorType: 'sync:error',
  });

  const read = (file: File): void => {
    setNotRead(null);
    setPicked(null);
    setSent(null);
    saving.reset();
    if (file.size > SYNC_CONFIG_FILE_MAX_CHARS) {
      setNotRead(
        t('syncParts.savedConfigs.importTooLarge', {
          name: file.name,
          max: formatNumber(SYNC_CONFIG_FILE_MAX_CHARS),
        }),
      );
      return;
    }
    fileText(file).then(
      (text) => {
        const reading = readSyncConfigFile(text);
        if (!reading.ok) {
          setNotRead(
            reading.reason === 'not_json'
              ? t('syncParts.savedConfigs.importNotJson', { name: file.name })
              : reading.reason === 'too_large'
                ? t('syncParts.savedConfigs.importTooLarge', {
                    name: file.name,
                    max: formatNumber(SYNC_CONFIG_FILE_MAX_CHARS),
                  })
                : t('syncParts.savedConfigs.importNotConfig', { name: file.name }),
          );
          return;
        }
        setPicked({ fileName: file.name, config: reading.config });
      },
      () => setNotRead(t('syncParts.savedConfigs.importUnreadable', { name: file.name })),
    );
  };

  const handleSave = (): void => {
    if (!picked || !sourceOrgId || !targetOrgId) return;
    const config = syncConfigFromFile(picked.config, { sourceOrgId, targetOrgId }, () =>
      crypto.randomUUID(),
    );
    const id = String(config['id']);
    const name = freeSyncConfigName(saved, String(picked.config['name']), id);
    setSent({ name, replaced: saved.some((each) => each.id === id) });
    saving.mutate({ config: { ...config, name }, file: picked.config });
  };

  const answer = saving.loading ? null : saving.data;
  const done = answer?.success === true && sent !== null;
  useEffect(() => {
    if (done) setPicked(null);
  }, [done]);

  // Why it is refused is said as for any request: what was not done is said here.
  const refused =
    saving.error !== null && REFUSED.has(saving.errorCode ?? '')
      ? [saving.error, t('syncParts.savedConfigs.importRefused')].join(' ')
      : saving.error;
  const refusal =
    notRead ??
    refused ??
    (answer && !answer.success ? t('syncParts.savedConfigs.importNameTaken') : null);
  return (
    <div className="flex flex-col gap-(--sf-space-2)" data-testid="sync-config-import">
      <div className="flex flex-wrap items-center justify-between gap-(--sf-space-2)">
        <p className="flex-1 min-w-48 text-xs text-text-secondary">
          {t('syncParts.savedConfigs.fileHint')}
        </p>
        <Button
          variant="secondary"
          size="sm"
          disabled={disabled}
          onClick={() => input.current?.click()}
          data-testid="sync-config-import-btn"
        >
          {t('syncParts.savedConfigs.import')}
        </Button>
        <input
          ref={input}
          type="file"
          accept=".json,application/json"
          className="hidden"
          tabIndex={-1}
          data-testid="sync-config-import-input"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) read(file);
            // The same file picked again is read again.
            e.target.value = '';
          }}
        />
      </div>
      {picked && (
        <div
          role="group"
          aria-labelledby={`${formId}-title`}
          className="flex flex-col gap-(--sf-space-2) rounded-sm border border-(--sf-border) p-(--sf-space-2)"
          data-testid="sync-config-import-orgs"
        >
          <p id={`${formId}-title`} className="text-xs text-text-primary">
            {t('syncParts.savedConfigs.importOrgs', {
              file: picked.fileName,
              name: String(picked.config['name']),
            })}
          </p>
          <div className="grid grid-cols-1 gap-(--sf-space-2) md:grid-cols-2">
            <Select
              label={t('syncParts.sourceOrg')}
              data-testid="sync-config-import-source"
              options={orgOptions}
              placeholder={t('common.selectOrg')}
              value={sourceOrgId}
              onChange={(e) => setSourceOrgId(e.target.value)}
            />
            <Select
              label={t('syncParts.targetOrg')}
              data-testid="sync-config-import-target"
              options={orgOptions}
              placeholder={t('common.selectOrg')}
              value={targetOrgId}
              onChange={(e) => setTargetOrgId(e.target.value)}
            />
          </div>
          <div className="flex items-center gap-(--sf-space-2)">
            <Button
              variant="primary"
              size="sm"
              disabled={!sourceOrgId || !targetOrgId || sourceOrgId === targetOrgId || disabled}
              loading={saving.loading}
              onClick={handleSave}
              data-testid="sync-config-import-save"
            >
              {t('syncParts.savedConfigs.importSave')}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setPicked(null)}
              data-testid="sync-config-import-cancel"
            >
              {t('common.cancel')}
            </Button>
          </div>
        </div>
      )}
      {done && sent && (
        <p className="text-xs text-text-secondary" role="status" data-testid="sync-config-imported">
          {sent.replaced
            ? t('syncParts.savedConfigs.importReplaced', { name: sent.name })
            : t('syncParts.savedConfigs.imported', { name: sent.name })}
        </p>
      )}
      {refusal && (
        <p
          className="text-xs text-status-error"
          role="alert"
          data-testid="sync-config-import-error"
        >
          {withoutItsStatement(refusal)}
        </p>
      )}
    </div>
  );
};
