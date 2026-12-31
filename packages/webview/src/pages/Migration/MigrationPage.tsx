import React, { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FileCheck, Upload } from 'lucide-react';
import type {
  MigrationImportNote,
  MigrationImportSfdmuResponse,
  MigrationPickFileResponse,
  MigrationSaveSyncConfigResponse,
} from '@sandforge/shared';
import { groupImportNotes, syncConfigSchema, syncMatchKeyRefusal } from '@sandforge/shared';
import type { SyncObjectConfig } from '@sandforge/shared';
import { useBridgeMutation } from '../../hooks/useBridgeMutation';
import { actStarted, useOutcomeFocus } from '../../hooks/useOutcomeFocus';
import { useOrgStore } from '../../stores/useOrgStore';
import { useAppStore } from '../../stores/useAppStore';
import { sendBridgeMessage } from '../../bridge/sendBridgeMessage';
import { Select } from '../../components/ui/Select';
import { PageHeader } from '../../components/ui/PageHeader';
import { Button } from '../../components/ui/Button';
import { Input } from '../../components/ui/Input';
import { Card, CardHeader, CardBody } from '../../components/ui/Card';
import { ErrorBanner } from '../../components/ui/ErrorBanner';
import { useLoaded } from '../../utils/loadOnce';
import { loadSchemaIssues } from '../../utils/schemaIssuesLoader';
import { JsonViewer } from '../../components/ui/JsonViewer';
import { ObjectSetEditor } from '../Sync/ObjectSetEditor';
import type { ObjectSetEntry } from '../Sync/ObjectSetEditor';
import { configObjects, objectOfEntry, objectSetEntryOf } from '../Sync/objectSetEntries';
import { ModuleHowTo } from '../../components/ui/ModuleHowTo';
import { orgOptionLabel } from '../../utils/orgFormatters';
import { useRefusalText } from '../../hooks/useRefusalText';
import { withColon, semicolon } from '../../i18n/typography';

/** Response payload of `migration:import-sfdmu:response`. */
type MigrationImportResult = MigrationImportSfdmuResponse['payload'];

/** The extension the importer takes — mirrors MigrationHandler's whitelist. */
const ALLOWED_EXTENSION = '.json';

/**
 * Matches absolute paths on every supported host: POSIX (`/…`),
 * Windows drive (`C:\…` / `C:/…`) and UNC (`\\server\…`).
 */
const ABSOLUTE_PATH_RE = /^(\/|\\\\|[a-zA-Z]:[\\/])/;

/**
 * How long Browse… waits for the file picked: a person looking through
 * folders, for as long as that takes, where a request is given thirty seconds.
 */
const PICK_FILE_WAIT_MS = 60 * 60 * 1000;

/**
 * Client-side mirror of the handler's path rules (absolute path, `.json`).
 * The handler additionally enforces workspace/home containment — that error
 * surfaces through the bridge response.
 *
 * @returns An error message, or null when the path passes local validation.
 */
function validateFilePath(
  filePath: string,
  t: (key: string, options?: Record<string, unknown>) => string,
): string | null {
  const trimmed = filePath.trim();
  if (trimmed.length === 0) {
    return t('migration.validation.pathRequired');
  }
  if (!ABSOLUTE_PATH_RE.test(trimmed)) {
    return t('migration.validation.pathNotAbsolute');
  }
  const dotIndex = trimmed.lastIndexOf('.');
  const extension = dotIndex >= 0 ? trimmed.slice(dotIndex).toLowerCase() : '';
  if (extension !== ALLOWED_EXTENSION) {
    return t('migration.validation.pathExtension', { extensions: ALLOWED_EXTENSION });
  }
  return null;
}

/** How many entries a list key of an imported object holds. */
function countOf(obj: Record<string, unknown> | undefined, key: string): number {
  const list = obj?.[key];
  return Array.isArray(list) ? list.length : 0;
}

/**
 * The config as Sync checks it, the org ids aside: the importer's are
 * placeholders the save replaces with the orgs picked here.
 */
const editedConfigSchema = syncConfigSchema.omit({ sourceOrgId: true, targetOrgId: true });

/** Why the host imported nothing: in the page's language when it gave a code. */
function importFailureMessage(
  answer: MigrationImportResult,
  t: (key: string, options?: Record<string, unknown>) => string,
): string {
  const objects = (answer.objects ?? []).join(semicolon());
  switch (answer.code) {
    case 'TARGET_OBJECT_MAPPED':
      return t('migration.targetObjectMapped', { objects });
    case 'NOT_JSON':
      return t('migration.refused.notJson');
    case 'NO_OBJECTS':
      return t('migration.refused.noObjects');
    case 'OBJECT_NOT_NAMED':
      return t('migration.refused.objectNotNamed', { objects });
    case 'INVALID_EXPORT':
      return t('migration.refused.invalidExport', { objects });
    default:
      return answer.error ?? t('migration.unknownError');
  }
}

/** What an import did not carry over as SFDMU would, in the page's language. */
function importNoteMessage(
  { code, detail, lookup }: Pick<MigrationImportNote, 'code' | 'detail' | 'lookup'>,
  t: (key: string, options?: Record<string, unknown>) => string,
): string {
  switch (code) {
    case 'excluded':
      return t('migration.notes.excluded');
    case 'readonly':
      return t('migration.notes.readonly');
    case 'readonlyMatched':
      return t('migration.notes.readonlyMatched', { detail });
    case 'readonlyWhereLeft':
      return t('migration.notes.readonlyWhereLeft');
    case 'readonlyNoKey':
      return t('migration.notes.readonlyNoKey', { detail });
    case 'noQuery':
      return t('migration.notes.noQuery');
    case 'unknownOperation':
      return t('migration.notes.unknownOperation', { detail });
    case 'deletesElsewhere':
      return t('migration.notes.deletesElsewhere', { detail });
    case 'mockAllFields':
      return t('migration.notes.mockAllFields');
    case 'notCopied':
      return t('migration.notes.notCopied');
    case 'csvSource':
      return t('migration.notes.csvSource', { detail });
    case 'duplicate':
      return t('migration.notes.duplicate', { detail });
    case 'delete':
      return t('migration.notes.delete', { detail });
    case 'updateKey':
      return t('migration.notes.updateKey', { detail });
    case 'defaultKey':
      return t('migration.notes.defaultKey', { detail });
    case 'upsertKey':
      return t('migration.notes.upsertKey', { detail });
    case 'personNameKey':
      return t('migration.notes.personNameKey');
    case 'unusableKey':
      return t('migration.notes.unusableKey', { detail });
    case 'parentKey':
      return t('migration.notes.parentKey', { detail });
    case 'unnamedParentKey':
      return t('migration.notes.unnamedParentKey', { detail, lookup });
    case 'contactPointKey':
      return t('migration.notes.contactPointKey', { detail });
    case 'fieldMappingOff':
      return t('migration.notes.fieldMappingOff', { detail });
    case 'valueRows':
      return t('migration.notes.valueRows', { detail });
    case 'notMaster':
      return t('migration.notes.notMaster');
    case 'limit':
      return t('migration.notes.limit', { detail });
    case 'queryClause':
      return t('migration.notes.queryClause', { detail });
    case 'queryUnread':
      return t('migration.notes.queryUnread');
    case 'whereRefused':
      return t('migration.notes.whereRefused');
    case 'deleteOldData':
      return t('migration.notes.deleteOldData');
    case 'mockFields':
      return t('migration.notes.mockFields', { detail });
    case 'nameDiffers':
      return t('migration.notes.nameDiffers', { detail });
    case 'settings':
      return t('migration.notes.settings', { detail });
    case 'everyField':
      return t('migration.notes.everyField', { detail });
    case 'contactPoints':
      return t('migration.notes.contactPoints');
    case 'objectSets':
      return t('migration.notes.objectSets', { detail });
    case 'mappingFileUnread':
      return t('migration.notes.mappingFileUnread', { detail });
  }
}

/** Why the host saved no Sync configuration, in the page's language. */
function saveRefusalMessage(
  answer: Extract<MigrationSaveSyncConfigResponse['payload'], { success: false }>,
  name: string,
  t: (key: string, options?: Record<string, unknown>) => string,
  reasonWords: (reason: string) => string,
): string {
  switch (answer.code) {
    case 'NAME_REQUIRED':
      return t('migration.saveSync.nameRequired');
    case 'DUPLICATE_NAME':
      return t('syncParts.savedConfigs.duplicateName', { name });
    case 'SYNC_CANNOT_COPY':
      return t('migration.saveSync.cannotCopy', { objects: (answer.objects ?? []).join(', ') });
    case 'INVALID_CONFIG':
      return t('migration.saveSync.invalid', { reason: reasonWords(answer.reason ?? '') });
  }
}

/** Why a config edited here cannot be saved, or null when it can. */
type EditProblem =
  | { kind: 'noObjects' }
  | { kind: 'upsertNeedsKey'; objectApiName: string }
  | { kind: 'updateNeedsKey'; objectApiName: string }
  | { kind: 'invalid'; reason: string };

/**
 * What keeps the edited config from being saved for Sync: no object left, an
 * upsert with no key, neither fields to match on nor an External ID (the
 * extension refuses one keyed on `Id`, which the target has never issued),
 * an update whose key the import could not carry, with no field to match on
 * (it would go by the source's record Ids, which only an org copied from it
 * has; the command line refuses it too), fields no run can match on, four of
 * them for one, or anything else Sync's own schema refuses, by its first issue.
 *
 * @param keyLost - The objects whose key the import says it did not carry.
 */
function editProblem(
  config: Record<string, unknown>,
  keyLost: ReadonlySet<string>,
): EditProblem | null {
  const objects = configObjects(config);
  if (objects.length === 0) return { kind: 'noObjects' };
  const unkeyed = objects.find(
    (obj) =>
      obj.operation === 'upsert' &&
      obj.matchKey === undefined &&
      (typeof obj.externalIdField !== 'string' ||
        obj.externalIdField.trim() === '' ||
        obj.externalIdField === 'Id'),
  );
  if (unkeyed) return { kind: 'upsertNeedsKey', objectApiName: String(unkeyed.objectApiName) };
  const byId = objects.find(
    (obj) =>
      obj.operation === 'update' &&
      obj.matchKey === undefined &&
      keyLost.has(String(obj.objectApiName)),
  );
  if (byId) return { kind: 'updateNeedsKey', objectApiName: String(byId.objectApiName) };
  const checked = editedConfigSchema.safeParse(config);
  if (checked.success) {
    const refused = objects
      .map((obj) => syncMatchKeyRefusal(obj as unknown as SyncObjectConfig))
      .find((reason) => reason !== undefined);
    return refused === undefined ? null : { kind: 'invalid', reason: refused };
  }
  const [issue] = checked.error.issues;
  return {
    kind: 'invalid',
    reason: issue ? `${withColon(issue.path.join('.'))} ${issue.message}` : checked.error.message,
  };
}

/**
 * Migration page — converts an SFDMU export.json into a Sync configuration.
 *
 * The import itself is non-destructive: the extension reads the file,
 * converts it to a SandForge SyncConfig and returns it for preview. The
 * objects can be edited here (operation, key, batch size, filter, or left
 * out), on a copy of the converted config: what the editor does not show
 * (field mappings, excluded and add-on fields, transform rules, query, order)
 * is kept as the import gave it. Handing the config to the Sync wizard instead
 * would have lost those, which its draft does not hold.
 *
 * The page runs nothing. It saves the config among Sync's configurations, and
 * "Open in Sync" opens that one on Sync's execute step, where its Simulate,
 * progress, Stop, refusals, results and removal are Sync's own. Its Run sync
 * was a second way to run, poorer than the first: it waited 120 seconds, said
 * "Try again" while the run went on writing, so that a second click wrote
 * every record twice, and showed totals alone.
 */
export const MigrationPage: React.FC = () => {
  const { t } = useTranslation();
  const navigate = useAppStore((s) => s.navigate);
  const [filePath, setFilePath] = useState('');
  // What a schema refuses, in the interface language: as it came until its words are in.
  const issueWords = useLoaded(loadSchemaIssues);
  const reasonWords = (reason: string): string =>
    issueWords?.schemaIssueLineWords(t, reason) ?? reason;

  const orgs = useOrgStore((s) => s.orgs);
  const orgOptions = orgs.map((org) => ({ value: org.id, label: orgOptionLabel(org, t) }));
  // The importer fills sourceOrgId/targetOrgId with fresh UUID placeholders,
  // so an imported config points at two orgs that do not exist. The user
  // picks the real ones before it can be saved for Sync.
  const [runSourceOrgId, setRunSourceOrgId] = useState('');
  const [runTargetOrgId, setRunTargetOrgId] = useState('');
  /**
   * Whether the configuration copies emails and phone numbers as read, as
   * SFDMU does: off unless unticked, as Sync's own box. Sync's box sits on a
   * step Open in Sync does not show, so an import neutralized them, unsaid,
   * with no way to keep them.
   */
  const [keepContactPoints, setKeepContactPoints] = useState(false);
  const contactPointsHintId = useId();

  // Saves the migration on screen among Sync's configurations, which the Sync
  // page lists and runs, and a schedule runs by id.
  const saveSyncMutation = useBridgeMutation<MigrationSaveSyncConfigResponse['payload']>(
    'migration:save-sync-config',
  );
  const [syncConfigName, setSyncConfigName] = useState('');
  /** The name the last save was asked under: what its answer is about. */
  const [savedUnder, setSavedUnder] = useState('');
  /** What was on screen when the last save was asked: the config, the orgs. */
  const [savedFor, setSavedFor] = useState('');

  const importMutation = useBridgeMutation<MigrationImportResult>('migration:import-sfdmu');

  // Browse…: the window's open dialog, its file put in File path.
  const pickMutation = useBridgeMutation<MigrationPickFileResponse['payload']>(
    'migration:pick-file',
    { timeoutMs: PICK_FILE_WAIT_MS },
  );
  const picked = pickMutation.data;
  useEffect(() => {
    if (picked?.filePath) setFilePath(picked.filePath);
  }, [picked]);

  // Validate live once the user has typed something; the empty-path message is
  // only used to gate submission (the disabled button already covers it).
  const pathError = filePath.trim().length > 0 ? validateFilePath(filePath, t) : null;
  const canSubmit = validateFilePath(filePath, t) === null;

  const responseError =
    importMutation.data && !importMutation.data.success
      ? importFailureMessage(importMutation.data, t)
      : null;
  const displayedError = useRefusalText(importMutation.error ?? responseError);
  const successResult =
    importMutation.data?.success && importMutation.data.config ? importMutation.data : null;
  /**
   * The copy of the converted config the editor changes, kept with the import
   * it was made from: a new import starts from its own config again.
   */
  const [edited, setEdited] = useState<{
    source: Record<string, unknown>;
    config: Record<string, unknown>;
    /**
     * The rows changed, by object, as they read: the fields typed to match on
     * go into the configuration as a list, from which `Name,` would come back
     * without its comma.
     */
    rows: Record<string, ObjectSetEntry>;
  } | null>(null);
  const importedConfig = successResult?.config;
  const editedHere = importedConfig && edited?.source === importedConfig ? edited : null;
  const workingConfig = editedHere ? editedHere.config : importedConfig;
  /** The row of an object: as it was typed, or as the import gave it. */
  const rowOf = (obj: Record<string, unknown>): ObjectSetEntry =>
    editedHere?.rows[String(obj.objectApiName)] ?? objectSetEntryOf(obj);
  const configName =
    workingConfig && typeof workingConfig.name === 'string' ? workingConfig.name : undefined;
  const workingObjects = workingConfig ? configObjects(workingConfig) : [];
  const importNotes = successResult?.notes ?? [];
  const keyLost = new Set(
    importNotes.flatMap(({ code, object }) =>
      code === 'unusableKey' || code === 'parentKey' || code === 'unnamedParentKey'
        ? (object ?? [])
        : [],
    ),
  );
  const problem = workingConfig ? editProblem(workingConfig, keyLost) : null;
  /** The objects whose old records SFDMU deletes first (`deleteOldData`), which Sync does not. */
  const emptiedFirst = importNotes.flatMap((note) =>
    note.code === 'deleteOldData' && note.object !== undefined ? [note.object] : [],
  );
  const emptyFirstHintId = useId();
  const selectOrg = useOrgStore((s) => s.selectOrg);
  /**
   * Open DataOps → Emptying on the run's target, these objects picked, the
   * target selected there as everywhere.
   */
  const emptyFirst = (): void => {
    if (runTargetOrgId === '') return;
    selectOrg(runTargetOrgId);
    sendBridgeMessage('org:select', { orgId: runTargetOrgId });
    navigate('dataops', { targetOrgId: runTargetOrgId, emptyObjects: emptiedFirst });
  };

  /** Replace the copy's objects, every other key of the config as imported. */
  const writeObjects = (
    objects: Array<Record<string, unknown>>,
    rows: Record<string, ObjectSetEntry> = editedHere?.rows ?? {},
  ): void => {
    if (!importedConfig || !workingConfig) return;
    setEdited({ source: importedConfig, config: { ...workingConfig, objects }, rows });
  };

  /**
   * Write one edited field back into its object (`objectOfEntry`); every key
   * the editor does not show is left as it was.
   */
  const handleObjectChange = (
    index: number,
    field: keyof ObjectSetEntry,
    value: string | number,
  ): void => {
    const obj = workingObjects[index];
    if (!obj) return;
    const row = { ...rowOf(obj), [field]: value };
    writeObjects(
      workingObjects.map((kept, i) => (i === index ? objectOfEntry(kept, row) : kept)),
      { ...editedHere?.rows, [String(obj.objectApiName)]: row },
    );
  };

  const handleObjectRemove = (index: number): void => {
    const left = workingObjects[index]?.objectApiName;
    // Put back, an object is as imported: what its row held goes with it.
    const rows = Object.entries(editedHere?.rows ?? {}).filter(([name]) => name !== left);
    writeObjects(
      workingObjects.filter((_, i) => i !== index),
      Object.fromEntries(rows),
    );
  };

  /** The imported objects left out, which can be put back as imported. */
  const removedObjects = importedConfig
    ? configObjects(importedConfig).filter(
        (obj) => !workingObjects.some((kept) => kept.objectApiName === obj.objectApiName),
      )
    : [];

  /** Put a left-out object back, as imported, where it stood in the import. */
  const handleObjectAdd = (objectApiName: string): void => {
    if (!importedConfig) return;
    const order = configObjects(importedConfig).map((obj) => obj.objectApiName);
    const restored = configObjects(importedConfig).find(
      (obj) => obj.objectApiName === objectApiName,
    );
    if (!restored) return;
    writeObjects(
      [...workingObjects, restored].sort(
        (a, b) => order.indexOf(a.objectApiName) - order.indexOf(b.objectApiName),
      ),
    );
  };

  /**
   * What an object carries that its row does not show, said under it: the
   * import listed every object a second time, read-only, for these counts.
   */
  const objectDetail = (entry: ObjectSetEntry): string => {
    const obj = workingObjects.find((kept) => kept.objectApiName === entry.objectApiName);
    return [
      t('migration.objectSummary.mappings', { count: countOf(obj, 'fieldMappings') }),
      t('migration.objectSummary.rules', { count: countOf(obj, 'transformRules') }),
      t('migration.objectSummary.excluded', { count: countOf(obj, 'excludedFields') }),
    ].join(' · ');
  };

  const handleImport = (): void => {
    if (!canSubmit || importMutation.loading) return;
    actStarted();
    importMutation.mutate({ filePath: filePath.trim() });
  };

  const handleReset = (): void => {
    setFilePath('');
    setEdited(null);
    importMutation.reset();
    pickMutation.reset();
    saveSyncMutation.reset();
    setSyncConfigName('');
    setRunSourceOrgId('');
    setRunTargetOrgId('');
    setKeepContactPoints(false);
  };

  /** Both orgs picked and distinct — a sync into its own source is not a sync. */
  const orgsPicked =
    runSourceOrgId.length > 0 && runTargetOrgId.length > 0 && runSourceOrgId !== runTargetOrgId;

  /** Why the edited config cannot be saved for Sync, in the page's language. */
  const problemMessage =
    problem === null
      ? null
      : problem.kind === 'noObjects'
        ? t('migration.edit.noObjects')
        : problem.kind === 'upsertNeedsKey'
          ? t('migration.edit.upsertNeedsKey', { object: problem.objectApiName })
          : problem.kind === 'updateNeedsKey'
            ? t('migration.edit.updateNeedsKey', { object: problem.objectApiName })
            : t('migration.edit.invalid', { reason: reasonWords(problem.reason) });

  /** A name, the orgs picked, and a config Sync accepts as edited. */
  const canSaveAsSync =
    orgsPicked && problem === null && syncConfigName.trim().length > 0 && !saveSyncMutation.loading;

  /** The config on screen and the orgs picked: what a save would keep. */
  const onScreen = JSON.stringify([
    workingConfig ?? null,
    runSourceOrgId,
    runTargetOrgId,
    keepContactPoints,
  ]);

  /**
   * Save the config as edited here, between the orgs picked here, as a Sync
   * configuration. The host checks it with Sync's own schema and refuses,
   * by a code said below, a name already taken or an object Sync does not
   * copy.
   */
  const handleSaveAsSync = (): void => {
    if (!workingConfig || !canSaveAsSync) return;
    actStarted();
    const name = syncConfigName.trim();
    setSavedUnder(name);
    setSavedFor(onScreen);
    saveSyncMutation.mutate({
      name,
      config: {
        ...workingConfig,
        sourceOrgId: runSourceOrgId,
        targetOrgId: runTargetOrgId,
        // Sent only when kept: absent, the run neutralizes them.
        ...(keepContactPoints ? { keepContactPoints: true } : {}),
      },
    });
  };
  const saveAnswer = saveSyncMutation.loading ? null : saveSyncMutation.data;
  const saveError =
    saveSyncMutation.error ??
    (saveAnswer && !saveAnswer.success
      ? saveRefusalMessage(saveAnswer, savedUnder, t, reasonWords)
      : null);
  const saved = saveAnswer?.success ? saveAnswer : null;
  /**
   * Whether the configuration saved is the one on screen. Changed since, it
   * is another: "Open in Sync" would open what was saved, not what is shown.
   */
  const savedIsOnScreen = saved !== null && savedFor === onScreen;
  // Import goes with its card, Save turns off: what each did takes the keyboard.
  const importedLine = useOutcomeFocus<HTMLParagraphElement>(successResult);
  const savedLine = useOutcomeFocus<HTMLDivElement>(savedIsOnScreen ? saved : null);

  /**
   * Sync's execute step, on the configuration saved: its Simulate, its run
   * with progress and Stop, its results with the refusals and the removal.
   */
  const handleOpenInSync = (): void => {
    if (!saved || !savedIsOnScreen) return;
    navigate('sync', {
      sourceOrgId: runSourceOrgId,
      targetOrgId: runTargetOrgId,
      syncConfig: { id: saved.id, name: saved.name },
    });
  };

  return (
    <div className="flex flex-col gap-(--sf-space-4) p-(--sf-space-4)" data-testid="migration-page">
      <PageHeader
        title={t('migration.title')}
        subtitle={t('migration.subtitle')}
        icon="file-up"
        actions={
          successResult || displayedError ? (
            <Button
              variant="ghost"
              size="sm"
              className="whitespace-nowrap"
              onClick={handleReset}
              data-testid="migration-reset-btn"
            >
              {t('migration.reset')}
            </Button>
          ) : undefined
        }
      />
      <ModuleHowTo module="migration" />

      {/* Source file. Imported, it is one line: the card stayed whole above
          the configuration it made, its path, Browse… and an Import that a
          second press ran again. New import, beside the title, brings it back. */}
      {successResult ? (
        <div
          className="flex items-center gap-(--sf-space-2) rounded-lg border border-subtle bg-surface-1 p-3"
          data-testid="migration-source-card"
        >
          <FileCheck className="w-4 h-4 shrink-0 text-status-success" aria-hidden="true" />
          <p
            ref={importedLine}
            tabIndex={-1}
            className="min-w-0 flex-1 truncate text-xs text-text-primary focus:outline-hidden"
            title={filePath.trim()}
            data-testid="migration-imported-from"
          >
            {t('migration.importedFrom', {
              path: filePath.trim() || t('migration.type.sfdmu.title'),
            })}
          </p>
        </div>
      ) : (
        <Card data-testid="migration-source-card">
          <CardHeader
            title={t('migration.type.sfdmu.title')}
            subtitle={t('migration.type.sfdmu.description')}
          />
          <CardBody>
            <div className="flex flex-col gap-(--sf-space-3)">
              <Input
                label={t('migration.filePathLabel')}
                value={filePath}
                onChange={(e) => setFilePath(e.target.value)}
                placeholder={t('migration.filePathPlaceholderSfdmu')}
                hint={t('migration.filePathHint')}
                error={pathError ?? undefined}
                disabled={importMutation.loading}
                data-testid="migration-path-input"
              />
              <div className="flex justify-end gap-(--sf-space-2)">
                <Button
                  variant="secondary"
                  onClick={() => pickMutation.mutate()}
                  disabled={importMutation.loading}
                  loading={pickMutation.loading}
                  data-testid="migration-browse-btn"
                >
                  {t('migration.browse')}
                </Button>
                <Button
                  variant="primary"
                  onClick={handleImport}
                  disabled={!canSubmit}
                  loading={importMutation.loading}
                  data-testid="migration-import-btn"
                >
                  {importMutation.loading ? t('migration.importing') : t('migration.import')}
                </Button>
              </div>
              {pickMutation.error && (
                <ErrorBanner
                  message={pickMutation.error}
                  code={pickMutation.errorCode}
                  onDismiss={() => pickMutation.reset()}
                  data-testid="migration-browse-error"
                />
              )}
            </div>
          </CardBody>
        </Card>
      )}

      {/* A CSV file of records: the page read its column names and dropped its
          rows, under a card promising they would be mapped. Seed loads them. */}
      <div
        className="flex flex-wrap items-center gap-(--sf-space-3) rounded-lg border border-subtle bg-surface-1 p-3"
        data-testid="migration-csv-data"
      >
        <Upload className="w-4 h-4 shrink-0 text-hue-teal" aria-hidden="true" />
        <p className="flex-1 min-w-48 text-xs text-text-secondary">{t('migration.csvData.text')}</p>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => navigate('seed', { seedMode: 'csv' })}
          data-testid="migration-csv-data-btn"
        >
          {t('migration.csvData.action')}
        </Button>
      </div>

      {displayedError && (
        <ErrorBanner
          message={displayedError}
          code={importMutation.errorCode}
          onDismiss={() => importMutation.reset()}
          data-testid="migration-error"
        />
      )}

      {/* Import result */}
      {successResult && (
        <Card data-testid="migration-result">
          <CardHeader
            title={t('migration.successTitle')}
            subtitle={configName ?? t('migration.successDescription')}
          />
          <CardBody>
            <div className="flex flex-col gap-(--sf-space-3)">
              {/* The objects as Sync will run them, edited on a copy of the import. */}
              <div data-testid="migration-edit">
                <ObjectSetEditor
                  entries={workingObjects.map(rowOf)}
                  availableObjects={removedObjects.map((obj) => String(obj.objectApiName))}
                  onAdd={handleObjectAdd}
                  onRemove={handleObjectRemove}
                  onChange={handleObjectChange}
                  rowDetail={objectDetail}
                  matchOnFields
                />
              </div>
              {problemMessage !== null && (
                <div
                  className="text-xs text-status-error"
                  role="alert"
                  data-testid="migration-edit-problem"
                >
                  {problemMessage}
                </div>
              )}
              {/* Above the save: what the file asked and the run will not do. */}
              {importNotes.length > 0 && (
                <div
                  className="flex flex-col gap-(--sf-space-2) rounded-sm border border-subtle bg-surface-1 p-3"
                  data-testid="migration-notes"
                >
                  <div className="text-sm font-semibold text-text-primary">
                    {t('migration.notes.title')}
                  </div>
                  <ul className="flex list-disc flex-col gap-1 pl-4 text-xs text-text-secondary">
                    {groupImportNotes(importNotes).map((note, i) => (
                      <li key={`${note.code}-${note.objects.join(',')}-${i}`}>
                        {note.objects.length > 0 && (
                          <span className="font-medium text-text-primary">
                            {t('migration.notes.onObject', {
                              object: note.objects.join(', '),
                            })}{' '}
                          </span>
                        )}
                        {importNoteMessage(note, t)}
                      </li>
                    ))}
                  </ul>
                  {/* What SFDMU's deleteOldData did first, done by hand: Empty
                      objects on the run's target, these objects picked. The
                      note said it was not carried, and nothing more. */}
                  {emptiedFirst.length > 0 && (
                    <div className="flex flex-col gap-1">
                      <Button
                        variant="secondary"
                        size="sm"
                        className="self-start"
                        disabled={runTargetOrgId === ''}
                        aria-describedby={runTargetOrgId === '' ? emptyFirstHintId : undefined}
                        onClick={emptyFirst}
                        data-testid="migration-empty-first"
                      >
                        {t('migration.notes.emptyFirst')}
                      </Button>
                      {runTargetOrgId === '' && (
                        <p
                          id={emptyFirstHintId}
                          className="text-xs text-text-secondary"
                          data-testid="migration-empty-first-hint"
                        >
                          {t('migration.notes.emptyFirstPickTarget')}
                        </p>
                      )}
                    </div>
                  )}
                </div>
              )}
              <div
                className="flex flex-col gap-(--sf-space-2) rounded-sm border border-subtle bg-surface-1 p-3"
                data-testid="migration-for-sync"
              >
                <div className="text-sm font-semibold text-text-primary">
                  {t('migration.run.title')}
                </div>
                <div className="text-xs text-text-secondary">{t('migration.run.subtitle')}</div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-(--sf-space-2)">
                  {/* Each org named with its type, as every other picker names
                      it, and none chosen until the user picks. */}
                  <Select
                    label={t('syncParts.sourceOrg')}
                    data-testid="migration-run-source"
                    options={orgOptions}
                    placeholder={t('common.selectOrg')}
                    value={runSourceOrgId}
                    onChange={(e) => setRunSourceOrgId(e.target.value)}
                  />
                  <Select
                    label={t('syncParts.targetOrg')}
                    data-testid="migration-run-target"
                    options={orgOptions}
                    placeholder={t('common.selectOrg')}
                    value={runTargetOrgId}
                    onChange={(e) => setRunTargetOrgId(e.target.value)}
                  />
                </div>
                {!orgsPicked && (
                  <div className="text-xs text-text-secondary" data-testid="migration-run-hint">
                    {t('migration.run.orgsRequired')}
                  </div>
                )}
                {/* Emails and phone numbers: neutralized unless unticked, as
                    Sync's own box has them, where SFDMU copies them as read. */}
                <div className="flex flex-col gap-1" data-testid="migration-contact-points">
                  <label className="flex items-start gap-2 text-xs text-text-primary cursor-pointer">
                    <input
                      type="checkbox"
                      checked={!keepContactPoints}
                      onChange={(e) => setKeepContactPoints(!e.target.checked)}
                      aria-describedby={contactPointsHintId}
                      disabled={saveSyncMutation.loading}
                      data-testid="migration-contact-points-toggle"
                    />
                    {t('migration.run.contactPoints')}
                  </label>
                  <p id={contactPointsHintId} className="text-xs text-text-secondary">
                    {t('migration.run.contactPointsHint')}
                  </p>
                </div>
                <Input
                  label={t('syncParts.savedConfigs.nameLabel')}
                  value={syncConfigName}
                  onChange={(e) => setSyncConfigName(e.target.value)}
                  hint={t('syncParts.savedConfigs.nameHint')}
                  maxLength={200}
                  disabled={saveSyncMutation.loading}
                  data-testid="migration-save-sync-name"
                />
                <Button
                  variant="primary"
                  size="sm"
                  className="self-start"
                  data-testid="migration-save-sync-btn"
                  // Saved as it is shown, a second save would only be refused
                  // its name: Open in Sync is what comes next.
                  disabled={!canSaveAsSync || savedIsOnScreen}
                  loading={saveSyncMutation.loading}
                  onClick={handleSaveAsSync}
                >
                  {saveSyncMutation.loading
                    ? t('migration.saveSync.saving')
                    : t('syncParts.savedConfigs.saveAs')}
                </Button>
                {saved && savedIsOnScreen && (
                  <div className="flex flex-col gap-(--sf-space-2)">
                    <div
                      ref={savedLine}
                      tabIndex={-1}
                      className="text-xs text-status-success focus:outline-hidden"
                      role="status"
                      data-testid="migration-save-sync-saved"
                    >
                      {t('migration.saveSync.saved', { name: saved.name })}
                    </div>
                    <Button
                      variant="primary"
                      size="sm"
                      className="self-start"
                      onClick={handleOpenInSync}
                      data-testid="migration-open-in-sync-btn"
                    >
                      {t('migration.saveSync.openInSync')}
                    </Button>
                  </div>
                )}
                {saved && !savedIsOnScreen && (
                  <div
                    className="text-xs text-text-secondary"
                    role="status"
                    data-testid="migration-save-sync-changed"
                  >
                    {t('migration.saveSync.changedSinceSaved', { name: saved.name })}
                  </div>
                )}
                {saveError && (
                  <ErrorBanner
                    message={saveError}
                    code={saveSyncMutation.errorCode}
                    onDismiss={() => saveSyncMutation.reset()}
                    data-testid="migration-save-sync-error"
                  />
                )}
              </div>

              <details data-testid="migration-raw-config">
                <summary className="text-xs text-text-secondary cursor-pointer select-none">
                  {t('migration.rawConfig')}
                </summary>
                <div className="mt-2 rounded-sm bg-surface-1 border border-subtle p-2 overflow-auto">
                  <JsonViewer data={workingConfig ?? successResult.config} collapsed />
                </div>
              </details>
            </div>
          </CardBody>
        </Card>
      )}
    </div>
  );
};
