import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  FROZEN_CONFIG_FILE_MAX_CHARS,
  readFrozenConfigFile,
  type FrozenConfigExportResult,
  type FrozenConfigImportResult,
} from '@sandforge/shared';
import { useBridgeMutation } from '../../hooks/useBridgeMutation';
import { useFileSave } from '../../hooks/useFileSave';
import { formatNumber } from '../../utils/formatters';
import { lazyPart } from '../../utils/loadOnce';
import { withoutItsStatement } from '../../utils/quotedStatement';
import { Button } from '../../components/ui/Button';
import { PartBoundary } from '../../components/ui/PartBoundary';
import { PartSuspense } from '../../components/ui/PartSuspense';

/*
 * How a line refused is worded, loaded by the first file refused: the page's
 * first screen, held to the files it may fetch, draws none.
 */
const SchemaIssueText = lazyPart(() =>
  import('../../components/ui/SchemaIssueText').then((module) => ({
    default: module.SchemaIssueText,
  })),
);

/** The text of a file the user picked. */
function fileText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error ?? new Error('unreadable'));
    reader.readAsText(file);
  });
}

/** Where a file is refused, and why, a line each: the file as a whole when no key is named. */
const Refusals: React.FC<{ refusals: ReadonlyArray<{ path: string; message: string }> }> = ({
  refusals,
}) => {
  const lines = refusals.map(({ path, message }) => `${path || 'the file'}: ${message}`);
  /** The lines, each as `say` words it: as the extension wrote them, while their words come. */
  const list = (say: (line: string) => React.ReactNode): React.ReactElement => (
    <ul className="ml-4 list-disc">
      {lines.map((line) => (
        <li key={line}>{say(line)}</li>
      ))}
    </ul>
  );
  return (
    <PartBoundary>
      <PartSuspense fallback={list((line) => line)}>
        {list((line) => (
          <SchemaIssueText line={line} />
        ))}
      </PartSuspense>
    </PartBoundary>
  );
};

/**
 * Export of the saved configuration: the host makes the file — the keys of
 * Frozen's schema alone, the folders of this machine left out, a rules file of
 * the workspace named from its root — and the page writes it through the Save
 * dialog, once per answer.
 */
export function useFrozenConfigExport(): {
  exportConfig: () => void;
  busy: boolean;
  answer: FrozenConfigExportResult | null;
  error: string | null;
} {
  const { save, saving } = useFileSave();
  const exported = useBridgeMutation<FrozenConfigExportResult>('frozen:config:export');
  const written = useRef<FrozenConfigExportResult | null>(null);
  const answer = exported.data;
  useEffect(() => {
    if (!answer || written.current === answer) return;
    written.current = answer;
    if ('text' in answer) save(answer.fileName, answer.text, ['json']);
  }, [answer, save]);
  return {
    exportConfig: () => exported.mutate(),
    busy: exported.loading || saving,
    answer,
    error: exported.error,
  };
}

/** What an export wrote, and left out of the file; or why it wrote none. */
export const FrozenConfigExportNote: React.FC<{
  answer: FrozenConfigExportResult | null;
  /** Why the extension answered with no file at all. */
  error: string | null;
  testId: string;
}> = ({ answer, error, testId }) => {
  const { t } = useTranslation();
  if (error !== null) {
    return (
      <p role="alert" className="text-xs text-status-error" data-testid={`${testId}-error`}>
        {withoutItsStatement(error)}
      </p>
    );
  }
  if (!answer) return null;
  if ('missing' in answer) {
    return (
      <p role="alert" className="text-xs text-status-error" data-testid={`${testId}-refused`}>
        {t('frozen.configFile.missing')}
      </p>
    );
  }
  if ('refusals' in answer) {
    return (
      <div role="alert" className="text-xs text-status-error" data-testid={`${testId}-refused`}>
        <p>{t('frozen.configFile.refused')}</p>
        <Refusals refusals={answer.refusals} />
      </div>
    );
  }
  const said = [
    ...(answer.leftOut.length > 0
      ? [t('frozen.configFile.leftOut', { keys: answer.leftOut.join(', ') })]
      : []),
    ...(answer.rulesFile.kind === 'relative'
      ? [t('frozen.configFile.rulesRelative', { path: answer.rulesFile.path })]
      : answer.rulesFile.kind === 'leftOut'
        ? [t('frozen.configFile.rulesLeftOut')]
        : []),
  ];
  if (said.length === 0) return null;
  return (
    <p className="text-[11px] text-text-secondary" data-testid={`${testId}-note`}>
      {said.join(' ')}
    </p>
  );
};

/** Props of {@link FrozenConfigFiles}. */
export interface FrozenConfigFilesProps {
  /** Whether Export is held: no configuration saved, or an edit not saved yet. */
  disabled: boolean;
  /** The id of what says why Export is held. */
  heldBy?: string;
  /** Read the configuration again: an import replaced it. */
  onImported: () => void;
}

/**
 * Export and Import of the project's configuration, on the Extract tab's
 * settings card. Export writes the saved configuration as a file to commit,
 * `*.sandforge-frozen.json`, which `sandforge frozen --config` and a frozen
 * resource of `sandforge.yaml` read. Import reads such a file in the page —
 * JSON, an object with a root object — and the host holds it whole to Frozen's
 * schema, the one the environment applies: refused, nothing changes, and each
 * place it is wrong is named; taken, the file replaces the configuration, the
 * folders of this machine it does not give kept.
 */
export const FrozenConfigFiles: React.FC<FrozenConfigFilesProps> = ({
  disabled,
  heldBy,
  onImported,
}) => {
  const { t } = useTranslation();
  const exporting = useFrozenConfigExport();
  const importing = useBridgeMutation<FrozenConfigImportResult>('frozen:config:import', {
    errorType: 'frozen:config:import:error',
  });
  const input = useRef<HTMLInputElement>(null);
  /** The file sent, by its name, or why it was not. */
  const [sent, setSent] = useState<string | null>(null);
  const [notRead, setNotRead] = useState<string | null>(null);

  const read = (file: File): void => {
    setNotRead(null);
    setSent(null);
    importing.reset();
    const tooLarge = t('frozen.configFile.importTooLarge', {
      file: file.name,
      max: formatNumber(FROZEN_CONFIG_FILE_MAX_CHARS),
    });
    if (file.size > FROZEN_CONFIG_FILE_MAX_CHARS) {
      setNotRead(tooLarge);
      return;
    }
    fileText(file).then(
      (text) => {
        const reading = readFrozenConfigFile(text);
        if (!reading.ok) {
          setNotRead(
            reading.reason === 'not_json'
              ? t('frozen.configFile.importNotJson', { file: file.name })
              : reading.reason === 'too_large'
                ? tooLarge
                : t('frozen.configFile.importNotConfig', { file: file.name }),
          );
          return;
        }
        setSent(file.name);
        importing.mutate({ config: reading.config });
      },
      () => setNotRead(t('frozen.configFile.importUnreadable', { file: file.name })),
    );
  };

  const answer = importing.loading ? null : importing.data;
  const imported = answer?.saved === true ? answer : null;
  // Read again once per configuration imported: the form shows the file's.
  const told = useRef<FrozenConfigImportResult | null>(null);
  useEffect(() => {
    if (!imported || told.current === imported) return;
    told.current = imported;
    onImported();
  }, [imported, onImported]);

  return (
    <div className="flex flex-col gap-1" data-testid="frozen-config-files">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          size="sm"
          disabled={disabled}
          focusableWhenDisabled
          aria-describedby={disabled ? heldBy : undefined}
          loading={exporting.busy}
          onClick={exporting.exportConfig}
          data-testid="frozen-config-export"
        >
          {t('frozen.configFile.export')}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          loading={importing.loading}
          onClick={() => input.current?.click()}
          data-testid="frozen-config-import"
        >
          {t('frozen.configFile.import')}
        </Button>
        <input
          ref={input}
          type="file"
          accept=".json,application/json"
          className="hidden"
          tabIndex={-1}
          data-testid="frozen-config-import-input"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) read(file);
            // The same file picked again is read again.
            e.target.value = '';
          }}
        />
      </div>
      <p className="text-[11px] text-text-secondary" data-testid="frozen-config-files-hint">
        {t('frozen.configFile.hint')}
      </p>
      <FrozenConfigExportNote
        answer={exporting.answer}
        error={exporting.error}
        testId="frozen-config-export"
      />
      {imported && sent && (
        <p
          className="text-xs text-text-secondary"
          role="status"
          data-testid="frozen-config-imported"
        >
          {[
            t('frozen.configFile.imported', { file: sent }),
            ...(imported.kept.length > 0
              ? [t('frozen.configFile.importKept', { keys: imported.kept.join(', ') })]
              : []),
            ...(imported.rulesFilePath
              ? [t('frozen.configFile.importRules', { path: imported.rulesFilePath })]
              : []),
          ].join(' ')}
        </p>
      )}
      {(notRead || importing.error || answer?.saved === false) && (
        <div
          role="alert"
          className="text-xs text-status-error"
          data-testid="frozen-config-import-error"
        >
          {notRead ?? importing.error}
          {answer?.saved === false && (
            <>
              <p>{t('frozen.configFile.importRefused', { file: sent ?? '' })}</p>
              <Refusals refusals={answer.refusals} />
            </>
          )}
        </div>
      )}
    </div>
  );
};
