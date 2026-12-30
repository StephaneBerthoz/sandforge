import React, { useState, useCallback, useRef } from 'react';
import { useFileSave } from '../../hooks/useFileSave';
import { useTranslation } from 'react-i18next';
import { localDay, type ConfigProfileRefusal } from '@sandforge/shared';
import {
  Check,
  Download,
  Upload,
  FileCheck,
  FileUp,
  AlertTriangle,
  CheckCircle,
} from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { useBridgeMutation } from '../../hooks/useBridgeMutation';
import { useBridgeQuery } from '../../hooks/useBridgeQuery';
import { cn } from '../../theme';
import { RefusedText } from '../../components/ui/RefusedText';
import { SchemaIssueText } from '../../components/ui/SchemaIssueText';
import { formatNumber } from '../../utils/formatters';

/**
 * Available configuration categories for export/import.
 *
 * There is no Settings category: SandForge's settings are VS Code settings,
 * which VS Code itself shares, and the category this panel offered exported
 * none of them. `forgePlans` holds Forge's templates (`forge:templates`),
 * and says so: "Forge Plans" named nothing the Forge page shows.
 */
const CONFIG_CATEGORIES = [
  { key: 'syncMappings', labelKey: 'config.categories.syncMappings' },
  { key: 'forgePlans', labelKey: 'config.categories.forgePlans' },
  { key: 'pipelines', labelKey: 'config.categories.pipelines' },
  { key: 'anonymizationTemplates', labelKey: 'config.categories.anonymizationTemplates' },
  { key: 'seedTemplates', labelKey: 'config.categories.seedTemplates' },
] as const;

type CategoryKey = (typeof CONFIG_CATEGORIES)[number]['key'];

/** The text of a file the user picked. */
function fileText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error ?? new Error('unreadable'));
    reader.readAsText(file);
  });
}

/** Why a text is no profile: each rule it breaks, where, or that it is no JSON. */
const ProfileRefused: React.FC<{ why: ConfigProfileRefusal }> = ({ why }) => {
  if (!why.issues?.length)
    return <SchemaIssueText line={why.error ?? ''} notJson={why.notJson ?? false} />;
  return (
    <>
      {why.issues.map(({ path, message }) => (
        <span key={`${path} ${message}`} className="block">
          <SchemaIssueText line={`${path || '(root)'}: ${message}`} />
        </span>
      ))}
    </>
  );
};

/**
 * The Share setup section's body: export what SandForge saved, and import an
 * export, from a file or pasted in. Its heading is the section's.
 */
export const ConfigProfilePanel: React.FC = () => {
  const { save } = useFileSave();
  const { t } = useTranslation();
  const [selectedCategories, setSelectedCategories] = useState<Set<CategoryKey>>(
    () => new Set(CONFIG_CATEGORIES.map((cat) => cat.key)),
  );
  const [importJson, setImportJson] = useState('');
  /** The file the import was read from, or why it could not be: until the text changes. */
  const [importFile, setImportFile] = useState<{ name: string; read: boolean } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [overwrite, setOverwrite] = useState(true);
  const [validationResult, setValidationResult] = useState<
    ({ valid: boolean } & ConfigProfileRefusal) | null
  >(null);

  // Bridge queries/mutations
  const categoriesQuery = useBridgeQuery<{
    categories: Array<{ category: string; entryCount: number }>;
  }>('config:categories', undefined, { responseType: 'config:categories:response' });

  const exportMutation = useBridgeMutation<{
    success: boolean;
    json?: string;
    categoriesExported: number;
    entriesExported: number;
    error?: string;
  }>('config:export', { responseType: 'config:export:response' });

  const importMutation = useBridgeMutation<
    {
      success: boolean;
      categoriesImported: number;
      entriesImported: number;
      warnings: string[];
    } & ConfigProfileRefusal
  >('config:import', { responseType: 'config:import:response' });

  const validateMutation = useBridgeMutation<
    { valid: boolean; categories?: string[] } & ConfigProfileRefusal
  >('config:validate', { responseType: 'config:validate:response' });

  /** Toggle a category in the selection set. */
  const toggleCategory = useCallback((key: CategoryKey) => {
    setSelectedCategories((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  }, []);

  /** Get entry count for a category from the query data. */
  const getEntryCount = useCallback(
    (key: string): number => {
      const cat = categoriesQuery.data?.categories.find((c) => c.category === key);
      return cat?.entryCount ?? 0;
    },
    [categoriesQuery.data],
  );

  /** Handle export action. */
  const handleExport = useCallback(() => {
    if (selectedCategories.size === 0) return;
    exportMutation.mutate({ categories: Array.from(selectedCategories) });
  }, [selectedCategories, exportMutation]);

  /** Copy exported JSON to clipboard. */
  const handleCopyExport = useCallback(async () => {
    if (exportMutation.data?.json) {
      await navigator.clipboard.writeText(exportMutation.data.json);
    }
  }, [exportMutation.data]);

  /** Download exported JSON as a file. */
  const handleDownloadExport = useCallback(() => {
    if (!exportMutation.data?.json) return;
    // Saved by the host: a webview is sandboxed without `allow-downloads`, so
    // the detached-anchor click this replaces frequently wrote nothing.
    save(`sandforge-config-${localDay()}.json`, exportMutation.data.json, ['json']);
  }, [exportMutation.data, save]);

  /** Validate the import JSON. */
  const handleValidate = useCallback(() => {
    if (!importJson.trim()) return;
    validateMutation.mutate({ json: importJson });
  }, [importJson, validateMutation]);

  /**
   * Read an export from a file, as Forge reads a template, and check it at
   * once: an export came in only pasted into the box, where Forge, and the
   * export's own Download JSON, deal in files.
   */
  const validateMutate = validateMutation.mutate;
  const handleImportFile = useCallback(
    (file: File) => {
      setValidationResult(null);
      fileText(file).then(
        (text) => {
          setImportJson(text);
          setImportFile({ name: file.name, read: true });
          if (text.trim()) validateMutate({ json: text });
        },
        () => setImportFile({ name: file.name, read: false }),
      );
    },
    [validateMutate],
  );

  /** Handle import action. */
  const handleImport = useCallback(() => {
    if (!importJson.trim()) return;
    importMutation.mutate({ json: importJson, overwrite });
  }, [importJson, overwrite, importMutation]);

  // Update validation result when validate response arrives
  React.useEffect(() => {
    if (validateMutation.data) {
      setValidationResult(validateMutation.data);
    }
  }, [validateMutation.data]);

  return (
    <div className="flex flex-col gap-4" data-testid="config-profile-panel">
      <p className="text-xs text-text-secondary">{t('config.profiles.description')}</p>

      {/* ── Export Section ── */}
      <div
        className="rounded-lg border border-subtle bg-surface-1 p-4"
        data-testid="config-export-section"
      >
        <div className="flex items-center gap-2 mb-3">
          <Download className="w-4 h-4 text-text-secondary" />
          <h3 className="text-sm font-semibold text-text-primary">
            {t('config.profiles.export', 'Export')}
          </h3>
        </div>

        <div className="flex flex-wrap gap-2 mb-3">
          {CONFIG_CATEGORIES.map((cat) => {
            const count = getEntryCount(cat.key);
            const selected = selectedCategories.has(cat.key);
            // Pressed or not, said in words and by a tick: border and colour
            // alone told it, and the four chips looked alike.
            return (
              <button
                key={cat.key}
                type="button"
                aria-pressed={selected}
                className={cn(
                  'flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs transition-all',
                  selected
                    ? 'border-hue-blue/50 bg-hue-blue/10 text-hue-blue'
                    : 'border-subtle bg-surface-2 text-text-secondary hover:border-active',
                )}
                onClick={() => toggleCategory(cat.key)}
                data-testid={`cat-toggle-${cat.key}`}
              >
                {selected && <Check className="w-3.5 h-3.5" aria-hidden="true" />}
                <span>{t(cat.labelKey)}</span>
                {count > 0 && <Badge variant="default">{formatNumber(count)}</Badge>}
              </button>
            );
          })}
        </div>

        <Button
          variant="primary"
          size="sm"
          onClick={handleExport}
          disabled={selectedCategories.size === 0}
          loading={exportMutation.loading}
          data-testid="export-btn"
        >
          <Download className="w-3.5 h-3.5 mr-1" />
          {t('config.profiles.exportBtn')}
        </Button>

        {exportMutation.data?.success && (
          <div className="mt-3 flex flex-col gap-2" data-testid="export-result">
            <div className="flex items-center gap-2 text-xs text-status-success">
              <CheckCircle className="w-3.5 h-3.5" />
              <span>
                {t('config.profiles.exportSuccess', {
                  defaultValue: 'Exported {{entries}} entries from {{categories}} categories',
                  entries: exportMutation.data.entriesExported,
                  categories: exportMutation.data.categoriesExported,
                })}
              </span>
            </div>
            <div className="flex gap-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={handleCopyExport}
                data-testid="copy-export-btn"
              >
                {t('common.copy', 'Copy')}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={handleDownloadExport}
                data-testid="download-export-btn"
              >
                {t('config.profiles.download', 'Download JSON')}
              </Button>
            </div>
          </div>
        )}

        {exportMutation.error && (
          <div className="mt-2 text-xs text-status-error">{exportMutation.error}</div>
        )}
      </div>

      {/* ── Import Section ── */}
      <div
        className="rounded-lg border border-subtle bg-surface-1 p-4"
        data-testid="config-import-section"
      >
        <div className="flex items-center gap-2 mb-3">
          <Upload className="w-4 h-4 text-text-secondary" />
          <h3 className="text-sm font-semibold text-text-primary">
            {t('config.profiles.import', 'Import')}
          </h3>
        </div>

        <div className="flex flex-col items-start gap-2 mb-3">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => fileInputRef.current?.click()}
            data-testid="import-file-btn"
          >
            <FileUp className="w-3.5 h-3.5 mr-1" aria-hidden="true" />
            {t('config.profiles.importFile')}
          </Button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            className="hidden"
            tabIndex={-1}
            data-testid="import-file-input"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) handleImportFile(file);
              // The same file picked again is read again.
              e.target.value = '';
            }}
          />
          {importFile && (
            <p
              role={importFile.read ? 'status' : 'alert'}
              className={cn(
                'text-xs',
                importFile.read ? 'text-text-secondary' : 'text-status-error',
              )}
              data-testid="import-file-read"
            >
              {importFile.read
                ? t('config.profiles.fileRead', { name: importFile.name })
                : t('config.profiles.fileUnreadable', { name: importFile.name })}
            </p>
          )}
        </div>

        <textarea
          className={cn(
            'w-full h-32 rounded-md border border-subtle bg-surface-2 p-3',
            'text-xs font-mono text-text-primary placeholder:text-text-secondary',
            'focus:outline-hidden focus:border-active resize-none',
          )}
          placeholder={t('config.profiles.importPlaceholder')}
          value={importJson}
          onChange={(e) => {
            setImportJson(e.target.value);
            setImportFile(null);
            setValidationResult(null);
          }}
          data-testid="import-textarea"
        />

        <div className="flex items-center gap-3 mt-3">
          <label className="flex items-center gap-1.5 text-xs text-text-secondary cursor-pointer">
            <input
              type="checkbox"
              checked={overwrite}
              onChange={(e) => setOverwrite(e.target.checked)}
              className="rounded-sm"
              data-testid="overwrite-checkbox"
            />
            {t('config.profiles.overwrite', 'Overwrite existing entries')}
          </label>
        </div>

        <div className="flex items-center gap-2 mt-3">
          <Button
            variant="secondary"
            size="sm"
            onClick={handleValidate}
            disabled={!importJson.trim()}
            loading={validateMutation.loading}
            data-testid="validate-btn"
          >
            <FileCheck className="w-3.5 h-3.5 mr-1" />
            {t('config.profiles.validate', 'Validate')}
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={handleImport}
            disabled={!importJson.trim()}
            loading={importMutation.loading}
            data-testid="import-btn"
          >
            <Upload className="w-3.5 h-3.5 mr-1" />
            {t('config.profiles.importBtn')}
          </Button>
        </div>

        {(validateMutation.error ?? importMutation.error) && (
          <p
            role="alert"
            className="mt-2 text-xs text-status-error"
            data-testid="config-import-not-answered"
          >
            {validateMutation.error ?? importMutation.error}
          </p>
        )}

        {/* Validation result */}
        {validationResult && (
          <div
            className={cn(
              'mt-3 flex items-center gap-2 text-xs',
              validationResult.valid ? 'text-status-success' : 'text-status-error',
            )}
            data-testid="validation-result"
          >
            {validationResult.valid ? (
              <CheckCircle className="w-3.5 h-3.5" />
            ) : (
              <AlertTriangle className="w-3.5 h-3.5" />
            )}
            <span>
              {validationResult.valid ? (
                t('config.profiles.validProfile')
              ) : validationResult.error ? (
                <ProfileRefused why={validationResult} />
              ) : (
                t('config.profiles.invalidProfile')
              )}
            </span>
          </div>
        )}

        {/* Import result */}
        {importMutation.data?.success && (
          <div className="mt-3 flex flex-col gap-1" data-testid="import-result">
            <div className="flex items-center gap-2 text-xs text-status-success">
              <CheckCircle className="w-3.5 h-3.5" />
              <span>
                {t('config.profiles.importSuccess', {
                  defaultValue: 'Imported {{entries}} entries from {{categories}} categories',
                  entries: importMutation.data.entriesImported,
                  categories: importMutation.data.categoriesImported,
                })}
              </span>
            </div>
            {importMutation.data.warnings.length > 0 && (
              <div className="flex flex-col gap-0.5 mt-1">
                {importMutation.data.warnings.map((w, i) => (
                  <div key={i} className="flex items-center gap-1 text-[10px] text-status-warning">
                    <AlertTriangle className="w-3 h-3" />
                    <span>
                      <RefusedText text={w} />
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {importMutation.data && !importMutation.data.success && (
          <div className="mt-2 text-xs text-status-error" data-testid="import-error">
            <ProfileRefused why={importMutation.data} />
          </div>
        )}
      </div>
    </div>
  );
};
