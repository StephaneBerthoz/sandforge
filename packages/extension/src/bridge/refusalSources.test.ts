import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { refusalWords } from '@sandforge/shared';
import { neverClonedRootWords } from '../modules/forge/neverClonedRoot.js';

/**
 * What a module refuses is thrown in English, for the log and the command
 * line, and a page reads it to say it in its own language
 * (`refusal-words.ts`). A sentence written here that no wording holds would be
 * shown in English to a reader of another language.
 *
 * The files read are those whose errors a page shows with no code beside them.
 */
const SRC = join(__dirname, '..');
const SOURCES: readonly string[] = [
  ...readdirSync(join(SRC, 'modules/frozendataset'))
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
    .map((name) => `modules/frozendataset/${name}`),
  'bridge/handlers/AutopilotHandler.ts',
  'bridge/handlers/CompareHandler.ts',
  'bridge/handlers/ForgeAsApexHandler.ts',
  'bridge/handlers/ForgeHandler.ts',
  'bridge/handlers/FrozenDatasetHandler.ts',
  'bridge/handlers/HandlerTypes.ts',
  'bridge/handlers/MigrationHandler.ts',
  'bridge/handlers/MonitorOpsHandler.ts',
  'bridge/handlers/OrgHandler.ts',
  'bridge/handlers/ReportsHandler.ts',
  'bridge/handlers/SeedCloneHandler.ts',
  'bridge/handlers/SeedOpsHandler.ts',
  'bridge/handlers/SyncHistoryHandler.ts',
  'bridge/handlers/SyncOpsHandler.ts',
  'bridge/handlers/SyncScheduleHandler.ts',
  'composition/autopilotComposition.ts',
  'core/common/soqlQueryHelper.ts',
  'core/common/wideRead.ts',
  'core/connection/OrgRegistry.ts',
  'core/connection/whoAnswered.ts',
  'core/engine/BulkApiExecutor.ts',
  'core/engine/TimeoutManager.ts',
  'core/engine/ingestJobRead.ts',
  'core/engine/jsforceBulk.ts',
  'core/precheck/orgKindLive.ts',
  'core/removal/tableIds.ts',
  'core/storage/fileLock.ts',
  'modules/agentforce/agentTestCases.ts',
  'modules/autopilot/AutopilotExecutor.ts',
  'modules/autopilot/SchemaScanner.ts',
  'modules/checkpoint/checkpointFiles.ts',
  'modules/checkpoint/checkpointGuard.ts',
  'modules/checkpoint/fileLinksDiff.ts',
  'modules/checkpoint/orgStreams.ts',
  'modules/checkpoint/previewCheckpoint.ts',
  'modules/checkpoint/relationsOutside.ts',
  'modules/checkpoint/rewindJournal.ts',
  'modules/checkpoint/rewindDiff.ts',
  'modules/checkpoint/rewindOrg.ts',
  'modules/checkpoint/rewindPlan.ts',
  'modules/checkpoint/snapshotIndex.ts',
  'modules/checkpoint/takeCheckpoint.ts',
  'modules/compare/DataCompare.ts',
  'modules/compare/MetadataDeployer.ts',
  'modules/dataops/maskedTexts.ts',
  'modules/forge/ForgeOrchestrator.ts',
  'modules/forge/GraphDiscoveryService.ts',
  'modules/forge/ScopedSoqlBuilder.ts',
  'modules/forge/WholeOrgDiscovery.ts',
  'modules/forge/apexFixture/apexFiles.ts',
  'modules/forge/apexFixture/apexTestClass.ts',
  'modules/forge/apexFixture/recordAsApex.ts',
  'modules/forge/duplicateRecordSets.ts',
  'modules/forge/fileTransfer.ts',
  'modules/forge/movedDates.ts',
  'modules/forge/rehearsal/compositeCalls.ts',
  'modules/forge/rehearsal/rehearse.ts',
  'modules/forge/stages/FileCopier.ts',
  'modules/forge/stages/ScopeResolver.ts',
  'modules/seed/FakerFallback.ts',
  'modules/seed/SeedTemplateManager.ts',
  'modules/seed/scenario/scenarioRunSidecar.ts',
  'modules/seed/scenario/scenarioTestFile.ts',
  'modules/sync/SyncDelta.ts',
  'modules/sync/SyncFiles.ts',
  'modules/sync/SyncOrchestrator.ts',
  'modules/sync/SyncRunCreations.ts',
  'modules/sync/targetByKey.ts',
];

const BY_ITS_CODE = 'the page says it by its code, with what the refusal names beside it';
const NEVER_MET = 'the extension broke a rule of its own: no reader can do anything about it';
const BY_PAGE_ONLY = 'the page builds the request, and never this one';
const CAUGHT = 'caught where it is thrown: another sentence says what came of it';
const OF_A_ROW = 'why a row was left, said beside the row (`rowNoteWords`)';
const IN_PARTS =
  'read whole below, or in frozenRefusalSources.test.ts, or each of its forms has its wording';
/** The errors a page is not to word, each with why. */
const NOT_WORDED: Readonly<Record<string, string>> = {
  'A clone of the whole org is discovered without a walk (WholeOrgDiscovery)': NEVER_MET,
  'A clone of the whole org reached its write gate without what it measured of both orgs, which its gate weighs it on. Nothing was written.':
    NEVER_MET,
  'A preview writes nothing.': NEVER_MET,
  "A read of a person account's contact names an account its call does not hold": NEVER_MET,
  'A rehearsal call holds no row': NEVER_MET,
  'A rehearsal call of □ Collections request(s) has no room for □ update(s): a call holds □ subrequests':
    NEVER_MET,
  'A removal of a replay reads no checkpoint': NEVER_MET,
  'A sample was handed to a run whose config copies every record, or walks from a record: run it as its config says, or ask the sample in its config. Nothing was read or written.':
    NEVER_MET,
  'A simulation needs to look records up in the target org.': NEVER_MET,
  'A simulation writes nothing: the write it reached was refused.': NEVER_MET,
  'Refusing to write the frozen dataset: non-reidentification control FAILED [□]. A FAIL means nothing is written or versioned.':
    NEVER_MET,
  'An update of □ names a record its call does not create': NEVER_MET,
  'An update of □ names a record the run creates that its call does not hold': NEVER_MET,
  'CompareHandler: composition-root services not injected. Wire ExtensionHandlersDeps.services in extension.ts.':
    NEVER_MET,
  'Forge rehearsal is not initialized': NEVER_MET,
  'No repository root found above □': NEVER_MET,
  'No root record IDs provided — empty selection refused': NEVER_MET,
  'Not a SOQL datetime: "□".': NEVER_MET,
  'Not a date: "□".': NEVER_MET,
  'Not a record id to read after: "□".': NEVER_MET,
  'Not a record id to resume after: □': NEVER_MET,
  'Not a watermark: "□".': NEVER_MET,
  'Not an org id a file of the sas can be named after: "□"': NEVER_MET,
  'Plan generator not configured. Ensure ForgeOrchestrator was initialized with a planGenerator dependency.':
    NEVER_MET,
  'Query failed after retries': NEVER_MET,
  'Row □ is not among the rows the run creates': NEVER_MET,
  "SandForge's checkpoints are not set up in this window": NEVER_MET,
  'Scheduled sync execution is not wired to the sync engine yet': NEVER_MET,
  'SeedOpsHandler: composition-root services not injected. Wire ExtensionHandlersDeps.services in extension.ts.':
    NEVER_MET,
  'SyncOpsHandler: composition-root services not injected. Wire ExtensionHandlersDeps.services in extension.ts.':
    NEVER_MET,
  'The checkpoint of the replay was not read': NEVER_MET,
  'The config asks a sample of the whole org, and the run was handed nothing to keep or take up its plan with: it would have copied every record. Nothing was read or written.':
    NEVER_MET,
  'This plan reads the parents its objects reference by id, and the run has no read by id.':
    NEVER_MET,
  'This session cannot copy files: it reads no file content or file storage. Nothing was read or written.':
    NEVER_MET,
  'asOf must be a strict ISO instant (e.g. 2026-08-03T09:44:52Z), got □': NEVER_MET,
  "no reader of the target org's automation is set up": NEVER_MET,
  'the checkpoints of this window are not open to the Seed page': NEVER_MET,
  'the checkpoints of this window are not open to the Sync page': NEVER_MET,
  'the run asks its source nothing': NEVER_MET,
  'the run reads nothing of the source but its objects': NEVER_MET,
  '□ row □ names a record the run creates that its call does not hold': NEVER_MET,
  'Invalid token name □': NEVER_MET,
  'Unresolved placeholder(s) after render: □': NEVER_MET,
  'A rewind’s journal is written under its org’s lock.': NEVER_MET,
  'Each record that comes back with a parent is named beside that parent.': NEVER_MET,
  'No removal was named to the journal before it.': NEVER_MET,
  'Not a rewind to journal: □': NEVER_MET,
  'These records are not of the plan the journal names: none was sent.': NEVER_MET,
  'A chunk of the snapshot reads □ records at most; □ were asked.': NEVER_MET,
  'A rewind acts on the preview it names: the one given is another.': NEVER_MET,
  "A rewind's plan is written to a folder of its own: □ is not empty.": NEVER_MET,
  'A sample of the whole org keeps its plan on disk, in the extension’s storage, which this window has none of. Nothing was read or written.':
    NEVER_MET,
  'Bulk API job □: this connection reads no failed or unprocessed rows': NEVER_MET,
  'Its clock is not read here.': NEVER_MET,
  'Not a Salesforce API name': NEVER_MET,
  'Not a date: □': NEVER_MET,
  'Not a number of records: □': NEVER_MET,
  'Not a record id: □': NEVER_MET,
  'The recycle bin is not read here.': NEVER_MET,
  'the org named the user □': NEVER_MET,
  '□ pre-checks for □ objects': NEVER_MET,
  'Another load was recorded since this one was shown: check what a reload replaces now.':
    BY_ITS_CODE,
  'A clone of the whole org is not rehearsed: a rehearsal holds every row it prepares. Simulate it, which stops at its gate, and its confirmation lists what it writes. Nothing was read or sent.':
    BY_ITS_CODE,
  'The checkpoint was stopped before it was taken: nothing of it was kept.': BY_ITS_CODE,
  'The rewind was stopped before it wrote anything to the org.': BY_ITS_CODE,
  'This run anonymizes its records, and a file cannot be anonymized: its content and its name would be copied as the source holds them. Accept that the files are copied as they are -- the box under the files option of the Sync page, files.acceptedAsIs in the configuration, or --files-as-is beside --files on the command line --, or turn the files off. Nothing was read or written.':
    BY_ITS_CODE,
  'It was changed after it was read, and the run stopped before it was masked again.': OF_A_ROW,
  'No frozen dataset configuration saved — save the project configuration first (frozen:config:save: coverage axes, root object, budget, load rules).':
    BY_ITS_CODE,
  'No load into this org is recorded — run a load (frozen:load) into it before verifying.':
    BY_ITS_CODE,
  'No replay of this checkpoint into □ wrote its counting contract on this machine: replay it there, then verify.':
    BY_ITS_CODE,
  'No selection found in □ — run the coverage-matrix selection first (frozen:select).': BY_ITS_CODE,
  'None of the □ root record(s) the selection kept could be read: deleted since, no longer seen by this user, or records of another org. Nothing was written, and a dataset frozen before is kept. Run the selection again.':
    BY_ITS_CODE,
  'Operation cancelled by user (confirmation declined).': BY_ITS_CODE,
  'Operation cancelled by user (deployment confirmation declined).': BY_ITS_CODE,
  'Refusing output path inside the repository: □ (repo root: □). Frozen-dataset exports, retained-ID lists and working manifests must live in a sas directory OUTSIDE the repo — versioning them would create a real↔anonymized correspondence table.':
    BY_ITS_CODE,
  'The dataset leaves □ required field(s) empty that the configuration does not cover. Nothing was written. Declare them all, then load again — records are never silently excluded:\n- □':
    BY_ITS_CODE,
  'The dataset names □ record type □ without its namespace — it was extracted before SandForge read one — and □. Extract the dataset again: a dataset extracted now names each record type with its namespace. Nothing was written.':
    BY_ITS_CODE,
  'The dataset\'s □ records name record type "□" by its label, which □ share in the source: which one each record had cannot be told, the dataset having been extracted before SandForge kept each record\'s record type by its name. Extract the dataset again. Nothing was written.':
    BY_ITS_CODE,
  'The frozen dataset at □ is not whole: its files hold fewer records than its manifest counts (□). Nothing was written. Put back the files it lost, or run the extraction again (frozen:extract).':
    BY_ITS_CODE,
  'The last load stopped part way — it was cancelled, or failed once it had written — and wrote no counting contract: the one in the sas counts an earlier load, and would judge this one by it. Reload the dataset, which deletes or finds again what the stopped load wrote, or delete what that load created before loading the dataset again; then verify. Loaded again without a reload, the dataset would go in beside what the stopped load wrote.':
    BY_ITS_CODE,
  'The last selection kept no root: every combination was uncovered, and the selection says why for each. Adjust the axes or the expected objects, then run the selection again.':
    BY_ITS_CODE,
  'The records of this load are being deleted now.': BY_ITS_CODE,
  'The sas holds no mapping of the last load: nothing names the records to verify. Load the dataset again, then verify.':
    BY_ITS_CODE,
  'The scenario compiled to a template the seed refuses: □': BY_ITS_CODE,
  "The selection kept was made in □, not in □, and its root records are that org's. Nothing was written. Run the selection again in □, or □":
    BY_ITS_CODE,
  'The selection kept was made of □ records, and rootObject is now □ in the configuration. Nothing was written. Run the selection again.':
    BY_ITS_CODE,
  'The target org was refreshed after the last load: the refresh deleted the records that load wrote. Load the dataset again, then verify.':
    BY_ITS_CODE,
  'Volumetry budget exceeded: □ records measured for a budget of □. □Per-object counts: □':
    BY_ITS_CODE,
  '□ □ not in the target org, or the user SandForge connects as there may not see □ (□): untick □ to clone the others, or deploy □ to the target first (Compare, Deploy from Diff) and give that user access to □.':
    BY_ITS_CODE,
  'Forge execution needed a confirmation before it wrote the records it had read, and there was no one to ask. Nothing was written.':
    BY_ITS_CODE,
  'Forge execution needed a confirmation of the tables it reads with no cap per object, and there was no one to ask. Nothing was read or written.':
    BY_ITS_CODE,
  'Forge execution needed a confirmation of what the target org runs as it inserts and updates the records, and there was no one to ask. □':
    BY_ITS_CODE,
  'Forge execution was cancelled at the confirmation of the tables it reads with no cap per object. Nothing was read or written.':
    BY_ITS_CODE,
  'Forge execution was cancelled before it wrote the records it had read. Nothing was written.':
    BY_ITS_CODE,
  'No checkpoint □ of org □ is kept on this machine: import its file first, or name one the checkpoint list shows. Nothing was read or written.':
    BY_ITS_CODE,
  'No pseudonymization salt. In VS Code, the first extraction makes one and keeps it in the editor\'s secret storage, which could not keep it here. On the command line, give it with --salt-file <file>, or set □ (bash or zsh: export □="<salt>"; PowerShell: $env:□ = "<salt>") and start VS Code from that shell. Use the salt the dataset was built with: another one gives the same records other pseudonyms.':
    BY_ITS_CODE,
  'No replay of checkpoint □ into □ is recorded on this machine: replay it there first, then verify. Nothing was read or written.':
    BY_ITS_CODE,
  'Refusing frozen-dataset load on protected environment □: it is listed in the protectedOrgIds configuration. Remediation: pick an unprotected sandbox, or review the protected-environment configuration if this org was retired.':
    BY_ITS_CODE,
  'Refusing frozen-dataset load on □ org □: loads go into sandboxes and Developer Edition orgs only. Remediation: target a Developer/Scratch sandbox or a Developer Edition org — deploy the required configuration THERE; never run DML against a shared or source org.':
    BY_ITS_CODE,
  'Refusing frozen-dataset load on □: it is a sandbox marked Staging, which holds real data, and a load never goes into one. Remediation: pick another sandbox, or, if this one holds no real data, untick Staging in its Edit dialog on the Organizations page.':
    BY_ITS_CODE,
  'Refusing frozen-dataset load on □: this org is the dataset SOURCE (manifest source.orgId). Loading would mix pseudonymized records with their origin. Remediation: target a fresh dev sandbox instead.':
    BY_ITS_CODE,
  'Refusing frozen-dataset load on □: unmocked callouts detected. Records under load would trigger real external calls. Remediation: deploy the mock configuration to the TARGET org (e.g. the custom metadata flag read by CustomMetadataCalloutMockDetector), then retry — never edit data on the source org.':
    BY_ITS_CODE,
  'Refusing frozen-dataset load: the dataset contains zero records. Remediation: re-run the selection/extraction with a coverage matrix that matches the source data, then freeze a new dataset version.':
    BY_ITS_CODE,
  'The checkpoint does not read.': BY_ITS_CODE,
  '□ is a production org, or an org SandForge cannot tell is a sandbox, a scratch org or a Developer Edition org: Forge writes to those only. Nothing was read or written.':
    BY_ITS_CODE,
  '□ is a sandbox marked Staging, which may hold real data: a replay goes into it once its name is typed to confirm it. Nothing was read or written.':
    BY_ITS_CODE,
  "□: what checkpoint '□' says of its record types, users and catalogue cannot be told. Nothing was read or written.":
    BY_ITS_CODE,
  'Cannot resolve root object for inputMode "□". Provide a valid recordId (for "record" mode) or soqlQuery (for "soql" mode).':
    BY_PAGE_ONLY,
  'A replay loads no pilot: simulate it, then replay it whole. Nothing was read or written.':
    BY_PAGE_ONLY,
  'Fields to clear must be named "ObjectApiName.FieldApiName"': BY_PAGE_ONLY,
  'Seed has no dry run: remove "dryRun" from this request to run the seed.': BY_PAGE_ONLY,
  'Discovery cancelled': CAUGHT,
  'Forge execution finished with a failure status.': CAUGHT,
  'Forge execution was aborted before it started. Nothing was written.': CAUGHT,
  'Selection stopped': CAUGHT,
  'The extraction ran out of time and stopped.': CAUGHT,
  'The run was cancelled.': CAUGHT,
  'The source answered a time that is not a date.': CAUGHT,
  'its list of objects was not read': CAUGHT,
  'the scan kept no connection to the target': CAUGHT,
  'the source gave no way to its next page': CAUGHT,
  '□ answered a SystemModstamp that is not a date.': CAUGHT,
  'Cannot open Apex Jobs for "□": □.': IN_PARTS,
  'Cannot open "□": □.': IN_PARTS,
  'Discovery starts from □, and □': IN_PARTS,
  '□ Nothing was written.': IN_PARTS,
  '□ Nothing was written. Give the records they □ identity keys too□, so that the reload finds them again, or delete first, with a removal, what the load created, then load the dataset again.':
    IN_PARTS,
  'No frozen dataset at □: it holds no □.': IN_PARTS,
  'Placeholder insert failed for required lookup □ on □: □. □': IN_PARTS,
  '□ sync cancelled (confirmation declined).': IN_PARTS,
  'READ_CUT_SHORT: □ reached its bound of □ rows with more left in the org, and stopped rather than go on with part of them. Filter what it reads, or split it into smaller reads.':
    IN_PARTS,
  'The snapshot was read from □, not from □: it is not kept.': IN_PARTS,
  'The clone does not create the record itself□, and a class without it is of no use. Start from a record it belongs to instead. No class was written.':
    IN_PARTS,
  '□ No class was written.': IN_PARTS,
  '□, and the class would hold the personal data of the org as read. □No class was written.':
    IN_PARTS,
  '□ was not changed: other commands kept writing it for □ s□. Run the command again once they end; if none runs, delete □ first.':
    IN_PARTS,
};

/** Whether an object is the refusal a caller throws, `{ ok: false, … }`. */
const answersNo = (object: ts.Node): boolean =>
  ts.isObjectLiteralExpression(object) &&
  object.properties.some(
    (property) =>
      ts.isPropertyAssignment(property) &&
      property.name.getText() === 'ok' &&
      property.initializer.kind === ts.SyntaxKind.FalseKeyword,
  );

/** The handlers not read above that refuse a request in a sentence of theirs, by what words it. */
const READ_ELSEWHERE: Readonly<Record<string, readonly string[]>> = {
  [BY_ITS_CODE]: [
    'AutomationHandler.ts',
    'RecoveryHandler.ts',
    'RunReactionHandler.ts',
    'ai/inFlightCalls.ts',
    'sentTwice.ts',
  ],
  'read in checkpointRefusalWords.test.ts': ['CheckpointHandler.ts'],
  'read in dataOpsRefusalWords.test.ts': [
    'DataOpsBackupsHandler.ts',
    'DataOpsCleanupHandler.ts',
    'DataOpsComplianceHandler.ts',
    'DataOpsHandler.ts',
    'DataOpsTemplateHandler.ts',
    'DataOpsVerifyHandler.ts',
    'piiScan.ts',
  ],
  'read in pipelineStepWords.test.ts': ['pipelineSteps.ts'],
  'read in runTexts.test.ts': ['keptReactionRun.ts'],
  'read in runFailureSources.test.ts': ['SeedRemovalHandler.ts', 'SyncRemovalHandler.ts'],
};

/** What a node says when it throws or sends an error, or nothing: after its code, when it gives one first. */
function thrownBy(node: ts.Node): ts.Expression | undefined {
  if (ts.isPropertyAssignment(node) && node.name.getText() === 'message') {
    return answersNo(node.parent) ? node.initializer : undefined;
  }
  const thrown =
    (ts.isNewExpression(node) && /(?:Error|Refused)$/.test(node.expression.getText())) ||
    (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.SuperKeyword);
  if (!thrown) return undefined;
  const [first, second] = node.arguments ?? [];
  const coded =
    (ts.isNewExpression(node) &&
      /^(?:CheckpointStoreError|Refused)$/.test(node.expression.getText())) ||
    (first !== undefined && ts.isStringLiteral(first) && !first.text.includes(' '));
  return coded && second ? second : first;
}

/** What a node of {@link MUTES} says when the mute is refused, or nothing. */
function muteRefusedBy(node: ts.Node): ts.Expression | undefined {
  let within: ts.Node | undefined = node;
  while (within && !(ts.isFunctionDeclaration(within) && MUTES.has(within.name?.text ?? ''))) {
    within = within.parent;
  }
  if (!within) return undefined;
  if (ts.isPropertyAssignment(node) && node.name.getText() === 'message') return node.initializer;
  return ts.isCallExpression(node) && /^(?:failed|undo)$/.test(node.expression.getText())
    ? node.arguments[0]
    : undefined;
}

/** Whether a constant is a sentence: a literal, or several put end to end. */
const isSentence = (node: ts.Expression): boolean =>
  ts.isStringLiteralLike(node) || ts.isTemplateExpression(node) || ts.isBinaryExpression(node);

/** What `file` says it refuses, each hole as □: by default, what it throws. */
function errorsOf(file: string, saidBy = thrownBy): string[] {
  const source = ts.createSourceFile(
    file,
    readFileSync(join(SRC, file), 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
  const constants = new Map<string, ts.Expression>();
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const { name, initializer } of statement.declarationList.declarations) {
      if (ts.isIdentifier(name) && initializer) constants.set(name.text, initializer);
    }
  }
  const read = (node: ts.Expression): string => {
    if (ts.isParenthesizedExpression(node)) return read(node.expression);
    if (ts.isStringLiteralLike(node)) return node.text;
    if (ts.isTemplateExpression(node)) {
      return node.head.text + node.templateSpans.map((span) => `□${span.literal.text}`).join('');
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      return read(node.left) + read(node.right);
    }
    const constant = ts.isIdentifier(node) ? constants.get(node.text) : undefined;
    return constant && isSentence(constant) ? read(constant) : '□';
  };
  const found = new Set<string>();
  const visit = (node: ts.Node): void => {
    const said = saidBy(node);
    if (said) found.add(read(said));
    ts.forEachChild(node, visit);
  };
  visit(source);
  // A code, or a sentence another file writes, is no sentence of this one.
  return [...found].filter((text) => /[a-z]{2,} [a-z]/.test(text));
}

/**
 * A mute refused is no error where it is told: a `message` beside its code, or
 * what the lease says it `failed` for, or undid itself for. Read in the
 * functions a run asks for one by.
 */
const MUTE_LEASE = 'modules/forge/AutomationMuteLease.ts';
const MUTES: ReadonlySet<string> = new Set(['prepareMute', 'acquireMute']);

/** What a hole may hold: a name, a figure, which of the two orgs, what a sync is run by. */
const HELD = ['Account', '3', '2,000', 'source', 'target'];

/** Whether the page has its words for a sentence, whatever its holes hold. */
function isWorded(said: string): boolean {
  const holes = said.split('□').length - 1;
  return Array.from({ length: HELD.length ** holes }).some((_, nth) => {
    let left = nth;
    const text = said.replace(/□/g, () => {
      const held = HELD[left % HELD.length];
      left = Math.floor(left / HELD.length);
      return held;
    });
    return refusalWords(text) !== undefined;
  });
}

describe('what a module refuses', () => {
  it.each(SOURCES)('is worded for every language of the page: %s', (file) => {
    expect(errorsOf(file).filter((said) => !isWorded(said) && !(said in NOT_WORDED))).toEqual([]);
  });

  it('is read in every handler that refuses a request in a sentence of its own', () => {
    const handlers = readdirSync(join(SRC, 'bridge/handlers'), {
      recursive: true,
      encoding: 'utf8',
    })
      .map((file) => file.replaceAll('\\', '/'))
      .filter((file) => file.endsWith('.ts') && !/\.(?:test|fixtures?)\.ts$/.test(file))
      .filter((file) => errorsOf(`bridge/handlers/${file}`).length > 0);
    const read = SOURCES.flatMap((file) => /^bridge\/handlers\/(.*)$/.exec(file)?.[1] ?? []);
    const elsewhere = Object.values(READ_ELSEWHERE).flat();
    expect(
      handlers.filter((file) => !read.includes(file) && !elsewhere.includes(file)),
      'A page may show what these refuse in English in every language: read them in SOURCES, or ' +
        'give what words it in READ_ELSEWHERE',
    ).toEqual([]);
    expect(elsewhere.filter((file) => read.includes(file) || !handlers.includes(file))).toEqual([]);
  });

  it.each([
    'Cannot open Apex Jobs for "Atlas": its instance URL is not a valid URL.',
    'Cannot open Apex Jobs for "Atlas": its instance URL must use HTTPS, got "http:".',
    'Cannot open "Atlas": its instance URL is not a valid URL.',
    'Cannot open "Atlas": its instance URL must use HTTPS, got "http:".',
    ...['User', 'ContentDocument', 'AccountHistory'].map(
      (root) =>
        `Discovery starts from ${root}, and ${neverClonedRootWords(root, { users: 'sandforge users' })}`,
    ),
    'No frozen dataset at /sas/frozen: it holds no manifest.json.',
    'Placeholder insert failed for required lookup Contact.AccountId on Account: no id returned. Fix the target org configuration and retry.',
    'Placeholder insert failed for required lookup Contact.AccountId on Account: UNABLE_TO_LOCK_ROW. Load again once what holds the record lets go of it.',
    'Pipeline sync cancelled (confirmation declined).',
    'Scheduled sync cancelled (confirmation declined).',
    'READ_CUT_SHORT: The read of Account reached its bound of 2000 rows with more left in the org, and stopped rather than go on with part of them. Filter what it reads, or split it into smaller reads.',
    'READ_CUT_SHORT: The read reached its bound of 2000 rows with more left in the org, and stopped rather than go on with part of them. Filter what it reads, or split it into smaller reads.',
    '/home/me/config.json was not changed: other commands kept writing it for 10 s, process 4242 of my-machine the last. Run the command again once they end; if none runs, delete /home/me/config.json.lock first.',
    '/home/me/config.json was not changed: other commands kept writing it for 10 s. Run the command again once they end; if none runs, delete /home/me/config.json.lock first.',
    'The snapshot was read from an org that did not say which it is, not from Atlas: it is not kept.',
    'The snapshot was read from another org (00D000000000001AAA), not from Atlas: it is not kept.',
  ])('is worded in each of its forms: %s', (said) => {
    expect(refusalWords(said)).toHaveLength(1);
  });

  it.each([
    'The clone does not create the record itself, and a class without it is of no use. Start from a record it belongs to instead. No class was written.',
    'The clone does not create the record itself (REQUIRED_FIELD_MISSING: Name. Fill it in), and a class without it is of no use. Start from a record it belongs to instead. No class was written.',
    'The clone did not anonymize the records, and the class would hold the personal data of the org as read. No class was written.',
    'The clone did not anonymize Contact.Email, Lead.Phone, and the class would hold the personal data of the org as read. Choose a smaller depth to leave a related record out, or start from a record that leaves the field empty. No class was written.',
    "Case.AccountId must name a record, and the one it names is not created by the class: the org already holds it, and a test does not see the org's records. Start from that record instead, or choose the depth Deep. No class was written.",
    "Event.CalendarId must name a record of Calendar, which no clone creates, whatever its depth, and a test does not see the org's own. Start from another record, such as the one it belongs to, or choose the depth Direct when the one set is deeper. No class was written.",
  ])('is worded, and says after it that no class was written: %s', (said) => {
    const words = refusalWords(said)?.map(({ key }) => key);
    expect(words).toHaveLength(2);
    expect(words?.at(-1)).toBe('refusals.asApex.notWritten');
  });

  it('is worded when what a run asks to mute could not be', () => {
    const refused = errorsOf(MUTE_LEASE, muteRefusedBy);
    expect(refused).toContain('The target holds no permission set □: nothing was assigned.');
    expect(refused.length).toBeGreaterThan(6);
    expect(refused.filter((said) => !isWorded(said))).toEqual([]);
  });

  it('keeps no reason for an error no file throws any more', () => {
    const thrown = new Set(SOURCES.flatMap((file) => errorsOf(file)));
    expect(Object.keys(NOT_WORDED).filter((said) => !thrown.has(said))).toEqual([]);
  });
});
