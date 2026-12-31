/**
 * Doc/code drift guard for the Sync module page.
 *
 * Two claims of `docs/modules/sync.md` outlived the code they described. The
 * feature list sold "5 Conflict Strategies -- ... manual merge ...", while the
 * page offered no tab on which a conflict could be reviewed and the strategy of
 * that name resolved to the source values like source wins. Conflicts is
 * listed now, on the Real-Time tab, for the changes real-time replication
 * holds, and a run no longer has a manual strategy at all. It also called
 * transforms "configurable per-field or per-object", while the only rules a
 * screen could produce were object-level ones that rewrote every field of every
 * record. And nothing said that Grappe's threshold is measured with one
 * `SELECT COUNT()` per object, sent before the run and paid for out of the
 * org's daily API budget.
 *
 * Each test states the code it depends on, and fails first if that code moved:
 * an assertion about a page that no longer works this way proves nothing.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..');

// Normalised: the assertions below are LF-anchored and miss on a CRLF checkout.
const DOC = readFileSync(resolve(HERE, 'sync.md'), 'utf8').replace(/\r\n/g, '\n');

function source(path: string): string {
  return readFileSync(resolve(REPO_ROOT, path), 'utf8');
}

const SYNC_PAGE = source('packages/webview/src/pages/Sync/SyncPage.tsx');
const SYNC_HANDLER = source('packages/extension/src/bridge/handlers/SyncOpsHandler.ts');
const TRANSFORM_PIPELINE = source('packages/extension/src/modules/sync/TransformPipeline.ts');
const TRANSFORM_BUILDER = source('packages/webview/src/pages/Sync/TransformBuilder.tsx');
const SFDMU_IMPORTER = source('packages/extension/src/modules/migration/SfdmuImporter.ts');
const SYNC_ORCHESTRATOR = source('packages/extension/src/modules/sync/SyncOrchestrator.ts');
const PUBLISHING_OBJECTS = source('packages/extension/src/modules/realtime/publishingObjects.ts');
const BULK_EXECUTOR = source('packages/extension/src/core/engine/BulkApiExecutor.ts');
const BULK_CSV = source('packages/extension/src/core/engine/bulkCsv.ts');
const ROBUSTNESS_SCHEMA = source('packages/shared/src/schemas/robustness-config.schema.ts');
const SYNC_SCHEMA = source('packages/shared/src/schemas/sync-config.schema.ts');
const SYNC_STRATEGIES = source('packages/shared/src/constants/sync-conflict-strategies.ts');
const CONFLICT_RESOLVER = source('packages/extension/src/modules/sync/ConflictResolver.ts');
const BULK_WRITER = source('packages/extension/src/modules/sync/BulkDataWriter.ts');
const VALIDATE_PAYLOAD = source('packages/extension/src/bridge/validatePayload.ts');
const SYNC_PAGE_DATA = source('packages/webview/src/pages/Sync/useSyncPageData.ts');
const GUARDED_OPERATION = source('packages/extension/src/modules/sync/guardedOperation.ts');
const PIPELINE_ACTS = source('packages/shared/src/utils/pipeline-acts.ts');
const SYNC_DELTA = source('packages/extension/src/modules/sync/SyncDelta.ts');
const SYNC_FILES = source('packages/extension/src/modules/sync/SyncFiles.ts');
const SYNC_CONFIG_STORE = source('packages/extension/src/modules/sync/SyncConfigStore.ts');
const SYNC_REMOVAL_HANDLER = source('packages/extension/src/bridge/handlers/SyncRemovalHandler.ts');
const SYNC_RUN_CREATIONS = source('packages/extension/src/modules/sync/SyncRunCreations.ts');
const SYNC_CLI = source('packages/extension/cli/sandforge-sync.ts');
const SYNC_REMOVAL_LINES = source('packages/extension/cli/syncRemovalLines.ts');
const FIELD_MAPPING = source('packages/extension/src/modules/sync/FieldMapping.ts');
const SYNC_WRITE_ORDER = source('packages/extension/src/modules/sync/syncWriteOrder.ts');
const SYNC_RUN_VERIFIER = source('packages/extension/src/modules/sync/SyncRunVerifier.ts');
const RUN_VERIFIER = source('packages/extension/src/modules/forge/RunVerifier.ts');
const SYNC_VERIFY_CLI = source('packages/extension/cli/syncVerify.ts');
const SYNC_VERIFY_HANDLER = source('packages/extension/src/bridge/handlers/SyncVerifyHandler.ts');

/** The tabs the page offers, as the array it renders them from. */
const OFFERED_TABS = /const OFFERED_SYNC_TABS: readonly SyncTab\[\] = \[([^\]]*)\]/.exec(SYNC_PAGE);

describe('docs/modules/sync.md', () => {
  it('sells a conflict review for real-time changes only, the one list the Real-Time tab shows', () => {
    // Positive control: the tab list is where the page says what it offers. If
    // this match is gone the assertion below is about nothing.
    expect(OFFERED_TABS).not.toBeNull();
    expect(OFFERED_TABS?.[1]).toContain("'realtime'");
    expect(OFFERED_TABS?.[1]).not.toContain("'conflicts'");
    expect(SYNC_PAGE).toContain('<ConflictsSection />');
    // A run still resolves every collision by its strategy alone.
    expect(SYNC_ORCHESTRATOR).toContain('this.deps.conflictResolver.resolve(');

    expect(DOC).toContain('Conflicts, on the Real-Time tab, lists only real-time changes');
    expect(DOC).toContain('manual holds the change under Conflicts, below the panel');
    expect(DOC).not.toContain('Conflicts tab');
    expect(DOC).not.toContain('5 Conflict Strategies');
    expect(DOC).not.toContain('manual merge');
  });

  it('says the Saved tab opens a configuration on Simulate & run, and deletes one once asked', () => {
    const PANEL = source('packages/webview/src/pages/Sync/SyncSchedulePanel.tsx');
    // Positive control: Open opens it on the execute step, Delete sends the
    // request the host deletes it on, and Run now is gone.
    expect(SYNC_PAGE_DATA).toContain(
      'const handleOpenSavedConfig = (configId: string, label: string)',
    );
    expect(SYNC_PAGE).toContain('handleOpenSavedConfig(configId, label);');
    expect(PANEL).toContain("'sync:config:delete',");
    expect(PANEL).not.toContain('runNow');
    expect(SYNC_HANDLER).toContain("case 'sync:config:delete':");

    expect(DOC).toContain('The Saved tab lists the saved configurations first');
    expect(DOC).toContain('**Open** opens one on the Simulate & run');
    expect(DOC).toContain('**Delete** asks first');
    expect(DOC).toContain('**Run full next time**, beside a delta configuration');
    expect(DOC).not.toContain('**Run now** runs one');
    expect(DOC).not.toContain('Schedules tab');
  });

  it('describes Fields as one step, its mappings and rules of one object, and no flow diagram', () => {
    // Positive control: the wizard's steps, as the page lists them.
    expect(SYNC_PAGE).toContain("{ id: 'fields', labelKey: 'sync.fields', optional: true },");
    expect(SYNC_PAGE).not.toContain("id: 'transforms'");
    expect(SYNC_PAGE).not.toContain('SankeyFlow');
    expect(existsSync(resolve(REPO_ROOT, 'packages/webview/src/pages/Sync/SankeyFlow.tsx'))).toBe(
      false,
    );

    expect(DOC).toContain('### Fields\n\nThe Fields step is optional');
    expect(DOC).toContain('pick it under **Fields of** when the run has more than one');
    expect(DOC).not.toContain('Sankey');
    expect(DOC).not.toContain('Execute step');
  });

  it('says which objects real-time follows, and where the others are enabled', () => {
    // Positive control: the page lists what the org publishes, from the
    // org's own channel members.
    expect(PUBLISHING_OBJECTS).toContain('FROM PlatformEventChannelMember');

    expect(DOC).toContain(
      'Only\n  those can be watched: to add another, select it in Setup → Change Data\n  Capture',
    );
    expect(DOC).not.toContain(
      'Real-time (CDC) replication and the conflict list it would feed are not implemented',
    );
  });

  it('names the four strategies a run acts on, and refuses manual rather than resolving it', () => {
    // Positive control: the run's strategies are the four, and the resolver
    // has no answer for manual any more.
    const strategies = /SYNC_CONFLICT_STRATEGIES = \[([^\]]*)\]/.exec(SYNC_STRATEGIES);
    expect(SYNC_SCHEMA).toContain('syncConflictStrategySchema = z.enum(SYNC_CONFLICT_STRATEGIES)');
    expect(strategies?.[1]).toContain("'target_wins'");
    expect(strategies?.[1]).not.toContain("'manual'");
    expect(CONFLICT_RESOLVER).not.toContain("case 'manual':");
    expect(SYNC_PAGE_DATA).toContain(
      "MANUAL_STRATEGY_REPLACEMENT: SyncConflictStrategy = 'target_wins'",
    );

    for (const strategy of ['Source wins', 'target wins', 'newest wins', 'merge']) {
      expect(DOC).toContain(strategy);
    }
    expect(DOC).toContain('Manual review is not offered');
    expect(DOC).toContain('a configuration asking for it is refused before it runs');
    expect(DOC).toContain('reopens on target wins');
    expect(DOC).not.toContain('resolves to the source values without ever showing a conflict');
  });

  it('describes the simulation the Execute step runs, and that it writes nothing', () => {
    // Positive control: the engine's simulation and the channel that asks it.
    expect(SYNC_ORCHESTRATOR).toContain('async simulate(config: SyncConfig)');
    expect(SYNC_HANDLER).toContain("case 'sync:simulate':");
    expect(SYNC_HANDLER).toContain(
      "'A simulation writes nothing: the write it reached was refused.'",
    );

    expect(DOC).toContain('### Simulation');
    expect(DOC).toContain('reads both orgs as the run would and writes\n  nothing');
    expect(DOC).toContain(
      'It writes nothing to the target, to the audit trail or to the sync history.',
    );
    expect(DOC).toContain("does not run the\n  target's validation rules");
  });

  it('says where a pause holds a run, and what a cancel from the page means', () => {
    // Positive control: the run waits on its pause between objects and
    // before each batch or job, never inside one.
    expect(SYNC_ORCHESTRATOR).toContain(
      'await this.deps.pauseGate?.whilePaused(this.deps.signal);',
    );
    expect(BULK_WRITER).toContain('await this.deps.pauseGate?.whilePaused(this.deps.signal);');
    expect(SYNC_HANDLER).toContain("case 'sync:pause':");

    expect(DOC).toContain("Stop the run means what Live Operations' Cancel means");
    expect(DOC).toContain('Pause holds the run before its next object, or its next batch of');
    // And Live Operations pauses and resumes it as its page does: the panel
    // offers both on a run the extension marks pausable, and the page sends
    // them on the Sync page's channels.
    expect(source('packages/webview/src/pages/Monitor/LiveOperationsPanel.tsx')).toContain(
      'data-testid={`pause-${operation.operationId}`}',
    );
    expect(source('packages/webview/src/pages/Monitor/useRunPause.ts')).toContain(
      "useBridgeMutation<RunPauseAnswer>('sync:resume')",
    );
    expect(SYNC_HANDLER).toContain('{ pausable: true }');
    expect(DOC).toContain(
      'or from Live Operations, where it is listed\n  as paused and offers Pause and Resume too',
    );
  });

  it('says what a delta run reads from and what it keeps, and promises no metadata', () => {
    // Positive control: the tracker no run read back and the metadata stub
    // are gone; the delta reads its watermark from the store beside the
    // configuration, from the org's own stamp, five minutes early.
    for (const gone of ['IncrementalTracker.ts', 'MetadataSync.ts']) {
      expect(existsSync(resolve(REPO_ROOT, 'packages/extension/src/modules/sync', gone))).toBe(
        false,
      );
    }
    expect(SYNC_ORCHESTRATOR).not.toContain('incrementalTracker');
    expect(SYNC_DELTA).toContain('export const DELTA_OVERLAP_MS = 5 * 60_000;');
    expect(SYNC_DELTA).toContain('ORDER BY SystemModstamp DESC LIMIT 1');
    expect(SYNC_ORCHESTRATOR).toContain('if (plan && mark !== null && clean) {');
    expect(VALIDATE_PAYLOAD).toContain("if (config.mode !== 'full' && config.mode !== 'delta') {");
    expect(GUARDED_OPERATION).toContain("if (syncDeletesInTarget(config)) return 'delete';");
    expect(PIPELINE_ACTS).toContain(
      "return config?.mode === 'delta' && config.propagateDeletes === true;",
    );

    expect(DOC).toContain(
      'A delta run of a saved configuration reads each object from the watermark',
    );
    // From the earlier of the watermark and five minutes before the org's
    // time it was read at: a calm source reads nothing again.
    expect(SYNC_DELTA).toContain('Math.min(at, read - DELTA_OVERLAP_MS)');
    expect(DOC).toContain(
      'The next read starts at the earlier of the watermark and five minutes before that time, ' +
        'for saves committed during a read',
    );
    expect(DOC).toContain(
      'a run after the anonymization was turned on or off or keyed by another salt',
    );
    expect(SYNC_DELTA).toContain(
      "reasons.push(sameSalt ? 'anonymization_rule_changed' : 'anonymization_changed');",
    );
    expect(DOC).toContain('`delta.otherReasons` in `--json`');
    expect(DOC).toContain('keeps its previous watermark');
    expect(DOC).toContain('Production Guard judges such a run as a delete');
    expect(DOC).toContain('no metadata is deployed');
    expect(DOC).not.toContain('Nothing remembers where a previous run stopped');
  });

  it("names the objects the picker leaves out as the list every copy reads, a managed package's offered", () => {
    // Positive control: the boundary refuses Forge's list, not one of its own,
    // save the managed-package namespaces only Forge's discovery leaves out.
    expect(VALIDATE_PAYLOAD).toContain('return isNeverCopiedWhenPicked(objectApiName);');

    expect(DOC).toContain('the list Forge and Autopilot read');
    expect(DOC).toContain("a record's history, feed or sharing rows");
    expect(DOC).toContain("A managed package's objects, such as Vlocity's");
  });

  it('says a transform rule changes the one field it names, and one that names none is refused', () => {
    // Positive control: a rule walks the key its field names and skips the
    // two the write is addressed by; one that names no field is refused by the
    // pipeline, the engine, every start of the bridge and the command line;
    // the page holds Simulate and Run while one is there, and sends each
    // object the rules made for it.
    expect(TRANSFORM_PIPELINE).toContain('for (const key of keysOf(result, field))');
    expect(TRANSFORM_PIPELINE).toContain(
      'throw new Error(fieldlessTransformRefusal(fieldlessTransformRules([objectConfig])));',
    );
    expect(TRANSFORM_PIPELINE).not.toContain('Object.keys(record);');
    expect(TRANSFORM_PIPELINE).toContain(
      "const matchField = (objectConfig.externalIdField ?? 'Id').toLowerCase();",
    );
    expect(TRANSFORM_PIPELINE).toContain("return name !== matchField && name !== 'id';");
    expect(SYNC_ORCHESTRATOR).toContain('const fieldless = fieldlessRefusalOf(config);');
    for (const start of [
      "this.refusedFieldless(msg, parsed.config, 'sync:execute', 'sync:error', NOTHING_DONE)",
      "this.refusedFieldless(msg, parsed.config, 'sync:simulate', 'sync:error', NOTHING_READ)",
      "'sync:history:rerun',",
      "'sync:config:save',",
      'const fieldless = fieldlessTransformRules(parsed.data.config.objects);',
    ]) {
      expect(SYNC_HANDLER).toContain(start);
    }
    expect(SYNC_CLI).toContain('const fieldless = fieldlessTransformRules(read.config.objects);');
    expect(SYNC_PAGE).toContain(
      'filesNeedSave || filesNeedAsIs || transformsNeedField || openedUnread',
    );
    expect(SYNC_PAGE_DATA).toContain(
      'transformRules: transformRulesOf(entry.objectApiName, transforms),',
    );

    expect(DOC).toContain(
      'The rule\n  changes that field alone, in every record of that object the run writes',
    );
    expect(DOC).toContain('names none, and never runs');
    expect(DOC).toContain('is refused before anything is read\n  or written');
    expect(DOC).toContain('`sandforge sync --config-file`, which exits 1');
    expect(DOC).not.toContain('applies to all fields of all objects');
    expect(DOC).not.toContain('**Every field**');
    expect(DOC).not.toContain('Every rule you add applies to all fields');
    expect(DOC).not.toContain('Configurable per-field or per-object');
  });

  it('says what a formula rule does, and that no rule branches', () => {
    // Positive control: the only formula the pipeline evaluates is the token
    // substitution, and the handler table holds no conditional kind.
    expect(TRANSFORM_PIPELINE).toContain("formula.includes('VALUE')");
    expect(TRANSFORM_PIPELINE).not.toContain('conditional:');

    expect(DOC).toContain('substitutes the field value into the token');
    expect(DOC).toContain('There is no conditional rule');
    expect(DOC).not.toContain('Conditional logic');
  });

  it('says value mapping is not offered, and an SFDMU import carries it on its field', () => {
    // Positive control: the type is not among the rules a new one may be,
    // and the importer names the field of each values mapping.
    const offered = /const TRANSFORM_TYPES: TransformRuleType\[\] = \[([^\]]*)\]/.exec(
      TRANSFORM_BUILDER,
    );
    expect(offered).not.toBeNull();
    expect(offered?.[1]).toContain("'default_value'");
    expect(offered?.[1]).not.toContain('map_value');
    expect(SFDMU_IMPORTER).toMatch(/type: 'map_value',\n\s+field,/);

    expect(DOC).toContain('Value mapping is not offered: it takes a table of replacements');
    expect(DOC).toContain("field's values mapping as a value mapping rule naming that field");
  });

  it('says a write past 200 records goes in one Bulk API job with every field its rows carry, each row answered', () => {
    // Positive control: the threshold, the job's CSV built from every row,
    // and its results matched on what each row was sent with. jsforce, handed
    // the records, wrote the header from the first one, and the rows that
    // differed from it came back without a result.
    expect(ROBUSTNESS_SCHEMA).toContain(
      'threshold: z.number().int().min(1).max(10_000).default(200)',
    );
    expect(BULK_EXECUTOR).toContain(
      'const upload = buildBulkCsv(operation, records, externalIdField);',
    );
    expect(BULK_EXECUTOR).toContain('await job.uploadData(upload.text);');
    expect(BULK_EXECUTOR).toContain('normalizeBulkJobResults(results, upload, jobErrorOf(status))');
    expect(BULK_CSV).toContain(
      "const rows = sent.map((cells) => columns.map((_, column) => cells.get(column) ?? ''));",
    );

    expect(DOC).toContain(
      'A write of more than 200 records goes in one Bulk API 2.0 job, its rows\n  with every field any of them carries.',
    );
    expect(DOC).toContain(
      'an update leaves the\n  field as it was, an insert gives it its default.',
    );
    expect(DOC).toContain(
      'Each row gets its own result\n  back, with its record id, whatever fields it carries',
    );
  });

  it('says files travel with their records, are never copied twice, and go with a removal of the run', () => {
    // Positive control: the run copies them with Forge's stage, keeps where
    // each went beside the watermarks, measures them against the target's
    // storage first, and a reset of the watermarks leaves that record alone.
    expect(SYNC_FILES).toContain("from '../forge/stages/FileCopier.js'");
    expect(SYNC_FILES).toContain('export const SYNC_FILE_MAP_MAX = 5_000;');
    expect(SYNC_FILES).toContain('remainingStorageBytes(deps.copy, config.targetOrgId)');
    expect(SYNC_ORCHESTRATOR).toContain('await copyPlannedFiles({');
    expect(SYNC_CONFIG_STORE).toContain('The record of\n   * the files it copied stays');
    expect(VALIDATE_PAYLOAD).toContain('Sync copies files with the records they hang on');

    expect(DOC).toContain('### Files');
    expect(DOC).toContain('which keeps which file it copied where (5 000 at most)');
    expect(DOC).toContain('added as a version of the copy in the target, never as a second file');
    expect(DOC).toContain("the target's file storage is read (`/limits`)");
    // The files a run created are kept with its records, for its removal.
    expect(SYNC_FILES).toContain('onCreated?: (objectApiName:');
    expect(DOC).toContain('removing a run deletes the files it created with its records');
    expect(DOC).not.toContain('Sync has no undo');
    expect(DOC).not.toContain('Files do not travel');
  });

  it('says what a run keeps of what it created, how its removal goes, and what the configuration forgets', () => {
    // Positive control: every run is given a place to keep what it creates,
    // the store writes it as the run goes, outside globalState and bounded;
    // the removal is judged as a delete, at the tier Sync's writes take, and
    // recorded; the delta state reads a removed object whole.
    expect(SYNC_ORCHESTRATOR).toContain('creations?: SyncCreationRecorder;');
    expect(SYNC_HANDLER).toContain('this.runCreations?.recorder({');
    expect(SYNC_RUN_CREATIONS).toContain("export const SYNC_RUNS_DIR = 'sync-runs';");
    expect(SYNC_RUN_CREATIONS).toContain('export const SYNC_RUNS_MAX_BYTES = 4 * 1024 * 1024;');
    expect(SYNC_RUN_CREATIONS).toContain(
      'export const SYNC_RUNS_HARD_MAX_BYTES = 64 * 1024 * 1024;',
    );
    expect(SYNC_REMOVAL_HANDLER).toContain("case 'sync:remove':");
    expect(SYNC_REMOVAL_HANDLER).toContain("operation: 'delete',");
    expect(SYNC_REMOVAL_HANDLER).toContain('return guardTierOf(org);');
    expect(SYNC_REMOVAL_HANDLER).toContain("action: 'cleanup_delete',");
    expect(SYNC_DELTA).toContain("if (entry.removedAt !== undefined) reasons.push('removed');");
    expect(SYNC_REMOVAL_LINES).toContain(
      'if (org.sandbox || isDeveloperEdition(org.edition)) return undefined;',
    );

    expect(DOC).toContain('### Deleting what a run created');
    expect(DOC).toContain('the records it inserted, or upserted where the target held none');
    expect(DOC).toContain('Past 4 MB the runs whose creations were all deleted go first');
    expect(DOC).toContain(
      'while a Developer Edition -- which Sync writes to as to a sandbox -- is not taken for one',
    );
    expect(DOC).toContain('as `cleanup_delete` from Sync');
    expect(DOC).toContain('a later delta run never takes a removed copy for still there');
    expect(DOC).toContain(
      'it deletes from a sandbox or a Developer Edition org, and refuses any other',
    );
  });

  it('says a run keeps what it writes over before it writes, and its removal gives it back first', () => {
    // Positive control: each call that writes over records asks the keeper
    // first, which keeps the values in the DataOps store before the call goes
    // and refuses the call when it cannot; the removal gives them back from
    // the sweep's place, before its first delete, as an update when it
    // deletes nothing; the retention by count leaves them alone.
    const KEEPER = source('packages/extension/src/modules/sync/syncOverwrites.ts');
    const REMOVAL = source('packages/extension/src/modules/sync/SyncRunRemoval.ts');
    const BACKUPS = source('packages/extension/src/bridge/handlers/DataOpsBackupsHandler.ts');
    // The panel's, each told of a call that broke once out beside the run's file.
    expect(SYNC_HANDLER).toContain(
      'const recorded = creations ? progress.over(syncWriterCalls(creations, keeper)) : undefined;',
    );
    expect(SYNC_HANDLER).toContain(
      'const calls = writtenOver ? writtenOver.watching(recorded) : recorded;',
    );
    expect(SYNC_HANDLER).toMatch(/calls: \{\s*\.\.\.calls,\s*broken:/);
    // The command's calls, each line a call awaits watched (`watchingCalls`).
    expect(SYNC_CLI).toContain('const recorded = syncWriterCalls(recorder, keeper);');
    expect(SYNC_CLI).toContain('watchingCalls(writtenOver?.watching(recorded) ?? recorded)');
    expect(SYNC_CLI).toContain('calls: writerCalls,');
    expect(KEEPER).toContain("origin: 'sync',");
    expect(KEEPER).toContain('so none of them was ');
    expect(REMOVAL).toContain('...(beforeDeletes ? { sweep: beforeDeletes } : {}),');
    expect(SYNC_REMOVAL_HANDLER).toContain("operation: plan.length > 0 ? 'delete' : 'update',");
    expect(BACKUPS).toContain("if (meta.origin === 'sync') continue;");

    expect(DOC).toContain('**What a run writes over**');
    expect(DOC).toContain('keeps them in the DataOps backup store before the call goes');
    expect(DOC).toContain('A call whose values cannot be read or kept is not sent');
    expect(DOC).toContain(
      'First, before anything is deleted, the records the run wrote over are given back',
    );
    expect(DOC).toContain(
      'a removal that only gives back what the run wrote over as the update it is',
    );
  });

  it('says a delta run looks for files gained since past the newest stamp the last one looked at', () => {
    // Positive control: the lookups start past the stamp kept with the
    // watermark when it is the later of the two, and the run records it.
    expect(SYNC_FILES).toContain('? soqlDateTimeOf(seenBefore)');
    expect(SYNC_ORCHESTRATOR).toContain('...(filesSeen !== undefined ? { filesSeen } : {}),');

    expect(DOC).toContain(
      'Its watermark keeps the newest stamp of a link, a file version or an attachment those lookups looked at',
    );
  });

  it('says the count taken before the first write costs one API request per object, Grappe on or off', () => {
    // Positive control: the count the sentence is about, as the handler sends
    // it before the run, and the write gate that takes it whatever Grappe's
    // setting says.
    expect(SYNC_HANDLER).toContain('`SELECT COUNT() FROM ${safeObj}`');
    expect(SYNC_ORCHESTRATOR).toContain(
      'if ((!gated && !this.deps.grappeConfig?.enabled) || !count) return { none: true };',
    );

    expect(DOC).toContain('`SELECT COUNT()` per object');
    expect(DOC).toContain("counts against\n  the org's daily API request limit");
    expect(DOC).toContain('whether `sandforge.grappe.enabled` is on or\n  off');
    expect(DOC).not.toContain('With the setting off, no count is sent.');
  });

  it('says a mapping renames its field and every other field goes as read, the excluded ones left out', () => {
    // Positive control: the mapped record starts from every field read but
    // those excluded or taken by a mapping, and the field-type check, the
    // write order and the deletions read the same set.
    expect(FIELD_MAPPING).toContain(
      'Object.entries(read).filter(([field]) => !dropped.has(nameKey(field))),',
    );
    expect(FIELD_MAPPING).not.toContain('const result: Record<string, unknown> = {};');
    expect(SYNC_HANDLER).toContain(
      'const notAsRead = notSentAsRead(written.fieldMappings, written.excludedFields);',
    );
    expect(SYNC_WRITE_ORDER).toContain('notSentAsRead(objectConfig.fieldMappings');
    expect(SYNC_DELTA).toContain('notSentAsRead(mappings, objectConfig.excludedFields ?? [])');
    expect(SYNC_DELTA).toContain(
      'unmappedSentAsRead: (objectConfig.fieldMappings ?? []).length > 0 ? true : undefined,',
    );
    expect(DOC).toContain(
      'So does, once, the first run of an object with field mappings since 1.71.0, whose runs before wrote its mapped fields alone',
    );
    expect(SYNC_ORCHESTRATOR).toContain('objectConfig.excludedFields,');

    expect(DOC).toContain(
      'A mapping renames or transforms its field, and that field alone: every field it does not name is still copied under its own API name, as read.',
    );
    expect(DOC).toContain('One rename does not narrow the write to the mapped fields');
    expect(DOC).toContain(
      "nor is a field the configuration excludes (an SFDMU export's `excludedFields`)",
    );
    expect(DOC).toContain(
      'every lookup but one a mapping takes to another field or the configuration excludes',
    );
    expect(DOC).not.toContain('those of its mappings and add-ons when it has any');
    expect(DOC).not.toContain('(the same-named fields when the object has no mapping)');
  });

  it("says a mapping's own rules run once, and a pattern that is no regular expression is refused", () => {
    // Positive control: the pipeline no longer applies a mapping's rules after
    // the mapping did, and the bridge, the engine and real-time refuse an
    // unreadable pattern before anything is read.
    expect(TRANSFORM_PIPELINE).not.toContain('for (const mapping of objectConfig.fieldMappings)');
    expect(FIELD_MAPPING).toContain('pipeline.transform(value, mapping.transformRules)');
    expect(VALIDATE_PAYLOAD).toContain('const unreadable = unreadablePatternRules([object]);');
    expect(SYNC_ORCHESTRATOR).toContain('const unreadable = unreadablePatternRefusalOf(config);');

    expect(DOC).toContain(
      'they run once, on the value the mapping\n  writes, an empty field left empty',
    );
    expect(DOC).toContain(
      'A Regex replace rule whose pattern is no regular expression -- `[a-`, an\n  unclosed group -- is refused before anything is read or written',
    );
    expect(DOC).toContain('`sandforge sync --config-file`, which exits 2. It is not saved either.');
  });

  it('says every org is read to the setting’s bound, a production org past 500, and how a run says a cut', () => {
    // Positive control: the panel reads the bound from the setting and sends
    // no LIMIT, and the command line takes it as a flag and ends partial.
    expect(SYNC_HANDLER).toContain("'sync.maxRecordsPerObject'");
    expect(SYNC_HANDLER).not.toContain('defaultQueryLimit');
    expect(SYNC_CLI).toContain("'--max-records-per-object'");
    expect(SYNC_CLI).toContain('statusWithReadCuts(result.status');

    expect(DOC).toContain(
      'A full run reads every object whole, as its filter allows, up to `sandforge.sync.maxRecordsPerObject` records of each',
    );
    expect(DOC).toContain('a production org or a Developer Edition is read as a sandbox is');
    expect(DOC).toContain('`--fail-on-partial` exits `3` on such a run');
  });

  it('says what a verification of a run reads, on how many records, and how it ends', () => {
    // Positive control: the sample is the links' sample, twenty records, read
    // until two readings agree, three at most; a reachable contact point the
    // run should have made unreachable lowers the verdict, and so does a name
    // of the source left in a text, a rewritten field does not; the command
    // exits as the clone's verification does.
    expect(RUN_VERIFIER).toContain('export const DEFAULT_LINK_SAMPLE = 20;');
    expect(RUN_VERIFIER).toContain('export const DEFAULT_VERIFY_ATTEMPTS = 3;');
    expect(SYNC_RUN_VERIFIER).toContain(
      'export const DEFAULT_COMPARE_SAMPLE = DEFAULT_LINK_SAMPLE;',
    );
    expect(SYNC_RUN_VERIFIER.replace(/\s+/g, ' ')).toContain(
      '(kept !== true && contactPoints.reachable > 0) || contactPoints.unchecked !== undefined || ' +
        'rewritten.some((object) => object.mayPass || object.namesLeft !== undefined) || ' +
        'whom?.peopleNotRead?.some((people) => people.mayPass) === true;',
    );
    expect(SYNC_VERIFY_CLI).toContain('partial: PARTIAL_EXIT,');
    expect(SYNC_VERIFY_CLI).toContain('unstable: UNSTABLE_EXIT,');
    expect(SYNC_VERIFY_HANDLER).toContain("action: 'sync_verify'");
    expect(SYNC_VERIFY_CLI).toMatch(/auditVerifyRun\(\s*'sync',/);
    expect(SYNC_CLI).toContain("includes('--verify')");

    expect(DOC).toContain('on a sample of twenty records per object');
    expect(DOC).toContain('again until two readings agree (three at most)');
    expect(DOC).toContain('A rewritten field does not lower the verdict');
    expect(DOC).toContain('makes the verification partial');
    expect(DOC).toContain('A name still there, whole or half of it');
    expect(DOC).toContain('audit trail (`sync_verify`), counts only');
    expect(DOC).toContain('It exits 0 when verified, 3 when partial, 4 when unstable');
  });

  it('says the panel heads a partial verification as the command line does, the key a run matched on kept with the run, and no Verify under a run that only deleted', () => {
    // Positive control: the panel draws the verdict the contact points leave
    // above the records' own, the verifier reads the key from the run's file
    // first, both runs keep it, and neither view offers Verify under a run
    // that wrote no record.
    expect(source('packages/webview/src/pages/Sync/SyncRunVerify.tsx')).toContain(
      'data-testid="sync-verification-verdict"',
    );
    expect(SYNC_RUN_VERIFIER).toContain('run.matchFields !== undefined');
    expect(SYNC_CLI).toContain('matchFields: syncMatchFieldsOf(config.objects)');
    expect(SYNC_HANDLER).toContain('matchFields: syncMatchFieldsOf(config.objects)');
    for (const page of ['SyncRunResult.tsx', 'SyncHistoryDetail.tsx']) {
      expect(source(`packages/webview/src/pages/Sync/${page}`)).toContain(
        'syncRunWroteRecords(result.created)',
      );
    }

    expect(DOC).toContain(
      'the panel heads it **Partial**, with why, above what the records come to',
    );
    expect(DOC).toContain(
      'for a run of objects named on the command line (`--object Contact:Email_Key__c`) too',
    );
    expect(DOC).toContain('Verify is not offered under it');
  });

  it('says the texts 1.92.0 and 1.93.0 redact otherwise are read whole by the first runs of 1.95.0 and 1.96.0 alone, and kept in the target by a delta configuration before it or target wins', () => {
    // Positive control: the rule a watermark records changed in 1.95.0 and in 1.96.0,
    // a bidirectional run compares the target's records at every run, and
    // target wins leaves every field of a conflict to the target, out of the
    // write.
    expect(SYNC_DELTA).toContain("const ANONYMIZATION_RULE = 'firstnames';");
    expect(SYNC_ORCHESTRATOR).toContain('this.deps.conflictResolver.detectConflicts(');
    expect(CONFLICT_RESOLVER).toMatch(
      /case 'target_wins':\s+return settled\(conflict, effectiveStrategy, \(\) => true\);/,
    );
    // Read as one line: the DataOps page wraps its lines, this one does not.
    const flat = (doc: string): string => doc.replace(/\s+/g, ' ');
    const dataOps = readFileSync(resolve(HERE, 'dataops.md'), 'utf8');

    expect(DOC).toContain('1.89.0, 1.91.0, 1.95.0 or 1.96.0, not 1.92.0 to 1.94.1');
    for (const doc of [DOC, dataOps].map(flat)) {
      expect(doc).toContain('SandForge 1.92.0 also replaces, in the texts,');
      expect(doc).toContain('SandForge 1.93.0 also replaces a card');
      expect(doc).toContain('Neither reads an object whole for its new rules.');
      expect(doc).toContain(
        'until **Run full next time** (Saved tab) writes them by the new rules',
      );
      expect(doc).toContain(
        'the first run of SandForge 1.95.0, which recognizes more fields and more phone numbers ' +
          'and reads the texts for the names of the other records, reads each object whole once ' +
          'and writes them too. So does the first run of SandForge 1.96.0,',
      );
      expect(doc).toContain('lists these texts in conflict at every run');
    }
    expect(DOC).not.toContain('finds those texts as conflicts once');
  });

  it('lists a partial verification of a Sync run under exit 3 in the CI examples’ table of every script', () => {
    // Positive control: the command exits 3 on a partial verification.
    expect(SYNC_VERIFY_CLI).toContain('partial: PARTIAL_EXIT,');

    const row = source('ci-examples/README.md')
      .split('\n')
      .find((line) => line.startsWith('| `3` '));
    expect(row).toContain("`--verify` of the clone or of Sync, or Frozen's `verify`, is PARTIAL");
  });
});
