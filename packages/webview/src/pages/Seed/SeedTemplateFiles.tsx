import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ALIAS_PLACEHOLDER,
  SEED_TEMPLATE_FILE_MAX_CHARS,
  aliasWordOf,
  orgDisplayName,
  readSeedTemplateFile,
  seedAsCode,
  seedTemplateFileName,
  seedTemplateFileText,
} from '@sandforge/shared';
import type { SeedTemplate, SeedTemplateImportResponse } from '@sandforge/shared';
import { useBridgeMutation } from '../../hooks/useBridgeMutation';
import { useFileSave } from '../../hooks/useFileSave';
import { useOrgStore } from '../../stores/useOrgStore';
import { formatNumber } from '../../utils/formatters';
import { Button } from '../../components/ui/Button';
import { AsCodeCopy } from '../../components/ui/AsCodeCopy';
import { SchemaIssueText } from '../../components/ui/SchemaIssueText';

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
 * Export…: a template written through the Save dialog as the JSON
 * `sandforge seed --template-file` reads, `*.sandforge-seed.json`, which a
 * seed resource of `sandforge.yaml` names by `template: { file }` and the
 * gallery's Import reads back. A built-in template is written under the name
 * the gallery shows it by.
 */
export function useSeedTemplateExport(): {
  exportTemplate: (template: SeedTemplate) => void;
  saving: boolean;
} {
  const { save, saving } = useFileSave();
  const exportTemplate = useCallback(
    (template: SeedTemplate) =>
      save(seedTemplateFileName(template.name), seedTemplateFileText(template), ['json']),
    [save],
  );
  return { exportTemplate, saving };
}

/** What the host answers an import with. */
type Imported = SeedTemplateImportResponse['payload'];

/**
 * Import…: a template's file, sent to the host, which checks it with the
 * schema `--template-file` and a run check, and saves it among the user's
 * templates; one whose id a saved template has replaces it, the file winning.
 * A refusal names where the file is wrong, and saves nothing.
 */
export const SeedTemplateImport: React.FC<{ onImported: () => void }> = ({ onImported }) => {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const [notRead, setNotRead] = useState<string | null>(null);
  const importing = useBridgeMutation<Imported>('seed:template:import', {
    responseType: 'seed:template:import:response',
    errorType: 'seed:error',
  });

  // Each answer is taken up once: a saved template is listed by the gallery.
  const taken = useRef<Imported | null>(null);
  const answer = importing.data;
  useEffect(() => {
    if (!answer || taken.current === answer) return;
    taken.current = answer;
    if (answer.success) onImported();
  }, [answer, onImported]);

  const read = (file: File): void => {
    setNotRead(null);
    importing.reset();
    const tooLarge = t('seed.gallery.importTooLarge', {
      name: file.name,
      max: formatNumber(SEED_TEMPLATE_FILE_MAX_CHARS),
    });
    if (file.size > SEED_TEMPLATE_FILE_MAX_CHARS) {
      setNotRead(tooLarge);
      return;
    }
    fileText(file).then(
      (content) => {
        const reading = readSeedTemplateFile(content);
        if (!reading.ok) {
          setNotRead(
            reading.reason === 'too_large'
              ? tooLarge
              : reading.reason === 'not_json'
                ? t('seed.gallery.importNotJson', { name: file.name })
                : t('seed.gallery.importNotTemplate', { name: file.name }),
          );
          return;
        }
        importing.mutate({ fileName: file.name, content });
      },
      () => setNotRead(t('seed.gallery.importUnreadable', { name: file.name })),
    );
  };

  const refused = answer && !answer.success ? answer.issues : null;
  return (
    <div className="flex flex-col items-end gap-1" data-testid="seed-template-import">
      <Button
        variant="secondary"
        size="sm"
        onClick={() => input.current?.click()}
        loading={importing.loading}
        data-testid="seed-template-import-btn"
      >
        {t('seed.gallery.import')}
      </Button>
      <input
        ref={input}
        type="file"
        accept=".json,application/json"
        className="hidden"
        tabIndex={-1}
        data-testid="seed-template-import-input"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) read(file);
          // The same file picked again is read again.
          e.target.value = '';
        }}
      />
      {answer?.success && !importing.loading && (
        <p
          className="text-xs text-text-secondary"
          role="status"
          data-testid="seed-template-imported"
        >
          {answer.replaced
            ? t('seed.gallery.importReplaced', { name: answer.name })
            : t('seed.gallery.imported', { name: answer.name })}
          {answer.blankFields &&
            ` ${t('seed.gallery.importBlank', { fields: answer.blankFields.join(', ') })}`}
        </p>
      )}
      {(notRead ?? importing.error) && (
        <p
          className="text-xs text-status-error"
          role="alert"
          data-testid="seed-template-import-error"
        >
          {notRead ?? importing.error}
        </p>
      )}
      {refused && (
        <div
          className="text-xs text-status-error"
          role="alert"
          data-testid="seed-template-import-refused"
        >
          <p>{t('seed.gallery.importRefused')}</p>
          <ul className="list-disc pl-4">
            {refused.map((issue) => (
              <li key={issue}>
                <SchemaIssueText line={issue} />
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
};

/**
 * A run's template as code, on its results: Export template…, the line that
 * seeds the org again from a terminal, and the resource of `sandforge.yaml`
 * it is. A built-in template unchanged is named by its id; any other template
 * is run from its file by the line, and written into the resource as objects
 * and relations, or by its file where those cannot say all of it.
 *
 * The line names the org by its alias, the name sf resolves, as Forge's and
 * DataOps' lines do: it named the org as the page shows it, which for an org
 * the Salesforce CLI holds with no alias is its own name or its Organization
 * Id, and the line was refused before it read anything. Such an org is
 * `<alias>` on the line, which says how to give it one (`aliasWordOf`). An
 * org no longer in the registry gets no line.
 */
export const SeedResultAsCode: React.FC<{ template: SeedTemplate; orgId: string | undefined }> = ({
  template,
  orgId,
}) => {
  const { t } = useTranslation();
  const org = useOrgStore((s) => s.orgs.find((held) => held.id === orgId));
  const alias = org !== undefined ? aliasWordOf(org) : undefined;
  const { exportTemplate, saving } = useSeedTemplateExport();
  // A built-in template's name is the key of the gallery's words for it: its
  // file, and a resource of its objects, are named as the gallery shows it.
  const shown = template.name.startsWith('seed.templates.')
    ? { ...template, name: t(template.name) }
    : template;
  const code = alias !== undefined ? seedAsCode(shown, alias) : undefined;
  const note =
    code === undefined || code.form === 'builtIn'
      ? undefined
      : t(code.form === 'file' ? 'seed.results.asCodeFileBoth' : 'seed.results.asCodeFileLine', {
          file: seedTemplateFileName(shown.name),
        });
  return (
    <div className="flex flex-col gap-2" data-testid="seed-result-as-code">
      <div>
        <Button
          variant="secondary"
          size="sm"
          disabled={saving}
          focusableWhenDisabled
          onClick={() => exportTemplate(shown)}
          data-testid="btn-export-run-template"
        >
          {t('seed.results.exportTemplate')}
        </Button>
      </div>
      {code !== undefined && (
        <AsCodeCopy
          line={code.line}
          yaml={code.yaml}
          testId="seed-result-code"
          {...(note !== undefined ? { note } : {})}
          unaliased={alias === ALIAS_PLACEHOLDER && org ? [orgDisplayName(org)] : []}
        />
      )}
    </div>
  );
};
