import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { MockBridge, checkAccessibility, formatViolations } from './helpers';
import {
  askByKeyboard,
  confirmByKeyboard,
  expectOutcomeFocused,
  expectWorkFocused,
  pressByKeyboard,
} from './helpers/confirmByKeyboard';
import { themeContrastShortfalls } from './helpers/theme-contrast';
import { NEWEST_WHATS_NEW, WHATS_NEW_RELEASES } from './helpers/whatsNewReleases';
import {
  DEV_SANDBOX,
  MOCK_ORGS,
  QA_SANDBOX,
  createReportContextResponse,
  createReviewClaimResponse,
  type MockOrg,
} from './fixtures';
import {
  daysFromNow,
  listEntry,
  plainPreview,
  previewOfEverything,
  readyCheckpoint,
  scopeAnswer as checkpointScope,
} from './fixtures/checkpoints';
import {
  CARD_THAT_CANNOT_RUN,
  CASE_NOT_COUNTED,
  CLEANUP_FIRST_EXPORT,
  JOURNAL_UNAVAILABLE_REFUSAL,
  LEFT_OUT_FOR_RIGHTS,
  QUICK_SYNC_ON_A_CUT_PREVIEW,
  QUICK_SYNC_ON_OBJECTS,
  QUICK_SYNC_ON_PREVIEW,
  RESUME_TARGET_UNREAD_REFUSAL,
  SENT_AGAIN_FOR_A_LOCK,
  SHIPPED_MARKETPLACE_CARDS,
  SYNC_READY_DRAFT,
  TARGET_USERS_TRUNCATED,
  VERIFIED_WITH_THE_PLATFORMS,
  cleanupObject,
  forgeGraph,
  simulationCutAtReadCap,
  simulationWithRules,
  syncHistoryEntryCutAtReadCap,
  syncHistoryEntrySentAgain,
  syncRunCutAtReadCap,
  syncRunSentAgain,
} from './fixtures/refusals';
import {
  answerOnceAsked,
  discoverFromQuery,
  importDeletingFirst,
  openAutopilotNode,
  openForgeReview,
  openMarketplace,
  openModule,
  openMonitorWithAStoppedClone,
  openQuickSyncObjects,
  openSyncHistoryEntry,
  openWholeOrgReview,
  refuseClonePreviewForMissingObject,
  refuseCloneForStorage,
  refuseCsvForStorage,
  refuseFrozenLoadForStorage,
  refuseQuickSync,
  refuseResume,
  runQuickSync,
  runSyncDraft,
  scanCleanup,
  sentPayloads,
  simulateSyncDraft,
  simulateUnwritable,
  startForgeRun as startRunFromReview,
  stopAtTheGate,
  verifyForgeRun,
} from './helpers/refusalStates';
import { sampleBudget, wholeOrgGraph } from '../src/pages/Forge/testing/wholeOrg';
import { refreshedStatus as recoveryStatus } from './fixtures/recovery';

/** A checkpoint of the first mock org a Rewind step can name: its id one a step's schema reads. */
function rewindableCheckpoint() {
  return readyCheckpoint({ checkpointId: 'ck-20261029-020000-abcd', name: 'Training baseline' });
}
import { VSCODE_DEFAULT_STYLES } from './fixtures/vscode-default-styles';
import {
  EMPTY_ORG,
  RUN_ID,
  emptyAudit,
  emptyScope,
  objectsPreview,
  orgPreview,
  peopleAtWork,
  runResult,
  undoResult,
} from './fixtures/empty';
import { sendExtensionMessage } from './mocks/vscode-api';
import { hostColours, vscodeTheme } from '../src/styles/testing/vscodeThemes';
import { BUILT_IN_SCENARIO_PACKS, RETAIL_ORDERS_PACK } from '@sandforge/shared';

/**
 * What Chromium paints: the reference evidence for a contrast claim in this
 * package. src/styles/design-system.test.ts models contrast from the source on
 * every commit, which guards the class, style and theme shapes that model
 * follows and proves nothing about the others.
 *
 * Every page scan runs under VS Code's default themes, Light 2026 and Dark 2026,
 * and under Light Modern and Dark Modern, the defaults they replaced, with the
 * colours VS Code actually sends the webview under each: the theme's own values
 * and, for what it leaves unset, the registry defaults (Light Modern does not
 * set disabledForeground, so it gets `#61616180`). The page carries the
 * stylesheet VS Code prepends to every webview (fixtures/vscode-default-styles.ts),
 * whose rules paint whatever the panel's own leave unset. Colour contrast is
 * scanned like every other rule.
 */
const SCANNED_THEMES = ['Light 2026', 'Dark 2026', 'Light Modern', 'Dark Modern'] as const;
type ScannedTheme = (typeof SCANNED_THEMES)[number];

/**
 * The states at the end of this file are rendered on every measured theme held
 * to a contrast bar (src/styles/testing/vscodeThemes.ts): the four above, and
 * Light+, Quiet Light and Dark+. On each, every text axe measures or leaves
 * incomplete (symbols included), every SVG text and every placeholder on screen
 * is held to the bar or to the theme's own contrast for its colour
 * (helpers/theme-contrast.ts), since Light+ and Quiet Light write description
 * text under 4.5:1 on their own surfaces. The full axe scan runs on the four
 * above as well. One of the states comes from a Reports component a page scan
 * cannot reach in every state, mounted with data by harness/unwired-reports.html.
 */
const STATE_THEMES = [...SCANNED_THEMES, 'Light+', 'Quiet Light', 'Dark+'] as const;
type StateTheme = (typeof STATE_THEMES)[number];

/** The German catalogue, as the extension answers `i18n:locale` with it. */
const DE_BUNDLE = JSON.parse(
  readFileSync(new URL('../src/i18n/locales/de.json', import.meta.url), 'utf8'),
) as Record<string, unknown>;

/**
 * Set the host theme's custom properties on the document before first paint,
 * where VS Code puts them in a real webview, and prepend the default stylesheet
 * VS Code puts at the head of every webview.
 */
async function paintHostTheme(page: Page, theme: StateTheme): Promise<void> {
  // Scans measure what a user reads once the panel is still; with reduced motion
  // the design system ends CSS animations at once instead of mid-fade.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(
    ({ colours, defaultStyles }: { colours: Record<string, string>; defaultStyles: string }) => {
      const paint = (): void => {
        for (const [name, value] of Object.entries(colours)) {
          document.documentElement.style.setProperty(`--vscode-${name}`, value);
        }
      };
      const prependDefaultStyles = (): void => {
        const style = document.createElement('style');
        style.id = '_defaultStyles';
        style.textContent = defaultStyles;
        document.head.prepend(style);
      };
      // An init script can run before the document element exists.
      if (document.documentElement) {
        paint();
      } else {
        document.addEventListener('DOMContentLoaded', paint);
      }
      if (document.head) {
        prependDefaultStyles();
      } else {
        document.addEventListener('DOMContentLoaded', prependDefaultStyles);
      }
    },
    { colours: hostColours(vscodeTheme(theme)), defaultStyles: VSCODE_DEFAULT_STYLES },
  );
}

/** What the panel needs answered before it renders the page under scan. */
interface ModuleBootOptions {
  /**
   * Answer the `org:list` request BridgeProvider fires on mount.
   *
   * Forge and Autopilot short-circuit to an `EmptyState` when the org store is
   * empty, and that state carries no page-level testid — so their scans timed
   * out on `forge-page` / `autopilot-page` while looking at a perfectly
   * rendered "connect an org" screen. The orgs have to arrive *before* the
   * wait, which is why answering after `navigateToModule` returned never
   * helped.
   */
  readonly orgs?: boolean;
  /**
   * Answer `ai:status` with the assistant enabled.
   *
   * `sandforge.ai.enabled` defaults to false, so AIPage renders
   * `ai-not-configured` instead of `ai-chat-panel` unless the fixture says
   * otherwise. Same failure mode as above, different gate.
   */
  readonly ai?: boolean;
  /** Leave the module's how-to open, as on a first visit; hidden otherwise. */
  readonly howTo?: boolean;
  /** The host theme the panel is painted in. */
  readonly theme: StateTheme;
}

/**
 * Navigate to a specific module page via PanelRouter.
 *
 * Sets `__SANDFORGE_MODULE__`, satisfies whatever gates the page gets stuck
 * behind, and only then waits for it to render — the order screenshots.spec.ts
 * established: `setup` → `goto` → answer the mount requests → wait for a page
 * testid.
 */
async function navigateToModule(
  bridge: MockBridge,
  page: Page,
  moduleId: string,
  waitForTestId: string,
  options: ModuleBootOptions,
): Promise<void> {
  await bridge.setup(page, { howToOpen: options.howTo });
  await paintHostTheme(page, options.theme);
  await page.addInitScript((id: string) => {
    (window as unknown as Record<string, unknown>).__SANDFORGE_MODULE__ = id;
  }, moduleId);
  await page.goto('/');

  // BridgeProvider guards its mount burst with a ref, so StrictMode's second
  // pass does not re-send: one `org:list` and one `ai:status` per load, and
  // `respond`/`respondToNext` correlate against exactly that one.
  if (options.orgs) {
    await bridge.seedOrgs(MOCK_ORGS);
  }
  if (options.ai) {
    await bridge.respondToNext(
      'ai:status',
      'ai:status:response',
      { enabled: true },
      {
        timeout: 10_000,
      },
    );
  }

  await page.waitForSelector(`[data-testid="${waitForTestId}"]`, { timeout: 10000 });
}

/**
 * Graph an `autopilot:schema-result` answers with.
 *
 * `AutopilotGraph` carries `nodes` keyed by `objectApiName`; the wizard reads
 * `graph.nodes` directly for the run's view, so the `{ graph: { objects: [...] } }`
 * shape the shared fixtures still hand out renders nothing at all.
 */
const MOCK_GRAPH = {
  nodes: [
    {
      objectApiName: 'Account',
      recordCount: 500,
      estimatedApiCalls: 3,
      piiFields: [],
      anonymizationRules: [],
      status: 'pending',
      progress: 0,
      insertOrder: 0,
      level: 0,
      successCount: 0,
      failureCount: 0,
      errors: [],
      elapsedMs: 0,
      apiCallsUsed: 0,
    },
    {
      objectApiName: 'Contact',
      recordCount: 1200,
      estimatedApiCalls: 6,
      piiFields: [],
      anonymizationRules: [],
      status: 'pending',
      progress: 0,
      insertOrder: 1,
      level: 1,
      successCount: 0,
      failureCount: 0,
      errors: [],
      elapsedMs: 0,
      apiCallsUsed: 0,
    },
  ],
  edges: [],
  cycles: [],
  stats: {
    totalObjects: 2,
    totalRelationships: 1,
    cycleCount: 0,
    maxDepth: 1,
    totalRecords: 1700,
    totalEstimatedApiCalls: 9,
  },
};

/** The objects of {@link MOCK_GRAPH}, as `autopilot:objects-listed` lists them: no count. */
const MOCK_LISTING = MOCK_GRAPH.nodes.map(({ objectApiName }) => ({
  apiName: objectApiName,
  label: objectApiName,
  custom: false,
}));

/** An object of the source the target does not have: listed, said so, and not to be picked. */
const MISSING_IN_TARGET = {
  apiName: 'Shipment__c',
  label: 'Shipment',
  custom: true,
  missingInTarget: true,
};

/** An object whose records the target's user may not create: listed, said so, not to be picked. */
const NOT_CREATEABLE_IN_TARGET = {
  apiName: 'Warranty__c',
  label: 'Warranty',
  custom: true,
  notCreateableInTarget: true,
};

/**
 * From the Autopilot object step to the plan: every listed object picked,
 * Next, and the scan of the selection answered with {@link MOCK_GRAPH} — which
 * asks for the plan at once, there being no compliance step between them.
 */
async function pickAutopilotObjectsAndScan(bridge: MockBridge, page: Page): Promise<void> {
  await page.getByTestId('select-all-checkbox').check();
  await page.getByTestId('seed-wizard-next').click();
  await bridge.respondToNext('autopilot:scan-schema', 'autopilot:schema-result', {
    graph: MOCK_GRAPH,
  });
  await bridge.waitForMessage('autopilot:generate-plan', { timeout: 5000 });
}

/**
 * Plan an `autopilot:plan-ready` answers with.
 *
 * Every field here lands in a stat card on the review step, which is the
 * surface this flow's last scan is actually looking at.
 */
const MOCK_PLAN = {
  waves: [
    { order: 0, objects: ['Account'], dependsOn: [] },
    { order: 1, objects: ['Contact'], dependsOn: [0] },
  ],
  totalRecords: 1700,
  estimatedDurationSec: 240,
  estimatedApiCalls: 9,
  complianceFramework: 'gdpr',
  anonymizationSummary: {
    totalPiiFields: 4,
    totalFieldsToAnonymize: 3,
    methodBreakdown: {},
    objectsWithPii: ['Contact'],
  },
  cycleResolutions: [],
};

/** The query Forge's AI tab is answered with, and the SOQL run the results flow starts from. */
const FORGE_AI_DRAFT = "SELECT Id, Name, Industry FROM Account WHERE Industry = 'Energy'";

/** A template saved from a run, as `forge:templates:list` answers it. */
const FORGE_SAVED_TEMPLATE = {
  id: 'tpl-energy',
  name: 'Energy accounts',
  description: 'Every energy account, for the QA sandbox',
  config: {
    inputMode: 'soql',
    soqlQuery: FORGE_AI_DRAFT,
    depth: 'full',
    anonymizePII: true,
    skipEmpty: false,
    batchSize: 'auto',
    maxRecordsPerObject: 200,
  },
  targetOrgId: QA_SANDBOX.id,
  anonymization: { presetId: 'preset:gdpr-default', rules: { email: 'hash' } },
  objectCount: 2,
  recordCount: 40,
  createdAt: '2026-09-01T08:00:00.000Z',
  lastUsedAt: '2026-09-01T08:00:00.000Z',
};

/** A one-object graph a Forge discovery answers with, run and done. */
const FORGE_RUN_GRAPH = {
  nodes: [
    {
      objectApiName: 'Account',
      recordCount: 1,
      fieldCount: 50,
      status: 'idle',
      progress: 0,
      included: true,
      piiFields: [],
      anonymizeFields: [],
      level: 0,
      successCount: 0,
      failureCount: 0,
      errors: [],
      createableFieldCount: 40,
      estimatedSizeMB: 0.01,
      estimatedApiCalls: 1,
      batchStrategy: 'auto',
    },
  ],
  edges: [],
  totalRecords: 1,
  estimatedSizeMB: 0.01,
  estimatedDurationSeconds: 1,
};

/** A fake record id: the object's prefix, then a counter. */
const fakeId = (prefix: string, n: number, tail = 'AAA'): string =>
  `${prefix}${String(n).padStart(12, '0')}${tail}`;

/**
 * A past run, as `forge:history:list` answers it, that wrote an account, a case
 * and two contacts to the QA sandbox and linked an account it already held.
 */
const FORGE_REMOVABLE_RUN = {
  forgeId: 'forge-run-removable',
  status: 'partial',
  graph: FORGE_RUN_GRAPH,
  duration: 60_000,
  timestamp: '2026-09-22T09:00:00.000Z',
  idRemapCount: 5,
  createdCount: 4,
  linkedExistingCount: 1,
  idRemapTable: {
    [fakeId('001', 1, 'SRC')]: fakeId('001', 1),
    [fakeId('001', 2, 'SRC')]: fakeId('001', 9),
    [fakeId('500', 1, 'SRC')]: fakeId('500', 1),
    [fakeId('003', 1, 'SRC')]: fakeId('003', 1),
    [fakeId('003', 2, 'SRC')]: fakeId('003', 2),
  },
  idRemapExisting: [fakeId('001', 2, 'SRC')],
  idRemapCreated: [
    { objectApiName: 'Account', sourceIds: [fakeId('001', 1, 'SRC')] },
    { objectApiName: 'Case', sourceIds: [fakeId('500', 1, 'SRC')] },
    { objectApiName: 'Contact', sourceIds: [fakeId('003', 1, 'SRC'), fakeId('003', 2, 'SRC')] },
  ],
  targetOrgId: QA_SANDBOX.id,
  config: {
    inputMode: 'soql',
    soqlQuery: FORGE_AI_DRAFT,
    depth: 'direct',
    anonymizePII: false,
    skipEmpty: false,
    batchSize: 'auto',
  },
};

/**
 * What removing that run's records did, one object of each outcome: a contact
 * deleted, one already gone and one changed since the run, a case the org
 * refused, and the account the kept contact still hangs from.
 */
const FORGE_REMOVAL_RESULT = {
  forgeId: FORGE_REMOVABLE_RUN.forgeId,
  status: 'partial',
  includeChanged: false,
  finishedAt: '2026-09-23T10:00:00.000Z',
  objects: [
    {
      objectApiName: 'Contact',
      planned: 2,
      deleted: 1,
      alreadyGone: 0,
      keptChanged: 1,
      keptDependents: 0,
      refused: 0,
      heldBy: [],
      unchecked: ['ActionableListMember'],
      reasons: [],
    },
    {
      objectApiName: 'Case',
      planned: 1,
      deleted: 0,
      alreadyGone: 0,
      keptChanged: 0,
      keptDependents: 0,
      refused: 1,
      heldBy: [],
      unchecked: [],
      reasons: [
        'DELETE_FAILED: Your attempt to delete this case could not be completed because it is associated with an entitlement.',
      ],
    },
    {
      objectApiName: 'Account',
      planned: 1,
      deleted: 0,
      alreadyGone: 0,
      keptChanged: 0,
      keptDependents: 1,
      refused: 0,
      heldBy: ['Contact'],
      unchecked: ['ActionableListMember'],
      reasons: [],
    },
  ],
};

/**
 * What verifying that run found: a contact in the recycle bin and one out of
 * sight, a case whose lookup points at another account than the run set, and
 * the account changed since the run.
 */
const FORGE_VERIFICATION = {
  verdict: 'partial',
  verifiedAt: '2026-09-23T09:00:00.000Z',
  attempts: 2,
  objects: [
    {
      objectApiName: 'Contact',
      expected: 2,
      present: 0,
      deleted: 1,
      notVisible: 1,
      changed: 0,
      changedRecords: [],
      deletedIds: [fakeId('003', 1)],
      notVisibleIds: [fakeId('003', 2)],
      linksChecked: 0,
      linksBroken: 0,
      brokenLinks: [],
    },
    {
      objectApiName: 'Case',
      expected: 1,
      present: 1,
      deleted: 0,
      notVisible: 0,
      changed: 0,
      changedRecords: [],
      deletedIds: [],
      notVisibleIds: [],
      linksChecked: 1,
      linksBroken: 1,
      brokenLinks: [
        {
          recordId: fakeId('500', 1),
          field: 'AccountId',
          expected: fakeId('001', 1),
          found: fakeId('001', 7),
        },
      ],
    },
    {
      objectApiName: 'Account',
      expected: 1,
      present: 1,
      deleted: 0,
      notVisible: 0,
      changed: 1,
      changedRecords: [{ recordId: fakeId('001', 1), modifiedAt: '2026-09-22T10:00:00.000+0000' }],
      deletedIds: [],
      notVisibleIds: [],
      linksChecked: 0,
      linksBroken: 0,
      brokenLinks: [],
    },
  ],
};

/**
 * The Frozen page's status once a load into the QA sandbox created an order
 * with its items, a contact and a technical placeholder, and linked the
 * standard price book and a selling model the sandbox already held.
 */
const FROZEN_LAST_LOAD_RECORDS = {
  orgId: QA_SANDBOX.id,
  loadedAt: '2026-09-24T10:05:00.000Z',
  created: [
    { objectApiName: 'OrderItem', count: 24 },
    { objectApiName: 'Order', count: 11 },
    { objectApiName: 'Contact', count: 2 },
    { objectApiName: 'Account', count: 1 },
  ],
  linked: 2,
  recorded: true,
};

const FROZEN_STATUS_AFTER_LOAD = {
  configured: true,
  sasDir: '/home/dev/.sandforge-sas',
  datasetDir: '/home/dev/.sandforge-sas/dataset',
  salt: { present: true, fingerprint: 'abc123def456' },
  mockDetectionConfigured: true,
  selection: null,
  manifest: null,
  lastLoad: { status: 'completed', orgId: QA_SANDBOX.id, at: '2026-09-24T10:05:00.000Z' },
  lastLoads: [{ status: 'completed', orgId: QA_SANDBOX.id, at: '2026-09-24T10:05:00.000Z' }],
  lastVerifies: [],
  loadRecords: [FROZEN_LAST_LOAD_RECORDS],
};

/** What removing that load's records did: the Forge removal's outcomes, on a load. */
const FROZEN_REMOVAL_RESULT = {
  status: 'partial',
  includeChanged: false,
  finishedAt: '2026-09-24T11:00:00.000Z',
  objects: [
    ...FORGE_REMOVAL_RESULT.objects,
    // An order deleted with the file the org attached to it, which stays.
    {
      objectApiName: 'Order',
      planned: 1,
      deleted: 1,
      alreadyGone: 0,
      keptChanged: 0,
      keptDependents: 0,
      refused: 0,
      heldBy: [],
      unchecked: [],
      reasons: [],
      filesLeft: { count: 1, names: ['Confirmation-0001.pdf'] },
    },
  ],
};

/**
 * The removable run once that removal left part of its records in the org —
 * the contact changed since the run, the case the org refused and the account
 * the contact hangs from — which its entry offers to remove next.
 */
const FORGE_PARTLY_REMOVED_RUN = {
  ...FORGE_REMOVABLE_RUN,
  undo: {
    removedAt: FORGE_REMOVAL_RESULT.finishedAt,
    deleted: 1,
    alreadyGone: 0,
    kept: 2,
    refused: 1,
  },
  removalLeft: [fakeId('003', 1), fakeId('500', 1), fakeId('001', 1)],
};

/** What the removal of those three records did: each deleted, where the first left off. */
const FORGE_REMOVAL_OF_WHAT_WAS_LEFT = {
  ...FORGE_REMOVAL_RESULT,
  status: 'success',
  includeChanged: true,
  finishedAt: '2026-09-24T10:00:00.000Z',
  leftBy: FORGE_REMOVAL_RESULT.finishedAt,
  objects: FORGE_REMOVAL_RESULT.objects.map((object) => ({
    ...object,
    planned: 1,
    deleted: 1,
    keptChanged: 0,
    keptDependents: 0,
    refused: 0,
    heldBy: [],
    reasons: [],
  })),
};

/** The last load once a removal left part of its records in the org: its orders and their items. */
const FROZEN_STATUS_PARTLY_REMOVED = {
  ...FROZEN_STATUS_AFTER_LOAD,
  loadRecords: [
    {
      ...FROZEN_LAST_LOAD_RECORDS,
      created: [
        { objectApiName: 'OrderItem', count: 6 },
        { objectApiName: 'Order', count: 2 },
        { objectApiName: 'Account', count: 1 },
      ],
      removed: {
        removedAt: FROZEN_REMOVAL_RESULT.finishedAt,
        deleted: 29,
        alreadyGone: 0,
        kept: 3,
        refused: 6,
      },
    },
  ],
};

/**
 * A page of the audit trail as `reports:audit` answers it: a partial clone the
 * guard asked about, with an object it skipped before counting its records,
 * how it was set up and the user it wrote as, and a restore the guard refused.
 */
const REPORTS_AUDIT = {
  entries: [
    {
      id: 'audit-forge',
      action: 'forge_execute',
      module: 'forge',
      orgId: '00D000000000001AAA',
      orgAlias: QA_SANDBOX.alias,
      sourceOrgId: '00D000000000002AAA',
      sourceOrgAlias: DEV_SANDBOX.alias,
      operationId: 'op-2',
      outcome: 'partial',
      guard: 'confirmed',
      objects: [
        {
          objectApiName: 'Account',
          created: 3,
          updated: 0,
          deleted: 0,
          failed: 1,
          writtenWithoutFields: 1,
        },
        { objectApiName: 'Contact', created: 0, updated: 0, deleted: 0, failed: 0, upserted: 12 },
        {
          objectApiName: 'Contract',
          created: 0,
          updated: 0,
          deleted: 0,
          failed: 0,
          skipped: 'uncounted',
        },
      ],
      userId: 'sha256:0123456789ab',
      context: {
        anonymized: true,
        contactPoints: 'neutralized',
        reviewSkipped: true,
        simulatedMinutesBefore: 6,
        firedOnInsert: { flow: 2, trigger: 1, process: 0, workflowRule: 0, unread: [] },
        confirmed: ['automation', 'volume'],
        decisions: [{ kind: 'map_value', count: 2, rows: 9 }],
      },
      details: {},
      timestamp: '2026-09-12T10:00:00.000Z',
    },
    {
      id: 'audit-removal',
      action: 'cleanup_delete',
      module: 'frozen',
      orgId: '00D000000000001AAA',
      orgAlias: QA_SANDBOX.alias,
      operationId: 'op-3',
      outcome: 'success',
      guard: 'allowed',
      objects: [
        { objectApiName: 'OrderItem', created: 0, updated: 0, deleted: 6, failed: 0 },
        { objectApiName: 'Order', created: 0, updated: 0, deleted: 2, failed: 0 },
      ],
      leftBy: '2026-09-11T11:00:00.000Z',
      details: {},
      timestamp: '2026-09-11T12:00:00.000Z',
    },
    {
      id: 'audit-restore',
      action: 'backup_restore',
      module: 'dataops',
      orgId: '00D000000000001AAA',
      orgAlias: QA_SANDBOX.alias,
      operationId: 'op-1',
      outcome: 'stopped',
      guard: 'refused',
      objects: [],
      details: {},
      timestamp: '2026-09-11T10:00:00.000Z',
    },
  ],
  total: 240,
  offset: 0,
  facets: {
    modules: ['dataops', 'forge', 'frozen'],
    orgs: [{ orgId: '00D000000000001AAA', orgAlias: QA_SANDBOX.alias }],
  },
};

/** The lineage of the clone above, and the two runs a graph is kept for. */
const REPORTS_LINEAGE = {
  lineage: {
    operationId: 'op-2',
    generatedAt: '2026-09-12T10:00:00.000Z',
    module: 'forge',
    action: 'forge_execute',
    nodes: [
      { id: 'source', type: 'source', label: DEV_SANDBOX.alias, origin: 'org' },
      { id: 'object:Account', type: 'object', label: 'Account', recordCount: 3 },
      { id: 'object:Contact', type: 'object', label: 'Contact', recordCount: 12 },
      { id: 'target', type: 'destination', label: QA_SANDBOX.alias, origin: 'org' },
    ],
    edges: [
      { sourceId: 'source', targetId: 'object:Account' },
      { sourceId: 'object:Account', targetId: 'target', recordCount: 3 },
      { sourceId: 'source', targetId: 'object:Contact' },
      { sourceId: 'object:Contact', targetId: 'target', recordCount: 12 },
    ],
  },
  runs: [
    {
      operationId: 'op-2',
      generatedAt: '2026-09-12T10:00:00.000Z',
      action: 'forge_execute',
      targetLabel: QA_SANDBOX.alias,
    },
    {
      operationId: 'op-0',
      generatedAt: '2026-09-10T10:00:00.000Z',
      action: 'seed_execute',
      targetLabel: QA_SANDBOX.alias,
    },
  ],
};

/** The Frozen status once a dataset is frozen: what the load tab needs to offer a run. */
/**
 * What a reload into the QA sandbox would do: accounts found by their keys,
 * the standard price book found in the catalog, contacts with a field and a
 * picklist value the target refuses, an error log it takes no insert of, and
 * what the purge would take of the two loads before it.
 */
const FROZEN_RELOAD_PLAN = {
  orgId: QA_SANDBOX.id,
  mode: { pilot: false, reload: true },
  plannedAt: '2026-10-09T10:00:00.000Z',
  perObject: [
    {
      objectApiName: 'Account',
      fromFiles: 3,
      toInsert: 1,
      reusedByKeys: 2,
      reusedFromCatalog: 0,
      fieldsDropped: 0,
      picklistsRewritten: 0,
      notSent: 0,
      toPurge: 4,
      toDeactivate: 0,
    },
    {
      objectApiName: 'Contact',
      fromFiles: 5,
      toInsert: 5,
      reusedByKeys: 0,
      reusedFromCatalog: 0,
      fieldsDropped: 1,
      picklistsRewritten: 2,
      notSent: 0,
      toPurge: 7,
      toDeactivate: 0,
      // What a preview cannot evaluate, listed beside the plan.
      validationRules: [
        { name: 'Trap_Email_Required', message: 'Email is required.', field: 'Email' },
        { name: 'Trap_Phone_Format', message: 'Phone must be written +33 X XX XX XX XX.' },
      ],
      // Named apart: no insert meets a rule that refuses only a change.
      validationRulesOnChange: ['Trap_Lead_Source_Locked'],
    },
    {
      objectApiName: 'ErrorLog__c',
      fromFiles: 1,
      toInsert: 0,
      reusedByKeys: 0,
      reusedFromCatalog: 0,
      fieldsDropped: 0,
      picklistsRewritten: 0,
      notSent: 1,
      toPurge: 0,
      toDeactivate: 0,
    },
  ],
  excludedObjects: [
    {
      objectApiName: 'ErrorLog__c',
      reason: 'Not createable in target org: 1 record of the dataset not loaded',
      cause: 'notCreateable',
    },
  ],
  removals: [
    { objectApiName: 'Contact', field: 'Legacy__c', reason: 'not-in-target', affectedRecords: 5 },
    // A dataset that does not say it left out what it read masked.
    { objectApiName: 'Contact', field: 'SSN__c', reason: 'may-hold-masks', affectedRecords: 5 },
  ],
  placeholders: [
    {
      objectApiName: 'Contact',
      field: 'Owner__c',
      placeholderObjectApiName: 'Owner__c',
      placeholderName: 'SANDFORGE-OWNER',
      affectedRecords: 5,
      // A placeholder goes in with its name alone, and one refused stops the load.
      validationRules: [{ name: 'Code_Required', message: 'A code is required.' }],
    },
  ],
  requiredDefaults: [
    { objectApiName: 'Account', field: 'Rating', affectedRecords: 1 },
    {
      objectApiName: 'BusinessHours',
      field: 'Name',
      affectedRecords: 2,
      perRecord: 'name',
      example: 'Frozen hours 1',
    },
  ],
  recordTypeIssues: 0,
  personContacts: 0,
  earlierLoads: 2,
  keptByThePlatform: { BusinessHours: 1 },
};

const FROZEN_STATUS_WITH_DATASET = {
  configured: true,
  sasDir: '/home/qa/.sandforge-sas',
  datasetDir: '/home/qa/.sandforge-sas/dataset',
  salt: { present: true, fingerprint: 'abc123def456' },
  mockDetectionConfigured: false,
  selection: null,
  manifest: {
    version: '0.1.0',
    status: 'frozen',
    frozenAt: '2026-09-20T10:00:00.000Z',
    source: { orgId: DEV_SANDBOX.id, decisionDate: '2026-09-20T09:00:00.000Z' },
    saltFingerprint: 'abc123def456',
    rulesVersion: '1.0.0',
    volumetry: {
      budgetMax: 2500,
      measured: { Opportunity: 1, FeedItem: 2 },
      measuredAt: '2026-09-20T10:00:00.000Z',
    },
    controls: {
      nonReidentification: {
        passed: true,
        checks: [],
        author: 'qa',
        checkedAt: '2026-09-20T10:00:00.000Z',
      },
      dryRunLoad: null,
      author: 'qa',
      date: '2026-09-20',
    },
  },
  lastLoad: null,
  lastLoads: [],
  lastVerifies: [],
};

/**
 * A pilot load's report: one object the target takes no insert of, contacts
 * the target refused, feed items a dataset extracted before their type was
 * kept could not load, the links it could not make after its inserts, and an
 * account the target took once written again without the fields it refused.
 */
const FROZEN_LOAD_REPORT_WITH_LEFT_OUT = {
  status: 'completed-with-errors',
  orgId: QA_SANDBOX.id,
  mode: { pilot: true, reload: false },
  startedAt: '2026-09-21T10:00:00.000Z',
  durationMs: 7_000,
  alignment: {
    excludedObjects: [
      {
        objectApiName: 'RevenueTransactionErrorLog',
        reason: 'Not createable in target org: 1 record of the dataset not loaded',
        cause: 'notCreateable',
      },
    ],
    removals: [],
    adjustments: [],
    recordTypeIssues: [],
  },
  placeholders: [],
  requiredDefaults: [],
  perObject: [
    {
      objectApiName: 'Account',
      fromFiles: 1,
      inserted: 1,
      reused: 0,
      skippedDuplicates: [],
      failed: [],
      writtenWithoutFields: {
        rows: 1,
        fields: [
          {
            field: 'Rating__c',
            refusedBy: 'restricted-picklist',
            reason:
              'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value for restricted picklist field: Hot',
            rows: 1,
            replacedWith: 'Warm',
          },
          {
            field: 'Phone',
            refusedBy: 'validation-rule',
            reason: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: Phone must be written +33…',
            rows: 1,
          },
        ],
      },
    },
    {
      objectApiName: 'Opportunity',
      fromFiles: 1,
      inserted: 1,
      reused: 0,
      skippedDuplicates: [],
      failed: [],
      // Refused once for a record lock, and written when sent again.
      sentAgainForALock: { rows: 1, written: 1, stillLocked: 0 },
    },
    {
      objectApiName: 'Contact',
      fromFiles: 3,
      inserted: 0,
      reused: 0,
      skippedDuplicates: [],
      failed: ['Contact-000001', 'Contact-000002', 'Contact-000003'].map((referenceId) => ({
        objectApiName: 'Contact',
        referenceId,
        errors: [
          referenceId === 'Contact-000003'
            ? 'INVALID_EMAIL_ADDRESS: Email: invalid email address'
            : 'REQUIRED_FIELD_MISSING: Required fields are missing: [LastName]',
        ],
      })),
    },
    {
      objectApiName: 'RevenueTransactionErrorLog',
      fromFiles: 1,
      inserted: 0,
      reused: 0,
      skippedDuplicates: [],
      failed: [
        {
          objectApiName: 'RevenueTransactionErrorLog',
          referenceId: 'RevenueTransactionErrorLog-000001',
          errors: ['Not createable in target org: the running user may not insert it'],
        },
      ],
    },
  ],
  // An update of pass 2 the lock held to its last send, beside the insert's,
  // and a placeholder it held once.
  sentAgainForALock: [
    { objectApiName: 'Account', write: 'placeholder', rows: 1, written: 1, stillLocked: 0 },
    { objectApiName: 'Opportunity', write: 'update', rows: 1, written: 0, stillLocked: 1 },
  ],
  // The contacts a trigger refused 200 a call, sent again smaller.
  smallerCalls: [
    {
      objectApiName: 'Contact',
      write: 'insert',
      notes: [
        'Contact_Trigger hit Too many SOQL queries on a call of 200: sent 50 at a time, 7 calls more.',
      ],
    },
  ],
  pass2: {
    resolved: 1,
    unresolved: [
      // A lookup left empty on the opportunity: the contact it names was refused.
      {
        objectApiName: 'Opportunity',
        referenceId: 'Opportunity-000001',
        field: 'ContactId',
        cause: 'target-not-loaded',
        detail: 'referenced record Contact-000002 was not loaded (skipped, failed or excluded)',
      },
      // One of a refused contact: it went with the contact.
      {
        objectApiName: 'Contact',
        referenceId: 'Contact-000001',
        field: 'ReportsToId',
        cause: 'record-not-loaded',
        detail: 'child record was not loaded (see perObject failures/skips)',
      },
    ],
  },
  personContact: {
    restored: 0,
    unresolved: [
      // The person account went in, and its contact was refused.
      {
        accountReferenceId: 'Account-000001',
        contactReferenceId: 'Contact-000003',
        cause: 'target-not-loaded',
        detail: 'contact Contact-000003 was not loaded (skipped, failed or excluded)',
      },
    ],
  },
  statuses: { restored: 0, refused: [] },
  purge: { deleted: {}, deactivated: {}, failures: [] },
  untypedFeedItems: [
    { objectApiName: 'FeedItem', count: 2, note: '2 feed items left out' },
    { objectApiName: 'FeedComment', count: 1, note: '1 left out' },
  ],
  heldForExcludedParents: [
    { objectApiName: 'InsurancePolicyParticipant', count: 2, note: '2 left out' },
  ],
  quotesLeftUnsynced: [{ objectApiName: 'Opportunity', count: 1, note: '1 left unsynced' }],
  mappingPath: '/home/qa/.sandforge-sas/referenceid-mapping.json',
  contractPath: '/home/qa/.sandforge-sas/counting-contract.json',
};

/**
 * A reload's report: what its purge took of the earlier loads — deleted, or
 * deactivated — what it left in place of a load recorded before loads kept
 * what they created, and what the target would not let it purge, by why.
 */
const FROZEN_RELOAD_REPORT_WITH_PURGE = {
  status: 'completed-with-errors',
  orgId: QA_SANDBOX.id,
  mode: { pilot: false, reload: true },
  startedAt: '2026-09-21T11:00:00.000Z',
  durationMs: 9_000,
  alignment: { excludedObjects: [], removals: [], adjustments: [], recordTypeIssues: [] },
  placeholders: [],
  requiredDefaults: [],
  perObject: [
    {
      objectApiName: 'Opportunity',
      fromFiles: 1,
      inserted: 1,
      reused: 0,
      skippedDuplicates: [],
      failed: [],
    },
  ],
  pass2: { resolved: 0, unresolved: [] },
  personContact: { restored: 0, unresolved: [] },
  statuses: { restored: 0, refused: [] },
  purge: {
    deleted: { Contact: 2, Account: 1 },
    deactivated: { Product2: 1 },
    failures: [
      ...['500000000000001AAA', '500000000000002AAA'].map((recordId) => ({
        objectApiName: 'Case',
        recordId,
        errors: ['DELETE_FAILED: Your attempt to delete this record failed'],
      })),
      {
        objectApiName: 'Order',
        recordId: '801000000000001AAA',
        errors: [
          'Status set to Draft for the purge, and left there: Activated could not be given back — INVALID_STATUS',
        ],
      },
    ],
    leftUnrecorded: { Account: 3 },
  },
  mappingPath: '/home/qa/.sandforge-sas/referenceid-mapping.json',
  contractPath: '/home/qa/.sandforge-sas/counting-contract.json',
};

/**
 * Assert zero axe violations, with a formatted error message on failure.
 */
function expectNoViolations(results: Awaited<ReturnType<typeof checkAccessibility>>): void {
  const violations = results.violations;
  expect(violations.length, formatViolations(violations)).toBe(0);
}

/**
 * Open the detail of a Forge run's results, where its figures, its Id map,
 * its emails and owners, its picklists, currencies and record types and its
 * logs are folded, closed: what a test reads there is in sight once open.
 */
async function openRunDetail(page: Page): Promise<void> {
  const detail = page.getByTestId('forge-results-outcome-detail');
  await detail.waitFor({ timeout: 10_000 });
  if ((await detail.getAttribute('open')) === null) {
    await detail.locator(':scope > summary').click();
  }
}

/**
 * How many texts inside `container` axe measured the contrast of.
 *
 * A clean scan proves nothing about a surface axe did not look at: text it
 * cannot see — scrolled away, under an overlay, not rendered yet — lands in
 * `incomplete`, not in `violations`. A scan that opens something new has to
 * show that what it opened was measured.
 */
async function contrastMeasuredIn(
  page: Page,
  results: Awaited<ReturnType<typeof checkAccessibility>>,
  container: string,
): Promise<number> {
  const selectors = results.passes
    .filter((rule) => rule.id === 'color-contrast')
    .flatMap((rule) => rule.nodes)
    .map((node) => node.target[0])
    .map((target) => (typeof target === 'string' ? target : target[target.length - 1]));
  return page.evaluate(
    ({ selectors: all, container: within }) =>
      all.filter((selector) => document.querySelector(selector)?.closest(within) != null).length,
    { selectors, container },
  );
}

/**
 * Scroll the element `testId` names to the middle of the window, where axe can
 * read its background. Under a module's how-to bar, a line at the foot of the
 * window sat beneath the sticky action bar, and axe left its contrast
 * unmeasured ("overlapped by another element").
 */
async function toMiddle(page: Page, testId: string): Promise<void> {
  await page.getByTestId(testId).evaluate((element) => element.scrollIntoView({ block: 'center' }));
}

/** The `operation:started` the extension broadcasts when an operation begins. */
function started(
  operationId: string,
  module: string,
  description: string,
): { type: string; payload: Record<string, unknown> } {
  return { type: 'operation:started', payload: { operationId, module, description } };
}

/** Boot a module panel under a host theme, without waiting on any page. */
async function openPanel(
  bridge: MockBridge,
  page: Page,
  moduleId: string,
  theme: StateTheme,
): Promise<void> {
  await bridge.setup(page);
  await paintHostTheme(page, theme);
  await page.addInitScript((id: string) => {
    (window as unknown as Record<string, unknown>).__SANDFORGE_MODULE__ = id;
  }, moduleId);
  await page.goto('/');
}

/**
 * Answer every pending request of a type. StrictMode mounts each query twice,
 * and only the live request's correlationId reaches the page.
 */
/** A compliance report as the extension answers it: one personal field written as it is. */
const FORGE_COMPLIANCE_REPORT = {
  id: 'rpt-axe',
  framework: 'gdpr',
  generatedAt: '2026-10-01T10:00:00.000Z',
  sourceOrgId: 'org-src-1',
  targetOrgId: 'org-tgt-1',
  totalFieldsScanned: 24,
  piiFieldsDetected: 3,
  piiFieldsAnonymized: 2,
  entries: [],
  objectSummaries: [],
  overallStatus: 'partial',
  checksumSha256: 'a'.repeat(64),
};

/**
 * What the org runs as a DataOps masking, restore or cleanup writes, as the
 * extension answers the confirmation's read of it: nothing fires, nothing
 * sends. The confirmation waits for it.
 */
const NOTHING_FIRES = {
  act: 'masking',
  objects: [],
  steps: {},
  automation: {
    objectsRead: [],
    objects: [],
    unread: [],
    conditionsNotRead: 0,
    conditionsBound: 0,
    requests: 0,
  },
  lines: [],
  emails: [],
  emailsAsk: false,
  refusals: [],
};

/** Answer the open confirmation's read of what the org runs, until it no longer waits on it. */
async function nothingFires(page: Page): Promise<void> {
  await expect
    .poll(
      async () => {
        await answerAll(page, 'dataops:automation', 'dataops:automation:response', NOTHING_FIRES);
        return page.getByTestId('danger-held').count();
      },
      { timeout: 10_000 },
    )
    .toBe(0);
}

/**
 * A pipeline an older release saved with a webhook trigger, which the panel no
 * longer adds and which starts nothing.
 */
const PIPELINE_WITH_A_WEBHOOK_TRIGGER = {
  id: 'pipe-webhook',
  name: 'Refresh QA on a webhook',
  description: '',
  version: 1,
  steps: [
    { id: 'step-w', name: 'Wait', type: 'delay', config: { seconds: 0 }, continueOnError: false },
  ],
  triggers: [{ id: 'trig-webhook', type: 'webhook', enabled: true, config: {} }],
  variables: [],
  tags: [],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z',
};

async function answerAll(
  page: Page,
  requestType: string,
  responseType: string,
  payload: Record<string, unknown>,
): Promise<void> {
  const requests = await page.evaluate((type) => {
    const posted = (window as unknown as Record<string, unknown[]>).__SANDFORGE_MESSAGES__ ?? [];
    return posted
      .map((m) => ((m as Record<string, unknown>).payload ?? m) as Record<string, unknown>)
      .filter((m) => m.type === type)
      .map((m) => String(m.id));
  }, requestType);
  for (const correlationId of requests) {
    await sendExtensionMessage(page, {
      type: responseType,
      id: `resp-${correlationId}`,
      correlationId,
      payload,
    });
  }
}

/**
 * DataOps' Emptying tab, the scope of the org and its history answered as the
 * extension answers them (fixtures/empty.ts).
 */
async function openEmptying(
  bridge: MockBridge,
  page: Page,
  theme: StateTheme,
  scope = emptyScope(),
): Promise<void> {
  await openPanel(bridge, page, 'dataops', theme);
  await bridge.seedOrgs(MOCK_ORGS);
  await page.getByTestId('dataops-page').waitFor({ timeout: 10_000 });
  await page.getByTestId('page-tab-emptying').click();
  await bridge.waitForMessage('dataops:empty:scope', { timeout: 10_000 });
  await answerAll(page, 'dataops:empty:scope', 'dataops:empty:scope:response', scope);
  await bridge.waitForMessage('reports:audit', { timeout: 10_000 });
  await answerAll(page, 'reports:audit', 'reports:audit:response', {
    entries: emptyAudit(),
    total: 1,
    offset: 0,
    facets: { modules: ['dataops'], orgs: [] },
  });
  await page.getByTestId('empty-history-list').waitFor({ timeout: 10_000 });
}

/** Ask the emptying's preview of a section, and answer it with `answer`. */
async function answerEmptyPreview(
  page: Page,
  section: 'objects' | 'org',
  answer: object,
): Promise<void> {
  if (section === 'objects') {
    await page.getByTestId('empty-pick-option-Account').check();
    await page.getByTestId('empty-pick-option-Contact').check();
  }
  await page.getByTestId(`empty-${section}-preview`).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          ((window as unknown as Record<string, unknown[]>).__SANDFORGE_MESSAGES__ ?? [])
            .map((m) => ((m as Record<string, unknown>).payload ?? m) as Record<string, unknown>)
            .filter((m) => m.type === 'dataops:empty:preview').length,
      ),
    )
    .toBeGreaterThan(0);
  await answerAll(
    page,
    'dataops:empty:preview',
    'dataops:empty:preview:response',
    answer as Record<string, unknown>,
  );
  await page.getByTestId('empty-preview').waitFor({ timeout: 10_000 });
}

/**
 * The Seed gallery's scenarios as the host lists them: the packs SandForge
 * ships, and a file of the workspace that does not read as one.
 */
async function openScenarioGallery(bridge: MockBridge, page: Page): Promise<void> {
  await bridge.waitForMessage('seed:scenario:packs', { timeout: 10_000 });
  await answerAll(page, 'seed:scenario:packs', 'seed:scenario:packs:response', {
    packs: [
      ...BUILT_IN_SCENARIO_PACKS.map((pack) => ({ source: 'built-in', pack })),
      {
        source: 'workspace',
        path: '/workspace/broken.sandforge-scenario.json',
        relativePath: 'broken.sandforge-scenario.json',
        issues: ['topics: Too small: expected array to have >=3 items'],
      },
    ],
    workspace: true,
  });
  await page.waitForSelector('[data-testid="scenario-card-retail-orders"]', { timeout: 10_000 });
}

/** The review of the shipped retail pack, opened from its card. */
async function openScenarioReview(bridge: MockBridge, page: Page): Promise<void> {
  await openScenarioGallery(bridge, page);
  await page.getByTestId('scenario-card-retail-orders').getByTestId('btn-review-scenario').click();
  await page.waitForSelector('[data-testid="scenario-review"]', { timeout: 10_000 });
}

/**
 * The retail pack's confirmation, read of an org without Knowledge — or, with
 * `knowledge`, of one whose Knowledge base was turned on afresh, which gives
 * an article's body Summary alone.
 */
async function openScenarioConfirm(
  bridge: MockBridge,
  page: Page,
  knowledge = false,
): Promise<void> {
  await openScenarioReview(bridge, page);
  await page.getByTestId('btn-scenario-continue').click();
  await page.getByTestId('scenario-org-selector').selectOption(DEV_SANDBOX.id);
  await bridge.waitForMessage('seed:scenario:prepare', { timeout: 10_000 });
  await answerAll(page, 'seed:scenario:prepare', 'seed:scenario:prepare:response', {
    preparation: {
      options: {
        seed: 1,
        caseStatus: { open: 'New', closed: 'Closed' },
        ...(knowledge ? { articleBodyField: 'Summary', articleBodyLength: 1000 } : {}),
      },
      objects: [
        { objectApiName: 'Account', recordCount: 10 },
        { objectApiName: 'Contact', recordCount: 10 },
        { objectApiName: 'Case', recordCount: 30 },
        { objectApiName: 'CaseComment', recordCount: 58 },
        { objectApiName: 'Knowledge__kav', recordCount: 6, optional: true },
      ],
      tests: 14,
      caseStatusFrom: { from: 'org' },
      knowledge: knowledge
        ? { available: true, bodyFields: ['Summary'] }
        : { available: false, reason: 'Salesforce Knowledge is not turned on in it' },
    },
  });
  await page.waitForSelector(
    knowledge
      ? '[data-testid="scenario-knowledge-publication"]'
      : '[data-testid="scenario-knowledge-absent"]',
    { timeout: 10_000 },
  );
}

/** A scenario's run, its companion file kept, the articles skipped without Knowledge. */
const SCENARIO_RESULT = {
  templateId: 'scenario-retail-orders',
  operationId: 'scenario-run-1',
  status: 'success',
  objectResults: [
    { objectApiName: 'Account', recordsCreated: 10, recordsFailed: 0, createdIds: [], errors: [] },
    {
      objectApiName: 'Knowledge__kav',
      recordsCreated: 0,
      recordsFailed: 0,
      createdIds: [],
      errors: ['Skipped: Knowledge__kav: Salesforce Knowledge is not turned on in it.'],
      optional: true,
    },
  ],
  totalRecordsCreated: 10,
  totalRecordsFailed: 0,
  duration: 1200,
  timestamp: '2026-10-28T00:00:00.000Z',
  knowledge: { skipped: 'Skipped: Knowledge__kav: Salesforce Knowledge is not turned on in it.' },
  scenario: {
    packId: 'retail-orders',
    packName: RETAIL_ORDERS_PACK.name,
    tests: 14,
    openCasesWritten: 10,
    openCases: 10,
    companion: { kind: 'kept' },
  },
};

/**
 * A scenario's run in an org with Knowledge: every article written, one the
 * org would not publish, and a closed case not linked for want of its case.
 */
const SCENARIO_RESULT_WITH_KNOWLEDGE = {
  ...SCENARIO_RESULT,
  status: 'partial',
  objectResults: [
    SCENARIO_RESULT.objectResults[0],
    {
      objectApiName: 'Knowledge__kav',
      recordsCreated: 6,
      recordsFailed: 0,
      createdIds: [],
      errors: [],
      optional: true,
    },
  ],
  totalRecordsCreated: 16,
  knowledge: {
    publish: {
      asked: 6,
      done: 5,
      notDone: [
        {
          key: 'retail-orders-article-refund',
          reason:
            'Left a draft: INSUFFICIENT_ACCESS: You do not have the permission to publish articles.',
        },
      ],
    },
    links: {
      asked: 20,
      done: 19,
      notDone: [
        { key: 'retail-orders-c03-closed-1', reason: 'Not linked: its case was not written.' },
      ],
    },
  },
};

/** An agent with one topic of its own, which can take one action. */
const SCENARIO_AGENT = {
  id: '16j000000000001AAA',
  name: 'Retail_Service_Agent',
  label: 'Retail Service Agent',
  topics: [
    {
      name: 'Order_Issues',
      label: 'Orders',
      described: true,
      actions: [{ name: 'Identify_Customer', label: 'Identify Customer', described: true }],
      unnamedActions: 0,
    },
  ],
  unnamedTopics: 0,
  variables: [],
};

/**
 * Create a conversation on the AI page and confirm it as the host does,
 * naming the request that asked for it: the conversation takes the place of
 * the entry the page made for that request.
 */
async function createConversation(
  bridge: MockBridge,
  page: Page,
  id: string,
  title: string,
): Promise<void> {
  await page.getByTestId('new-conversation-btn').click();
  const [request] = (await bridge.getMessages('ai:conversation:create')).slice(-1);
  await bridge.respond(
    'ai:conversation:created',
    { conversation: { id, title, createdAt: new Date().toISOString() } },
    String(request?.id),
  );
  await page.getByTestId(`conversation-item-${id}`).waitFor({ state: 'visible', timeout: 5000 });
}

/** The Frozen page's Load tab, with the last load's records `status` names. */
async function openFrozenLastLoad(
  bridge: MockBridge,
  page: Page,
  theme: ScannedTheme,
  status: Record<string, unknown> = FROZEN_STATUS_AFTER_LOAD,
): Promise<void> {
  await navigateToModule(bridge, page, 'frozen', 'frozen-page', { theme, orgs: true });
  await bridge.waitForMessage('frozen:status', { timeout: 10_000 });
  await answerAll(page, 'frozen:status', 'frozen:status:response', { status });
  await page.getByTestId('page-tab-load').click();
  // The card shows the load into the target the tab has selected: the org
  // the records name, which the panel did not select first.
  const [records] = (status.loadRecords as Array<{ orgId: string }> | undefined) ?? [];
  if (records) {
    await page.getByTestId('frozen-load-target').click();
    await page.getByTestId(`frozen-load-target-option-${records.orgId}`).click();
  }
  await page.getByTestId('frozen-removal').waitFor({ timeout: 10_000 });
}

/** Pick `orgId` as the Frozen Load tab's target: the tab offers none until one is picked. */
async function pickFrozenTarget(page: Page, orgId: string = QA_SANDBOX.id): Promise<void> {
  await page.getByTestId('frozen-load-target').click();
  await page.getByTestId(`frozen-load-target-option-${orgId}`).click();
}

/** Answer the Frozen page's `frozen:config:get` with a saved configuration: the runs read it. */
async function answerFrozenConfig(bridge: MockBridge, page: Page): Promise<void> {
  await bridge.waitForMessage('frozen:config:get', { timeout: 10_000 });
  await answerAll(page, 'frozen:config:get', 'frozen:config:get:response', {
    config: { rootObject: 'Opportunity', axes: [], edgeCases: [], budgetMaxRecords: 2500 },
    sasDir: '/home/qa/.sandforge-sas',
    datasetDir: '/home/qa/.sandforge-sas/dataset',
  });
}

/** An account and its contacts, as a Forge discovery answers with them. */
const FORGE_TWO_NODE_GRAPH = {
  ...FORGE_RUN_GRAPH,
  nodes: [
    FORGE_RUN_GRAPH.nodes[0],
    { ...FORGE_RUN_GRAPH.nodes[0], objectApiName: 'Contact', recordCount: 2, level: 1 },
  ],
  totalRecords: 3,
};

/**
 * What the target holds against that account and its contacts, as a
 * simulation finds it: a picklist value refused, a field only the target
 * requires, a text longer than its field, and a rule that refuses nothing.
 */
const FORGE_GAPS = [
  {
    id: 'picklist_value_refused|Account|Type||Prospect',
    kind: 'picklist_value_refused',
    severity: 'blocking',
    source: 'simulation',
    objectApiName: 'Account',
    field: 'Type',
    value: 'Prospect',
    rows: 1,
    detail: { allowedValues: ['Customer', 'Partner'] },
    decisions: ['map_value', 'leave_empty', 'exclude_object', 'ignore'],
    defaultDecision: 'map_value',
  },
  {
    id: 'required_field_missing|Contact|Region__c||',
    kind: 'required_field_missing',
    severity: 'blocking',
    source: 'simulation',
    objectApiName: 'Contact',
    field: 'Region__c',
    rows: 2,
    decisions: ['set_default', 'exclude_object'],
  },
  {
    id: 'value_too_long|Account|Description||',
    kind: 'value_too_long',
    severity: 'warning',
    source: 'simulation',
    objectApiName: 'Account',
    field: 'Description',
    rows: 1,
    detail: { maxLength: 255 },
    decisions: ['truncate', 'ignore'],
  },
  {
    id: 'validation_rule|Account|Phone||Phone_Format',
    kind: 'validation_rule',
    severity: 'warning',
    source: 'simulation',
    objectApiName: 'Account',
    field: 'Phone',
    value: 'Phone_Format',
    rows: 0,
    // A bypass the user does not hold: the permission set that holds it, and
    // the command that assigns it, with its copy button.
    detail: {
      message: 'The phone needs a country code.',
      bypasses: ['$Permission.Phone_Bypass'],
      assign: ['Phone_Bypass=Data_Load,Integration'],
    },
    decisions: ['leave_empty', 'ignore'],
  },
];

/**
 * Hand Review `gaps` as the extension answers the read of the target it asks
 * for as it opens (`forge:gaps:request`), through the listener the page holds.
 *
 * The tests wrote them into the store by importing the store's module from the
 * page, by its path on the dev server. Once that served the file again, the panel
 * imported the store under a `?t=` stamp while the test's import still named
 * the bare path: two copies of the module, the gaps written into the one the
 * panel never reads, and the test failed on a page that had done nothing
 * wrong. The store files each read's gaps apart and the Gaps tab shows them
 * merged, so the read that carries them changes the tab's "Read:" line and
 * not the states scanned; each gap keeps the read that found it.
 */
async function answerGapsRead(
  bridge: MockBridge,
  page: Page,
  gaps: readonly Record<string, unknown>[],
  unread: readonly { part: string; reason: string }[] = [],
): Promise<void> {
  await bridge.waitForMessage('forge:gaps:request', { timeout: 10_000 });
  await answerAll(page, 'forge:gaps:request', 'forge:gaps:response', {
    gaps: { gaps, unread, requests: 1 },
  });
}

/**
 * What a target runs on that account and its contacts, as the extension reads
 * it at Review: a flow after a contact is created that a custom permission
 * keeps quiet, which sends an email and runs again after commit, one whose
 * start condition names a permission otherwise, one whose condition the read
 * left past its bound, a process that sends a text message, a workflow rule
 * left unread, a trigger, a flow before a delete, duplicate rules, a lead's
 * assignment rule, and start conditions the org refused.
 */
const FORGE_TARGET_AUTOMATION = {
  objectsRead: ['Account', 'Contact'],
  objects: [
    {
      objectApiName: 'Account',
      flows: [
        {
          apiName: 'Account_Guard',
          label: 'Account guard',
          timing: 'beforeDelete',
          startsOn: 'delete',
          condition: 'notRead',
          permissions: [],
        },
      ],
      triggers: [{ name: 'AccountTrigger', events: ['beforeInsert', 'afterUpdate'] }],
      duplicateRules: [{ name: 'Account names', developerName: 'Account_Names' }],
    },
    {
      objectApiName: 'Contact',
      flows: [
        {
          apiName: 'Contact_Welcome_Email',
          label: 'Contact welcome email',
          timing: 'afterSave',
          startsOn: 'create',
          condition: 'read',
          permissions: [{ name: 'Load_Data', bypass: true }],
          messages: [{ kind: 'email', name: 'Welcome email' }],
          paths: [{ kind: 'async' }, { kind: 'scheduled', offset: 2, unit: 'Days' }],
        },
        {
          apiName: 'Contact_Sync',
          label: 'Contact sync',
          timing: 'afterSave',
          startsOn: 'createAndUpdate',
          condition: 'unreadable',
          permissions: [],
        },
        {
          apiName: 'Contact_Priority',
          label: 'Contact priority',
          timing: 'beforeSave',
          startsOn: 'create',
          condition: 'read',
          permissions: [{ name: 'Run_Priority', bypass: false }],
        },
      ],
      triggers: [],
      processes: [
        {
          apiName: 'Contact_Routing',
          label: 'Contact routing',
          timing: 'afterSave',
          startsOn: 'createAndUpdate',
          condition: 'read',
          permissions: [],
          messages: [{ kind: 'sms', name: 'Send SMS', guessed: true }],
        },
      ],
      workflowRules: [
        {
          apiName: 'Contact rule',
          label: 'Contact rule',
          timing: 'afterSave',
          startsOn: 'createAndUpdate',
          condition: 'notRead',
          permissions: [],
        },
      ],
    },
    {
      objectApiName: 'Lead',
      flows: [],
      triggers: [],
      assignmentRules: [{ name: 'Lead routing' }],
    },
  ],
  unread: [{ part: 'conditions', reason: 'INSUFFICIENT_ACCESS: insufficient access rights' }],
  conditionsNotRead: 1,
  conditionsBound: 25,
  requests: 6,
};

/**
 * More objects than `auto` draws as a graph, so both screens list them: an
 * account and thirty objects under it — one left out, one whose size was
 * never measured, one discovery could not read, and personal fields on some.
 */
const FORGE_WIDE_GRAPH = {
  ...FORGE_RUN_GRAPH,
  nodes: [
    FORGE_RUN_GRAPH.nodes[0],
    ...Array.from({ length: 30 }, (_, i) => ({
      ...FORGE_RUN_GRAPH.nodes[0],
      objectApiName: `Related${String(i + 1)}__c`,
      recordCount: i + 1,
      level: 1,
      included: i !== 2,
      ...(i === 3 ? { fieldCount: 0, createableFieldCount: 0 } : {}),
      ...(i === 4 ? { errors: ['INSUFFICIENT_ACCESS: cannot count this object'] } : {}),
      ...(i % 5 === 0 ? { piiFields: ['Email__c'], anonymizeFields: ['Email__c'] } : {}),
    })),
  ],
  totalRecords: 466,
};

/**
 * Start a Forge run of that graph from the SOQL tab, up to its execution
 * screen, and give back the id of its `forge:execute` request: what the
 * extension correlates the run's progress and its answer to.
 */
async function startForgeRun(
  bridge: MockBridge,
  page: Page,
  theme: ScannedTheme,
  graph: Record<string, unknown> = FORGE_TWO_NODE_GRAPH,
): Promise<string> {
  await navigateToModule(bridge, page, 'forge', 'forge-page', { theme, orgs: true });
  await page.getByTestId('forge-tab-soql').click();
  await page.getByTestId('forge-input-soql').fill(FORGE_AI_DRAFT);
  await page.getByTestId('forge-target-org').click();
  await page.getByTestId(`forge-target-org-option-${QA_SANDBOX.id}`).click();
  await page.getByTestId('forge-discover-btn').click();
  await page.waitForSelector('[data-testid="forge-discovery-loading"]', { timeout: 10_000 });
  await answerAll(page, 'forge:discover', 'forge:discover:response', { graph });
  await page.getByTestId('forge-execute-btn').click();
  await page.getByTestId('execute-button').click();
  await page.waitForSelector('[data-testid="forge-execution"]', { timeout: 10_000 });
  const request = await bridge.waitForMessage('forge:execute', { timeout: 10_000 });
  return String(request.id);
}

/** The extension saying where the run stands on one object, in the line it wrote when it did. */
async function forgeProgress(
  page: Page,
  request: string,
  objectName: string,
  status: 'done' | 'error' | 'stopped',
  message?: string,
): Promise<void> {
  await sendExtensionMessage(page, {
    type: 'forge:progress',
    id: `progress-${objectName}`,
    correlationId: request,
    payload: { objectName, status, progress: 100, ...(message ? { message } : {}) },
  });
}

/** The Forge discovery of that graph, from the SOQL tab, as it first shows it. */
async function discoverForgeGraph(
  bridge: MockBridge,
  page: Page,
  theme: ScannedTheme,
  graph: Record<string, unknown> = FORGE_TWO_NODE_GRAPH,
): Promise<void> {
  await navigateToModule(bridge, page, 'forge', 'forge-page', { theme, orgs: true });
  await page.getByTestId('forge-tab-soql').click();
  await page.getByTestId('forge-input-soql').fill(FORGE_AI_DRAFT);
  await page.getByTestId('forge-target-org').click();
  await page.getByTestId(`forge-target-org-option-${QA_SANDBOX.id}`).click();
  await page.getByTestId('forge-discover-btn').click();
  await page.waitForSelector('[data-testid="forge-discovery-loading"]', { timeout: 10_000 });
  await answerAll(page, 'forge:discover', 'forge:discover:response', { graph });
  await page.getByTestId('forge-discovery').waitFor({ timeout: 10_000 });
}

/** Scroll the panel back to its top, where a screen is first read. */
async function scrollPanelToTop(page: Page): Promise<void> {
  await page.getByTestId('panel-app').evaluate((panel) => {
    panel.scrollTop = 0;
  });
}

/**
 * Whether the element `testId` is whole inside the window and the topmost
 * thing at its centre: in sight and clickable without scrolling.
 */
async function inSight(page: Page, testId: string): Promise<boolean> {
  return page.getByTestId(testId).evaluate((element) => {
    const box = element.getBoundingClientRect();
    if (box.top < 0 || box.bottom > window.innerHeight) return false;
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return hit !== null && element.contains(hit);
  });
}

/**
 * The edge labels of the graph `testId` that a node covers, by their text:
 * React Flow draws its edges under its nodes, and Lineage's columns, 220
 * pixels apart for nodes 180 wide, left an edge 40 pixels for "1,200
 * records", which the nodes on either side cut to "00 recor".
 */
async function edgeLabelsUnderNodes(page: Page, testId: string): Promise<string[]> {
  return page.getByTestId(testId).evaluate((graph) => {
    const nodes = [...graph.querySelectorAll('.react-flow__node')].map((node) =>
      node.getBoundingClientRect(),
    );
    return [...graph.querySelectorAll('.react-flow__edge-text')]
      .filter((label) => {
        const box = label.getBoundingClientRect();
        return nodes.some(
          (node) =>
            box.left < node.right &&
            box.right > node.left &&
            box.top < node.bottom &&
            box.bottom > node.top,
        );
      })
      .map((label) => label.textContent ?? '');
  });
}

/** The test id of the Forge graph's pane. */
const FORGE_GRAPH = 'live-graph';

/** The test id of the Autopilot graph's pane. */
const AUTOPILOT_GRAPH = 'autopilot-graph';

/** React Flow's minimap, as drawn on a graph's pane. */
const MINIMAP = '.react-flow__minimap';

/** How React Flow places the graph drawn in the pane `graph`: its viewport's transform. */
async function graphTransform(page: Page, graph: string): Promise<string> {
  return page
    .getByTestId(graph)
    .locator('.react-flow__viewport')
    .evaluate((element) => (element as HTMLElement).style.transform);
}

/**
 * Wait until React Flow has fitted the graph of the pane `graph`: the
 * viewport holds still between two reads, and has left where React Flow
 * starts it.
 */
async function graphFitted(page: Page, graph: string): Promise<void> {
  let last: string | null = null;
  await expect
    .poll(
      async () => {
        const now = await graphTransform(page, graph);
        const still = now === last && now !== 'translate(0px, 0px) scale(1)';
        last = now;
        return still;
      },
      { intervals: [250], timeout: 10_000 },
    )
    .toBe(true);
}

/**
 * The height of the pane `graph`, as Chromium lays it out. The Forge graph's
 * wrapper gave it a minimum and no height, so the pane took the height of the
 * panel beside it: 52px on discovery at 1280×720, under a minimap of 150.
 */
async function graphPaneHeight(page: Page, graph: string): Promise<number> {
  const box = await page.getByTestId(graph).boundingBox();
  return box?.height ?? 0;
}

/**
 * The objects of the graph of the pane `graph` that `overlay` — the minimap,
 * or a legend or controls drawn on the pane — is drawn over, as Chromium lays
 * them out: each box cut to the pane, which hides what is drawn past its
 * edges.
 */
async function nodesUnder(page: Page, graph: string, overlay: string): Promise<string[]> {
  return page.evaluate(
    ({ testId, selector }) => {
      const pane = document.querySelector(`[data-testid="${testId}"]`);
      const drawnOver = pane?.querySelector(selector);
      if (!pane || !drawnOver) return [`no ${testId}, or nothing in it at ${selector}`];
      const paneBox = pane.getBoundingClientRect();
      const inPane = (element: Element) => {
        const box = element.getBoundingClientRect();
        return {
          left: Math.max(box.left, paneBox.left),
          top: Math.max(box.top, paneBox.top),
          right: Math.min(box.right, paneBox.right),
          bottom: Math.min(box.bottom, paneBox.bottom),
        };
      };
      const over = inPane(drawnOver);
      return [...pane.querySelectorAll('.react-flow__node')]
        .filter((node) => {
          const box = inPane(node);
          return (
            box.left < over.right &&
            over.left < box.right &&
            box.top < over.bottom &&
            over.top < box.bottom
          );
        })
        .map((node) => node.getAttribute('data-id') ?? '');
    },
    { testId: graph, selector: overlay },
  );
}

/**
 * How far the dots of the background of the pane `graph` stand out from what
 * lies under them, as a contrast ratio of the colours Chromium paints: the
 * dot's fill composited over the backgrounds of the pane and of everything it
 * sits in. axe does not look at them: they are decoration, and no text.
 */
async function backgroundDotsContrast(page: Page, graph: string): Promise<number> {
  return page.getByTestId(graph).evaluate((pane) => {
    type Rgba = [number, number, number, number];
    const parse = (text: string): Rgba => {
      const parts =
        /rgba?\(([^)]+)\)/
          .exec(text)?.[1]
          ?.split(/[\s,/]+/)
          .filter(Boolean) ?? [];
      const [r = 0, g = 0, b = 0] = parts.slice(0, 3).map(Number);
      return [r, g, b, parts[3] === undefined ? 1 : Number(parts[3])];
    };
    const over = (top: Rgba, under: Rgba): Rgba => [
      top[0] * top[3] + under[0] * (1 - top[3]),
      top[1] * top[3] + under[1] * (1 - top[3]),
      top[2] * top[3] + under[2] * (1 - top[3]),
      1,
    ];
    const luminance = ([r, g, b]: Rgba): number => {
      const channel = (value: number): number => {
        const s = value / 255;
        return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      };
      return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    };
    const dot = pane.querySelector('.react-flow__background-pattern.dots');
    if (!dot) throw new Error('the pane draws no background dots');
    // The backgrounds from the page down to the background's own layer.
    const layers: Rgba[] = [];
    for (let at: Element | null = dot.closest('svg'); at; at = at.parentElement) {
      layers.unshift(parse(getComputedStyle(at).backgroundColor));
    }
    const under = layers.reduce<Rgba>((below, layer) => over(layer, below), [255, 255, 255, 1]);
    const drawn = over(parse(getComputedStyle(dot).fill), under);
    const [light, dark] = [luminance(drawn), luminance(under)].sort((a, b) => b - a);
    return (light + 0.05) / (dark + 0.05);
  });
}

/** One object of a graph's minimap, as Chromium paints it over the minimap's background. */
interface MinimapNodeAsPainted {
  /** How far its fill stands out from the minimap, as a contrast ratio; null when hollow. */
  readonly fill: number | null;
  /** How far its outline stands out from the minimap; null when it draws none. */
  readonly outline: number | null;
  /** How wide its outline is on screen, in pixels. */
  readonly outlinePx: number;
  /** Whether its outline is dashed. */
  readonly dashed: boolean;
}

/**
 * The objects the minimap of the pane `graph` draws, top to bottom, as
 * Chromium paints them: each fill and outline composited over the minimap's
 * background and everything under it. axe looks at none of them: no text.
 */
async function minimapNodesAsPainted(page: Page, graph: string): Promise<MinimapNodeAsPainted[]> {
  return page.getByTestId(graph).evaluate((pane) => {
    type Rgba = [number, number, number, number];
    const probe = document.createElement('canvas').getContext('2d', {
      willReadFrequently: true,
    }) as CanvasRenderingContext2D;
    // Any colour syntax Chromium computes, `color(srgb …)` and `color-mix`
    // results included, read back through a canvas as 8-bit sRGB.
    const parse = (text: string): Rgba | null => {
      if (text === 'none' || text === '') return null;
      probe.clearRect(0, 0, 1, 1);
      probe.fillStyle = 'rgba(0, 0, 0, 0)';
      probe.fillStyle = text;
      probe.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = probe.getImageData(0, 0, 1, 1).data;
      return a === 0 ? null : [r, g, b, a / 255];
    };
    const over = (top: Rgba, under: Rgba): Rgba => [
      top[0] * top[3] + under[0] * (1 - top[3]),
      top[1] * top[3] + under[1] * (1 - top[3]),
      top[2] * top[3] + under[2] * (1 - top[3]),
      1,
    ];
    const luminance = ([r, g, b]: Rgba): number => {
      const channel = (value: number): number => {
        const s = value / 255;
        return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      };
      return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    };
    const ratio = (a: Rgba, b: Rgba): number => {
      const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
      return Math.round(((light + 0.05) / (dark + 0.05)) * 100) / 100;
    };
    const svg = pane.querySelector('.react-flow__minimap-svg');
    if (!svg) throw new Error('the pane draws no minimap');
    // The backgrounds from the page down to the minimap's own.
    const layers: Rgba[] = [];
    for (let at: Element | null = svg; at; at = at.parentElement) {
      const layer = parse(getComputedStyle(at).backgroundColor);
      if (layer) layers.unshift(layer);
    }
    const under = layers.reduce<Rgba>((below, layer) => over(layer, below), [255, 255, 255, 1]);
    return [...svg.querySelectorAll<SVGRectElement>('.react-flow__minimap-node')]
      .sort((a, b) => a.y.baseVal.value - b.y.baseVal.value)
      .map((rect) => {
        const style = getComputedStyle(rect);
        const fill = parse(style.fill);
        const stroke = parse(style.stroke);
        const width = parseFloat(style.strokeWidth) || 0;
        // A stroke scales with the minimap, which draws the graph a fraction of
        // its size, unless it is told not to.
        const scale =
          style.vectorEffect === 'non-scaling-stroke' ? 1 : (rect.getScreenCTM()?.a ?? 1);
        return {
          fill: fill ? ratio(over(fill, under), under) : null,
          outline: stroke && width > 0 ? ratio(over(stroke, under), under) : null,
          outlinePx: stroke ? Math.round(width * scale * 100) / 100 : 0,
          dashed: stroke != null && style.strokeDasharray !== 'none',
        };
      });
  });
}

/** What the Autopilot graph's pane draws over its graph: the minimap, the legend and the controls. */
const AUTOPILOT_GRAPH_OVERLAYS = [
  MINIMAP,
  '[data-testid="graph-legend"]',
  '[data-testid="graph-controls"]',
] as const;

/** Each overlay of the Autopilot graph, with the objects it is drawn over. */
async function autopilotNodesUnderItsOverlays(page: Page): Promise<Record<string, string[]>> {
  const under: Record<string, string[]> = {};
  for (const overlay of AUTOPILOT_GRAPH_OVERLAYS) {
    under[overlay] = await nodesUnder(page, AUTOPILOT_GRAPH, overlay);
  }
  return under;
}

/** The Autopilot run of the two objects of its mock graph, under way: its execute left unanswered. */
async function startAutopilotRun(bridge: MockBridge, page: Page, theme: StateTheme): Promise<void> {
  await navigateToModule(bridge, page, 'autopilot', 'autopilot-page', { theme, orgs: true });
  await page.getByTestId('source-org-org-src-1').click();
  await page.getByTestId('target-org-org-tgt-1').click();
  await page.getByTestId('seed-wizard-next').click();
  await bridge.respondToNext('autopilot:list-objects', 'autopilot:objects-listed', {
    objects: MOCK_LISTING,
  });
  await page.getByTestId('step2-objects').waitFor({ state: 'visible', timeout: 5000 });
  await pickAutopilotObjectsAndScan(bridge, page);
  await bridge.respondToNext('autopilot:generate-plan', 'autopilot:plan-ready', {
    plan: MOCK_PLAN,
    graph: MOCK_GRAPH,
  });
  await page.getByTestId('execute-button').click();
  await bridge.waitForMessage('autopilot:execute', { timeout: 10_000 });
  await page.getByTestId(AUTOPILOT_GRAPH).waitFor({ timeout: 10_000 });
}

/** What the verification of a run's values answers: an address left, one elsewhere, a number that reaches someone. */
function valuesLeftOf(runId: string) {
  const copy = fakeId('003', 1);
  return {
    verificationId: 'forge-verify-values-1',
    backupId: runId,
    from: 'clone',
    org: { name: 'QA sandbox', type: 'Sandbox' },
    source: { name: 'UAT' },
    anonymizationMode: 'standard',
    rules: [{ objectApiName: 'Contact', fieldApiName: 'Email' }],
    objects: [
      {
        objectApiName: 'Contact',
        kept: 2,
        verified: 2,
        gone: 0,
        notRead: 0,
        fields: [
          {
            fieldApiName: 'Email',
            compared: 2,
            left: 1,
            asItsRuleWrites: 0,
            leftIds: [copy],
          },
        ],
        elsewhere: [{ fieldApiName: 'Description', as: 'email', records: 1, ids: [copy] }],
        textFields: 4,
        reachable: [{ fieldApiName: 'MobilePhone', as: 'phone', records: 1, ids: [copy] }],
        toReadAgain: [{ fieldApiName: 'Title', as: 'sender', records: 1, ids: [copy] }],
        changedInSource: 1,
      },
    ],
    totals: {
      kept: 2,
      verified: 2,
      valuesLeft: 1,
      foundElsewhere: 1,
      gone: 0,
      notRead: 0,
      notKept: 0,
      historyLeft: 0,
      reachable: 1,
      toReadAgain: 1,
      changedInSource: 1,
      sourceGone: 0,
    },
    reads: { requests: 6, maxRequests: 1000, stoppedAtBound: false, durationMs: 900 },
    verdict: 'left',
    verifiedAt: '2026-09-22T10:00:00.000Z',
    history: null,
  };
}

/**
 * The Forge page with its recent runs listed: one run whose records can be
 * removed — all it created, or what a removal left of them.
 */
async function openForgeHistory(
  bridge: MockBridge,
  page: Page,
  theme: ScannedTheme,
  run: typeof FORGE_REMOVABLE_RUN = FORGE_REMOVABLE_RUN,
): Promise<void> {
  await navigateToModule(bridge, page, 'forge', 'forge-page', { theme, orgs: true });
  await bridge.waitForMessage('forge:history:list', { timeout: 10_000 });
  await answerAll(page, 'forge:history:list', 'forge:history:list:response', {
    history: [run],
  });
  await page.getByTestId(`forge-history-remove-${run.forgeId}`).waitFor({ timeout: 10_000 });
}

for (const theme of SCANNED_THEMES) {
  test.describe(`axe-core WCAG 2.1 AA — ${theme} — Page Scans`, () => {
    // axe-core analyze can be slow on complex pages with animations
    test.describe.configure({ timeout: 60000 });
    let bridge: MockBridge;

    test.beforeEach(() => {
      bridge = new MockBridge();
    });

    test('Home page', async ({ page }) => {
      await navigateToModule(bridge, page, 'home', 'home-page', { theme });
      const results = await checkAccessibility(page);
      expectNoViolations(results);
    });

    test('Organizations page', async ({ page }) => {
      await navigateToModule(bridge, page, 'orgs', 'org-manager-page', { theme });
      const results = await checkAccessibility(page);
      expectNoViolations(results);
    });

    test('Organizations with the current org said in words and a refreshed sandbox to bring back into service', async ({
      page,
    }) => {
      await navigateToModule(bridge, page, 'orgs', 'org-manager-page', { theme, orgs: true });
      const status = recoveryStatus();
      await bridge.waitForMessage('recovery:status', { timeout: 10_000 });
      await answerAll(page, 'recovery:status', 'recovery:status:response', { status });
      const card = page.getByTestId(`org-card-${status.orgId}`);
      await card.getByTestId(`org-select-${status.orgId}`).click();
      await expect(page.getByTestId(`org-current-${status.orgId}`)).toBeVisible();
      await expect(page.getByTestId(`org-bring-back-${status.orgId}`)).toBeVisible();

      const results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(
        await contrastMeasuredIn(page, results, `[data-testid="org-card-${status.orgId}"]`),
      ).toBeGreaterThan(2);
    });

    test('Back into service, a refreshed sandbox with its how-to open', async ({ page }) => {
      await navigateToModule(bridge, page, 'recovery', 'recovery-page', {
        theme,
        orgs: true,
        howTo: true,
      });
      await bridge.waitForMessage('recovery:status', { timeout: 10_000 });
      await answerAll(page, 'recovery:status', 'recovery:status:response', {
        status: recoveryStatus(),
      });
      await expect(page.getByTestId('recovery-steps').locator(':scope > li')).toHaveCount(10);
      const results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="recovery-sandbox"]'),
      ).toBeGreaterThan(0);
    });

    test('Home with no org: Getting started leads, with the two ways to connect', async ({
      page,
    }) => {
      await navigateToModule(bridge, page, 'home', 'home-page', { theme });
      await answerAll(page, 'org:list', 'org:list:response', { orgs: [] });
      const hero = page.getByTestId('getting-started-card');
      await expect(hero.getByRole('heading', { level: 1 })).toHaveText('Getting started');
      await expect(hero.getByTestId('home-import-cli-btn')).toBeVisible();
      await expect(hero.getByTestId('home-free-org-link')).toBeVisible();
      await expect(page.getByTestId('health-tile')).toHaveCount(0);

      expectNoViolations(await checkAccessibility(page));
    });

    test('Home with one Developer Edition: filling it leads, as on the launcher', async ({
      page,
    }) => {
      await navigateToModule(bridge, page, 'home', 'home-page', { theme });
      await bridge.seedOrgs([{ ...DEV_SANDBOX, orgType: 'Developer' }]);
      // What the org received, read before the hero leads with anything:
      // nothing filled it, no checkpoint was taken of it.
      await postedMessage(page, 'reports:audit', (m) => m.limit === 1);
      await answerAll(page, 'reports:audit', 'reports:audit:response', {
        entries: [],
        total: 0,
        offset: 0,
        facets: { modules: [], orgs: [] },
      });
      await bridge.waitForMessage('checkpoint:list', { timeout: 10_000 });
      await answerAll(page, 'checkpoint:list', 'checkpoint:list:response', { checkpoints: [] });
      await expect(
        page.getByTestId('fill-hero-card').getByRole('heading', { level: 1 }),
      ).toHaveText(`Fill ${DEV_SANDBOX.alias} with demo data`);

      expectNoViolations(await checkAccessibility(page));
    });

    test('Home with two scratch orgs and a sandbox of a kind unknown: why the first is offered, and the choice of another', async ({
      page,
    }) => {
      await navigateToModule(bridge, page, 'home', 'home-page', { theme });
      const scratch = { ...DEV_SANDBOX, orgType: 'Scratch' };
      await bridge.seedOrgs([
        scratch,
        { ...scratch, id: 'org-second', alias: 'second-scratch' },
        { ...DEV_SANDBOX, id: 'org-unread', alias: 'unread-sandbox' },
      ]);
      await sendExtensionMessage(page, {
        type: 'org:selected',
        id: 'selected-by-the-import',
        payload: { orgId: scratch.id },
      });
      await postedMessage(page, 'reports:audit', (m) => m.limit === 1);
      await answerAll(page, 'reports:audit', 'reports:audit:response', {
        entries: [],
        total: 0,
        offset: 0,
        facets: { modules: [], orgs: [] },
      });
      await bridge.waitForMessage('checkpoint:list', { timeout: 10_000 });
      await answerAll(page, 'checkpoint:list', 'checkpoint:list:response', { checkpoints: [] });
      const hero = page.getByTestId('fill-hero-card');
      await expect(hero.getByTestId('fill-org-why')).toContainText(
        `${DEV_SANDBOX.alias} comes first because it is the org selected.`,
      );
      await expect(hero.getByTestId('fill-org-left-out')).toBeVisible();
      await expect(hero.getByRole('combobox', { name: 'Org to fill' })).toBeVisible();

      expectNoViolations(await checkAccessibility(page));
    });

    test('Home after a fill of its one Developer Edition and a checkpoint: the line of state with Rewind… and Fill again', async ({
      page,
    }) => {
      await navigateToModule(bridge, page, 'home', 'home-page', { theme });
      await bridge.seedOrgs([{ ...DEV_SANDBOX, orgType: 'Developer' }]);
      const filledAt = Date.now() - 10 * 60_000;
      // The store's id, from this machine's clock as the take begins (UTC): the
      // hero orders the take and the fill by it, both on this machine's clock.
      const checkpointIdAt = (at: number): string => {
        const iso = new Date(at).toISOString();
        return `ck-${iso.slice(0, 10).replace(/-/g, '')}-${iso.slice(11, 19).replace(/:/g, '')}-a1b2`;
      };
      // The hero's read of the last run that wrote to the org.
      await postedMessage(page, 'reports:audit', (m) => m.limit === 1);
      await answerAll(page, 'reports:audit', 'reports:audit:response', {
        entries: [
          {
            id: 'e-seed',
            action: 'seed_execute',
            module: 'seed',
            orgId: DEV_SANDBOX.id,
            outcome: 'success',
            details: {},
            timestamp: new Date(filledAt).toISOString(),
          },
        ],
        total: 1,
        offset: 0,
        facets: { modules: ['seed'], orgs: [] },
      });
      await bridge.waitForMessage('checkpoint:list', { timeout: 10_000 });
      await answerAll(page, 'checkpoint:list', 'checkpoint:list:response', {
        checkpoints: [
          {
            checkpointId: checkpointIdAt(filledAt + 60_000),
            organizationId: '00Dxx0000001234AAA',
            checkpoint: {
              name: 'After CRM Starter',
              takenAt: new Date(filledAt + 60_000).toISOString(),
            },
            valid: true,
          },
        ],
      });
      const hero = page.getByTestId('home-rewind-hero');
      await expect(hero.getByRole('heading', { level: 1 })).toHaveText(
        new RegExp(`^Checkpoint of ${DEV_SANDBOX.alias} taken \\d+ minutes ago$`),
      );
      await expect(hero.getByRole('button', { name: 'Rewind…' })).toBeVisible();
      await expect(hero.getByRole('button', { name: 'Fill again' })).toBeVisible();

      expectNoViolations(await checkAccessibility(page));
    });

    test('Home after a sandbox refresh: bringing it back into service leads, its next step said, every module listed', async ({
      page,
    }) => {
      await navigateToModule(bridge, page, 'home', 'home-page', { theme, orgs: true });
      await expect
        .poll(() =>
          page.evaluate(() =>
            JSON.stringify(
              (window as unknown as Record<string, unknown[]>).__SANDFORGE_MESSAGES__ ?? [],
            ),
          ),
        )
        .toContain('recovery:status');
      const step = (id: string, status: string, reason: string) => ({ id, status, reason });
      await answerAll(page, 'recovery:status', 'recovery:status:response', {
        status: {
          orgId: MOCK_ORGS[1].id,
          alias: MOCK_ORGS[1].alias,
          tier: 'development',
          refresh: {
            detectedAt: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString(),
            evidence: 'connection',
            cachesForgotten: true,
          },
          steps: [
            step('refresh', 'done', 'refreshDetected'),
            step('users', 'todo', 'toDo'),
            step('masking', 'todo', 'toDo'),
            step('replay', 'notApplicable', 'noCheckpointBefore'),
            step('frozen', 'notApplicable', 'noManifest'),
            step('testersCheckpoint', 'todo', 'toDo'),
            step('deliverability', 'todo', 'toDo'),
            step('scheduledJobs', 'notApplicable', 'noInventoryBefore'),
            step('endpoints', 'todo', 'toDo'),
            step('handoff', 'todo', 'toDo'),
          ],
          beforeNextRefresh: [],
          done: 1,
          total: 7,
        },
      });
      const hero = page.getByTestId('home-after-refresh-hero');
      await expect(hero.getByRole('heading', { level: 1 })).toHaveText(
        `Bring ${MOCK_ORGS[1].alias} back into service`,
      );
      await expect(page.getByTestId('home-after-refresh-next')).toHaveText('Next step: Users');
      await expect(page.getByTestId('quick-actions-tile').getByRole('group')).toHaveCount(5);

      expectNoViolations(await checkAccessibility(page));
    });

    test('Home with a production org alone: the sandbox to add leads, with the two ways to connect it', async ({
      page,
    }) => {
      await navigateToModule(bridge, page, 'home', 'home-page', { theme });
      await bridge.seedOrgs([
        { ...MOCK_ORGS[0], id: 'org-live', alias: 'Live', orgType: 'Production' },
      ]);
      const hero = page.getByTestId('home-add-sandbox-hero');
      await expect(hero.getByRole('heading', { level: 1 })).toHaveText('Add the sandbox to fill');
      await expect(hero.getByTestId('home-add-sandbox-login-btn')).toBeVisible();
      // The org health, measured, in the KPI row.
      await bridge.waitForMessage('monitor:refresh', { timeout: 10_000 });
      await answerAll(page, 'monitor:refresh', 'monitor:data', {
        healthScore: 85,
        limits: [{ name: 'DailyApiRequests', max: 100, remaining: 45, usedPercent: 55 }],
      });
      await expect(page.getByTestId('home-org-health')).toContainText('85%');

      expectNoViolations(await checkAccessibility(page));
    });

    test('Home with an org of each kind, a sandbox marked Staging among them, each badge naming its type', async ({
      page,
    }) => {
      // Each kind fills its badge with its own colour: every one of them read
      // on every theme, with the type the pickers give it rather than PROD,
      // SBX, SCR or STG.
      await navigateToModule(bridge, page, 'home', 'home-page', { theme });
      await bridge.seedOrgs([
        MOCK_ORGS[0],
        { ...MOCK_ORGS[1], staging: true } as MockOrg,
        { ...MOCK_ORGS[0], id: 'org-live', alias: 'Live', orgType: 'Production' },
        { ...MOCK_ORGS[0], id: 'org-feature', alias: 'Feature', orgType: 'Scratch' },
      ]);
      await expect(page.getByTestId('health-tile').getByTestId('org-badge-type')).toHaveText([
        'SANDBOX',
        'STAGING',
        'PROD',
        'SCRATCH',
      ]);

      await expectReadable(page, theme);
    });

    test('Organizations with a scratch org past its date, said gone with what to do and no reconnect', async ({
      page,
    }) => {
      await navigateToModule(bridge, page, 'orgs', 'org-manager-page', { theme });
      await bridge.seedOrgs([
        {
          ...MOCK_ORGS[0],
          orgType: 'Scratch',
          status: 'expired',
          metadata: {
            apiVersion: '62.0',
            edition: 'Developer',
            features: [],
            expirationDate: '2020-01-31',
          },
        },
        MOCK_ORGS[1],
      ]);
      await expect(page.getByTestId(`org-scratch-expired-${MOCK_ORGS[0].id}`)).toBeVisible();
      await expect(page.getByTestId(`org-reconnect-${MOCK_ORGS[0].id}`)).toHaveCount(0);

      await expectReadable(page, theme);
    });

    test('Organizations edit dialog of a sandbox, offering to mark it Staging', async ({
      page,
    }) => {
      await navigateToModule(bridge, page, 'orgs', 'org-manager-page', { theme });
      // The dialog reads the colour the org was given, as every stored org has one.
      await bridge.seedOrgs(
        MOCK_ORGS.map((org) => ({
          ...org,
          appearance: { color: '#3B82F6', icon: 'cloud', position: 0 },
        })),
      );
      await page.getByText('Edit').first().click();
      await expect(page.getByTestId('edit-staging-input')).toBeVisible({ timeout: 10_000 });
      await page.getByTestId('edit-staging-input').check();

      await expectReadable(page, theme);
    });

    // Tailwind's preflight set the margin a modal <dialog> centres itself
    // with to 0: every dialog built on components/ui/Dialog opened stuck in
    // the panel's top-left corner, while the typed confirmations opened in
    // the middle. The Edit dialog stands for them all.
    test('Organizations edit dialog opens in the middle of the panel, not in its top-left corner', async ({
      page,
    }) => {
      await navigateToModule(bridge, page, 'orgs', 'org-manager-page', { theme });
      await bridge.seedOrgs(
        MOCK_ORGS.map((org) => ({
          ...org,
          appearance: { color: '#3B82F6', icon: 'cloud', position: 0 },
        })),
      );
      await page.getByText('Edit').first().click();
      const dialog = page.locator('dialog[open]');
      await expect(dialog).toBeVisible({ timeout: 10_000 });

      const box = await dialog.boundingBox();
      const viewport = page.viewportSize();
      if (box === null || viewport === null) throw new Error('the dialog or the page has no size');
      const left = box.x;
      const right = viewport.width - (box.x + box.width);
      const top = box.y;
      const bottom = viewport.height - (box.y + box.height);
      expect(left, 'room on its left').toBeGreaterThan(16);
      expect(
        Math.abs(left - right),
        `left ${String(left)}, right ${String(right)}`,
      ).toBeLessThanOrEqual(2);
      expect(top, 'room above it').toBeGreaterThan(16);
      expect(
        Math.abs(top - bottom),
        `top ${String(top)}, bottom ${String(bottom)}`,
      ).toBeLessThanOrEqual(2);
    });

    test('Organizations disconnect asking whether the org’s backups on this machine go with it', async ({
      page,
    }) => {
      await navigateToModule(bridge, page, 'orgs', 'org-manager-page', { theme, orgs: true });
      await page.getByText('Disconnect').first().click();
      await bridge.waitForMessage('backup:list', { timeout: 10_000 });
      await answerAll(page, 'backup:list', 'backup:list:result', {
        backups: [{ operationId: 'bk-1' }, { operationId: 'bk-2' }],
      });
      await expect(page.getByTestId('disconnect-delete-backups')).toBeVisible();

      const results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="danger-title"]'),
      ).toBeGreaterThan(0);
    });

    test('Forge page', async ({ page }) => {
      await navigateToModule(bridge, page, 'forge', 'forge-page', { theme, orgs: true });
      const results = await checkAccessibility(page);
      expectNoViolations(results);
    });

    test('Forge custom depth, capped at what discovery accepts, with the reason under it', async ({
      page,
    }) => {
      await navigateToModule(bridge, page, 'forge', 'forge-page', { theme, orgs: true });
      await page.getByTestId('forge-depth-custom').click();
      // The field went up to 20, and discovery refused anything past 10.
      const input = page.getByTestId('forge-depth-custom-input');
      await input.fill('15');
      await expect(input).toHaveValue('10');
      await expect(page.getByTestId('forge-depth-custom-hint')).toContainText('Up to 10 levels');
      expectNoViolations(await checkAccessibility(page));

      // 0 and decimals were passed on, and discovery refused them.
      await input.fill('2.5');
      await expect(input).toHaveAttribute('aria-invalid', 'true');
      await expect(page.getByTestId('forge-depth-custom-error')).toHaveText(
        'Enter a whole number from 1 to 10.',
      );
      const refused = await checkAccessibility(page);
      expectNoViolations(refused);
      expect(
        await contrastMeasuredIn(page, refused, '[data-testid="forge-depth-custom-error"]'),
      ).toBeGreaterThan(0);
      await input.blur();
      await expect(input).toHaveValue('10');
      await expect(page.getByTestId('forge-depth-custom-error')).toHaveCount(0);
    });

    test('Forge options keeping emails and phone numbers as they are, and the warning it gives', async ({
      page,
    }) => {
      await navigateToModule(bridge, page, 'forge', 'forge-page', { theme, orgs: true });
      const toggle = page.getByTestId('forge-keep-contact-points-toggle');
      await expect(toggle).not.toBeChecked();
      expectNoViolations(await checkAccessibility(page));

      await toggle.check({ force: true });
      await page.waitForSelector('[data-testid="forge-keep-contact-points-warning"]', {
        timeout: 10_000,
      });
      const results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(
        await contrastMeasuredIn(
          page,
          results,
          '[data-testid="forge-keep-contact-points-warning"]',
        ),
      ).toBeGreaterThan(0);
    });

    test('Forge record preview naming its root record, with what Anonymize PII masks and what becomes of emails and phones', async ({
      page,
    }) => {
      await navigateToModule(bridge, page, 'forge', 'forge-page', { theme, orgs: true });
      await page.getByTestId('forge-input-record').fill('003000000000001AAA');
      // The preview is asked for after a debounce, and asked again by a
      // second mount in development: every request is answered until the
      // line shows.
      await expect
        .poll(
          async () => {
            await answerAll(page, 'forge:preview', 'forge:preview:response', {
              objectApiName: 'Contact',
              objectLabel: 'Contact',
              recordId: '003000000000001AAA',
              fields: [
                { name: 'Name', value: 'Sample Person' },
                { name: 'Email', value: 'sample@example.invalid' },
                { name: 'MailingStreet', value: '1 Sample Street' },
              ],
              personalFields: [{ name: 'Email' }, { name: 'MailingStreet' }],
              totalFieldCount: 52,
            });
            return page.getByTestId('forge-root-record').isVisible();
          },
          { timeout: 10_000 },
        )
        .toBe(true);
      // An "Estimated Graph" box said 180000 records and 180.00 MB here: the
      // root object's whole table, for a clone of a few rows.
      await expect(page.getByTestId('forge-root-record')).toHaveText(
        'Root record · Contact · 52 fields',
      );
      await expect(page.getByText('180.00 MB')).toHaveCount(0);
      await expect(page.getByTestId('forge-pii-warning')).toContainText(
        'Names, birthdates and other personal fields go as they are; Anonymize PII masks those it finds.',
      );
      await expect(page.getByTestId('forge-anonymize-box')).toHaveAttribute(
        'data-checked',
        'false',
      );
      await page.getByTestId('forge-contact-points-default').scrollIntoViewIfNeeded();
      const results = await checkAccessibility(page);
      expectNoViolations(results);
      for (const testId of [
        'forge-root-record',
        'forge-pii-warning',
        'forge-anonymize-hint',
        'forge-contact-points-default',
      ]) {
        expect(
          await contrastMeasuredIn(page, results, `[data-testid="${testId}"]`),
          testId,
        ).toBeGreaterThan(0);
      }
    });

    test('Forge AI tab with no provider set up', async ({ page }) => {
      await navigateToModule(bridge, page, 'forge', 'forge-page', { theme, orgs: true });
      await page.getByTestId('forge-tab-ai').click();
      await page.waitForSelector('[data-testid="forge-ai-not-configured"]', { timeout: 10_000 });
      expectNoViolations(await checkAccessibility(page));
    });

    test('Forge AI tab with a checked draft, an edited one, and a refused one', async ({
      page,
    }) => {
      await navigateToModule(bridge, page, 'forge', 'forge-page', { theme, orgs: true, ai: true });
      await page.getByTestId('forge-tab-ai').click();
      await page.getByTestId('forge-input-ai').fill('Accounts in the energy industry');
      await page.getByTestId('forge-ai-draft-btn').click();
      await bridge.waitForMessage('ai:forge-plan', { timeout: 10_000 });
      await answerAll(page, 'ai:forge-plan', 'ai:forge-plan:response', {
        success: true,
        soql: FORGE_AI_DRAFT,
        explanation: 'Accounts whose industry is Energy',
        rootObject: 'Account',
        rootLabel: 'Account',
        fieldsChecked: 3,
        problems: [],
      });
      await page.waitForSelector('[data-testid="forge-ai-checked"]', { timeout: 10_000 });
      expectNoViolations(await checkAccessibility(page));

      await page.getByTestId('forge-ai-query').fill(`${FORGE_AI_DRAFT} AND Tier__c = 1`);
      await page.waitForSelector('[data-testid="forge-ai-stale"]', { timeout: 10_000 });
      expectNoViolations(await checkAccessibility(page));

      await page.getByTestId('forge-ai-recheck').click();
      await answerAll(page, 'ai:forge-plan', 'ai:forge-plan:response', {
        success: false,
        soql: `${FORGE_AI_DRAFT} AND Tier__c = 1`,
        rootObject: 'Account',
        rootLabel: 'Account',
        fieldsChecked: 4,
        problems: [{ kind: 'field-missing', object: 'Account', field: 'Tier__c' }],
      });
      await page.waitForSelector('[data-testid="forge-ai-problems"]', { timeout: 10_000 });
      expectNoViolations(await checkAccessibility(page));
    });

    test('Forge Template tab with a saved template applied', async ({ page }) => {
      await navigateToModule(bridge, page, 'forge', 'forge-page', { theme, orgs: true });
      await bridge.waitForMessage('forge:templates:list', { timeout: 10_000 });
      await answerAll(page, 'forge:templates:list', 'forge:templates:list:response', {
        templates: [FORGE_SAVED_TEMPLATE],
      });
      await page.getByTestId('forge-tab-template').click();
      await page.getByTestId(`forge-template-apply-${FORGE_SAVED_TEMPLATE.id}`).click();
      await page.waitForSelector('[data-testid="forge-template-applied"]', { timeout: 10_000 });
      expectNoViolations(await checkAccessibility(page));
    });

    test('Forge with a template applied, back on the Record tab: its choice of personal fields said on the form, then in Review with the fields it leaves', async ({
      page,
    }) => {
      await navigateToModule(bridge, page, 'forge', 'forge-page', { theme, orgs: true });
      await bridge.waitForMessage('forge:templates:list', { timeout: 10_000 });
      await answerAll(page, 'forge:templates:list', 'forge:templates:list:response', {
        templates: [
          {
            ...FORGE_SAVED_TEMPLATE,
            anonymization: {
              rules: FORGE_SAVED_TEMPLATE.anonymization.rules,
              fields: [{ objectApiName: 'Contact', fieldNames: ['LastName'] }],
            },
          },
        ],
      });
      await page.getByTestId('forge-tab-template').click();
      await page.getByTestId(`forge-template-apply-${FORGE_SAVED_TEMPLATE.id}`).click();
      await page.waitForSelector('[data-testid="forge-template-applied"]', { timeout: 10_000 });
      await expect(page.getByTestId('forge-template-choice')).toHaveCount(0);

      await page.getByTestId('forge-tab-record').click();
      await expect(page.getByTestId('forge-template-choice')).toContainText(
        `“${FORGE_SAVED_TEMPLATE.name}” still chooses the personal fields`,
      );
      await toMiddle(page, 'forge-template-choice');
      const form = await checkAccessibility(page);
      expectNoViolations(form);
      expect(
        await contrastMeasuredIn(page, form, '[data-testid="forge-template-choice"]'),
      ).toBeGreaterThan(0);

      await page.getByTestId('forge-input-record').fill(fakeId('003', 1));
      await page.getByTestId('forge-discover-btn').click();
      await page.waitForSelector('[data-testid="forge-discovery-loading"]', { timeout: 10_000 });
      const personal = ['FirstName', 'LastName', 'Email'];
      await answerAll(page, 'forge:discover', 'forge:discover:response', {
        graph: {
          ...FORGE_TWO_NODE_GRAPH,
          nodes: FORGE_TWO_NODE_GRAPH.nodes.map((node) =>
            node.objectApiName === 'Contact'
              ? { ...node, piiFields: personal, anonymizeFields: personal }
              : node,
          ),
        },
      });
      await page.getByTestId('forge-execute-btn').click();
      await page.getByTestId('forge-review').waitFor({ timeout: 10_000 });
      await expect(page.getByTestId('review-row-anonymization-summary')).toContainText(
        'Personal fields found: 3, anonymized: 1, 2 written as the source holds them.',
      );
      await page.getByTestId('tab-anonymization').click();
      await page.getByTestId('anonymization-as-read-list').locator('summary').click();
      await expect(page.getByTestId('anonymization-as-read-list')).toContainText(
        'Contact: FirstName, Email',
      );
      await toMiddle(page, 'anonymization-as-read');
      const review = await checkAccessibility(page);
      expectNoViolations(review);
      expect(
        await contrastMeasuredIn(page, review, '[data-testid="anonymization-as-read"]'),
      ).toBeGreaterThan(0);

      await page.getByTestId('anonymization-take-all').click();
      await expect(page.getByTestId('anonymization-as-read')).toHaveCount(0);
      await expect(page.getByTestId('review-row-anonymization-summary')).toContainText(
        '3 personal fields found, anonymized as the run writes them.',
      );
    });

    test('Forge Template tab saying why imported templates are not listed yet', async ({
      page,
    }) => {
      await navigateToModule(bridge, page, 'forge', 'forge-page', { theme, orgs: true });
      await bridge.waitForMessage('forge:templates:list', { timeout: 10_000 });
      await answerAll(page, 'forge:templates:list', 'forge:templates:list:response', {
        templates: [FORGE_SAVED_TEMPLATE],
        importNotMerged:
          "EROFS: read-only file system, open '/projects/qa/.sandforge/forge-templates.json'",
      });
      await page.getByTestId('forge-tab-template').click();
      await page.waitForSelector('[data-testid="forge-templates-import-not-merged"]', {
        timeout: 10_000,
      });
      expectNoViolations(await checkAccessibility(page));
    });

    test('Forge Template tab exporting a template, and refusing a file that holds none', async ({
      page,
    }) => {
      await navigateToModule(bridge, page, 'forge', 'forge-page', { theme, orgs: true });
      await bridge.waitForMessage('forge:templates:list', { timeout: 10_000 });
      await answerAll(page, 'forge:templates:list', 'forge:templates:list:response', {
        templates: [FORGE_SAVED_TEMPLATE],
      });
      await page.getByTestId('forge-tab-template').click();
      await page.getByTestId(`forge-template-export-${FORGE_SAVED_TEMPLATE.id}`).click();
      const saved = await bridge.waitForMessage('file:save', { timeout: 10_000 });
      expect(JSON.parse((saved.payload as { content: string }).content)).toEqual(
        FORGE_SAVED_TEMPLATE,
      );

      await page.getByTestId('forge-template-import-file').setInputFiles({
        name: 'not-a-template.json',
        mimeType: 'application/json',
        buffer: Buffer.from('{"id":"tpl-x"}'),
      });
      await expect(page.getByTestId('forge-template-import-refused')).toHaveText(
        'This file is not a SandForge template: name is missing or not valid.',
      );
      const refused = await checkAccessibility(page);
      expectNoViolations(refused);
      expect(
        await contrastMeasuredIn(page, refused, '[data-testid="forge-template-import-refused"]'),
      ).toBeGreaterThan(0);
    });

    test('Forge results saving the run as a template', async ({ page }) => {
      await navigateToModule(bridge, page, 'forge', 'forge-page', { theme, orgs: true });
      await page.getByTestId('forge-tab-soql').click();
      await page.getByTestId('forge-input-soql').fill(FORGE_AI_DRAFT);
      await page.getByTestId('forge-target-org').click();
      await page.getByTestId(`forge-target-org-option-${QA_SANDBOX.id}`).click();
      await page.getByTestId('forge-discover-btn').click();
      await page.waitForSelector('[data-testid="forge-discovery-loading"]', { timeout: 10_000 });
      await answerAll(page, 'forge:discover', 'forge:discover:response', {
        graph: FORGE_RUN_GRAPH,
      });
      await page.getByTestId('forge-execute-btn').click();
      await page.getByTestId('execute-button').click();
      await page.waitForSelector('[data-testid="forge-execution"]', { timeout: 10_000 });
      await answerAll(page, 'forge:execute', 'forge:execute:response', {
        result: {
          forgeId: 'forge-run-1',
          status: 'success',
          graph: FORGE_RUN_GRAPH,
          duration: 2_000,
          timestamp: '2026-09-01T08:00:00.000Z',
          idRemapCount: 1,
          createdCount: 1,
          readByObject: [{ objectApiName: 'Account', read: 1 }],
        },
      });
      await page.waitForSelector('[data-testid="forge-results"]', { timeout: 10_000 });

      await page.getByTestId('forge-save-template').click();
      await page.getByTestId('forge-save-template-submit').click();
      await page.waitForSelector('[data-testid="forge-save-template-name-error"]', {
        timeout: 10_000,
      });
      expectNoViolations(await checkAccessibility(page));

      await page.getByTestId('forge-save-template-name').fill('Energy accounts');
      await page.getByTestId('forge-save-template-submit').click();
      await bridge.waitForMessage('forge:templates:save', { timeout: 10_000 });
      await answerAll(page, 'forge:templates:save', 'forge:templates:save:response', {
        success: true,
      });
      await expect(page.getByTestId('forge-save-template-saved')).toContainText('Energy accounts');
      expectNoViolations(await checkAccessibility(page));
    });

    for (const [name, contactPoints] of [
      [
        'the emails and phone numbers the run neutralized',
        {
          neutralized: true,
          fields: [
            { objectApiName: 'Account', field: 'Phone', kind: 'phone', values: 1 },
            { objectApiName: 'Account', field: 'Billing_Email__c', kind: 'email', values: 1 },
          ],
          values: 2,
        },
      ],
      [
        'that the run kept the emails and phone numbers as read',
        { neutralized: false, fields: [], values: 0 },
      ],
      [
        'the records a format rule of the target refused under the first form',
        {
          neutralized: true,
          fields: [
            { objectApiName: 'Account', field: 'Phone', kind: 'phone', values: 1 },
            { objectApiName: 'Account', field: 'Billing_Email__c', kind: 'email', values: 1 },
          ],
          values: 2,
          refusedForms: [
            {
              objectApiName: 'Account',
              field: 'Billing_Email__c',
              kind: 'email',
              otherForm: 1,
              withoutField: 0,
            },
            {
              objectApiName: 'Account',
              field: 'Phone',
              kind: 'phone',
              otherForm: 0,
              withoutField: 1,
            },
          ],
        },
      ],
    ] as const) {
      test(`Forge results saying ${name}`, async ({ page }) => {
        await startForgeRun(bridge, page, theme, FORGE_RUN_GRAPH);
        await answerAll(page, 'forge:execute', 'forge:execute:response', {
          result: {
            forgeId: 'forge-run-contact-points',
            status: 'success',
            graph: FORGE_RUN_GRAPH,
            duration: 2_000,
            timestamp: '2026-09-01T08:00:00.000Z',
            idRemapCount: 1,
            createdCount: 1,
            readByObject: [{ objectApiName: 'Account', read: 1 }],
            contactPoints,
          },
        });
        await openRunDetail(page);
        await page.waitForSelector('[data-testid="forge-results-contact-points"]', {
          timeout: 10_000,
        });
        const results = await checkAccessibility(page);
        expectNoViolations(results);
        expect(
          await contrastMeasuredIn(page, results, '[data-testid="forge-results-contact-points"]'),
        ).toBeGreaterThan(0);
      });
    }

    test('Forge results of a stopped run, offering to take it up where it stopped', async ({
      page,
    }) => {
      await navigateToModule(bridge, page, 'forge', 'forge-page', { theme, orgs: true });
      await page.getByTestId('forge-tab-soql').click();
      await page.getByTestId('forge-input-soql').fill(FORGE_AI_DRAFT);
      await page.getByTestId('forge-target-org').click();
      await page.getByTestId(`forge-target-org-option-${QA_SANDBOX.id}`).click();
      await page.getByTestId('forge-discover-btn').click();
      await page.waitForSelector('[data-testid="forge-discovery-loading"]', { timeout: 10_000 });
      await answerAll(page, 'forge:discover', 'forge:discover:response', {
        graph: FORGE_RUN_GRAPH,
      });
      await page.getByTestId('forge-execute-btn').click();
      await page.getByTestId('execute-button').click();
      await page.waitForSelector('[data-testid="forge-execution"]', { timeout: 10_000 });
      await answerAll(page, 'forge:execute', 'forge:execute:response', {
        result: {
          forgeId: 'forge-run-stopped',
          status: 'partial',
          cancelled: true,
          resumable: true,
          graph: FORGE_RUN_GRAPH,
          duration: 2_000,
          timestamp: '2026-09-01T08:00:00.000Z',
          idRemapCount: 1,
          createdCount: 1,
          readByObject: [{ objectApiName: 'Account', read: 1 }],
          errors: [],
        },
      });
      await page.waitForSelector('[data-testid="forge-resume"]', { timeout: 10_000 });
      await expect(page.getByTestId('forge-resume-hint')).toBeVisible();
      const results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="forge-resume-hint"]'),
      ).toBeGreaterThan(0);
    });

    test('Forge results of a run whose ids are in its journal, saying where they are and saving its Id map from there', async ({
      page,
    }) => {
      await navigateToModule(bridge, page, 'forge', 'forge-page', { theme, orgs: true });
      await page.getByTestId('forge-tab-soql').click();
      await page.getByTestId('forge-input-soql').fill(FORGE_AI_DRAFT);
      await page.getByTestId('forge-target-org').click();
      await page.getByTestId(`forge-target-org-option-${QA_SANDBOX.id}`).click();
      await page.getByTestId('forge-discover-btn').click();
      await page.waitForSelector('[data-testid="forge-discovery-loading"]', { timeout: 10_000 });
      await answerAll(page, 'forge:discover', 'forge:discover:response', {
        graph: FORGE_RUN_GRAPH,
      });
      await page.getByTestId('forge-execute-btn').click();
      await page.getByTestId('execute-button').click();
      await page.waitForSelector('[data-testid="forge-execution"]', { timeout: 10_000 });
      await answerAll(page, 'forge:execute', 'forge:execute:response', {
        result: {
          forgeId: 'forge-run-journal',
          status: 'success',
          graph: FORGE_RUN_GRAPH,
          duration: 2_000,
          timestamp: '2026-09-01T08:00:00.000Z',
          idRemapCount: 60_000,
          idRemapTable: {},
          idRemapExisting: [],
          idRemapCreated: [],
          idRemapByObject: [{ objectApiName: 'Account', created: 60_000, linked: 0 }],
          createdCount: 60_000,
          remapInJournal: true,
          journalId: 'forge-run-1',
          journalPart: 0,
          readByObject: [{ objectApiName: 'Account', read: 60_000 }],
          errors: [],
        },
      });
      await openRunDetail(page);
      await page.waitForSelector('[data-testid="forge-id-mapping-journal"]', { timeout: 10_000 });
      // Folded under Export…, with the other saves of the results.
      await page.getByTestId('forge-results-export').click();
      await expect(page.getByTestId('forge-save-id-map-journal')).toBeVisible();
      const results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="forge-id-mapping-journal"]'),
      ).toBeGreaterThan(0);
    });

    test('Forge History saying the journal of a run is gone, and offering it no removal', async ({
      page,
    }) => {
      await navigateToModule(bridge, page, 'forge', 'forge-page', { theme, orgs: true });
      await bridge.waitForMessage('forge:history:list', { timeout: 10_000 });
      await answerAll(page, 'forge:history:list', 'forge:history:list:response', {
        history: [
          {
            ...FORGE_REMOVABLE_RUN,
            forgeId: 'forge-run-journal-gone',
            idRemapTable: {},
            idRemapExisting: [],
            idRemapCreated: [],
            idRemapByObject: [{ objectApiName: 'Account', created: 60_000, linked: 0 }],
            createdCount: 60_000,
            remapInJournal: true,
            journalId: 'forge-run-1',
            journalPart: 0,
            journalGone: true,
          },
        ],
      });
      await page
        .getByTestId('forge-history-journal-gone-forge-run-journal-gone')
        .waitFor({ timeout: 10_000 });
      await expect(page.getByTestId('forge-history-remove-forge-run-journal-gone')).toHaveCount(0);
      const results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(
        await contrastMeasuredIn(
          page,
          results,
          '[data-testid="forge-history-journal-gone-forge-run-journal-gone"]',
        ),
      ).toBeGreaterThan(0);
    });

    test('Forge results naming the objects the run could not read', async ({ page }) => {
      await navigateToModule(bridge, page, 'forge', 'forge-page', { theme, orgs: true });
      await page.getByTestId('forge-tab-soql').click();
      await page.getByTestId('forge-input-soql').fill(FORGE_AI_DRAFT);
      await page.getByTestId('forge-target-org').click();
      await page.getByTestId(`forge-target-org-option-${QA_SANDBOX.id}`).click();
      await page.getByTestId('forge-discover-btn').click();
      await page.waitForSelector('[data-testid="forge-discovery-loading"]', { timeout: 10_000 });
      await answerAll(page, 'forge:discover', 'forge:discover:response', {
        graph: FORGE_RUN_GRAPH,
      });
      await page.getByTestId('forge-execute-btn').click();
      await page.getByTestId('execute-button').click();
      await page.waitForSelector('[data-testid="forge-execution"]', { timeout: 10_000 });
      await answerAll(page, 'forge:execute', 'forge:execute:response', {
        result: {
          forgeId: 'forge-run-unread',
          status: 'partial',
          graph: FORGE_RUN_GRAPH,
          duration: 2_000,
          timestamp: '2026-09-01T08:00:00.000Z',
          idRemapCount: 1,
          createdCount: 1,
          readByObject: [{ objectApiName: 'Account', read: 1 }],
          failedReads: ['Contact'],
          errors: [
            {
              objectApiName: 'Contact',
              stage: 'query',
              failedCount: 0,
              attemptedCount: 0,
              samples: [
                {
                  recordSummary: '(stage failed before insert)',
                  messages: ["No such column 'Region__c' on entity 'Contact'."],
                },
              ],
            },
          ],
        },
      });
      await page.waitForSelector('[data-testid="forge-results-read-failed"]', { timeout: 10_000 });
      const results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="forge-results-read-failed"]'),
      ).toBeGreaterThan(0);
    });

    test('Forge results listing an object the run added, and the empty tables in one line', async ({
      page,
    }) => {
      /** A node discovery left out: an empty table, unless it could not count it. */
      const leftOut = (objectApiName: string, errors: string[] = []) => ({
        ...FORGE_RUN_GRAPH.nodes[0],
        objectApiName,
        recordCount: 0,
        status: errors.length > 0 ? 'error' : 'idle',
        included: false,
        errors,
      });
      const graph = {
        ...FORGE_RUN_GRAPH,
        nodes: [
          ...FORGE_RUN_GRAPH.nodes,
          leftOut('Lead'),
          leftOut('Asset'),
          leftOut('EmailStatus', [
            'Record count unavailable: INVALID_TYPE_FOR_OPERATION: entity type EmailStatus does not support query',
          ]),
        ],
      };
      await navigateToModule(bridge, page, 'forge', 'forge-page', { theme, orgs: true });
      await page.getByTestId('forge-tab-soql').click();
      await page.getByTestId('forge-input-soql').fill(FORGE_AI_DRAFT);
      await page.getByTestId('forge-target-org').click();
      await page.getByTestId(`forge-target-org-option-${QA_SANDBOX.id}`).click();
      await page.getByTestId('forge-discover-btn').click();
      await page.waitForSelector('[data-testid="forge-discovery-loading"]', { timeout: 10_000 });
      await answerAll(page, 'forge:discover', 'forge:discover:response', { graph });
      await page.getByTestId('forge-execute-btn').click();
      await page.getByTestId('execute-button').click();
      await page.waitForSelector('[data-testid="forge-execution"]', { timeout: 10_000 });
      await answerAll(page, 'forge:execute', 'forge:execute:response', {
        result: {
          forgeId: 'forge-run-beyond',
          status: 'success',
          graph,
          duration: 2_000,
          timestamp: '2026-09-01T08:00:00.000Z',
          idRemapCount: 3,
          createdCount: 3,
          readByObject: [
            { objectApiName: 'Account', read: 1 },
            { objectApiName: 'ProductSellingModelOption', read: 2 },
          ],
        },
      });
      await page.waitForSelector('[data-testid="forge-results-empty-tables"]', { timeout: 10_000 });
      const table = page.getByTestId('forge-results-table');
      await expect(table).toContainText('ProductSellingModelOption');
      await expect(table).toContainText('Record count unavailable');
      await expect(table).not.toContainText('Lead');
      const results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="forge-results-empty-tables"]'),
      ).toBeGreaterThan(0);
    });

    test('Forge finishing a run after its last object, then the results its later answer carries', async ({
      page,
    }) => {
      const request = await startForgeRun(bridge, page, theme);
      await forgeProgress(page, request, 'Account', 'done');
      await forgeProgress(page, request, 'Contact', 'done');

      // Every object has settled and the run goes on: its statuses, its
      // write dates and its files come after its last object.
      await expect(page.getByTestId('forge-execution-status')).toHaveText('FINISHING...');
      await page.getByTestId('forge-execution-finishing').waitFor({ timeout: 10_000 });
      const finishing = await checkAccessibility(page);
      expectNoViolations(finishing);
      expect(
        await contrastMeasuredIn(page, finishing, '[data-testid="forge-execution-finishing"]'),
      ).toBeGreaterThan(0);

      // A second later: the screen that used to take the answer had left.
      await page.waitForTimeout(1_000);
      await sendExtensionMessage(page, {
        type: 'forge:execute:response',
        id: 'resp-forge-late',
        correlationId: request,
        payload: {
          result: {
            forgeId: 'forge-run-late',
            status: 'success',
            graph: FORGE_TWO_NODE_GRAPH,
            duration: 9_000,
            timestamp: '2026-09-01T08:00:00.000Z',
            idRemapCount: 4,
            createdCount: 4,
            idRemapTable: {
              [fakeId('001', 1, 'SRC')]: fakeId('001', 1),
              [fakeId('003', 1, 'SRC')]: fakeId('003', 1),
              [fakeId('003', 2, 'SRC')]: fakeId('003', 2),
              [fakeId('0jM', 1, 'SRC')]: fakeId('0jM', 1),
            },
            readByObject: [
              { objectApiName: 'Account', read: 1 },
              { objectApiName: 'Contact', read: 2 },
              { objectApiName: 'ProductSellingModelOption', read: 1 },
            ],
          },
          operationId: 'forge-execute-1',
        },
      });

      await page.waitForSelector('[data-testid="forge-results"]', { timeout: 10_000 });
      await expect(page.getByTestId('kpi-value').first()).toHaveText('4');
      await expect(page.getByTestId('forge-results-table')).toContainText(
        'ProductSellingModelOption',
      );
      await expect(page.getByTestId('forge-id-mapping-row')).toHaveCount(4);
      expectNoViolations(await checkAccessibility(page));
    });

    test('Forge results retrying what failed, and the retry they send', async ({ page }) => {
      const request = await startForgeRun(bridge, page, theme);
      await forgeProgress(page, request, 'Account', 'done');
      await forgeProgress(page, request, 'Contact', 'error');
      await sendExtensionMessage(page, {
        type: 'forge:execute:response',
        id: 'resp-forge-partial',
        correlationId: request,
        payload: {
          result: {
            forgeId: 'forge-run-partial',
            status: 'partial',
            graph: FORGE_TWO_NODE_GRAPH,
            duration: 3_000,
            timestamp: '2026-09-01T08:00:00.000Z',
            idRemapCount: 1,
            createdCount: 1,
            idRemapTable: { [fakeId('001', 1, 'SRC')]: fakeId('001', 1) },
            readByObject: [
              { objectApiName: 'Account', read: 1 },
              { objectApiName: 'Contact', read: 2 },
            ],
            errors: [
              {
                objectApiName: 'Contact',
                stage: 'insert',
                failedCount: 2,
                attemptedCount: 2,
                samples: [
                  {
                    recordSummary: 'LastName=Doe',
                    messages: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: Region is required'],
                  },
                ],
              },
            ],
          },
          operationId: 'forge-execute-1',
        },
      });
      await page.getByTestId('forge-retry-failed-hint').waitFor({ timeout: 10_000 });
      const results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="forge-retry-failed-hint"]'),
      ).toBeGreaterThan(0);

      await page.getByTestId('forge-retry-failed').click();

      await page.waitForSelector('[data-testid="forge-execution"]', { timeout: 10_000 });
      const runs = await bridge.getMessages('forge:execute');
      expect(runs).toHaveLength(2);
      const retry = runs[1].payload as {
        retryOf?: string;
        graph: { nodes: Array<{ status: string }> };
      };
      expect(retry.retryOf).toBe('forge-run-partial');
      expect(retry.graph.nodes.map((n) => n.status)).toEqual(['idle', 'idle']);
      await expect(page.getByTestId('forge-execution-status')).toHaveText('FORGING...');

      // Cancelled at the gate, the retry wrote nothing: back to the results it
      // was started from, which still offer it, with why it stopped.
      await sendExtensionMessage(page, {
        type: 'forge:execute:error',
        id: 'err-forge-retry-gate',
        correlationId: String(runs[1].id),
        payload: {
          message: 'Forge execution was cancelled at the confirmation of what the target org runs.',
          code: 'AUTOMATION_DECLINED',
          retryable: true,
          gate: { code: 'AUTOMATION_DECLINED' },
        },
      });
      await page.getByTestId('forge-run-gate-notice').waitFor({ timeout: 10_000 });
      await expect(page.getByTestId('forge-results')).toBeVisible();
      await expect(page.getByTestId('forge-retry-failed')).toBeVisible();
      const stopped = await checkAccessibility(page);
      expectNoViolations(stopped);
      expect(
        await contrastMeasuredIn(page, stopped, '[data-testid="forge-run-gate-notice"]'),
      ).toBeGreaterThan(0);
    });

    test('Forge results acting on the run: opening a record, retrying, removing its records', async ({
      page,
    }) => {
      await startForgeRun(bridge, page, theme, FORGE_RUN_GRAPH);
      const acted = { ...FORGE_REMOVABLE_RUN, forgeId: 'forge-run-acted' };
      await answerAll(page, 'forge:execute', 'forge:execute:response', {
        result: {
          ...acted,
          readByObject: [{ objectApiName: 'Account', read: 1 }],
          errors: [
            {
              objectApiName: 'Invoice__c',
              stage: 'scope',
              failedCount: 0,
              attemptedCount: 0,
              skipped: true,
              samples: [
                {
                  recordSummary: '(node-level skip)',
                  messages: ['Object is not createable on target org'],
                },
              ],
            },
            {
              objectApiName: 'Contact',
              stage: 'insert',
              failedCount: 1,
              attemptedCount: 3,
              samples: [
                {
                  recordSummary: 'LastName=Doe',
                  messages: ['REQUIRED_FIELD_MISSING: Required fields are missing: [AccountId]'],
                },
              ],
            },
          ],
        },
      });
      await page.waitForSelector('[data-testid="forge-results"]', { timeout: 10_000 });
      await openRunDetail(page);
      await expect(page.getByTestId('forge-id-mapping-open').first()).toBeVisible();
      await page.getByTestId('forge-results-export').click();
      await expect(page.getByTestId('forge-save-id-map')).toBeVisible();
      await expect(page.getByTestId('forge-retry-parents')).toBeVisible();
      await expect(page.getByTestId('forge-results-remove')).toBeVisible();
      // The target as the run filled it, offered as a checkpoint: scanned with the rest.
      await expect(page.getByTestId('forge-results-checkpoint-now')).toContainText(
        `keep ${QA_SANDBOX.alias} as it is now`,
      );
      expectNoViolations(await checkAccessibility(page));

      await page.getByTestId('forge-id-mapping-open').first().click();
      await bridge.waitForMessage('forge:open-record', { timeout: 10_000 });
      await answerAll(page, 'forge:open-record', 'forge:open-record:response', {
        status: 'error',
        message: 'VS Code did not open the page.',
      });
      await expect(page.getByTestId('forge-id-mapping-open-status')).toContainText(
        'VS Code did not open the page.',
      );
      expectNoViolations(await checkAccessibility(page));

      await page.getByTestId('forge-results-remove').click();
      await page
        .getByRole('dialog', { name: `Delete this run's records from ${QA_SANDBOX.alias}` })
        .waitFor({ state: 'visible', timeout: 5000 });
      expectNoViolations(await checkAccessibility(page));

      await page.getByTestId('danger-input').fill(QA_SANDBOX.alias);
      await page.getByTestId('danger-confirm-btn').click();
      await bridge.waitForMessage('forge:undo', { timeout: 10_000 });
      // The results read the run back from the history once the removal has
      // answered, a render later, and offer nothing until that read answers.
      // The form asked for the history as the page opened: waiting for "a"
      // history read returned that one at once, and under load the results'
      // own read was posted after every read there was had been answered.
      const historyReads = (await bridge.getMessages('forge:history:list')).length;
      await answerAll(page, 'forge:undo', 'forge:undo:response', {
        result: { ...FORGE_REMOVAL_RESULT, forgeId: acted.forgeId },
        operationId: 'forge-undo-1',
      });
      await expect
        .poll(async () => (await bridge.getMessages('forge:history:list')).length)
        .toBeGreaterThan(historyReads);
      await answerAll(page, 'forge:history:list', 'forge:history:list:response', {
        history: [{ ...FORGE_PARTLY_REMOVED_RUN, forgeId: acted.forgeId }],
      });
      await expect(page.getByTestId('forge-results-remove')).toHaveText(
        "Delete what is left of this run's records",
      );
      await expect(page.getByTestId('forge-removal-result')).toBeVisible();
      await expect(page.getByTestId('forge-retry-failed')).toHaveCount(0);
      expectNoViolations(await checkAccessibility(page));
    });

    test('Forge results saying what Records per object stopped, opening the record cloned, a removal under way with its Stop, and what it did not look for', async ({
      page,
    }) => {
      await startForgeRun(bridge, page, theme, FORGE_RUN_GRAPH);
      const capped = { ...FORGE_REMOVABLE_RUN, forgeId: 'forge-run-capped' };
      await answerAll(page, 'forge:execute', 'forge:execute:response', {
        result: {
          ...capped,
          readByObject: [{ objectApiName: 'Account', read: 1 }],
          cappedObjects: { perObject: 100, objects: ['Case', 'Contact'] },
        },
      });
      await page.waitForSelector('[data-testid="forge-results"]', { timeout: 10_000 });
      await expect(page.getByTestId('forge-results-capped')).toContainText(
        'Stopped at 100 per object: Case, Contact.',
      );
      await expect(page.getByTestId('forge-results-open-root-btn')).toHaveText(
        `Open the Account cloned in ${QA_SANDBOX.alias}`,
      );
      const shown = await checkAccessibility(page);
      expectNoViolations(shown);
      expect(
        await contrastMeasuredIn(page, shown, '[data-testid="forge-results-capped"]'),
      ).toBeGreaterThan(0);

      await page.getByTestId('forge-results-remove').click();
      await page
        .getByRole('dialog', { name: `Delete this run's records from ${QA_SANDBOX.alias}` })
        .waitFor({ state: 'visible', timeout: 5000 });
      await page.getByTestId('danger-input').fill(QA_SANDBOX.alias);
      await page.getByTestId('danger-confirm-btn').click();
      const removal = await bridge.waitForMessage('forge:undo', { timeout: 10_000 });
      await expect(page.getByTestId('forge-results-removing-stop')).toBeVisible();
      expectNoViolations(await checkAccessibility(page));

      // The removal runs under the request's id, which the Stop names.
      await page.getByTestId('forge-results-removing-stop').click();
      const abort = await bridge.waitForMessage('execution:abort', { timeout: 10_000 });
      expect(abort.payload).toEqual({ operationId: removal.id });
      await expect(page.getByTestId('forge-results-removing')).toContainText('Stopping');
      expectNoViolations(await checkAccessibility(page));

      await answerAll(page, 'forge:undo', 'forge:undo:response', {
        result: {
          ...FORGE_REMOVAL_RESULT,
          forgeId: capped.forgeId,
          status: 'cancelled',
          mayHaveBeenWritten: 3,
          notLookedFor: { notJournaled: 2, callsAfterRemoval: 1 },
        },
        operationId: String(removal.id),
      });
      await expect(page.getByTestId('forge-removal-not-journaled')).toBeVisible();
      await expect(page.getByTestId('forge-removal-calls-not-looked-for')).toBeVisible();
      const said = await checkAccessibility(page);
      expectNoViolations(said);
      expect(
        await contrastMeasuredIn(page, said, '[data-testid="forge-removal-calls-not-looked-for"]'),
      ).toBeGreaterThan(0);
      expect(
        await contrastMeasuredIn(page, said, '[data-testid="forge-removal-not-journaled"]'),
      ).toBeGreaterThan(0);
    });

    test('Forge Review of one record’s graph: its counts the source tables’, the gaps no decision answers beside Execute and its question, and anonymization turned on from its tab', async ({
      page,
    }) => {
      await navigateToModule(bridge, page, 'forge', 'forge-page', { theme, orgs: true });
      await page.getByTestId('forge-input-record').fill(fakeId('001', 1));
      await expect(page.getByTestId('forge-record-limit-smart-hint')).toContainText(
        'reads only what the record reaches',
      );
      await page.getByTestId('forge-target-org').click();
      await page.getByTestId(`forge-target-org-option-${QA_SANDBOX.id}`).click();
      await page.getByTestId('forge-discover-btn').click();
      await page.waitForSelector('[data-testid="forge-discovery-loading"]', { timeout: 10_000 });
      await answerAll(page, 'forge:discover', 'forge:discover:response', {
        graph: {
          ...FORGE_TWO_NODE_GRAPH,
          nodes: FORGE_TWO_NODE_GRAPH.nodes.map((node) =>
            node.objectApiName === 'Contact' ? { ...node, piiFields: ['Email'] } : node,
          ),
        },
      });
      await expect(page.getByTestId('stat-source-tables')).toBeVisible();
      await toMiddle(page, 'stat-source-tables');
      const discovered = await checkAccessibility(page);
      expectNoViolations(discovered);
      expect(
        await contrastMeasuredIn(page, discovered, '[data-testid="stat-source-tables"]'),
      ).toBeGreaterThan(0);

      await page.getByTestId('forge-execute-btn').click();
      await page.getByTestId('forge-review').waitFor({ timeout: 10_000 });
      // The Plan line says its counts are the source tables'; the row, open,
      // says why.
      await expect(page.getByTestId('forge-preview-clone')).toContainText('in the source tables');
      await page.getByTestId('tab-plan').click();
      await expect(page.getByTestId('forge-preview-source-tables')).toBeVisible();
      await page.getByTestId('tab-plan').click();
      await answerGapsRead(bridge, page, [FORGE_GAPS[1]]);
      await expect(page.getByTestId('forge-gaps-undecided')).toContainText(
        '1 gap will refuse rows',
      );
      await toMiddle(page, 'forge-gaps-undecided');
      const undecided = await checkAccessibility(page);
      expectNoViolations(undecided);
      expect(
        await contrastMeasuredIn(page, undecided, '[data-testid="forge-gaps-undecided"]'),
      ).toBeGreaterThan(0);

      await page.getByTestId('execute-button').click();
      await page
        .getByRole('dialog', { name: '1 gap will refuse rows' })
        .waitFor({ state: 'visible', timeout: 5000 });
      expectNoViolations(await checkAccessibility(page));
      await page.getByTestId('forge-gaps-ask-decide').click();
      await expect(page.getByTestId('tab-gaps')).toHaveAttribute('aria-expanded', 'true');
      await expect(page.getByTestId('tab-gaps')).toBeFocused();
      expect(await bridge.getMessages('forge:execute')).toHaveLength(0);

      await page.getByTestId('tab-anonymization').click();
      await expect(page.getByTestId('anonymization-off')).toBeVisible();
      expectNoViolations(await checkAccessibility(page));
      await page.getByTestId('anonymization-switch').check();
      await expect(page.getByTestId('anonymization-preset-select')).toBeVisible();
      expectNoViolations(await checkAccessibility(page));

      // The texts that read as names, once the classification of the same org is read.
      await answerAll(page, 'forge:classification:request', 'forge:classification:response', {
        objects: [],
        requests: 1,
        refused: [],
      });
      await expect(page.getByTestId('texts-like-names-reading')).toBeVisible();
      await answerAll(page, 'forge:texts-like-names:request', 'forge:texts-like-names:response', {
        rowsMost: 200,
        objects: [
          {
            objectApiName: 'Contact',
            rows: 200,
            fields: [{ fieldApiName: 'Referred_By__c', count: 12 }],
          },
        ],
        requests: 2,
        refused: [{ objectApiName: 'Account', message: 'INSUFFICIENT_ACCESS' }],
        notRead: [],
      });
      await expect(page.getByTestId('texts-like-names-Contact.Referred_By__c')).toContainText(
        '12 of 200 rows read',
      );
      await expect(page.getByTestId('tab-anonymization')).toContainText('To read');
      await toMiddle(page, 'texts-like-names');
      const names = await checkAccessibility(page);
      expectNoViolations(names);
      expect(
        await contrastMeasuredIn(page, names, '[data-testid="texts-like-names"]'),
      ).toBeGreaterThan(0);
    });

    test('Forge results verifying what the run wrote: asked, read, and the verdict with what it found', async ({
      page,
    }) => {
      await startForgeRun(bridge, page, theme, FORGE_RUN_GRAPH);
      const written = { ...FORGE_REMOVABLE_RUN, forgeId: 'forge-run-verified' };
      await answerAll(page, 'forge:execute', 'forge:execute:response', { result: written });
      await page.waitForSelector('[data-testid="forge-results"]', { timeout: 10_000 });
      await expect(page.getByTestId('forge-results-verify-run')).toHaveText(
        'Verify what this run wrote',
      );
      expectNoViolations(await checkAccessibility(page));

      await page.getByTestId('forge-results-verify-run').click();
      const asked = await bridge.waitForMessage('forge:verify:request', { timeout: 10_000 });
      expect(asked.payload).toEqual({ forgeId: written.forgeId });
      await expect(page.getByTestId('forge-results-verifying')).toBeVisible();
      expectNoViolations(await checkAccessibility(page));

      await answerAll(page, 'forge:verify:request', 'forge:verify:response', {
        verification: FORGE_VERIFICATION,
      });
      await page.getByTestId('forge-verification').waitFor({ timeout: 10_000 });
      await expect(page.getByTestId('forge-verification-changed')).toBeVisible();
      const partial = await checkAccessibility(page);
      expectNoViolations(partial);
      expect(
        await contrastMeasuredIn(page, partial, '[data-testid="forge-verification"]'),
      ).toBeGreaterThan(0);

      // Verified, said in the colour of success.
      await page.getByTestId('forge-results-verify-run').click();
      await expect(page.getByTestId('forge-results-verifying')).toBeVisible();
      await answerAll(page, 'forge:verify:request', 'forge:verify:response', {
        verification: {
          ...FORGE_VERIFICATION,
          verdict: 'verified',
          objects: [FORGE_VERIFICATION.objects[2]],
        },
      });
      await expect(page.getByTestId('forge-verification-verdict')).toContainText('Verified');
      const verified = await checkAccessibility(page);
      expectNoViolations(verified);
      expect(
        await contrastMeasuredIn(page, verified, '[data-testid="forge-verification-verdict"]'),
      ).toBeGreaterThan(0);
    });

    test('Forge results verifying the values of a run that anonymized: what is left, and its attestation', async ({
      page,
    }) => {
      await startForgeRun(bridge, page, theme, FORGE_RUN_GRAPH);
      const written = {
        ...FORGE_REMOVABLE_RUN,
        forgeId: 'forge-run-anonymized',
        config: { ...FORGE_REMOVABLE_RUN.config, anonymizePII: true },
      };
      await answerAll(page, 'forge:execute', 'forge:execute:response', { result: written });
      await page.waitForSelector('[data-testid="forge-results"]', { timeout: 10_000 });
      await expect(page.getByTestId('forge-results-masking-run')).toHaveText('Verify the values');

      await page.getByTestId('forge-results-masking-run').click();
      const asked = await bridge.waitForMessage('forge:verify-masking:request', {
        timeout: 10_000,
      });
      expect(asked.payload).toEqual({ forgeId: written.forgeId });
      await expect(page.getByTestId('forge-results-masking-verifying')).toBeVisible();
      expectNoViolations(await checkAccessibility(page));

      await answerAll(page, 'forge:verify-masking:request', 'forge:verify-masking:response', {
        verification: valuesLeftOf(written.forgeId),
      });
      await expect(page.getByTestId('masking-verify-verdict')).toContainText('Values left');
      await expect(page.getByTestId('masking-verify-source-apart')).toBeVisible();
      await toMiddle(page, 'masking-verify-verdict');
      const left = await checkAccessibility(page);
      expectNoViolations(left);
      expect(
        await contrastMeasuredIn(page, left, '[data-testid="masking-verify-verdict"]'),
      ).toBeGreaterThan(0);
      expect(
        await contrastMeasuredIn(page, left, '[data-testid="masking-verify-source-apart"]'),
      ).toBeGreaterThan(0);
    });

    test('The past runs of Forge, one that anonymized: its values verified from its line, and what an earlier verification found', async ({
      page,
    }) => {
      const run = {
        ...FORGE_REMOVABLE_RUN,
        forgeId: 'forge-run-anonymized',
        config: { ...FORGE_REMOVABLE_RUN.config, anonymizePII: true },
        maskingVerification: valuesLeftOf('forge-run-anonymized'),
      };
      await openForgeHistory(bridge, page, theme, run);
      const line = page.getByTestId(`forge-history-entry-${run.forgeId}`);
      await expect(line.getByTestId('forge-results-masking-run')).toHaveText(
        'Verify the values again',
      );
      // Folded under its date, then opened.
      await expect(line.getByTestId('masking-verify-verdict')).toBeHidden();
      expectNoViolations(await checkAccessibility(page));
      await line.getByTestId('forge-results-masking-found').locator('summary').click();
      await expect(line.getByTestId('masking-verify-verdict')).toContainText('Values left');
      await expect(line.getByTestId('masking-verify-export-md')).toBeVisible();
      expectNoViolations(await checkAccessibility(page));

      await line.getByTestId('forge-results-masking-run').click();
      const asked = await bridge.waitForMessage('forge:verify-masking:request', {
        timeout: 10_000,
      });
      expect(asked.payload).toEqual({ forgeId: run.forgeId });
      await answerAll(page, 'forge:verify-masking:request', 'forge:verify-masking:response', {
        verification: valuesLeftOf(run.forgeId),
      });
      await expect(line.getByTestId('masking-verify-verdict')).toBeVisible();
    });

    test('Forge results telling the notes of the run from its errors, each with what it means', async ({
      page,
    }) => {
      const request = await startForgeRun(bridge, page, theme);
      await forgeProgress(page, request, 'Account', 'done');
      await forgeProgress(page, request, 'Contact', 'error');
      // As 1.40.2 reports them: refused rows and an object the target lacks
      // among the failures; a lookup left empty because its record is not in
      // the clone, and contacts sent on their own, which count no failure.
      await sendExtensionMessage(page, {
        type: 'forge:execute:response',
        id: 'resp-forge-notes',
        correlationId: request,
        payload: {
          result: {
            forgeId: 'forge-run-notes',
            status: 'partial',
            graph: FORGE_TWO_NODE_GRAPH,
            duration: 3_000,
            timestamp: '2026-09-01T08:00:00.000Z',
            idRemapCount: 1,
            createdCount: 1,
            idRemapTable: { [fakeId('001', 1, 'SRC')]: fakeId('001', 1) },
            readByObject: [
              { objectApiName: 'Account', read: 1 },
              { objectApiName: 'Contact', read: 2 },
            ],
            errors: [
              {
                objectApiName: 'Contact',
                stage: 'insert',
                failedCount: 2,
                attemptedCount: 2,
                samples: [
                  {
                    recordSummary: 'LastName=Doe',
                    messages: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: Region is required'],
                  },
                ],
              },
              {
                objectApiName: 'Visit__c',
                stage: 'scope',
                failedCount: 0,
                attemptedCount: 0,
                skipped: true,
                samples: [
                  {
                    recordSummary: '(node-level skip)',
                    messages: [
                      'Object is not in the target org, or the user the run writes as cannot see it: none of its records can be written there',
                    ],
                  },
                ],
              },
              {
                objectApiName: 'Account',
                stage: 'scope',
                failedCount: 0,
                attemptedCount: 0,
                samples: [
                  {
                    recordSummary: 'ParentId → Account (1 record)',
                    messages: [
                      'Written with the lookup empty: the Account record it points at is not in the clone.',
                    ],
                  },
                ],
              },
              {
                objectApiName: 'Contact',
                stage: 'scope',
                failedCount: 0,
                attemptedCount: 0,
                samples: [
                  {
                    recordSummary: 'IsPersonAccount=true (1 record)',
                    messages: [
                      'Sent as contacts of their own: the target has no person accounts, and wrote no contact with it.',
                    ],
                  },
                ],
              },
            ],
          },
          operationId: 'forge-execute-1',
        },
      });
      const notes = page.getByTestId('forge-notes-panel');
      await notes.waitFor({ timeout: 10_000 });
      const errors = page.getByTestId('forge-errors-panel');
      await expect(errors.getByTestId('forge-errors-row')).toHaveCount(2);
      await expect(notes.getByTestId('forge-notes-row')).toHaveCount(2);
      await expect(notes.getByTestId('error-hint')).toHaveCount(1);
      // The first refusal is open already; the object skipped whole opened,
      // with the hint that says why.
      await expect(errors.getByTestId('error-hint')).toHaveCount(1);
      await errors
        .getByTestId('forge-errors-row')
        .filter({ hasText: 'Visit__c' })
        .getByRole('button')
        .click();
      await expect(errors.getByTestId('error-hint')).toHaveCount(2);

      const results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="forge-notes-panel"]'),
      ).toBeGreaterThan(0);
      expect(
        await contrastMeasuredIn(
          page,
          results,
          '[data-testid="forge-notes-panel"] [data-testid="error-hint"]',
        ),
      ).toBeGreaterThan(0);
      expect(
        await contrastMeasuredIn(
          page,
          results,
          '[data-testid="forge-errors-panel"] [data-testid="error-hint"]',
        ),
      ).toBeGreaterThan(0);
    });

    test('Forge results naming the passes in the errors panel, counted apart from the objects', async ({
      page,
    }) => {
      const request = await startForgeRun(bridge, page, theme);
      await forgeProgress(page, request, 'Account', 'done');
      await forgeProgress(page, request, 'Contact', 'error');
      // The second pass and the parents fetched outside the clone report under
      // names of their own: listed as such, they read as two objects nobody had
      // heard of, counted with the objects and their records.
      await sendExtensionMessage(page, {
        type: 'forge:execute:response',
        id: 'resp-forge-passes',
        correlationId: request,
        payload: {
          result: {
            forgeId: 'forge-run-passes',
            status: 'partial',
            graph: FORGE_TWO_NODE_GRAPH,
            duration: 3_000,
            timestamp: '2026-09-01T08:00:00.000Z',
            idRemapCount: 1,
            createdCount: 1,
            idRemapTable: { [fakeId('001', 1, 'SRC')]: fakeId('001', 1) },
            readByObject: [
              { objectApiName: 'Account', read: 1 },
              { objectApiName: 'Contact', read: 2 },
            ],
            errors: [
              {
                objectApiName: 'Contact',
                stage: 'insert',
                failedCount: 2,
                attemptedCount: 2,
                samples: [
                  {
                    recordSummary: 'LastName=Doe',
                    messages: ['REQUIRED_FIELD_MISSING: Required fields are missing: [AccountId]'],
                  },
                ],
              },
              {
                objectApiName: '__expandOrphanParents__',
                stage: 'insert',
                failedCount: 2,
                attemptedCount: 2,
                samples: [
                  {
                    recordSummary: `Account/${fakeId('001', 7, 'SRC')}`,
                    messages: ['REQUIRED_FIELD_MISSING: Required fields are missing: [Region__c]'],
                  },
                ],
              },
              {
                objectApiName: '__pass2__',
                stage: 'insert',
                failedCount: 1,
                attemptedCount: 4,
                samples: [
                  {
                    recordSummary: `Contact source=${fakeId('003', 2, 'SRC')}`,
                    messages: [
                      "Cycle FK 'ReportsToId' could not be resolved — referenced parent was not cloned",
                    ],
                  },
                ],
              },
            ],
          },
          operationId: 'forge-execute-1',
        },
      });
      const errors = page.getByTestId('forge-errors-panel');
      await errors.waitFor({ timeout: 10_000 });
      await expect(errors.getByTestId('forge-errors-totals')).toHaveText(
        '1 object · 2 records · 1 lookup the second pass left empty · ' +
          '2 parents fetched outside the clone were not copied',
      );
      await expect(errors.getByTestId('forge-errors-pass')).toHaveText([
        'Auto-fetch parents',
        'Second pass',
      ]);
      await expect(errors).not.toContainText('__pass2__');
      await expect(errors).not.toContainText('__expandOrphanParents__');
      // Opened, each pass shows what it was refused with, and its hint, as the
      // first refusal already does.
      // By the name its button starts with: the first refusal's hint names
      // Auto-fetch parents too.
      for (const name of [/^Auto-fetch parents/, /^Second pass/]) {
        await errors.getByRole('button', { name }).click();
      }
      await expect(errors.getByTestId('forge-errors-samples')).toHaveCount(3);

      const results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="forge-errors-pass"]'),
      ).toBeGreaterThan(0);
    });

    test('Forge run an error stopped after it wrote, then the results of what it wrote', async ({
      page,
    }) => {
      const request = await startForgeRun(bridge, page, theme);
      await forgeProgress(page, request, 'Account', 'done');
      // The error carries the run as the history keeps it: it had created
      // the account before its session expired.
      await sendExtensionMessage(page, {
        type: 'forge:execute:error',
        id: 'err-forge-stopped',
        correlationId: request,
        payload: {
          message: 'INVALID_SESSION_ID: Session expired or invalid',
          code: 'EXECUTE_ERROR',
          retryable: true,
          result: {
            forgeId: 'forge-run-stopped',
            status: 'failure',
            graph: FORGE_TWO_NODE_GRAPH,
            duration: 2_000,
            timestamp: '2026-09-01T08:00:00.000Z',
            idRemapCount: 1,
            createdCount: 1,
            idRemapTable: { [fakeId('001', 1, 'SRC')]: fakeId('001', 1) },
            idRemapCreated: [{ objectApiName: 'Account', sourceIds: [fakeId('001', 1, 'SRC')] }],
            readByObject: [{ objectApiName: 'Account', read: 1 }],
            failedReads: [],
          },
        },
      });

      await page.getByTestId('forge-execution-error-written').waitFor({ timeout: 10_000 });
      await expect(page.getByTestId('forge-execution-status')).toHaveText('STOPPED');
      const stopped = await checkAccessibility(page);
      expectNoViolations(stopped);
      expect(
        await contrastMeasuredIn(page, stopped, '[data-testid="forge-execution-error"]'),
      ).toBeGreaterThan(0);

      await page.getByTestId('forge-execution-see-stopped').click();
      await page.getByTestId('forge-results-stopped').waitFor({ timeout: 10_000 });
      await expect(page.getByTestId('forge-id-mapping-row')).toHaveCount(1);
      const results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="forge-results-stopped"]'),
      ).toBeGreaterThan(0);
    });

    test('Forge run an error stopped, said with what it means, what to do and its row in the guide, on the run and in its results', async ({
      page,
    }) => {
      const request = await startForgeRun(bridge, page, theme);
      await forgeProgress(page, request, 'Account', 'done');
      // The org's API requests ran out once the account was written: the
      // contacts' call was refused, and so was the run's next request.
      const limit = 'REQUEST_LIMIT_EXCEEDED: TotalRequests Limit exceeded.';
      await sendExtensionMessage(page, {
        type: 'forge:execute:error',
        id: 'err-forge-request-limit',
        correlationId: request,
        payload: {
          message: limit,
          code: 'EXECUTE_ERROR',
          retryable: true,
          result: {
            forgeId: 'forge-run-request-limit',
            status: 'partial',
            graph: FORGE_TWO_NODE_GRAPH,
            duration: 2_000,
            timestamp: '2026-09-01T08:00:00.000Z',
            idRemapCount: 1,
            createdCount: 1,
            idRemapTable: { [fakeId('001', 1, 'SRC')]: fakeId('001', 1) },
            idRemapCreated: [{ objectApiName: 'Account', sourceIds: [fakeId('001', 1, 'SRC')] }],
            readByObject: [
              { objectApiName: 'Account', read: 1 },
              { objectApiName: 'Contact', read: 2 },
            ],
            failedReads: [],
            errors: [
              {
                objectApiName: 'Contact',
                stage: 'insert',
                failedCount: 2,
                attemptedCount: 2,
                samples: [
                  { recordSummary: 'Contact batch 1/1: 2 records not written', messages: [limit] },
                ],
              },
            ],
          },
        },
      });

      const alert = page.getByTestId('forge-execution-error');
      const guide = alert.getByRole('link', { name: 'REQUEST_LIMIT_EXCEEDED in the Forge guide' });
      await guide.waitFor({ timeout: 10_000 });
      await expect(guide).toHaveAttribute(
        'href',
        /\/docs\/forge-quickstart\.md#error-request-limit-exceeded$/,
      );
      // The screen comes scrolled to where Review's Execute was, and the
      // alert above the fold is clipped: axe measures nothing it cannot see.
      const runHint = alert.getByTestId('error-hint');
      await runHint.scrollIntoViewIfNeeded();
      const stopped = await checkAccessibility(page);
      expectNoViolations(stopped);
      expect(
        await contrastMeasuredIn(
          page,
          stopped,
          '[data-testid="forge-execution-error"] [data-testid="error-hint"]',
        ),
      ).toBeGreaterThan(0);
      expect(
        await contrastMeasuredIn(
          page,
          stopped,
          '[data-testid="forge-execution-error"] [data-testid="error-hint-link"]',
        ),
      ).toBeGreaterThan(0);

      // The results of what it wrote say it again, and so does the hint of
      // the rows the refused call took down.
      await page.getByTestId('forge-execution-see-stopped').click();
      const banner = page.getByTestId('forge-results-stopped');
      const bannerGuide = banner.getByTestId('error-hint-link');
      await bannerGuide.waitFor({ timeout: 10_000 });
      await bannerGuide.scrollIntoViewIfNeeded();
      const results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(
        await contrastMeasuredIn(
          page,
          results,
          '[data-testid="forge-results-stopped"] [data-testid="error-hint"]',
        ),
      ).toBeGreaterThan(0);
      expect(
        await contrastMeasuredIn(
          page,
          results,
          '[data-testid="forge-results-stopped"] [data-testid="error-hint-link"]',
        ),
      ).toBeGreaterThan(0);

      const errors = page.getByTestId('forge-errors-panel');
      const rowGuide = errors.getByTestId('error-hint-link');
      await expect(rowGuide).toHaveCount(1);
      await rowGuide.scrollIntoViewIfNeeded();
      const opened = await checkAccessibility(page);
      expectNoViolations(opened);
      expect(
        await contrastMeasuredIn(
          page,
          opened,
          '[data-testid="forge-errors-panel"] [data-testid="error-hint-link"]',
        ),
      ).toBeGreaterThan(0);
    });

    test('Forge run an error stopped before it wrote, and the way back to its Review', async ({
      page,
    }) => {
      const request = await startForgeRun(bridge, page, theme);
      await sendExtensionMessage(page, {
        type: 'forge:execute:error',
        id: 'err-forge-declined',
        correlationId: request,
        payload: {
          message: 'Operation cancelled by user (confirmation declined).',
          code: 'GUARD_DECLINED',
          retryable: true,
        },
      });

      await page.getByTestId('forge-execution-back-to-review').waitFor({ timeout: 10_000 });
      const stopped = await checkAccessibility(page);
      expectNoViolations(stopped);
      expect(
        await contrastMeasuredIn(page, stopped, '[data-testid="forge-execution-error"]'),
      ).toBeGreaterThan(0);

      await page.getByTestId('forge-execution-back-to-review').click();
      await page.getByTestId('forge-review').waitFor({ timeout: 10_000 });
    });

    test('Forge abort question: nothing to type, Keep running focused', async ({ page }) => {
      await startForgeRun(bridge, page, theme);
      await page.getByTestId('forge-abort-button').click();

      // The button said Abort and its question Stop the run: one name now.
      await expect(page.getByTestId('forge-abort-button')).toHaveText('Stop the run');
      await expectPlainStopQuestion(page, 'Stop the run');
      await expectReadable(page, theme);
      await page.getByRole('button', { name: 'Stop the run' }).click();
      await bridge.waitForMessage('forge:abort', { timeout: 10_000 });
    });

    test('Forge run the user aborts, stopping until it answers, then the rest of it to write', async ({
      page,
    }) => {
      const request = await startForgeRun(bridge, page, theme);
      await forgeProgress(page, request, 'Account', 'done');
      // Where the run stands holds the keyboard: the button that started it went with Review.
      await expectWorkFocused(page.getByTestId('forge-execution-status'));
      await pressByKeyboard(page, page.getByTestId('forge-abort-button'));
      await page.getByTestId('danger-confirm-btn').click();
      await bridge.waitForMessage('forge:abort', { timeout: 10_000 });

      // The screen stays, saying the run is stopping: it went to the input
      // screen, and the answer carrying what the run wrote reached none.
      await page.getByTestId('forge-execution-stopping').waitFor({ timeout: 10_000 });
      await expect(page.getByTestId('forge-execution-status')).toHaveText('STOPPING...');
      await expectWorkFocused(page.getByTestId('forge-execution-status'));
      const stopping = await checkAccessibility(page);
      expectNoViolations(stopping);
      expect(
        await contrastMeasuredIn(page, stopping, '[data-testid="forge-execution-stopping"]'),
      ).toBeGreaterThan(0);

      await sendExtensionMessage(page, {
        type: 'forge:execute:error',
        id: 'err-forge-cancelled',
        correlationId: request,
        payload: {
          message:
            'Forge execution was aborted by user request. Remaining objects were not processed.',
          code: 'RUN_CANCELLED',
          retryable: true,
          result: {
            forgeId: 'forge-run-cancelled',
            status: 'partial',
            cancelled: true,
            graph: FORGE_TWO_NODE_GRAPH,
            duration: 2_000,
            timestamp: '2026-09-01T08:00:00.000Z',
            idRemapCount: 1,
            createdCount: 1,
            idRemapTable: { [fakeId('001', 1, 'SRC')]: fakeId('001', 1) },
            idRemapCreated: [{ objectApiName: 'Account', sourceIds: [fakeId('001', 1, 'SRC')] }],
            readByObject: [{ objectApiName: 'Account', read: 1 }],
            failedReads: [],
          },
        },
      });
      await expectOutcomeFocused(page.getByTestId('forge-execution-error'));
      await page.getByTestId('forge-execution-see-stopped').click();

      // Dated as stopped, and what it never reached offered to write.
      await page.getByTestId('forge-retry-failed-hint').waitFor({ timeout: 10_000 });
      await expect(page.getByTestId('forge-results-timestamp')).toContainText('Stopped');
      await expect(page.getByTestId('forge-retry-failed')).toHaveText('Write the rest');
      const results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="forge-retry-failed-hint"]'),
      ).toBeGreaterThan(0);
    });

    test('Forge run a cancel stops while an object is written, that object drawn stopped on the graph and in the results', async ({
      page,
    }) => {
      const request = await startForgeRun(bridge, page, theme);
      await page.getByTestId('forge-abort-button').click();
      await page.getByTestId('danger-confirm-btn').click();
      await bridge.waitForMessage('forge:abort', { timeout: 10_000 });

      // The accounts were being written when the abort came: one went, the
      // other two were never sent, and the contacts were never reached. The
      // node ended done, drawn as a node written whole.
      await forgeProgress(
        page,
        request,
        'Account',
        'stopped',
        'Stopped Account: 1 succeeded, 0 failed, 2 not sent',
      );
      await sendExtensionMessage(page, {
        type: 'forge:execute:error',
        id: 'err-forge-stopped-mid-write',
        correlationId: request,
        payload: {
          message:
            'Forge execution was aborted by user request. No further batches will be processed.',
          code: 'RUN_CANCELLED',
          retryable: true,
          result: {
            forgeId: 'forge-run-stopped-mid-write',
            status: 'partial',
            cancelled: true,
            graph: FORGE_TWO_NODE_GRAPH,
            duration: 2_000,
            timestamp: '2026-09-01T08:00:00.000Z',
            idRemapCount: 1,
            createdCount: 1,
            idRemapTable: { [fakeId('001', 1, 'SRC')]: fakeId('001', 1) },
            idRemapCreated: [{ objectApiName: 'Account', sourceIds: [fakeId('001', 1, 'SRC')] }],
            readByObject: [{ objectApiName: 'Account', read: 3 }],
            failedReads: [],
          },
        },
      });

      // Drawn stopped, in words beside its mark, and counted on a tile of its own.
      await page.getByTestId('forge-execution-error-written').waitFor({ timeout: 10_000 });
      await expect(page.getByTestId('forge-execution-status')).toHaveText('STOPPED');
      await expect(
        page
          .getByTestId('progress-node')
          .filter({ hasText: 'Account' })
          .getByTestId('node-stopped'),
      ).toHaveText('Stopped before its end');
      await expect(
        page.getByTestId('kpi-card').filter({ hasText: 'Stopped' }).getByTestId('kpi-value'),
      ).toHaveText('1');
      const stopped = await checkAccessibility(page);
      expectNoViolations(stopped);
      // axe leaves every text on the graph's nodes incomplete, overlapped by
      // the layers React Flow draws over them: the words of the stopped node
      // are measured as Chromium paints them, against the bar or the theme's
      // own contrast for their colour.
      const overlapped = stopped.incomplete
        .filter((rule) => rule.id === 'color-contrast')
        .flatMap((rule) => rule.nodes)
        .filter((node) => node.html.includes('data-testid="node-stopped"'));
      expect(overlapped).toHaveLength(1);
      const shortfalls = await themeContrastShortfalls(
        page,
        vscodeTheme(theme),
        '[data-testid="node-stopped"]',
      );
      expect(shortfalls, shortfalls.join('\n')).toEqual([]);

      // Said as the user's cancel, in the neutral colour, not as an error.
      await expect(page.getByTestId('forge-execution-error')).toHaveAttribute('role', 'status');
      await page.getByTestId('forge-execution-see-stopped').click();
      await page.getByTestId('forge-results-stopped').waitFor({ timeout: 10_000 });
      await expect(page.getByTestId('forge-results-stopped-message')).toHaveText(
        'You stopped the run before its end.',
      );
      // In words: the badge printed the code itself.
      await expect(page.getByTestId('forge-results-status-stopped')).toHaveText('Stopped');
      const results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="forge-results-status-stopped"]'),
      ).toBeGreaterThan(0);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="forge-results-stopped-message"]'),
      ).toBeGreaterThan(0);
    });

    test('Forge graph fitted clear of its minimap, from discovery to the run', async ({ page }) => {
      // At 1280×720 the minimap was drawn over the contact, the graph fitted
      // to the whole of a pane whose right side the minimap takes.
      await discoverForgeGraph(bridge, page, theme);
      await graphFitted(page, FORGE_GRAPH);
      expect(await graphPaneHeight(page, FORGE_GRAPH)).toBeGreaterThanOrEqual(350);
      expect(await nodesUnder(page, FORGE_GRAPH, MINIMAP)).toEqual([]);
      expectNoViolations(await checkAccessibility(page));

      await page.getByTestId('forge-execute-btn').click();
      await page.getByTestId('forge-review').waitFor({ timeout: 10_000 });
      // On Review the graph is drawn in the Plan row, once it is opened.
      await page.getByTestId('tab-plan').click();
      await graphFitted(page, FORGE_GRAPH);
      expect(await graphPaneHeight(page, FORGE_GRAPH)).toBeGreaterThanOrEqual(350);
      expect(await nodesUnder(page, FORGE_GRAPH, MINIMAP)).toEqual([]);
      expectNoViolations(await checkAccessibility(page));

      await page.getByTestId('execute-button').click();
      await page.getByTestId('forge-execution').waitFor({ timeout: 10_000 });
      await graphFitted(page, FORGE_GRAPH);
      expect(await graphPaneHeight(page, FORGE_GRAPH)).toBeGreaterThanOrEqual(300);
      expect(await nodesUnder(page, FORGE_GRAPH, MINIMAP)).toEqual([]);
      expectNoViolations(await checkAccessibility(page));
    });

    test('Forge discovery and run keeping their buttons in sight in a 720-pixel panel, and Review’s checks each saying what it does', async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1280, height: 720 });
      await discoverForgeGraph(bridge, page, theme);
      await graphFitted(page, FORGE_GRAPH);
      // Under the graph's fixed 60vh, Review & Execute sat below the fold,
      // only its top edge showing; measured from the top of the screen.
      await scrollPanelToTop(page);
      expect(await inSight(page, 'forge-execute-btn')).toBe(true);
      expectNoViolations(await checkAccessibility(page));

      await page.getByTestId('forge-execute-btn').click();
      await page.getByTestId('forge-review').waitFor({ timeout: 10_000 });
      // Rehearse and Simulate sat side by side, alike, their difference in a
      // hover title.
      await expect(page.getByTestId('forge-simulate-caption')).toHaveText(
        'Checks every record here, sends nothing.',
      );
      await expect(page.getByTestId('forge-rehearse-caption')).toHaveText(
        'The target tries a sample, rolled back; costs API calls.',
      );
      await page.getByTestId('forge-simulate-caption').scrollIntoViewIfNeeded();
      const review = await checkAccessibility(page);
      expectNoViolations(review);
      for (const testId of ['forge-simulate-caption', 'forge-rehearse-caption']) {
        expect(
          await contrastMeasuredIn(page, review, `[data-testid="${testId}"]`),
          testId,
        ).toBeGreaterThan(0);
      }

      await page.getByTestId('execute-button').click();
      await page.getByTestId('forge-execution').waitFor({ timeout: 10_000 });
      await graphFitted(page, FORGE_GRAPH);
      // Stop the run sat under the graph and the counters, below the fold
      // while the run was writing.
      await scrollPanelToTop(page);
      expect(await inSight(page, 'forge-abort-button')).toBe(true);
      expectNoViolations(await checkAccessibility(page));
    });

    test('Forge graph drawing its background dots apart from its pane', async ({ page }) => {
      // A white at 5%: on a light theme's white pane the grid was not drawn at all.
      await discoverForgeGraph(bridge, page, theme);
      await graphFitted(page, FORGE_GRAPH);
      expect(await backgroundDotsContrast(page, FORGE_GRAPH)).toBeGreaterThan(1.15);
      expectNoViolations(await checkAccessibility(page));
    });

    test('Forge discovery naming each object’s status in words, in its table and its detail', async ({
      page,
    }) => {
      await discoverForgeGraph(bridge, page, theme);

      // The column and the badge printed the code itself: "idle".
      await page.getByTestId('forge-view-table').click();
      await expect(page.getByTestId('forge-table-status-Account')).toHaveText('Not started');
      await page.getByTestId('forge-table-select-Account').click();
      await expect(page.getByTestId('node-status-badge')).toHaveText('Not started');
      const discovery = await checkAccessibility(page);
      expectNoViolations(discovery);
      expect(
        await contrastMeasuredIn(page, discovery, '[data-testid="forge-table-status-Account"]'),
      ).toBeGreaterThan(0);
      expect(
        await contrastMeasuredIn(page, discovery, '[data-testid="node-status-badge"]'),
      ).toBeGreaterThan(0);
    });

    test('Forge discovery previewing the emails and phone numbers a run writes with anonymization off', async ({
      page,
    }) => {
      await discoverForgeGraph(bridge, page, theme, {
        ...FORGE_TWO_NODE_GRAPH,
        nodes: [
          FORGE_TWO_NODE_GRAPH.nodes[0],
          { ...FORGE_TWO_NODE_GRAPH.nodes[1], piiFields: ['Email', 'Phone'] },
        ],
      });

      // It showed u***@***.com and +1-***-****, and only for fields anonymized.
      await page.getByTestId('forge-view-table').click();
      await page.getByTestId('forge-table-select-Contact').click();
      await expect(page.getByTestId('anonymization-preview-title')).toHaveText(
        'Emails and phone numbers, as the run writes them',
      );
      await expect(page.getByTestId('anonymization-preview-Email')).toContainText(
        'john.doe@acme.com.invalid',
      );
      await expect(page.getByTestId('anonymization-preview-Phone')).toContainText('+33 6 39 98');
      const preview = await checkAccessibility(page);
      expectNoViolations(preview);
      expect(
        await contrastMeasuredIn(page, preview, '[data-testid="anonymization-preview"]'),
      ).toBeGreaterThan(0);
    });

    test('Forge discovery listing a graph wider than auto draws, in a table from the start', async ({
      page,
    }) => {
      // Drawn as a graph, a discovery of hundreds of objects was heavy and
      // unreadable, and it started on the graph every time.
      await discoverForgeGraph(bridge, page, theme, FORGE_WIDE_GRAPH);

      await expect(page.getByTestId('forge-table-view')).toBeVisible();
      await expect(page.getByTestId(FORGE_GRAPH)).toHaveCount(0);
      await expect(page.getByTestId('forge-view-table')).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByTestId('forge-table-row')).toHaveCount(FORGE_WIDE_GRAPH.nodes.length);
      const discovery = await checkAccessibility(page);
      expectNoViolations(discovery);
      expect(
        await contrastMeasuredIn(page, discovery, '[data-testid="forge-table-view"]'),
      ).toBeGreaterThan(0);
    });

    test('Forge run listed in a table, each row following its object as the run goes', async ({
      page,
    }) => {
      const request = await startForgeRun(bridge, page, theme, FORGE_WIDE_GRAPH);
      await sendExtensionMessage(page, {
        type: 'forge:progress',
        id: 'progress-running',
        correlationId: request,
        payload: { objectName: 'Related1__c', status: 'running', progress: 40 },
      });
      await forgeProgress(page, request, 'Account', 'done');
      await forgeProgress(
        page,
        request,
        'Related2__c',
        'error',
        'Related2__c: REQUIRED_FIELD_MISSING',
      );

      const table = page.getByTestId('forge-execution-table');
      await expect(table).toBeVisible();
      await expect(page.getByTestId(FORGE_GRAPH)).toHaveCount(0);
      await expect(page.getByTestId('forge-execution-status-Account')).toHaveText('Done');
      await expect(page.getByTestId('forge-execution-status-Related2__c')).toHaveText('Failed');
      await expect(table.getByRole('progressbar', { name: 'Related1__c' })).toHaveAttribute(
        'aria-valuenow',
        '40',
      );
      await expect(page.getByTestId('forge-execution-records-Related4__c')).toHaveText(
        'Size not measured yet',
      );
      const run = await checkAccessibility(page);
      expectNoViolations(run);
      expect(
        await contrastMeasuredIn(page, run, '[data-testid="forge-execution-table"]'),
      ).toBeGreaterThan(0);

      // The switch draws the graph instead, and the table comes back with it.
      await page.getByTestId('forge-view-graph').click();
      await expect(page.getByTestId(FORGE_GRAPH)).toBeVisible();
      await page.getByTestId('forge-view-table').click();
      await expect(table).toBeVisible();
    });

    test('Forge Clone directly, from what it skips to the run it starts without Review', async ({
      page,
    }) => {
      await navigateToModule(bridge, page, 'forge', 'forge-page', { theme, orgs: true });
      await page.getByTestId('forge-tab-soql').click();
      await page.getByTestId('forge-input-soql').fill(FORGE_AI_DRAFT);
      await page.getByTestId('forge-target-org').click();
      await page.getByTestId(`forge-target-org-option-${QA_SANDBOX.id}`).click();

      // Folded under Other ways to start, below Discover Graph.
      await page.getByTestId('forge-other-ways-toggle').click();
      // Said where the path is chosen: no metadata diff on it.
      await expect(page.getByTestId('forge-clone-directly-hint')).toContainText('metadata diff');
      const input = await checkAccessibility(page);
      expectNoViolations(input);
      expect(
        await contrastMeasuredIn(page, input, '[data-testid="forge-clone-directly-hint"]'),
      ).toBeGreaterThan(0);

      await page.getByTestId('forge-clone-directly-btn').click();
      await page.getByTestId('forge-discovery-direct').waitFor({ timeout: 10_000 });
      const discovering = await checkAccessibility(page);
      expectNoViolations(discovering);
      expect(
        await contrastMeasuredIn(page, discovering, '[data-testid="forge-discovery-direct"]'),
      ).toBeGreaterThan(0);

      await answerAll(page, 'forge:discover', 'forge:discover:response', {
        graph: FORGE_TWO_NODE_GRAPH,
      });
      await page.getByTestId('forge-execution-review-skipped').waitFor({ timeout: 10_000 });
      await bridge.waitForMessage('forge:execute', { timeout: 10_000 });
      await expect(page.getByTestId('forge-review')).toHaveCount(0);
      expect(await bridge.getMessages('forge:metadata-diff:request')).toEqual([]);
      expect(await bridge.getMessages('forge:automation:request')).toEqual([]);
      const run = await checkAccessibility(page);
      expectNoViolations(run);
      expect(
        await contrastMeasuredIn(page, run, '[data-testid="forge-execution-review-skipped"]'),
      ).toBeGreaterThan(0);
    });

    test('Forge Clone directly whose page is left, its run started meanwhile, and the page back on it', async ({
      page,
    }) => {
      await navigateToModule(bridge, page, 'forge', 'forge-page', { theme, orgs: true });
      await page.getByTestId('forge-tab-soql').click();
      await page.getByTestId('forge-input-soql').fill(FORGE_AI_DRAFT);
      await page.getByTestId('forge-target-org').click();
      await page.getByTestId(`forge-target-org-option-${QA_SANDBOX.id}`).click();
      await page.getByTestId('forge-other-ways-toggle').click();
      await page.getByTestId('forge-clone-directly-btn').click();
      await page.getByTestId('forge-discovery-direct').waitFor({ timeout: 10_000 });

      // To another page of the panel, as the G then L shortcut takes it: Help.
      const shortcut = async (key: string): Promise<void> => {
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        await page.keyboard.press('g');
        await page.keyboard.press(key);
      };
      await shortcut('l');
      await page.getByTestId('help-page').waitFor({ timeout: 10_000 });

      // The discovery answers with no Forge screen open: the run starts.
      await answerAll(page, 'forge:discover', 'forge:discover:response', {
        graph: FORGE_TWO_NODE_GRAPH,
      });
      await bridge.waitForMessage('forge:execute', { timeout: 10_000 });

      await shortcut('f');
      await page.getByTestId('forge-execution-review-skipped').waitFor({ timeout: 10_000 });
      await expect(page.getByTestId('forge-discovery-loading')).toHaveCount(0);
      expectNoViolations(await checkAccessibility(page));
    });

    test('Forge Review listing a graph wider than auto draws, each box including its own object', async ({
      page,
    }) => {
      await discoverForgeGraph(bridge, page, theme, FORGE_WIDE_GRAPH);
      await page.getByTestId('forge-execute-btn').click();
      await page.getByTestId('forge-review').waitFor({ timeout: 10_000 });
      await page.getByTestId('tab-plan').click();

      // Review drew the graph whatever its size.
      const table = page.getByTestId('forge-review').getByTestId('forge-table-view');
      await expect(table).toBeVisible();
      await expect(page.getByTestId(FORGE_GRAPH)).toHaveCount(0);
      await expect(page.getByTestId('forge-view-table')).toHaveAttribute('aria-pressed', 'true');
      // Laid over its panel, the table scrolls there rather than stretching Review.
      expect(await table.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(
        true,
      );
      // Nothing to open beside it: the names are text.
      await expect(table.getByRole('button', { name: 'Related1__c' })).toHaveCount(0);

      await page.getByTestId('forge-table-include-Related1__c').click();
      await expect(page.getByTestId('forge-table-include-Related1__c')).not.toBeChecked();
      const review = await checkAccessibility(page);
      expectNoViolations(review);
      expect(
        await contrastMeasuredIn(
          page,
          review,
          '[data-testid="forge-review"] [data-testid="forge-table-view"]',
        ),
      ).toBeGreaterThan(0);
    });

    test('Forge run whose abort goes unanswered, then the way back to the start and the run in History', async ({
      page,
    }) => {
      // A clock the test can set: the screen waits a minute for the answer.
      await page.clock.install();
      const request = await startForgeRun(bridge, page, theme);
      await forgeProgress(page, request, 'Account', 'done');
      await page.getByTestId('forge-abort-button').click();
      await page.getByTestId('danger-confirm-btn').click();
      await bridge.waitForMessage('forge:abort', { timeout: 10_000 });
      await page.getByTestId('forge-execution-stopping').waitFor({ timeout: 10_000 });

      // No answer comes, and the page is left and come back to a minute on:
      // STOPPING... had no way out until the panel was closed. The date moves
      // on alone. Moved with it, `performance.now` runs ahead of the timeline
      // the page's animations are timed on, and a screen's exit never ends.
      await page.clock.setSystemTime((await page.evaluate(() => Date.now())) + 61_000);
      await page.keyboard.press('g');
      await page.keyboard.press('e');
      await page.getByTestId('settings-page').waitFor({ timeout: 10_000 });
      await page.keyboard.press('g');
      await page.keyboard.press('f');
      await page.getByTestId('forge-execution-stop-unanswered').waitFor({ timeout: 10_000 });
      await expect(page.getByTestId('forge-execution-status')).toHaveText('STOPPING...');
      const unanswered = await checkAccessibility(page);
      expectNoViolations(unanswered);
      expect(
        await contrastMeasuredIn(
          page,
          unanswered,
          '[data-testid="forge-execution-stop-unanswered"]',
        ),
      ).toBeGreaterThan(0);

      await page.getByTestId('forge-execution-leave').click();
      await page.getByTestId('forge-input').waitFor({ timeout: 10_000 });

      // The run answers after all: the page stays where it is, and reads the
      // recent runs again, where the run is now kept.
      const historyReads = (await bridge.getMessages('forge:history:list')).length;
      const lateRun = {
        forgeId: 'forge-run-late',
        status: 'partial',
        cancelled: true,
        graph: FORGE_TWO_NODE_GRAPH,
        duration: 70_000,
        timestamp: '2026-09-01T08:01:10.000Z',
        idRemapCount: 1,
        createdCount: 1,
        idRemapTable: { [fakeId('001', 1, 'SRC')]: fakeId('001', 1) },
        idRemapCreated: [{ objectApiName: 'Account', sourceIds: [fakeId('001', 1, 'SRC')] }],
        readByObject: [{ objectApiName: 'Account', read: 1 }],
        failedReads: [],
      };
      await sendExtensionMessage(page, {
        type: 'forge:execute:error',
        id: 'err-forge-late',
        correlationId: request,
        payload: {
          message:
            'Forge execution was aborted by user request. Remaining objects were not processed.',
          code: 'RUN_CANCELLED',
          retryable: true,
          result: lateRun,
        },
      });
      await expect
        .poll(async () => (await bridge.getMessages('forge:history:list')).length)
        .toBeGreaterThan(historyReads);
      await answerAll(page, 'forge:history:list', 'forge:history:list:response', {
        history: [{ ...lateRun, targetOrgId: QA_SANDBOX.id, config: FORGE_REMOVABLE_RUN.config }],
      });
      await page.getByTestId('forge-history-entry-forge-run-late').waitFor({ timeout: 10_000 });
      await expect(page.getByTestId('forge-execution')).toHaveCount(0);
      const back = await checkAccessibility(page);
      expectNoViolations(back);
    });

    test('Forge Review saying what an object left out costs, and the run marking it the user’s', async ({
      page,
    }) => {
      /** An account's contacts, which cannot be written without it, and the account left to uncheck. */
      const graph = {
        ...FORGE_TWO_NODE_GRAPH,
        edges: [
          {
            sourceObject: 'Account',
            targetObject: 'Contact',
            relationshipName: 'Contacts',
            type: 'lookup',
            required: true,
          },
        ],
      };
      await navigateToModule(bridge, page, 'forge', 'forge-page', { theme, orgs: true });
      await page.getByTestId('forge-tab-soql').click();
      await page.getByTestId('forge-input-soql').fill(FORGE_AI_DRAFT);
      await page.getByTestId('forge-target-org').click();
      await page.getByTestId(`forge-target-org-option-${QA_SANDBOX.id}`).click();
      await page.getByTestId('forge-discover-btn').click();
      await page.waitForSelector('[data-testid="forge-discovery-loading"]', { timeout: 10_000 });
      await answerAll(page, 'forge:discover', 'forge:discover:response', { graph });
      await page.getByTestId('forge-view-table').click();
      await page.getByTestId('forge-table-include-Account').click();
      await page.getByTestId('forge-execute-btn').click();

      await page.getByTestId('forge-left-out-cost').waitFor({ timeout: 10_000 });
      await expect(page.getByTestId('forge-left-out-cost-row')).toHaveText(
        'Contact: records that need a record of Account are not written, unless the target already holds it.',
      );
      const review = await checkAccessibility(page);
      expectNoViolations(review);
      expect(
        await contrastMeasuredIn(page, review, '[data-testid="forge-left-out-cost"]'),
      ).toBeGreaterThan(0);

      await page.getByTestId('execute-button').click();
      const run = await bridge.waitForMessage('forge:execute', { timeout: 10_000 });
      const nodes = (run.payload as { graph: { nodes: Array<Record<string, unknown>> } }).graph
        .nodes;
      expect(nodes.find((n) => n.objectApiName === 'Account')).toMatchObject({
        included: false,
        leftOutByUser: true,
      });
    });

    test('Forge Review saying what the target runs as the run writes, and the permission that keeps a flow quiet', async ({
      page,
    }) => {
      await discoverForgeGraph(bridge, page, theme);
      await page.getByTestId('forge-execute-btn').click();
      await page.getByTestId('forge-review').waitFor({ timeout: 10_000 });
      // Read as Review opens, with the metadata diff, for the graph's objects.
      const request = await bridge.waitForMessage('forge:automation:request', { timeout: 10_000 });
      expect((request.payload as { targetOrgId: string }).targetOrgId).toBe(QA_SANDBOX.id);

      await page.getByTestId('tab-automation').click();
      await page.getByTestId('automation-loading').waitFor({ timeout: 10_000 });
      const reading = await checkAccessibility(page);
      expectNoViolations(reading);
      expect(
        await contrastMeasuredIn(page, reading, '[data-testid="review-automation-tab"]'),
      ).toBeGreaterThan(0);

      await answerAll(page, 'forge:automation:request', 'forge:automation:response', {
        automation: FORGE_TARGET_AUTOMATION,
      });
      await page.getByTestId('automation-object-Contact').waitFor({ timeout: 10_000 });
      // Counted on the row: the trigger before an account is inserted, and
      // the three flows, the workflow rule and the process of a contact's insert.
      await expect(page.getByTestId('review-row-automation-summary')).toContainText(
        '6 automations fire as the run inserts its records.',
      );
      await expect(page.getByTestId('automation-bypass')).toHaveText(
        'Assign the custom permission Load_Data to the user the run writes as in the target org, and the flows whose start condition excludes it stay quiet.',
      );
      // What reaches people is marked where it fires: the flow's email at a
      // contact's insert, the process's text message at its insert and update.
      await expect(page.getByTestId('automation-sends-messages')).toHaveCount(3);
      await expect(page.getByTestId('automation-Lead-rules')).toContainText(
        'Not applied: the run keeps the owner it sets',
      );
      const read = await checkAccessibility(page);
      expectNoViolations(read);
      expect(
        await contrastMeasuredIn(page, read, '[data-testid="review-automation-tab"]'),
      ).toBeGreaterThan(5);
      // The run's choice to let the rule apply, made beside it.
      await page.getByTestId('automation-Lead-apply-assignment').check();
      await expect(page.getByTestId('automation-Lead-rules')).toContainText(
        'Applied: this run asks the target org to apply it',
      );
      const applied = await checkAccessibility(page);
      expectNoViolations(applied);
      expect(
        await contrastMeasuredIn(page, applied, '[data-testid="automation-Lead-rules"]'),
      ).toBeGreaterThan(0);
      // The notes at the foot of the tab, scrolled to: what the read could not
      // read is said in the warning colour.
      await page.getByTestId('automation-cost').scrollIntoViewIfNeeded();
      const foot = await checkAccessibility(page);
      expectNoViolations(foot);
      expect(
        await contrastMeasuredIn(page, foot, '[data-testid="automation-unread-conditions"]'),
      ).toBeGreaterThan(0);
    });

    test('Forge Review offering the permission set that keeps a flow quiet, and the command that assigns it', async ({
      page,
    }) => {
      await discoverForgeGraph(bridge, page, theme);
      await page.getByTestId('forge-execute-btn').click();
      await page.getByTestId('forge-review').waitFor({ timeout: 10_000 });
      await bridge.waitForMessage('forge:automation:request', { timeout: 10_000 });
      await page.getByTestId('tab-automation').click();
      await answerAll(page, 'forge:automation:request', 'forge:automation:response', {
        automation: {
          ...FORGE_TARGET_AUTOMATION,
          bypassGrants: [
            {
              permission: 'Load_Data',
              permissionSets: [
                { name: 'Data_Load', label: 'Data load', grants: 1 },
                { name: 'Integration_User', label: 'Integration user', grants: 120 },
              ],
            },
          ],
        },
      });
      const assistant = page.getByTestId('bypass-assistant');
      await assistant.waitFor({ timeout: 10_000 });
      await expect(page.getByTestId('bypass-assistant-command')).toHaveText(
        `sf org assign permset --name Data_Load --target-org ${QA_SANDBOX.alias} --on-behalf-of ${QA_SANDBOX.username}`,
      );
      await expect(
        page.getByRole('button', { name: 'Copy the command that assigns Data_Load' }),
      ).toBeVisible();
      await expect(assistant).toContainText('Integration_User holds it too.');
      const read = await checkAccessibility(page);
      expectNoViolations(read);
      expect(
        await contrastMeasuredIn(page, read, '[data-testid="bypass-assistant"]'),
      ).toBeGreaterThan(0);

      // The command run, the target is read again from the tab, and the
      // bypass shows as held where it showed as not held.
      const automationReads = (await bridge.getMessages('forge:automation:request')).length;
      await page.getByTestId('bypass-assistant-read-again').click();
      await expect
        .poll(async () => (await bridge.getMessages('forge:automation:request')).length)
        .toBeGreaterThan(automationReads);
      await expect(page.getByTestId('automation-read-again')).toHaveText('Reading again…');
      expectNoViolations(await checkAccessibility(page));
      await answerAll(page, 'forge:automation:request', 'forge:automation:response', {
        automation: {
          ...FORGE_TARGET_AUTOMATION,
          objects: FORGE_TARGET_AUTOMATION.objects.map((object) => ({
            ...object,
            flows: object.flows.map((flow) => ({
              ...flow,
              permissions: flow.permissions.map((permission) =>
                permission.name === 'Load_Data' ? { ...permission, held: true } : permission,
              ),
            })),
          })),
        },
      });
      await page.getByTestId('automation-bypass-held').waitFor({ timeout: 10_000 });
      await expect(page.getByTestId('bypass-assistant')).toHaveCount(0);
      const held = await checkAccessibility(page);
      expectNoViolations(held);
      expect(
        await contrastMeasuredIn(page, held, '[data-testid="automation-read-again"]'),
      ).toBeGreaterThan(0);
    });

    test('Forge Review saying what it read from the target’s metadata against the rows, and what the target would not give', async ({
      page,
    }) => {
      await discoverForgeGraph(bridge, page, theme);
      await page.getByTestId('forge-execute-btn').click();
      await page.getByTestId('forge-review').waitFor({ timeout: 10_000 });
      // Asked as Review opens, with the automation, under the run's config.
      const request = await bridge.waitForMessage('forge:gaps:request', { timeout: 10_000 });
      expect((request.payload as { config: { targetOrgId: string } }).config.targetOrgId).toBe(
        QA_SANDBOX.id,
      );
      // Said on the row while it is closed, and at the head of the row once open.
      await expect(page.getByTestId('review-row-gaps-summary')).toHaveText(
        'Reading what the target org holds against the rows…',
      );
      await page.getByTestId('tab-gaps').click();
      await expect(page.getByTestId('forge-gaps-read')).toHaveText(
        'Reading what the target org holds against the rows…',
      );
      const reading = await checkAccessibility(page);
      expectNoViolations(reading);
      expect(
        await contrastMeasuredIn(page, reading, '[data-testid="forge-gaps-read"]'),
      ).toBeGreaterThan(0);

      await answerAll(page, 'forge:gaps:request', 'forge:gaps:response', {
        gaps: {
          gaps: [
            {
              id: 'required_field_missing|Contact|Region__c||',
              kind: 'required_field_missing',
              severity: 'blocking',
              source: 'metadata',
              objectApiName: 'Contact',
              field: 'Region__c',
              rows: 0,
              detail: { type: 'picklist', reason: 'notInSource' },
              decisions: ['set_default', 'exclude_object'],
            },
            {
              id: 'validation_rule|Contact|Phone||Phone_Format',
              kind: 'validation_rule',
              severity: 'warning',
              source: 'metadata',
              objectApiName: 'Contact',
              field: 'Phone',
              rows: 0,
              detail: {
                rule: 'Phone_Format',
                message: 'Use the international format',
                formula: 'notRead',
                bypasses: ['$Permission.Phone_Bypass'],
                assign: ['Phone_Bypass=Data_Load'],
              },
              decisions: ['leave_empty', 'ignore'],
              defaultDecision: 'leave_empty',
            },
          ],
          unread: [{ part: 'apiBudget', reason: 'INSUFFICIENT_ACCESS: Manage Users' }],
          requests: 9,
        },
      });
      await expect(page.getByTestId('forge-gaps-read-found')).toHaveText(
        "2 gaps read from the target org's metadata. 1 of them refuses rows. Read in 9 requests to the target org.",
      );
      await expect(page.getByTestId('forge-gaps-read-unread')).toContainText(
        'The daily API requests left could not be read: INSUFFICIENT_ACCESS: Manage Users',
      );
      const read = await checkAccessibility(page);
      expectNoViolations(read);
      expect(
        await contrastMeasuredIn(page, read, '[data-testid="forge-gaps-read"]'),
      ).toBeGreaterThan(2);

      // The command the Gaps row copied run, the target is read again from
      // the rule's bypass assistant, and the rule shows as kept quiet. Under
      // the gap that refuses rows, the rule's group is folded.
      await page.getByTestId('gaps-severity-warning-more').locator('summary').click();
      const rule = page.getByTestId('gap-validation_rule|Contact|Phone||Phone_Format');
      await expect(rule.getByTestId('bypass-assistant-command')).toHaveText(
        `sf org assign permset --name Data_Load --target-org ${QA_SANDBOX.alias} --on-behalf-of ${QA_SANDBOX.username}`,
      );
      const gapReads = (await bridge.getMessages('forge:gaps:request')).length;
      await rule.getByTestId('bypass-assistant-read-again').click();
      await expect
        .poll(async () => (await bridge.getMessages('forge:gaps:request')).length)
        .toBeGreaterThan(gapReads);
      await expect(rule.getByTestId('bypass-assistant-read-again')).toHaveText('Reading again…');
      const rereading = await checkAccessibility(page);
      expectNoViolations(rereading);
      expect(
        await contrastMeasuredIn(page, rereading, '[data-testid="bypass-assistant"]'),
      ).toBeGreaterThan(0);
      await answerAll(page, 'forge:gaps:request', 'forge:gaps:response', {
        gaps: {
          gaps: [
            {
              id: 'validation_rule|Contact|Phone||Phone_Format',
              kind: 'validation_rule',
              severity: 'info',
              source: 'metadata',
              objectApiName: 'Contact',
              field: 'Phone',
              rows: 0,
              detail: {
                rule: 'Phone_Format',
                message: 'Use the international format',
                bypasses: ['$Permission.Phone_Bypass'],
                heldBypasses: ['Phone_Bypass'],
              },
              decisions: ['ignore'],
            },
          ],
          unread: [],
          requests: 4,
        },
      });
      await page.getByTestId('gaps-severity-info').waitFor({ timeout: 10_000 });
      await expect(page.getByTestId('bypass-assistant')).toHaveCount(0);
      expectNoViolations(await checkAccessibility(page));
    });

    test('Forge Review compliance while it is analyzed, after a refusal with its retry, then the report', async ({
      page,
    }) => {
      await discoverForgeGraph(bridge, page, theme);
      await page.getByTestId('forge-execute-btn').click();
      await page.getByTestId('forge-review').waitFor({ timeout: 10_000 });
      await page.getByTestId('tab-anonymization').click();
      await page.getByTestId('framework-select').selectOption('gdpr');
      const request = await bridge.waitForMessage('forge:compliance:request', { timeout: 10_000 });
      // The report is asked on the run as it stands, its methods included.
      expect(
        (request.payload as { anonymizationRules?: Record<string, string> }).anonymizationRules,
      ).toMatchObject({ email: expect.any(String) });
      await page.getByTestId('compliance-loading').waitFor({ state: 'visible', timeout: 5000 });
      expectNoViolations(await checkAccessibility(page));

      // The tab never listened for the error, and read "Analyzing compliance..." for good.
      await answerAll(page, 'forge:compliance:request', 'forge:compliance:error', {
        message: 'Compliance service not configured',
        code: 'NOT_INITIALIZED',
        retryable: false,
      });
      await expect(page.getByTestId('compliance-error-message')).toContainText(
        'The compliance report could not be made: Compliance service not configured',
      );
      await expect(page.getByTestId('compliance-loading')).toHaveCount(0);
      expectNoViolations(await checkAccessibility(page));

      await page.getByTestId('compliance-retry').click();
      await expect(page.getByTestId('compliance-loading')).toBeVisible();
      // Every request sent so far is answered; the first one is no longer awaited.
      await answerAll(page, 'forge:compliance:request', 'forge:compliance:response', {
        report: FORGE_COMPLIANCE_REPORT,
      });
      // In words, as the language says it: the badge printed the code, "PARTIAL".
      await expect(page.getByTestId('compliance-status')).toHaveText('Partial');
      expectNoViolations(await checkAccessibility(page));
    });

    test('Forge Review gaps before any read, then with gaps, then with their decisions', async ({
      page,
    }) => {
      await discoverForgeGraph(bridge, page, theme);
      await page.getByTestId('forge-execute-btn').click();
      await page.getByTestId('forge-review').waitFor({ timeout: 10_000 });
      await page.getByTestId('tab-gaps').click();
      await page.getByTestId('gaps-not-read').waitFor({ timeout: 10_000 });
      const empty = await checkAccessibility(page);
      expectNoViolations(empty);
      expect(
        await contrastMeasuredIn(page, empty, '[data-testid="review-gaps-tab"]'),
      ).toBeGreaterThan(0);

      // The reads come from the simulation, the rehearsal and the target's
      // metadata, each through its own channel: here the metadata's carries
      // them, with a part of the target it could not read.
      await answerGapsRead(bridge, page, FORGE_GAPS, [
        { part: 'currencies', reason: 'INSUFFICIENT_ACCESS' },
      ]);
      await page.getByTestId('gaps-severity-blocking').waitFor({ timeout: 10_000 });
      await expect(page.getByTestId('review-row-gaps-summary')).toHaveText(
        '2 gaps will refuse rows until each is decided.',
      );
      // Under the gaps that refuse rows, those that may are folded: opened,
      // their words are measured with the rest.
      await page.getByTestId('gaps-severity-warning-more').locator('summary').click();
      // The rule's bypass, under it: checked with the rest of the tab.
      await expect(
        page.getByTestId(`gap-${FORGE_GAPS[3].id}`).getByTestId('bypass-assistant-Phone_Bypass'),
      ).toContainText('Data_Load is the smallest permission set');
      const listed = await checkAccessibility(page);
      expectNoViolations(listed);
      expect(
        await contrastMeasuredIn(page, listed, '[data-testid="review-gaps-tab"]'),
      ).toBeGreaterThan(10);
      // The list for the target's admin, opened: each step in a block of its own.
      await page.getByTestId('gaps-admin-list').locator('summary').click();
      await expect(page.getByTestId('gaps-admin-text')).toContainText(
        'Turn off validation rule Phone_Format',
      );
      const admin = await checkAccessibility(page);
      expectNoViolations(admin);
      expect(await contrastMeasuredIn(page, admin, '[data-testid="gaps-admin"]')).toBeGreaterThan(
        2,
      );

      const refused = page.getByTestId(`gap-${FORGE_GAPS[0].id}`);
      await refused.getByTestId('gap-map-value').selectOption('Customer');
      await expect(refused.getByTestId('gap-decided')).toHaveText('Decided: written as “Customer”');
      await page.getByTestId(`gap-${FORGE_GAPS[2].id}`).getByTestId('gap-truncate').click();
      await page.getByTestId(`gap-${FORGE_GAPS[1].id}`).getByTestId('gap-exclude-object').click();
      await expect(page.getByTestId('review-row-gaps-state')).not.toHaveText('Needs you');
      await expect(page.getByTestId('gaps-kept-decisions')).toContainText(
        'Contact: left out of the run',
      );
      await page.getByTestId('review-save-template-open').click();
      await page.getByTestId('review-save-template-form').waitFor();
      const decided = await checkAccessibility(page);
      expectNoViolations(decided);
      expect(
        await contrastMeasuredIn(page, decided, '[data-testid="review-gaps-tab"]'),
      ).toBeGreaterThan(5);

      // The decisions are the run's: Execute sends them with its config.
      await page.getByTestId('execute-button').click();
      const run = await bridge.waitForMessage('forge:execute', { timeout: 10_000 });
      expect((run.payload as { config: Record<string, unknown> }).config).toMatchObject({
        picklistValueMappings: [
          { object: 'Account', field: 'Type', from: 'Prospect', to: 'Customer' },
        ],
        truncateFields: [{ object: 'Account', field: 'Description' }],
        excludedObjects: ['Contact'],
      });
    });

    test('Forge Review saying, before Execute, an object the target user may not create', async ({
      page,
    }) => {
      await discoverForgeGraph(bridge, page, theme);
      await page.getByTestId('forge-execute-btn').click();
      await page.getByTestId('forge-review').waitFor({ timeout: 10_000 });
      await bridge.waitForMessage('forge:metadata-diff:request', { timeout: 10_000 });
      await answerAll(page, 'forge:metadata-diff:request', 'forge:metadata-diff:response', {
        diffs: [
          {
            objectApiName: 'Contact',
            fieldApiName: '',
            issue: 'object_not_createable',
            severity: 'error',
            details:
              'Contact is in the target org, but the user the clone writes as may not create its records there: Execute skips it',
          },
          // One no user can create, said an info, with no grant to ask.
          {
            objectApiName: 'Report',
            fieldApiName: '',
            issue: 'object_not_createable',
            severity: 'info',
            details:
              'Report is in the target org, but no user can create its records there, not even one with Modify All Data: Execute skips it',
            notCreatableBy: 'setup',
          },
        ],
      });
      await answerGapsRead(bridge, page, [
        {
          id: 'object_not_createable|Contact|||',
          kind: 'object_not_createable',
          severity: 'blocking',
          source: 'metadata',
          objectApiName: 'Contact',
          rows: 0,
          decisions: ['exclude_object'],
        },
        {
          id: 'object_through_parent|OpportunityLineItem|||',
          kind: 'object_through_parent',
          severity: 'blocking',
          source: 'metadata',
          objectApiName: 'OpportunityLineItem',
          rows: 0,
          detail: { editOn: ['Opportunity'] },
          decisions: ['exclude_object'],
        },
        {
          id: 'object_setup_only|Report|||',
          kind: 'object_setup_only',
          severity: 'info',
          source: 'metadata',
          objectApiName: 'Report',
          rows: 0,
          decisions: ['exclude_object'],
        },
      ]);
      await page.getByTestId('tab-metadata').click();
      await expect(page.getByTestId('diff-0')).toContainText('Execute skips it');
      await expect(page.getByTestId('diff-1')).toContainText('no grant would open it');
      await expectReadable(page, theme);

      // A gap that refuses rows opened its row by itself.
      await expect(page.getByTestId('gaps-severity-blocking')).toContainText(
        'Object the user the clone writes as may not create in the target',
      );
      await expectReadable(page, theme);
    });

    test('Forge Review searching its graph, then the controls of the run with a filter refused', async ({
      page,
    }) => {
      await discoverForgeGraph(bridge, page, theme);
      await page.getByTestId('forge-execute-btn').click();
      await page.getByTestId('forge-review').waitFor({ timeout: 10_000 });
      await page.getByTestId('tab-plan').click();

      // The search marks the object it matches on the graph, and offers to
      // leave out the branch it heads.
      await page.getByTestId('review-graph-search-input').fill('cont');
      await expect(page.getByTestId('review-graph-search-count')).toHaveText(
        '1 object matches, marked in the graph.',
      );
      await expect(
        page.locator('[data-testid="progress-node"][data-highlighted="true"]'),
      ).toHaveCount(1);
      const searched = await checkAccessibility(page);
      expectNoViolations(searched);
      expect(
        await contrastMeasuredIn(page, searched, '[data-testid="review-graph-search"]'),
      ).toBeGreaterThan(2);

      await page.getByTestId('tab-controls').click();
      await page.getByTestId('review-controls-tab').waitFor({ timeout: 10_000 });
      await answerAll(page, 'forge:users:request', 'forge:users:response', {
        orgId: QA_SANDBOX.id,
        users: [{ id: '005000000000101AAA', name: 'Ada Admin', username: 'ada@example.invalid' }],
        truncated: false,
      });
      await page.getByTestId('controls-object').selectOption('Contact');
      await answerAll(page, 'sync:describe-fields', 'sync:describe-fields:response', {
        objectApiName: 'Contact',
        sourceFields: [
          { apiName: 'Email', label: 'Email', type: 'email' },
          { apiName: 'Fax', label: 'Fax', type: 'phone' },
          { apiName: 'Region__c', label: 'Region', type: 'string' },
        ],
        targetFields: [{ apiName: 'Area__c', label: 'Area', type: 'string' }],
      });
      await page.getByTestId('controls-field-Fax').check();
      await page.getByTestId('controls-filter-where').fill('Email != null -- all');
      await page.getByTestId('controls-filter-apply').click();
      await page.getByTestId('controls-filter-refused').waitFor();
      const refused = await checkAccessibility(page);
      expectNoViolations(refused);
      expect(
        await contrastMeasuredIn(page, refused, '[data-testid="review-controls-tab"]'),
      ).toBeGreaterThan(5);

      await page.getByTestId('controls-filter-where').fill('Email != null');
      await page.getByTestId('controls-filter-apply').click();
      await page.getByTestId('controls-owner-source').fill('005000000000001AAA');
      await page.getByTestId('controls-owner-target').selectOption('005000000000101AAA');
      await page.getByTestId('controls-owner-add').click();
      await expect(page.getByTestId('controls-said')).toHaveText('Kept with the run.');
      const kept = await checkAccessibility(page);
      expectNoViolations(kept);

      // What the controls set is the run's: Execute sends it with its config.
      // The query goes as the records it chooses: its WHERE chooses them, and
      // filters no other read of Account — a parent account one of them names
      // is read as a parent —, so the filters of each object are the ones the
      // controls set, and no more.
      await page.getByTestId('execute-button').click();
      const run = await bridge.waitForMessage('forge:execute', { timeout: 10_000 });
      const config = (run.payload as { config: Record<string, unknown> }).config;
      expect(config).toMatchObject({
        soqlQuery: FORGE_AI_DRAFT,
        queryScope: 'records',
        fieldExclusions: { Contact: ['Fax'] },
        ownerMappings: { '005000000000001AAA': '005000000000101AAA' },
      });
      expect(config['objectSoqlFilters']).toEqual({ Contact: 'Email != null' });
    });

    test('Forge Review of a starter template, saying its record counts come with discovery', async ({
      page,
    }) => {
      await navigateToModule(bridge, page, 'forge', 'forge-page', { theme, orgs: true });
      await page.getByTestId('forge-tab-template').click();
      await page.getByTestId('forge-template-builtin-builtin:account-360').click();
      await page.getByTestId('forge-template-record-id').fill(fakeId('001', 1));
      await page.getByTestId('forge-target-org').click();
      await page.getByTestId(`forge-target-org-option-${QA_SANDBOX.id}`).click();
      await page.getByTestId('forge-other-ways-toggle').click();
      await page.getByTestId('forge-quick-start-template-btn').click();

      // No discovery counted the template's tables: each is cloned, none is
      // an empty table, and the card says where the counts come from.
      await page.getByTestId('forge-preview-not-counted').waitFor({ timeout: 10_000 });
      await expect(page.getByTestId('forge-preview-clone')).toContainText(
        '4 objects · records not counted',
      );
      await expect(page.getByTestId('forge-preview-skipped-empty')).toHaveCount(0);
      // The plan the extension makes of that graph reckons from its zeros:
      // the Plan row says the records are not counted, and no call or
      // duration reckoned from them.
      await page.getByTestId('tab-plan').click();
      await answerAll(page, 'forge:plan:request', 'forge:plan:response', {
        plan: {
          waves: [
            {
              order: 0,
              objectApiNames: ['Account', 'Contact', 'Opportunity', 'Case'],
              totalRecords: 0,
              estimatedDurationSeconds: 0,
              estimatedApiCalls: 0,
            },
          ],
          totalRecords: 0,
          totalApiCalls: 0,
          estimatedDurationSeconds: 0,
          cycleResolutions: [],
        },
      });
      await expect(page.getByTestId('review-plan-summary')).toHaveText('records not counted');
      await expect(page.getByTestId('wave-0')).not.toContainText('API call');
      const review = await checkAccessibility(page);
      expectNoViolations(review);
      expect(
        await contrastMeasuredIn(page, review, '[data-testid="forge-preview-not-counted"]'),
      ).toBeGreaterThan(0);
    });

    test('Forge Review copying files while the run anonymizes, then the files it copied', async ({
      page,
    }) => {
      await navigateToModule(bridge, page, 'forge', 'forge-page', { theme, orgs: true });
      await page.getByTestId('forge-tab-soql').click();
      await page.getByTestId('forge-input-soql').fill(FORGE_AI_DRAFT);
      await page.getByTestId('forge-target-org').click();
      await page.getByTestId(`forge-target-org-option-${QA_SANDBOX.id}`).click();
      await page.getByTestId('forge-anonymize-toggle').check({ force: true });
      await page.getByTestId('forge-discover-btn').click();
      await page.waitForSelector('[data-testid="forge-discovery-loading"]', { timeout: 10_000 });
      await answerAll(page, 'forge:discover', 'forge:discover:response', {
        graph: FORGE_RUN_GRAPH,
      });
      await page.getByTestId('forge-execute-btn').click();

      // The copy turned on: the size, and the confirmation that holds Execute,
      // in the column of the run. The graph, closed in its Plan row here, is
      // scanned open on Review by the test of its minimap: its nodes were
      // buttons holding their own checkbox (nested-interactive) until the card
      // stopped being one.
      const reviewScan = {};
      await page.getByTestId('forge-files-toggle').check();
      await page.waitForSelector('[data-testid="forge-files-as-is"]', { timeout: 10_000 });
      await expect(page.getByTestId('execute-button')).toBeDisabled();
      await toMiddle(page, 'forge-files-as-is');
      const asked = await checkAccessibility(page, reviewScan);
      expectNoViolations(asked);
      expect(
        await contrastMeasuredIn(page, asked, '[data-testid="forge-files-as-is"]'),
      ).toBeGreaterThan(0);

      await page.getByTestId('forge-files-as-is-accept').check();
      // A run that anonymizes waits on the source org's classification of its fields too.
      await answerAll(page, 'forge:classification:request', 'forge:classification:response', {
        objects: [],
        requests: 1,
        refused: [],
      });
      await expect(page.getByTestId('execute-button')).toBeEnabled();
      await toMiddle(page, 'forge-files-option');
      const accepted = await checkAccessibility(page, reviewScan);
      expectNoViolations(accepted);
      expect(
        await contrastMeasuredIn(page, accepted, '[data-testid="forge-files-option"]'),
      ).toBeGreaterThan(0);

      // A size the field refuses, then Execute: the run takes the last size
      // the field took, never the 5 that typing 50 went through.
      const size = page.getByTestId('forge-files-max-size');
      await size.fill('20');
      await size.blur();
      await size.fill('');
      await size.pressSequentially('50');
      await expect(size).toHaveAttribute('aria-invalid', 'true');
      expectNoViolations(await checkAccessibility(page, reviewScan));

      await page.getByTestId('execute-button').click();
      await page.waitForSelector('[data-testid="forge-execution"]', { timeout: 10_000 });
      const execute = await bridge.waitForMessage('forge:execute', { timeout: 10_000 });
      expect((execute.payload as Record<string, unknown>).files).toEqual({
        maxFileSizeMB: 20,
        acceptedAsIs: true,
      });
      await answerAll(page, 'forge:execute', 'forge:execute:response', {
        result: {
          forgeId: 'forge-run-files',
          status: 'success',
          graph: FORGE_RUN_GRAPH,
          duration: 3_000,
          timestamp: '2026-09-01T08:00:00.000Z',
          idRemapCount: 3,
          createdCount: 1,
          files: {
            maxFileBytes: 10 * 1_048_576,
            objects: [
              {
                objectApiName: 'ContentDocument',
                planned: 2,
                plannedBytes: 24_000,
                copied: 1,
                failed: 1,
              },
              { objectApiName: 'Attachment', planned: 1, plannedBytes: 512, copied: 1, failed: 0 },
            ],
            links: 1,
            leftOut: [
              {
                objectApiName: 'ContentDocument',
                sourceId: fakeId('069', 1),
                name: 'Site survey.mov',
                bytes: 48 * 1_048_576,
                reason: 'too-large',
              },
            ],
            remainingStorageBytes: 200 * 1_048_576,
          },
          fileContentFieldsLeftOut: [{ objectApiName: 'QuoteDocument', fields: ['Document'] }],
          encryptedFieldsLeftOut: [{ objectApiName: 'Quote', fields: ['Tax_Id__c'] }],
          picklistValuesChanged: [
            {
              objectApiName: 'Quote',
              field: 'Status',
              reason: 'record-type',
              values: ['Presented'],
              rows: 1,
              recordType: 'Retail',
              replacedBy: 'Draft',
              replacement: 'default',
            },
          ],
          currenciesReplaced: [
            {
              objectApiName: 'Quote',
              from: 'GBP',
              to: 'USD',
              chosenBy: 'corporate',
              rows: 1,
              fields: ['Discount__c'],
            },
            // A price that followed its lines into their record's currency,
            // and an opportunity whose dated rates could not be confirmed.
            {
              objectApiName: 'PricebookEntry',
              from: 'GBP',
              to: 'EUR',
              chosenBy: 'lines',
              rows: 2,
              fields: ['UnitPrice'],
              atTargetRate: true,
            },
            {
              objectApiName: 'Opportunity',
              from: 'GBP',
              to: 'USD',
              chosenBy: 'corporate',
              rows: 1,
              fields: ['Amount'],
              datedUnconfirmed: 'CloseDate',
            },
          ],
          writtenWithoutFields: [
            {
              objectApiName: 'Contact',
              rows: 1,
              fields: [
                {
                  field: 'Phone',
                  refusedBy: 'validation-rule',
                  reason:
                    'FIELD_CUSTOM_VALIDATION_EXCEPTION: Enter the phone in international format',
                  rows: 1,
                },
              ],
            },
            {
              objectApiName: 'Quote',
              rows: 2,
              fields: [
                {
                  field: 'Rating__c',
                  refusedBy: 'restricted-picklist',
                  reason:
                    'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value for restricted picklist field: Yes',
                  rows: 2,
                },
              ],
            },
          ],
        },
      });
      await page.waitForSelector('[data-testid="forge-results-files"]', { timeout: 10_000 });
      await page.waitForSelector('[data-testid="forge-results-file-content"]', {
        timeout: 10_000,
      });
      await page.waitForSelector('[data-testid="forge-results-encrypted"]', { timeout: 10_000 });
      await openRunDetail(page);
      await page.waitForSelector('[data-testid="forge-results-picklists"]', { timeout: 10_000 });
      await page.waitForSelector('[data-testid="forge-results-currencies"]', { timeout: 10_000 });
      await page.waitForSelector('[data-testid="forge-results-written-without"]', {
        timeout: 10_000,
      });
      // The price that followed its lines and the rates that could not be
      // confirmed are scanned with the rest.
      await expect(page.locator('[data-testid="forge-results-currencies-row"]')).toHaveCount(3);
      await expect(
        page.locator('[data-testid="forge-results-currencies"]', {
          hasText: 'the dated rates of CloseDate could not be confirmed',
        }),
      ).toHaveCount(1);
      const results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="forge-results-file-content"]'),
      ).toBeGreaterThan(0);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="forge-results-encrypted"]'),
      ).toBeGreaterThan(0);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="forge-results-picklists"]'),
      ).toBeGreaterThan(0);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="forge-results-currencies"]'),
      ).toBeGreaterThan(0);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="forge-results-written-without"]'),
      ).toBeGreaterThan(0);
    });

    test('Seed page', async ({ page }) => {
      await navigateToModule(bridge, page, 'seed', 'panel-app', { theme });
      await bridge.respond('org:list:response', { orgs: MOCK_ORGS });
      await page.waitForSelector('[data-testid="seed-page"]', { timeout: 5000 }).catch(() => {
        // Page may render EmptyState if orgs not processed yet — still scan
      });
      const results = await checkAccessibility(page);
      expectNoViolations(results);
    });

    test('Seed Clone preview saying what the clone leaves to the platform', async ({ page }) => {
      await navigateToModule(bridge, page, 'seed', 'seed-page', { theme, orgs: true });
      await page.getByTestId('mode-card-clone').click();
      // The first connected org is the target: the other is the source.
      await page.getByTestId('clone-source-select').selectOption(QA_SANDBOX.id);
      await bridge.waitForMessage('seed:clone:describe-source', { timeout: 10_000 });
      await answerAll(page, 'seed:clone:describe-source', 'seed:clone:describe-source:response', {
        objects: [{ apiName: 'FeedItem', label: 'Feed Item', recordCount: -1 }],
      });
      await page.getByTestId('clone-wizard-next').click();
      await page.getByTestId('clone-obj-check-FeedItem').check();
      await page.getByTestId('clone-wizard-next').click();
      await bridge.waitForMessage('seed:clone:preview', { timeout: 10_000 });
      await answerAll(page, 'seed:clone:preview', 'seed:clone:preview:response', {
        objects: [
          {
            objectApiName: 'FeedItem',
            recordCount: 4,
            leftToThePlatform: 40,
            sampleRecords: [{ Type: 'CreateRecordEvent' }, { Type: 'CallLogPost' }],
            relationships: [],
          },
        ],
        insertOrder: ['FeedItem'],
      });
      await page.waitForSelector('[data-testid="clone-preview-left-to-the-platform"]', {
        timeout: 10_000,
      });
      const results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(
        await contrastMeasuredIn(
          page,
          results,
          '[data-testid="clone-preview-left-to-the-platform"]',
        ),
      ).toBeGreaterThan(0);
    });

    test('Seed gallery with its Agentforce test scenarios, the draft card and a pack file that does not hold', async ({
      page,
    }) => {
      await navigateToModule(bridge, page, 'seed', 'seed-page', { theme, orgs: true, ai: true });
      await openScenarioGallery(bridge, page);
      await page.waitForSelector('[data-testid="scenario-card-draft"]', { timeout: 10_000 });
      const results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="seed-scenarios"]'),
      ).toBeGreaterThan(0);
    });

    test('Seed scenario review, its topics opened and its edit refused with the field', async ({
      page,
    }) => {
      await navigateToModule(bridge, page, 'seed', 'seed-page', { theme, orgs: true });
      await openScenarioReview(bridge, page);
      await page.locator('[data-testid="scenario-review-topics"] summary').first().click();
      await page.getByTestId('btn-scenario-edit').click();
      await page.getByTestId('scenario-review-text').fill('{"version": 1}');
      await page.getByTestId('btn-scenario-apply').click();
      await page.waitForSelector('[data-testid="scenario-review-problems"]', { timeout: 10_000 });
      const results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="scenario-review-problems"]'),
      ).toBeGreaterThan(0);
    });

    test('Seed scenario confirmation saying the org has no Knowledge', async ({ page }) => {
      await navigateToModule(bridge, page, 'seed', 'seed-page', { theme, orgs: true });
      await openScenarioConfirm(bridge, page);
      const results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="scenario-knowledge-absent"]'),
      ).toBeGreaterThan(0);
    });

    test('Seed scenario results with the agent test file matched and written', async ({ page }) => {
      await navigateToModule(bridge, page, 'seed', 'seed-page', { theme, orgs: true });
      await openScenarioConfirm(bridge, page);
      await page.getByTestId('btn-scenario-start').click();
      await bridge.waitForMessage('seed:scenario:execute', { timeout: 10_000 });
      await answerAll(page, 'seed:scenario:execute', 'seed:execute:response', SCENARIO_RESULT);
      await bridge.waitForMessage('seed:scenario:agents', { timeout: 10_000 });
      await answerAll(page, 'seed:scenario:agents', 'seed:scenario:agents:response', {
        orgId: DEV_SANDBOX.id,
        agents: { kind: 'agents', agents: [SCENARIO_AGENT] },
        project: { kind: 'dx', dir: '/workspace' },
      });
      for (const topic of RETAIL_ORDERS_PACK.topics) {
        await page.getByTestId(`scenario-tests-map-${topic.key}`).selectOption('Order_Issues');
      }
      await page.getByTestId('btn-scenario-tests-write').click();
      await bridge.waitForMessage('seed:scenario:test-file', { timeout: 10_000 });
      await answerAll(page, 'seed:scenario:test-file', 'seed:scenario:test-file:response', {
        runId: 'scenario-run-1',
        outcome: {
          kind: 'written',
          path: '/workspace/specs/Retail_Service_Agent-retail-orders-sandforge-testSpec.yaml',
          specPath: 'specs/Retail_Service_Agent-retail-orders-sandforge-testSpec.yaml',
          apiName: 'Retail_Service_Agent_retail_orders_SandForge',
          commands: {
            create:
              'sf agent test create --spec specs/Retail_Service_Agent-retail-orders-sandforge-testSpec.yaml --api-name Retail_Service_Agent_retail_orders_SandForge -o DevSandbox',
            run: 'sf agent test run --api-name Retail_Service_Agent_retail_orders_SandForge --wait 10 -o DevSandbox',
          },
          leftOut: [
            {
              test: 'retail-orders-out-1',
              reason: 'no-guard-topic',
              message: 'No topic of the agent declines what no topic covers.',
            },
          ],
        },
      });
      await page.waitForSelector('[data-testid="scenario-tests-create"]', { timeout: 10_000 });
      const results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="scenario-tests-outcome"]'),
      ).toBeGreaterThan(0);
    });

    test('Seed scenario confirmation in an org with Knowledge, its bodies in Summary and its articles to be published', async ({
      page,
    }) => {
      await navigateToModule(bridge, page, 'seed', 'seed-page', { theme, orgs: true });
      await openScenarioConfirm(bridge, page, true);
      const results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="scenario-knowledge-publication"]'),
      ).toBeGreaterThan(0);
    });

    test('Seed scenario results with its articles published and linked, one left a draft and one case not linked', async ({
      page,
    }) => {
      await navigateToModule(bridge, page, 'seed', 'seed-page', { theme, orgs: true });
      await openScenarioConfirm(bridge, page, true);
      await page.getByTestId('btn-scenario-start').click();
      await bridge.waitForMessage('seed:scenario:execute', { timeout: 10_000 });
      await answerAll(
        page,
        'seed:scenario:execute',
        'seed:execute:response',
        SCENARIO_RESULT_WITH_KNOWLEDGE,
      );
      await page.waitForSelector('[data-testid="scenario-knowledge-drafts-left"]', {
        timeout: 10_000,
      });
      const results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="scenario-results-knowledge"]'),
      ).toBeGreaterThan(0);
    });

    test('Seed scenario results in an org with no Agentforce agent, saying to create one', async ({
      page,
    }) => {
      await navigateToModule(bridge, page, 'seed', 'seed-page', { theme, orgs: true });
      await openScenarioConfirm(bridge, page);
      await page.getByTestId('btn-scenario-start').click();
      await bridge.waitForMessage('seed:scenario:execute', { timeout: 10_000 });
      await answerAll(page, 'seed:scenario:execute', 'seed:execute:response', SCENARIO_RESULT);
      await bridge.waitForMessage('seed:scenario:agents', { timeout: 10_000 });
      await answerAll(page, 'seed:scenario:agents', 'seed:scenario:agents:response', {
        orgId: DEV_SANDBOX.id,
        agents: { kind: 'no-agent', reason: 'none', message: 'none' },
        project: { kind: 'folder', dir: '/workspace' },
      });
      await page.waitForSelector('[data-testid="scenario-tests-no-agent"]', { timeout: 10_000 });
      const results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="scenario-tests-no-agent"]'),
      ).toBeGreaterThan(0);
    });

    test('Seed scenario draft stopped, its topics written and incomplete', async ({ page }) => {
      await navigateToModule(bridge, page, 'seed', 'seed-page', { theme, orgs: true, ai: true });
      await openScenarioGallery(bridge, page);
      await page.getByTestId('btn-draft-scenario').click();
      await page
        .getByTestId('scenario-draft-text')
        .fill('An online shop. Write to jane@gmail.com.');
      await pressByKeyboard(page, page.getByTestId('btn-scenario-draft-start'));
      await expectWorkFocused(page.getByTestId('scenario-draft-busy'));
      await bridge.waitForMessage('ai:scenario-draft', { timeout: 10_000 });
      await answerAll(page, 'ai:scenario-draft', 'ai:scenario-draft:response', {
        success: false,
        code: 'CANCELLED',
        sentText: 'An online shop. Write to jane@gmail.example.',
        draft: {
          ...RETAIL_ORDERS_PACK,
          topics: RETAIL_ORDERS_PACK.topics.map((topic, index) =>
            index === 0
              ? topic
              : { key: topic.key, label: topic.label, utterances: topic.utterances },
          ),
        },
      });
      await page.waitForSelector('[data-testid="scenario-draft-partial"]', { timeout: 10_000 });
      await expectOutcomeFocused(page.getByTestId('scenario-draft-stopped'));
      const results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="scenario-draft-partial"]'),
      ).toBeGreaterThan(0);
    });

    test('Seed Clone while its preview is prepared, saying so', async ({ page }) => {
      await navigateToModule(bridge, page, 'seed', 'seed-page', { theme, orgs: true });
      await page.getByTestId('mode-card-clone').click();
      await page.getByTestId('clone-source-select').selectOption(QA_SANDBOX.id);
      await bridge.waitForMessage('seed:clone:describe-source', { timeout: 10_000 });
      await answerAll(page, 'seed:clone:describe-source', 'seed:clone:describe-source:response', {
        objects: [{ apiName: 'Account', label: 'Account', recordCount: -1 }],
      });
      await page.getByTestId('clone-wizard-next').click();
      await page.getByTestId('clone-obj-check-Account').check();
      await page.getByTestId('clone-wizard-next').click();
      // Never answered: the preview stays on its way.
      await page.waitForSelector('[data-testid="clone-preview-loading"]', { timeout: 10_000 });
      const results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="clone-preview-loading"]'),
      ).toBeGreaterThan(0);
    });

    /** The Seed Clone wizard at its preview of accounts and contacts, their lookups both ways. */
    async function previewAccountsAndContacts(page: Page): Promise<void> {
      await navigateToModule(bridge, page, 'seed', 'seed-page', { theme, orgs: true });
      await page.getByTestId('mode-card-clone').click();
      await page.getByTestId('clone-source-select').selectOption(QA_SANDBOX.id);
      await bridge.waitForMessage('seed:clone:describe-source', { timeout: 10_000 });
      await answerAll(page, 'seed:clone:describe-source', 'seed:clone:describe-source:response', {
        objects: [
          { apiName: 'Account', label: 'Account', recordCount: -1 },
          { apiName: 'Contact', label: 'Contact', recordCount: -1 },
        ],
      });
      await page.getByTestId('clone-wizard-next').click();
      await page.getByTestId('clone-obj-check-Account').check();
      await page.getByTestId('clone-obj-check-Contact').check();
      await page.getByTestId('clone-wizard-next').click();
      await bridge.waitForMessage('seed:clone:preview', { timeout: 10_000 });
      await answerAll(page, 'seed:clone:preview', 'seed:clone:preview:response', {
        objects: [
          {
            objectApiName: 'Account',
            recordCount: 16,
            sampleRecords: [{ Name: 'Acme' }],
            relationships: [
              { field: 'ParentId', referenceTo: 'Account' },
              { field: 'Key_Contact__c', referenceTo: 'Contact' },
            ],
          },
          {
            objectApiName: 'Contact',
            recordCount: 18,
            sampleRecords: [{ LastName: 'Doe' }],
            relationships: [{ field: 'AccountId', referenceTo: 'Account' }],
          },
        ],
        insertOrder: ['Account', 'Contact'],
        filledAfterInsert: [
          { objectApiName: 'Account', field: 'ParentId', referenceTo: 'Account' },
          { objectApiName: 'Account', field: 'Key_Contact__c', referenceTo: 'Contact' },
        ],
        sourceOnlyLookups: [
          { objectApiName: 'Contact', field: 'Legacy_Account__c', referenceTo: 'Account' },
        ],
        targetOnlyRequiredLookups: [
          { objectApiName: 'Contact', field: 'Region__c', referenceTo: 'Region__c' },
        ],
      });
      await page.waitForSelector('[data-testid="clone-preview-filled-after"]', {
        timeout: 10_000,
      });
    }

    test('Seed Clone preview naming the lookups a second pass fills in, those only the source has, and those the target requires that the source lacks', async ({
      page,
    }) => {
      await previewAccountsAndContacts(page);
      const results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="clone-preview-filled-after"]'),
      ).toBeGreaterThan(0);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="clone-preview-source-only"]'),
      ).toBeGreaterThan(0);
      expect(
        await contrastMeasuredIn(
          page,
          results,
          '[data-testid="clone-preview-target-only-required"]',
        ),
      ).toBeGreaterThan(0);
    });

    test('Seed Clone preview set aside once another org is selected after it, saying why', async ({
      page,
    }) => {
      await previewAccountsAndContacts(page);
      // Selected in the sidebar after the preview: the run would have gone there.
      await sendExtensionMessage(page, {
        type: 'org:selected',
        id: 'host-org-selected',
        payload: { orgId: QA_SANDBOX.id },
      });
      await page.waitForSelector('[data-testid="clone-error"]', { timeout: 10_000 });
      const results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="clone-error"]'),
      ).toBeGreaterThan(0);
    });

    test('Seed Clone while it runs', async ({ page }) => {
      await previewAccountsAndContacts(page);
      await page.getByTestId('clone-preview-execute').click();
      await page.waitForSelector('[data-testid="clone-executing"]', { timeout: 10_000 });
      const results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="clone-executing"]'),
      ).toBeGreaterThan(0);
    });

    test('Seed Clone results saying what the second pass left empty, which fields the target lacks, and the owners it does not hold', async ({
      page,
    }) => {
      await previewAccountsAndContacts(page);
      await page.getByTestId('clone-preview-execute').click();
      await bridge.waitForMessage('seed:clone:execute', { timeout: 10_000 });
      await answerAll(page, 'seed:clone:execute', 'seed:clone:execute:response', {
        status: 'success',
        totalSourceRecords: 34,
        totalInserted: 34,
        totalFailed: 0,
        durationMs: 4200,
        secondPass: {
          owed: 3,
          filled: 2,
          samples: [
            {
              record: `Account source=${fakeId('001', 7)} target=${fakeId('001', 8)} Key_Contact__c=<source ${fakeId('003', 9)}>`,
              messages: [
                `Cycle FK 'Key_Contact__c' could not be resolved — referenced parent (source ${fakeId('003', 9)}) was not cloned`,
              ],
            },
          ],
        },
        objectResults: [
          {
            objectApiName: 'Account',
            sourceCount: 16,
            insertedCount: 16,
            failedCount: 0,
            fieldsNotInTarget: ['Legacy__c', 'Region__c'],
            idMappings: [{ sourceId: fakeId('001', 7), targetId: fakeId('001', 8) }],
            errors: [],
          },
          {
            objectApiName: 'Contact',
            sourceCount: 18,
            insertedCount: 18,
            failedCount: 0,
            lookupsNotCarried: [{ field: 'OwnerId', records: 18 }],
            encryptedLeftOut: ['SSN__c'],
            idMappings: [{ sourceId: fakeId('003', 1), targetId: fakeId('003', 2) }],
            errors: [],
          },
        ],
      });
      await page.waitForSelector('[data-testid="clone-results-second-pass"]', {
        timeout: 10_000,
      });
      await expect(page.getByTestId('clone-results-lookups-not-carried')).toContainText(
        'Contact — OwnerId on 18 records',
      );
      await expect(page.getByTestId('clone-results-encrypted')).toContainText('Contact.SSN__c');
      const results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="clone-results-second-pass"]'),
      ).toBeGreaterThan(0);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="clone-results-encrypted"]'),
      ).toBeGreaterThan(0);
      expect(
        await contrastMeasuredIn(
          page,
          results,
          '[data-testid="clone-results-fields-not-in-target"]',
        ),
      ).toBeGreaterThan(0);
      expect(
        await contrastMeasuredIn(
          page,
          results,
          '[data-testid="clone-results-lookups-not-carried"]',
        ),
      ).toBeGreaterThan(0);
    });

    test('Seed Clone results of a clone cancelled before its second pass', async ({ page }) => {
      await previewAccountsAndContacts(page);
      await page.getByTestId('clone-preview-execute').click();
      await bridge.waitForMessage('seed:clone:execute', { timeout: 10_000 });
      await answerAll(page, 'seed:clone:execute', 'seed:clone:execute:response', {
        status: 'partial',
        cancelled: true,
        totalSourceRecords: 16,
        totalInserted: 16,
        totalFailed: 0,
        durationMs: 2100,
        secondPass: {
          owed: 2,
          filled: 0,
          cancelledBefore: true,
          samples: [
            {
              record: 'Account: 2 lookups not sent',
              messages: ['The run was cancelled before they were filled in: they stay empty.'],
            },
          ],
        },
        objectResults: [
          {
            objectApiName: 'Account',
            sourceCount: 16,
            insertedCount: 16,
            failedCount: 0,
            idMappings: [{ sourceId: fakeId('001', 7), targetId: fakeId('001', 8) }],
            errors: [],
          },
        ],
      });
      await page.waitForSelector('[data-testid="clone-results-cancelled"]', { timeout: 10_000 });
      const results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="clone-results-cancelled"]'),
      ).toBeGreaterThan(0);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="clone-results-second-pass"]'),
      ).toBeGreaterThan(0);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="clone-result-header"]'),
      ).toBeGreaterThan(0);
    });

    test('Seed Clone preview neutralizing emails and phone numbers, then keeping them, with the warning it gives', async ({
      page,
    }) => {
      await previewAccountsAndContacts(page);
      await expect(page.getByTestId('clone-preview-contact-points')).toBeVisible();
      let results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="clone-preview-contact-points"]'),
      ).toBeGreaterThan(0);

      await page.getByTestId('clone-keep-contact-points').check();
      await expect(page.getByTestId('clone-keep-contact-points-warning')).toBeVisible();
      results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(
        await contrastMeasuredIn(
          page,
          results,
          '[data-testid="clone-keep-contact-points-warning"]',
        ),
      ).toBeGreaterThan(0);
    });

    for (const contactPoints of [
      {
        neutralized: true,
        fields: [
          { objectApiName: 'Contact', field: 'Email', kind: 'email', values: 18 },
          { objectApiName: 'Contact', field: 'Phone', kind: 'phone', values: 12 },
        ],
        values: 30,
      },
      { neutralized: false, fields: [], values: 0 },
    ]) {
      test(`Seed Clone results saying the emails and phone numbers were ${contactPoints.neutralized ? 'neutralized' : 'kept as read'}`, async ({
        page,
      }) => {
        await previewAccountsAndContacts(page);
        await page.getByTestId('clone-preview-execute').click();
        await bridge.waitForMessage('seed:clone:execute', { timeout: 10_000 });
        await answerAll(page, 'seed:clone:execute', 'seed:clone:execute:response', {
          status: 'success',
          totalSourceRecords: 18,
          totalInserted: 18,
          totalFailed: 0,
          durationMs: 1800,
          contactPoints,
          objectResults: [
            {
              objectApiName: 'Contact',
              sourceCount: 18,
              insertedCount: 18,
              failedCount: 0,
              idMappings: [{ sourceId: fakeId('003', 1), targetId: fakeId('003', 2) }],
              errors: [],
            },
          ],
        });
        await page.waitForSelector('[data-testid="forge-results-contact-points"]', {
          timeout: 10_000,
        });
        const results = await checkAccessibility(page);
        expectNoViolations(results);
        expect(
          await contrastMeasuredIn(page, results, '[data-testid="forge-results-contact-points"]'),
        ).toBeGreaterThan(0);
      });
    }

    test('Seed Clone with no org selected, its target picked on the first step, and the objects step saying why once it is gone', async ({
      page,
    }) => {
      // Neither org connected: nothing is selected, so the clone has no target
      // until one is picked beside the source.
      const expired = MOCK_ORGS.map((org) => ({ ...org, status: 'expired' }));
      await navigateToModule(bridge, page, 'seed', 'panel-app', { theme });
      await bridge.seedOrgs(expired);
      await page.getByTestId('mode-card-clone').click();
      await page.waitForSelector('[data-testid="clone-target-select"]', { timeout: 10_000 });
      const atSource = await checkAccessibility(page);
      expectNoViolations(atSource);
      expect(
        await contrastMeasuredIn(page, atSource, '[data-testid="clone-target-column"]'),
      ).toBeGreaterThan(0);

      await page.getByTestId('clone-source-select').selectOption(DEV_SANDBOX.id);
      await bridge.waitForMessage('seed:clone:describe-source', { timeout: 10_000 });
      await answerAll(page, 'seed:clone:describe-source', 'seed:clone:describe-source:response', {
        objects: [{ apiName: 'Account', label: 'Account', recordCount: -1 }],
      });
      await page.getByTestId('clone-target-select').selectOption(QA_SANDBOX.id);
      await page.waitForSelector('[data-testid="clone-target-column"] [data-testid="org-badge"]', {
        timeout: 10_000,
      });
      const bothPicked = await checkAccessibility(page);
      expectNoViolations(bothPicked);

      await page.getByTestId('clone-wizard-next').click();
      await page.getByTestId('clone-obj-check-Account').check();
      // The target's org is gone from the list.
      await bridge.seedOrgs(expired.filter((org) => org.id !== QA_SANDBOX.id));
      await page.waitForSelector('[data-testid="clone-needs-both-orgs"]', { timeout: 10_000 });
      const results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="clone-needs-both-orgs"]'),
      ).toBeGreaterThan(0);
    });

    test('Sync page', async ({ page }) => {
      await navigateToModule(bridge, page, 'sync', 'panel-app', { theme });
      await bridge.respond('org:list:response', { orgs: MOCK_ORGS });
      await page.waitForSelector('[data-testid="sync-page"]', { timeout: 5000 }).catch(() => {
        // Scan whatever state rendered
      });
      const results = await checkAccessibility(page);
      expectNoViolations(results);
    });

    test('Monitor page', async ({ page }) => {
      // Monitor shows empty state without org selection — scan the empty state
      await navigateToModule(bridge, page, 'monitor', 'panel-app', { theme });
      await page.waitForTimeout(1000);
      const results = await checkAccessibility(page);
      expectNoViolations(results);
    });

    test('Compare page', async ({ page }) => {
      await navigateToModule(bridge, page, 'compare', 'panel-app', { theme });
      await bridge.respond('org:list:response', { orgs: MOCK_ORGS });
      await page.waitForSelector('[data-testid="compare-page"]', { timeout: 5000 }).catch(() => {
        // May show EmptyState if < 2 orgs processed — still scan
      });
      // Run Comparison off, with why under it: scanned with the rest.
      await expect(page.getByTestId('compare-run-needs')).toHaveText(
        'Pick a source and a different target org',
      );
      const results = await checkAccessibility(page);
      expectNoViolations(results);
    });

    test('DataOps page', async ({ page }) => {
      await navigateToModule(bridge, page, 'dataops', 'panel-app', { theme });
      await page.waitForSelector('[data-testid="dataops-page"]', { timeout: 5000 }).catch(() => {
        // Scan whatever state rendered
      });
      const results = await checkAccessibility(page);
      expectNoViolations(results);
    });

    test('Automation page', async ({ page }) => {
      await navigateToModule(bridge, page, 'automation', 'panel-app', { theme });
      await bridge.respond('org:list:response', { orgs: MOCK_ORGS });
      await page.waitForSelector('[data-testid="automation-page"]', { timeout: 5000 }).catch(() => {
        // May show EmptyState without orgs — still scan
      });
      const results = await checkAccessibility(page);
      expectNoViolations(results);
    });

    test('Automation canvas with no pipeline open, then one with no step, no trigger and no run', async ({
      page,
    }) => {
      await navigateToModule(bridge, page, 'automation', 'automation-page', { theme, orgs: true });
      // It said "Drag a step to the canvas" over a literal "link".
      const canvas = page.getByTestId('pipeline-canvas');
      await expect(canvas).toContainText('No pipeline open');
      await expect(page.getByTestId('palette-listed')).toBeVisible();
      await page.getByTestId('palette-why').getByText('Why?').click();
      await expect(page.getByTestId('palette-runnable-note')).toBeVisible();
      const none = await checkAccessibility(page);
      expectNoViolations(none);
      expect(
        await contrastMeasuredIn(page, none, '[data-testid="pipeline-canvas"]'),
      ).toBeGreaterThan(0);
      expect(await contrastMeasuredIn(page, none, '[data-testid="palette-why"]')).toBeGreaterThan(
        0,
      );

      await page.getByTestId('create-pipeline-btn').click();
      await expect(canvas).toContainText('No step yet');
      expectNoViolations(await checkAccessibility(page));

      await page.getByRole('tab', { name: 'Start' }).click();
      await expect(page.getByTestId('trigger-config')).toContainText('No trigger yet');
      const triggers = await checkAccessibility(page);
      expectNoViolations(triggers);
      expect(
        await contrastMeasuredIn(page, triggers, '[data-testid="empty-state"]'),
      ).toBeGreaterThan(0);

      await page.getByRole('tab', { name: 'History' }).click();
      await expect(page.getByTestId('pipeline-history')).toContainText('No run yet');
      expectNoViolations(await checkAccessibility(page));
    });

    test('Automation header of a pipeline: its name, the saved list with each Delete, a blank name, and both questions', async ({
      page,
    }) => {
      const pipeline = {
        id: 'p-kept',
        name: 'Nightly refresh',
        description: '',
        version: 1,
        steps: [
          {
            id: 's-1',
            name: 'Wait',
            type: 'delay',
            config: { seconds: 5 },
            continueOnError: false,
          },
        ],
        triggers: [],
        variables: [],
        tags: [],
        createdAt: '2026-11-01T00:00:00.000Z',
        updatedAt: '2026-11-01T00:00:00.000Z',
      };
      await navigateToModule(bridge, page, 'automation', 'automation-page', { theme, orgs: true });
      await answerAll(page, 'pipeline:list', 'pipeline:list:response', {
        pipelines: [pipeline, { ...pipeline, id: 'p-other', name: 'Weekly backup' }],
        triggers: [],
      });

      // The chooser, each pipeline with its name and its own Delete.
      await expect(page.getByTestId('saved-pipeline-delete-p-other')).toBeVisible();
      const chooser = await checkAccessibility(page);
      expectNoViolations(chooser);
      expect(
        await contrastMeasuredIn(page, chooser, '[data-testid="saved-pipelines"]'),
      ).toBeGreaterThan(0);

      await page.getByTestId('saved-pipeline-delete-p-other').click();
      await expect(page.getByTestId('danger-title')).toHaveText('Delete “Weekly backup”?');
      expectNoViolations(await checkAccessibility(page));
      await page.getByTestId('danger-dismiss-btn').click();
      await expect(page.getByTestId('danger-title')).toHaveCount(0);

      // The header of a pipeline changed, Open… showing the list beside it.
      await page.getByTestId('saved-pipeline-p-kept').click();
      await page.getByLabel('Pipeline name').fill('Nightly refresh edited');
      await expect(page.getByTestId('pipeline-unsaved')).toBeVisible();
      await page.getByTestId('open-pipeline-btn').click();
      await expect(page.getByTestId('saved-pipelines-close')).toBeVisible();
      const header = await checkAccessibility(page);
      expectNoViolations(header);
      expect(
        await contrastMeasuredIn(page, header, '[data-testid="pipeline-identity"]'),
      ).toBeGreaterThan(0);
      expect(
        await contrastMeasuredIn(page, header, '[data-testid="pipeline-unsaved"]'),
      ).toBeGreaterThan(0);

      await page.getByTestId('saved-pipeline-p-other').click();
      await expect(page.getByTestId('danger-title')).toHaveText(
        'Discard the changes to “Nightly refresh edited”?',
      );
      expectNoViolations(await checkAccessibility(page));
      await page.getByTestId('danger-dismiss-btn').click();
      await expect(page.getByTestId('danger-title')).toHaveCount(0);

      // A name left blank, and what it holds back.
      await page.getByLabel('Pipeline name').fill('');
      await expect(page.getByRole('alert')).toBeVisible();
      await expect(page.getByTestId('save-pipeline-btn')).toBeDisabled();
      const blank = await checkAccessibility(page);
      expectNoViolations(blank);
      expect(
        await contrastMeasuredIn(page, blank, '[data-testid="pipeline-identity"]'),
      ).toBeGreaterThan(0);
    });

    test('Automation Seed, Anonymize and Checkpoint step panels, each with what it asks for', async ({
      page,
    }) => {
      await navigateToModule(bridge, page, 'automation', 'automation-page', { theme, orgs: true });
      await answerAll(page, 'pipeline:seed-templates', 'pipeline:seed-templates:response', {
        templates: [
          { id: 'tpl-demo', name: 'Demo', builtIn: false, valid: true, usesAi: false },
          {
            id: 'prebuilt-minimal-demo',
            name: 'seed.templates.minimalDemo.name',
            builtIn: true,
            valid: true,
            usesAi: false,
          },
        ],
      });
      await answerAll(page, 'pipeline:masking-templates', 'pipeline:masking-templates:response', {
        templates: [
          { id: 'tpl-gdpr-standard', name: 'GDPR Standard', builtIn: true, objects: ['Contact'] },
        ],
      });
      await page.getByTestId('create-pipeline-btn').click();
      for (const type of ['seed', 'anonymize', 'checkpoint']) {
        await page.getByTestId(`palette-${type}`).click();
      }
      const steps = page.locator('[data-testid^="canvas-step-"]');

      await steps.nth(0).click();
      await page.getByTestId('config-orgId').selectOption(DEV_SANDBOX.id);
      await page.getByTestId('config-seed-templateId').selectOption('tpl-demo');
      await expect(page.getByTestId('config-seed-note')).toBeVisible();
      expectNoViolations(await checkAccessibility(page));

      await steps.nth(1).click();
      await page.getByTestId('config-orgId').selectOption(DEV_SANDBOX.id);
      await page.getByTestId('config-masking-templateId').selectOption('tpl-gdpr-standard');
      await page.getByTestId('config-masking-object').selectOption('Contact');
      await page.getByTestId('config-masking-where').fill("Title = 'QA'");
      const masking = await checkAccessibility(page);
      expectNoViolations(masking);
      expect(
        masking.passes
          .filter((rule) => rule.id === 'color-contrast')
          .flatMap((rule) => rule.nodes)
          .some((node) => node.html.includes('config-masking-note')),
        'axe did not measure the masking note',
      ).toBe(true);
      // What the step accepts of the org's automation, opened and one ticked.
      await page.getByTestId('masking-acceptances').locator('summary').click();
      await page.getByTestId('config-acceptAutomation').check();
      await expect(page.getByTestId('masking-acceptances-count')).toHaveText('1 ticked');
      expectNoViolations(await checkAccessibility(page));

      await steps.nth(2).click();
      await page.getByTestId('config-orgId').selectOption(DEV_SANDBOX.id);
      await page.getByTestId('config-checkpoint-mode').selectOption('picked');
      await expect(page.getByTestId('config-checkpoint-objects')).toBeVisible();
      expectNoViolations(await checkAccessibility(page));
    });

    test('Automation Rewind step panel, its preview and the confirmation typed with the org’s alias', async ({
      page,
    }) => {
      const checkpoint = rewindableCheckpoint();
      const pipeline = {
        id: 'p-reset',
        name: 'Nightly reset',
        description: '',
        version: 1,
        steps: [
          {
            id: 'step-r',
            name: 'Reset',
            type: 'rewind',
            config: {
              orgId: DEV_SANDBOX.id,
              checkpointId: checkpoint.checkpointId,
              maxRecords: 200,
            },
            continueOnError: false,
          },
        ],
        triggers: [],
        variables: [],
        tags: [],
        createdAt: '2026-10-29T00:00:00.000Z',
        updatedAt: '2026-10-29T00:00:00.000Z',
      };
      await navigateToModule(bridge, page, 'automation', 'automation-page', { theme, orgs: true });
      await answerAll(page, 'pipeline:list', 'pipeline:list:response', {
        pipelines: [pipeline],
        triggers: [],
      });
      await page.getByTestId('saved-pipeline-p-reset').click();
      await bridge.waitForMessage('pipeline:rewind-steps', { timeout: 10_000 });
      await answerAll(page, 'pipeline:rewind-steps', 'pipeline:rewind-steps:response', {
        pipelineId: 'p-reset',
        steps: [{ stepId: 'step-r', checkpointId: checkpoint.checkpointId, valid: true }],
      });
      await page.getByTestId('canvas-step-step-r').click();
      await bridge.waitForMessage('checkpoint:list', { timeout: 10_000 });
      await answerAll(page, 'checkpoint:list', 'checkpoint:list:response', {
        checkpoints: [
          {
            checkpointId: checkpoint.checkpointId,
            organizationId: checkpoint.org.organizationId,
            checkpoint,
            valid: true,
          },
        ],
      });
      await expect(page.getByTestId('rewind-confirmation-status')).toContainText('Not confirmed');
      await expect(page.getByTestId('rewind-confirm')).toBeEnabled();
      await expect(page.getByTestId('rewind-confirm')).toHaveText('Preview and confirm…');
      // The riskier boxes, under their heading, folded while none is ticked.
      const acceptances = page.getByTestId('rewind-acceptances');
      await expect(page.getByTestId('config-acceptUnseen')).toBeHidden();
      await acceptances.getByText('Allow riskier changes (off by default)').click();
      await expect(page.getByTestId('config-acceptUnseen')).toBeVisible();
      const panel = await checkAccessibility(page);
      expectNoViolations(panel);
      expect(
        panel.passes
          .filter((rule) => rule.id === 'color-contrast')
          .flatMap((rule) => rule.nodes)
          .some((node) => node.html.includes('rewind-confirmation-status')),
        'axe did not measure the confirmation status',
      ).toBe(true);

      await page.getByTestId('rewind-confirm').click();
      await bridge.waitForMessage('checkpoint:preview', { timeout: 10_000 });
      await answerAll(
        page,
        'checkpoint:preview',
        'checkpoint:preview:response',
        plainPreview(checkpoint.checkpointId, 'pv-20261030-090000-ab12'),
      );
      await expect(page.getByTestId('rewind-step-confirm')).toBeVisible();
      await expect(page.getByTestId('checkpoint-preview-rewind')).toHaveCount(0);
      expectNoViolations(await checkAccessibility(page));

      await expect(page.getByTestId('rewind-step-confirm-type')).toHaveText(
        'Type the org alias to confirm…',
      );
      await page.getByTestId('rewind-step-confirm-type').click();
      await expect(page.getByTestId('danger-input')).toBeVisible();
      await expect(page.getByTestId('danger-title')).toHaveText(
        `Allow unattended rewinds of ${DEV_SANDBOX.alias}`,
      );
      await page.getByTestId('danger-input').fill(DEV_SANDBOX.alias);
      expectNoViolations(await checkAccessibility(page));
      await page.getByTestId('danger-confirm-btn').click();
      const sent = await bridge.waitForMessage('pipeline:rewind-grant', { timeout: 10_000 });
      expect(sent.payload).toEqual({
        pipelineId: 'p-reset',
        stepId: 'step-r',
        typed: DEV_SANDBOX.alias,
      });

      // A box ticked is counted on the heading, which stays readable.
      await page.getByTestId('config-acceptNoUndo').check();
      await expect(page.getByTestId('rewind-acceptances-count')).toHaveText('1 ticked');
      const ticked = await checkAccessibility(page);
      expectNoViolations(ticked);
      expect(
        await contrastMeasuredIn(page, ticked, '[data-testid="rewind-acceptances"]'),
      ).toBeGreaterThan(1);
    });

    test('Migration page editing an imported config: an object left out, an upsert with no key', async ({
      page,
    }) => {
      /** A config as the SFDMU importer converts it, its org ids placeholders the run replaces. */
      const imported = {
        id: 'cfg-sfdmu',
        name: 'SFDMU Import',
        sourceOrgId: 'imported-source',
        targetOrgId: 'imported-target',
        direction: 'source_to_target',
        mode: 'full',
        objects: [
          {
            objectApiName: 'Account',
            operation: 'upsert',
            externalIdField: 'External_Id__c',
            fieldMappings: [],
            transformRules: [],
            excludedFields: ['CreatedDate'],
            addOnFields: [],
            batchSize: 200,
            insertOrder: 1,
          },
          {
            objectApiName: 'Contact',
            operation: 'insert',
            fieldMappings: [],
            transformRules: [],
            excludedFields: [],
            addOnFields: [],
            batchSize: 200,
            insertOrder: 2,
          },
        ],
        conflictStrategy: 'source_wins',
        enableRollback: false,
        createdAt: '2026-09-01T08:00:00.000Z',
        updatedAt: '2026-09-01T08:00:00.000Z',
      };
      await navigateToModule(bridge, page, 'migration', 'migration-page', { theme, orgs: true });
      // The CSV file of records sent to Seed: no card promising its rows.
      await expect(page.getByTestId('migration-csv-data')).toBeVisible();
      const opened = await checkAccessibility(page);
      expectNoViolations(opened);
      expect(
        await contrastMeasuredIn(page, opened, '[data-testid="migration-csv-data"]'),
      ).toBeGreaterThan(0);

      // Browse… asks the window's dialog, and fills File path with its file.
      await page.getByTestId('migration-browse-btn').click();
      await bridge.waitForMessage('migration:pick-file', { timeout: 10_000 });
      await answerAll(page, 'migration:pick-file', 'migration:pick-file:response', {
        filePath: '/home/qa/sfdmu/export.json',
      });
      await expect(page.getByTestId('migration-path-input')).toHaveValue(
        '/home/qa/sfdmu/export.json',
      );
      await page.getByTestId('migration-import-btn').click();
      await bridge.waitForMessage('migration:import-sfdmu', { timeout: 10_000 });
      await answerAll(page, 'migration:import-sfdmu', 'migration:import-sfdmu:response', {
        success: true,
        config: imported,
        notes: [
          { code: 'everyField', object: 'Contact', detail: 'Id' },
          { code: 'mockFields', object: 'Account', detail: 'Name, Phone' },
          { code: 'notMaster', object: 'Contact' },
        ],
      });
      await page.getByTestId('migration-edit').waitFor({ timeout: 10_000 });
      await expect(page.getByTestId('object-entry-Contact')).toBeVisible();
      await expect(page.getByTestId('migration-notes').getByRole('listitem')).toHaveCount(3);
      // Each column named above the rows, what an object carries under its row.
      await expect(page.getByTestId('object-detail-Account')).toHaveText(
        '0 field mappings · 0 transform rules · 1 excluded field',
      );
      const editable = await checkAccessibility(page);
      expectNoViolations(editable);
      expect(
        await contrastMeasuredIn(page, editable, '[data-testid="object-set-table"] thead'),
      ).toBeGreaterThan(0);
      expect(
        await contrastMeasuredIn(page, editable, '[data-testid="migration-notes"]'),
      ).toBeGreaterThan(0);

      // The contact left out, and offered back; the accounts upserted with no key.
      await page.getByTestId('remove-obj-Contact').click();
      await expect(page.getByTestId('object-entry-Contact')).toHaveCount(0);
      await page.getByLabel('External ID — Account').fill('');
      await page.getByTestId('migration-edit-problem').waitFor({ timeout: 10_000 });
      const edited = await checkAccessibility(page);
      expectNoViolations(edited);
      expect(
        await contrastMeasuredIn(page, edited, '[data-testid="migration-edit-problem"]'),
      ).toBeGreaterThan(0);
    });

    test('Migration page saving an import as a Sync configuration: refused, saved, opened in Sync', async ({
      page,
    }) => {
      const account = {
        objectApiName: 'Account',
        operation: 'insert',
        fieldMappings: [],
        transformRules: [],
        excludedFields: [],
        addOnFields: [],
        batchSize: 200,
        insertOrder: 1,
      };
      await navigateToModule(bridge, page, 'migration', 'migration-page', { theme, orgs: true });
      await page.getByTestId('migration-path-input').fill('/home/qa/sfdmu/export.json');
      await page.getByTestId('migration-import-btn').click();
      await bridge.waitForMessage('migration:import-sfdmu', { timeout: 10_000 });
      await answerAll(page, 'migration:import-sfdmu', 'migration:import-sfdmu:response', {
        success: true,
        config: {
          id: 'cfg-sfdmu',
          name: 'SFDMU Import',
          sourceOrgId: 'imported-source',
          targetOrgId: 'imported-target',
          direction: 'source_to_target',
          mode: 'full',
          objects: [account],
          conflictStrategy: 'source_wins',
          enableRollback: false,
        },
      });
      await page.getByTestId('migration-for-sync').waitFor({ timeout: 10_000 });
      // The page runs nothing: no Run sync, only the save for Sync.
      await expect(page.getByTestId('migration-run-btn')).toHaveCount(0);
      await expect(page.getByTestId('migration-save-sync-btn')).toBeDisabled();

      await page.getByTestId('migration-run-source').selectOption(DEV_SANDBOX.id);
      await page.getByTestId('migration-run-target').selectOption(QA_SANDBOX.id);
      await page.getByTestId('migration-save-sync-name').fill('Nightly accounts');
      await page.getByTestId('migration-save-sync-btn').click();
      const asked = await bridge.waitForMessage('migration:save-sync-config', { timeout: 10_000 });
      expect(asked.payload).toMatchObject({
        name: 'Nightly accounts',
        config: { sourceOrgId: DEV_SANDBOX.id, targetOrgId: QA_SANDBOX.id },
      });

      // The host refuses a name another saved configuration has.
      await answerAll(page, 'migration:save-sync-config', 'migration:save-sync-config:response', {
        success: false,
        code: 'DUPLICATE_NAME',
      });
      await expect(page.getByTestId('migration-save-sync-error')).toContainText(
        'already named “Nightly accounts”',
      );
      const refused = await checkAccessibility(page);
      expectNoViolations(refused);
      expect(
        await contrastMeasuredIn(page, refused, '[data-testid="migration-save-sync-error"]'),
      ).toBeGreaterThan(0);

      await page.getByTestId('migration-save-sync-name').fill('Nightly accounts 2');
      await page.getByTestId('migration-save-sync-btn').click();
      await answerAll(page, 'migration:save-sync-config', 'migration:save-sync-config:response', {
        success: true,
        id: 'cfg-saved',
        name: 'Nightly accounts 2',
      });
      await expect(page.getByTestId('migration-save-sync-saved')).toContainText(
        '“Nightly accounts 2”',
      );
      const saved = await checkAccessibility(page);
      expectNoViolations(saved);
      expect(
        await contrastMeasuredIn(page, saved, '[data-testid="migration-save-sync-saved"]'),
      ).toBeGreaterThan(0);

      const savedConfig = {
        id: 'cfg-saved',
        name: 'Nightly accounts 2',
        description: 'Saved from the SandForge SFDMU Import page',
        sourceOrgId: DEV_SANDBOX.id,
        targetOrgId: QA_SANDBOX.id,
        direction: 'source_to_target',
        mode: 'full',
        objects: [account],
        conflictStrategy: 'source_wins',
        enableRollback: false,
        createdAt: '2026-10-31T08:00:00.000Z',
        updatedAt: '2026-10-31T08:00:00.000Z',
      };

      // Open in Sync: Sync's execute step, on that configuration, what each
      // of its objects does said above its own Simulate and Run, which wait
      // until it is read back.
      await page.getByTestId('migration-open-in-sync-btn').click();
      await page.getByTestId('sync-page').waitFor({ timeout: 10_000 });
      await expect(page.getByTestId('sync-saved-run')).toHaveText(
        'Saved configuration: Nightly accounts 2',
      );
      await expect(page.getByTestId('sync-run')).toBeDisabled();
      const opened = await bridge.waitForMessage('sync:config:load', { timeout: 10_000 });
      expect(opened.payload).toEqual({ id: 'cfg-saved' });
      await answerAll(page, 'sync:config:load', 'sync:config:load:response', {
        config: savedConfig,
      });
      await expect(page.getByTestId('sync-review-objects')).toBeVisible();
      await expect(page.getByTestId('sync-simulate')).toBeEnabled();
      await expect(page.getByTestId('sync-run')).toBeEnabled();
      const inSync = await checkAccessibility(page);
      expectNoViolations(inSync);
      expect(
        await contrastMeasuredIn(page, inSync, '[data-testid="sync-saved-run"]'),
      ).toBeGreaterThan(0);
      expect(
        await contrastMeasuredIn(page, inSync, '[data-testid="sync-review-objects"]'),
      ).toBeGreaterThan(0);

      const readBefore = (await bridge.getMessages('sync:config:load')).length;
      await page.getByTestId('sync-simulate').click();
      await expect
        .poll(async () => (await bridge.getMessages('sync:config:load')).length)
        .toBeGreaterThan(readBefore);
      await answerAll(page, 'sync:config:load', 'sync:config:load:response', {
        config: savedConfig,
      });
      const simulated = await bridge.waitForMessage('sync:simulate', { timeout: 10_000 });
      expect(simulated.payload).toEqual({ config: savedConfig });
      // Nothing was written, from Migration or from Sync.
      expect(await bridge.getMessages('sync:execute')).toEqual([]);
    });

    test('Reports page', async ({ page }) => {
      await navigateToModule(bridge, page, 'reports', 'reports-page', { theme });
      // Nothing has answered yet: each tab says it is loading. Every one said
      // "Coming soon" until the host answered, about features it already had.
      await expect(page.getByRole('tab')).toHaveCount(3);
      await expect(page.getByTestId('reports-executions-loading')).toBeVisible();
      await expect(page.getByTestId('reports-page')).not.toContainText('Coming soon');
      const results = await checkAccessibility(page);
      expectNoViolations(results);
    });

    test('Reports audit trail and lineage, with runs recorded', async ({ page }) => {
      await navigateToModule(bridge, page, 'reports', 'reports-page', { theme });
      await answerAll(page, 'reports:audit', 'reports:audit:response', REPORTS_AUDIT);
      await answerAll(page, 'reports:lineage', 'reports:lineage:response', REPORTS_LINEAGE);

      await page.getByRole('tab', { name: 'Audit trail' }).click();
      await page.waitForSelector('[data-testid="audit-audit-forge"]', { timeout: 10_000 });
      // The skipped object's row is scanned with the rest of the entry, and
      // so are the records written without a field the target refused.
      await expect(page.getByTestId('audit-audit-forge')).toContainText(
        'Contract skipped, record count unknown',
      );
      await expect(page.getByTestId('audit-audit-forge')).toContainText(
        '1 written without a field the target refused',
      );
      // So is the line a removal of what an earlier one left carries.
      await expect(page.getByTestId('audit-left-by-audit-removal')).toBeVisible();
      // Each module goes by its navigation name, said once: "Cleanup delete
      // frozen", "Forge clone forge".
      await expect(page.getByTestId('audit-module-audit-removal')).toHaveText('Frozen Dataset');
      await expect(page.getByTestId('audit-module-audit-restore')).toHaveText('DataOps');
      await expect(page.getByTestId('audit-module-audit-forge')).toHaveCount(0);
      await expect(page.getByTestId('module-filter').locator('option')).toHaveText([
        'Filter by module',
        'All modules',
        'DataOps',
        'Forge',
        'Frozen Dataset',
      ]);
      // And how the clone was set up, with its export buttons.
      await expect(page.getByTestId('audit-context-audit-forge')).toContainText(
        'Review skipped · Simulated 6 min before',
      );
      await expect(page.getByTestId('audit-export-csv')).toBeEnabled();
      expectNoViolations(await checkAccessibility(page));

      // The export asks for every entry the filters match, then saves them.
      await page.getByTestId('audit-export-csv').click();
      const exportRequest = await postedMessage(page, 'reports:audit', (m) => m.limit === 2000);
      await sendExtensionMessage(page, {
        type: 'reports:audit:response',
        id: `resp-${exportRequest.id}`,
        correlationId: exportRequest.id,
        payload: {
          ...REPORTS_AUDIT,
          entries: [
            ...REPORTS_AUDIT.entries,
            { ...REPORTS_AUDIT.entries[2], id: 'audit-formula', orgAlias: '=1+1' },
          ],
        },
      });
      const saved = await postedMessage(page, 'file:save');
      const content = String(saved.payload.content);
      expect(saved.payload.suggestedName).toMatch(/^sandforge-audit-trail-.*\.csv$/);
      expect(content.split('\n')).toHaveLength(5);
      expect(content).toContain('"sha256:0123456789ab"');
      expect(content).toContain(`"'=1+1"`);
      expectNoViolations(await checkAccessibility(page));

      await page.getByRole('tab', { name: 'Data lineage' }).click();
      await page.waitForSelector('[data-testid="lineage-run"]', { timeout: 10_000 });
      await expect(page.locator('.react-flow__edge-text')).toHaveCount(2, { timeout: 10_000 });
      expect(await edgeLabelsUnderNodes(page, 'lineage-flow')).toEqual([]);
      expectNoViolations(await checkAccessibility(page));
    });

    test('Reports audit trail and lineage, before any run is recorded', async ({ page }) => {
      await navigateToModule(bridge, page, 'reports', 'reports-page', { theme });
      await answerAll(page, 'reports:audit', 'reports:audit:response', {
        entries: [],
        total: 0,
        offset: 0,
        facets: { modules: [], orgs: [] },
      });
      await answerAll(page, 'reports:lineage', 'reports:lineage:response', {
        lineage: null,
        runs: [],
      });

      await page.getByRole('tab', { name: 'Audit trail' }).click();
      await page.waitForSelector('[data-testid="reports-audit-empty"]', { timeout: 10_000 });
      expectNoViolations(await checkAccessibility(page));

      await page.getByRole('tab', { name: 'Data lineage' }).click();
      await page.waitForSelector('[data-testid="reports-lineage-empty"]', { timeout: 10_000 });
      expectNoViolations(await checkAccessibility(page));
    });

    test('Reports whose read failed, saying so on Executions, with a retry', async ({ page }) => {
      await navigateToModule(bridge, page, 'reports', 'reports-page', { theme });
      // The Executions tab said "No reports generated yet".
      await answerAll(page, 'reports:list', 'reports:error', {
        message: 'timed out',
        code: 'UNKNOWN',
        retryable: true,
      });
      await expect(page.getByTestId('reports-executions-error-message')).toContainText(
        'The reports could not be read: timed out',
      );
      await expect(page.getByTestId('reports-executions-error-retry')).toBeVisible();
      await expect(page.getByTestId('reports-page')).not.toContainText('No reports generated yet');
      const executions = await checkAccessibility(page);
      expectNoViolations(executions);
      expect(
        await contrastMeasuredIn(page, executions, '[data-testid="reports-executions-error"]'),
      ).toBeGreaterThan(0);

      // Read again: what failed stays said, with its Retry busy, until the answer.
      await page.getByTestId('reports-executions-error-retry').click();
      await expect(page.getByTestId('reports-executions-error-retry')).toHaveAttribute(
        'aria-busy',
        'true',
      );
      await expect(page.getByTestId('reports-executions-error-message')).toBeVisible();
      expectNoViolations(await checkAccessibility(page));
    });

    test('Settings page', async ({ page }) => {
      await navigateToModule(bridge, page, 'settings', 'settings-page', { theme });
      const results = await checkAccessibility(page);
      expectNoViolations(results);
    });

    test('Help page', async ({ page }) => {
      await navigateToModule(bridge, page, 'help', 'help-page', { theme });
      const results = await checkAccessibility(page);
      expectNoViolations(results);
    });

    test('Help on Forge, naming Clone directly and the Graph/Table choice', async ({ page }) => {
      await navigateToModule(bridge, page, 'help', 'help-page', { theme });
      await page.getByTestId('help-section-forge').getByRole('button').click();

      const content = page.locator('#help-content-forge');
      await expect(content).toContainText('Clone directly');
      await expect(content).toContainText('Graph View / Table View');
      const results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(await contrastMeasuredIn(page, results, '#help-content-forge')).toBeGreaterThan(0);
    });

    test('a module page with its how-to open, then hidden', async ({ page }) => {
      await navigateToModule(bridge, page, 'checkpoint', 'checkpoint-page', {
        theme,
        orgs: true,
        howTo: true,
      });
      const howTo = page.getByTestId('how-to-checkpoint');
      await expect(howTo.getByRole('listitem')).toHaveCount(5);
      const open = await checkAccessibility(page);
      expectNoViolations(open);
      expect(
        await contrastMeasuredIn(page, open, '[data-testid="how-to-checkpoint"]'),
      ).toBeGreaterThan(0);

      await page.getByTestId('how-to-checkpoint-toggle').click();
      await expect(page.getByTestId('how-to-checkpoint-toggle')).toHaveAttribute(
        'aria-expanded',
        'false',
      );
      await expect(howTo.getByRole('listitem')).toHaveCount(0);
      expectNoViolations(await checkAccessibility(page));
    });

    test('Help after a sandbox refresh, with Open Back into service, and its shortcuts listed', async ({
      page,
    }) => {
      await navigateToModule(bridge, page, 'help', 'help-page', { theme });
      await expect(
        page.getByTestId('help-group-protect').getByRole('heading', { level: 2 }),
      ).toBeVisible();
      await page.getByTestId('help-section-recovery').getByRole('button').first().click();
      await expect(page.getByTestId('help-open-recovery')).toHaveText('Open Back into service');
      const recovery = await checkAccessibility(page);
      expectNoViolations(recovery);
      expect(await contrastMeasuredIn(page, recovery, '#help-content-recovery')).toBeGreaterThan(0);

      await page.getByTestId('help-section-shortcuts').getByRole('button').first().click();
      await expect(page.getByTestId('help-chord-f')).toHaveText('G then F — Forge');
      await toMiddle(page, 'help-chords');
      const shortcuts = await checkAccessibility(page);
      expectNoViolations(shortcuts);
      expect(
        await contrastMeasuredIn(page, shortcuts, '[data-testid="help-chords"]'),
      ).toBeGreaterThan(0);
    });

    test('Help on Seed, its how-to above what the section says', async ({ page }) => {
      await navigateToModule(bridge, page, 'help', 'help-page', { theme });
      await page.getByTestId('help-section-seed').getByRole('button').click();
      await expect(page.getByTestId('how-to-steps-seed').getByRole('listitem')).toHaveCount(4);
      const results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="how-to-steps-seed"]'),
      ).toBeGreaterThan(0);
    });

    test('Help searched, every section it finds open with what it found marked', async ({
      page,
    }) => {
      await navigateToModule(bridge, page, 'help', 'help-page', { theme });
      await page.getByTestId('help-search').fill('staging');
      const orgs = page.getByRole('region', { name: 'Organizations' });
      await expect(orgs).toBeVisible();
      await expect(orgs.locator('mark').first()).toHaveText(/staging/i);
      // The sections it found are all open, a mark in each.
      await expect(page.getByTestId('help-section-faq').locator('mark').first()).toBeVisible();
      await expect(page.getByTestId('help-section-monitor')).toHaveCount(0);
      await orgs.locator('mark').first().scrollIntoViewIfNeeded();
      const results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(await contrastMeasuredIn(page, results, '#help-content-orgs')).toBeGreaterThan(0);
      const marksMeasured = await page.evaluate(
        (selectors) =>
          selectors.filter((s) => document.querySelector(s)?.tagName === 'MARK').length,
        results.passes
          .filter((rule) => rule.id === 'color-contrast')
          .flatMap((rule) => rule.nodes)
          .map((node) => node.target[0])
          .map((target) => (typeof target === 'string' ? target : target[target.length - 1])),
      );
      expect(marksMeasured).toBeGreaterThan(0);
    });

    test('Help’s Release Notes, its What’s New and changelog beside it', async ({ page }) => {
      await navigateToModule(bridge, page, 'help', 'help-page', { theme });
      await page.getByTestId('help-section-release-notes').getByRole('button').click();
      await expect(page.getByTestId('help-open-changelog')).toHaveAttribute(
        'href',
        'https://marketplace.visualstudio.com/items/StephaneBerthoz.sandforge/changelog',
      );
      expectNoViolations(await checkAccessibility(page));
      // Show What's New raises the overlay on this version's highlights.
      await page.getByTestId('help-show-whats-new').click();
      await expect(page.getByTestId('whats-new-page')).toBeVisible({ timeout: 10_000 });
      expectNoViolations(await checkAccessibility(page));
    });

    test('AI page', async ({ page }) => {
      await navigateToModule(bridge, page, 'ai', 'ai-chat-panel', { theme, ai: true });
      const results = await checkAccessibility(page);
      expectNoViolations(results);
    });

    test('Autopilot page', async ({ page }) => {
      await navigateToModule(bridge, page, 'autopilot', 'autopilot-page', { theme, orgs: true });
      const results = await checkAccessibility(page);
      expectNoViolations(results);
    });
  });

  test.describe(`axe-core WCAG 2.1 AA — ${theme} — states with data`, () => {
    test.describe.configure({ timeout: 60000 });
    let bridge: MockBridge;

    test.beforeEach(() => {
      bridge = new MockBridge();
    });

    test('Monitor dashboard with limits, live operations and alert history', async ({ page }) => {
      await openPanel(bridge, page, 'monitor', theme);
      // A scratch org under observation: its type badge writes purple on a purple tint.
      await bridge.seedOrgs([{ ...DEV_SANDBOX, orgType: 'Scratch' }, QA_SANDBOX]);
      await bridge.waitForMessage('monitor:refresh', { timeout: 10_000 });
      await answerAll(page, 'monitor:refresh', 'monitor:data', {
        healthScore: 85,
        healthReport: null,
        jobs: [],
        limits: [
          { name: 'DailyApiRequests', max: 100000, remaining: 45000, usedPercent: 55 },
          { name: 'DataStorageMB', max: 5120, remaining: 3072, usedPercent: 40 },
        ],
        orgInfo: {
          orgId: '00D000000000001',
          name: 'DevSandbox',
          edition: 'Enterprise',
          instanceName: 'CS42',
          apiVersion: '60.0',
          userCount: 25,
          customObjectCount: 45,
          apexClassCount: 120,
          flowCount: 30,
          isHyperforce: false,
        },
        trends: {},
        lastUpdated: '2026-03-13T11:05:00Z',
      });
      await page.getByTestId('monitor-page').waitFor({ state: 'visible', timeout: 10_000 });

      // Acknowledged and resolved entries carry the timestamps written in severity colours.
      await answerAll(page, 'monitor:alerts', 'monitor:alerts:result', {
        alerts: [],
        history: [
          {
            id: 'alert-ack',
            definitionId: 'def-1',
            severity: 'warning',
            status: 'acknowledged',
            message: 'DataStorageMB above 75%',
            currentValue: 78,
            threshold: 75,
            orgId: DEV_SANDBOX.id,
            triggeredAt: '2026-03-13T09:15:00Z',
            acknowledgedAt: '2026-03-13T09:20:00Z',
          },
          {
            id: 'alert-resolved',
            definitionId: 'def-2',
            severity: 'info',
            status: 'resolved',
            message: 'Sandbox refresh completed',
            currentValue: 0,
            threshold: 1,
            orgId: DEV_SANDBOX.id,
            triggeredAt: '2026-03-12T08:00:00Z',
            resolvedAt: '2026-03-12T08:30:00Z',
          },
        ],
      });
      await answerAll(page, 'monitor:live-operations', 'monitor:live-operations:response', {
        operations: [
          {
            operationId: 'op-1',
            module: 'seed',
            description: 'Seed Account',
            status: 'running',
            percentage: 42,
            processedRecords: 420,
            totalRecords: 1000,
            currentStep: 'Inserting',
            startedAt: '2026-03-13T11:00:00Z',
            elapsedMs: 5000,
            recordsPerSecond: 84,
          },
        ],
      });
      await page.getByTestId('live-ops-section').waitFor({ state: 'visible', timeout: 10_000 });
      await page.getByTestId('history-entry-alert-resolved').waitFor({ timeout: 10_000 });
      await page.getByRole('button', { name: 'Governor Limits' }).click();
      await page.getByTestId('limit-DailyApiRequests').waitFor({ timeout: 10_000 });
      await expect(page.getByRole('progressbar', { name: 'DailyApiRequests' })).toBeVisible();
      await expect(page.getByRole('progressbar', { name: 'Seed Account' })).toBeVisible();

      expectNoViolations(await checkAccessibility(page));

      // Opening the limits scrolled the header away, and axe files text it cannot
      // see as unmeasured rather than failing it: bring the org type badge back
      // and make sure it was measured.
      const badge = page.getByText('SCRATCH', { exact: true });
      await badge.scrollIntoViewIfNeeded();
      const header = await checkAccessibility(page);
      expectNoViolations(header);
      const measured = header.passes
        .filter((rule) => rule.id === 'color-contrast')
        .flatMap((rule) => rule.nodes)
        .some((node) => node.html.includes('>SCRATCH<'));
      expect(measured, 'axe did not measure the org type badge').toBe(true);
      // The data's age, said in the header and on the stale badge in one unit,
      // the job insights band naming what it has not read, and what the API
      // calls card counts: each read, not only free of violations.
      await expect(page.getByTestId('monitor-read-age')).toHaveText(/^Data read .+ ago$/);
      expect(await contrastMeasuredIn(page, header, '[data-testid="monitor-read-age"]')).toBe(1);
      await toMiddle(page, 'stale-data-badge');
      const band = await checkAccessibility(page);
      expectNoViolations(band);
      expect(
        await contrastMeasuredIn(page, band, '[data-testid="stale-data-badge"]'),
      ).toBeGreaterThan(0);
      expect(
        await contrastMeasuredIn(page, band, '[data-testid="monitor-job-insights-unknown"]'),
      ).toBeGreaterThan(0);
      await toMiddle(page, 'kpi-hint');
      const kpis = await checkAccessibility(page);
      expectNoViolations(kpis);
      expect(await contrastMeasuredIn(page, kpis, '[data-testid="kpi-hint"]')).toBe(1);
    });

    test('Monitor Live Operations with every write run, running and ended', async ({ page }) => {
      await openPanel(bridge, page, 'monitor', theme);
      await bridge.seedOrgs([DEV_SANDBOX, QA_SANDBOX]);
      await bridge.waitForMessage('monitor:refresh', { timeout: 10_000 });
      await answerAll(page, 'monitor:refresh', 'monitor:data', {
        healthScore: 85,
        healthReport: null,
        jobs: [],
        limits: [],
        trends: {},
        lastUpdated: '2026-03-13T11:05:00Z',
      });
      await page.getByTestId('monitor-page').waitFor({ state: 'visible', timeout: 10_000 });

      const run = (
        operationId: string,
        module: string,
        status: string,
        extra: Record<string, unknown> = {},
      ): Record<string, unknown> => ({
        operationId,
        module,
        description: `${module} run`,
        status,
        percentage: 60,
        processedRecords: 120,
        totalRecords: 0,
        currentStep: 'Completed Account: 120 succeeded, 0 failed',
        startedAt: '2026-03-13T11:00:00Z',
        elapsedMs: 5000,
        recordsPerSecond: 24,
        ...extra,
      });
      // A Forge clone and a Frozen load running — the load counts phases, not
      // records — and a record clone, a CSV import and a load that ended.
      await answerAll(page, 'monitor:live-operations', 'monitor:live-operations:response', {
        operations: [
          run('op-forge', 'forge', 'running'),
          run('op-frozen-running', 'frozen', 'running', {
            processedRecords: 0,
            recordsPerSecond: 0,
            currentStep: 'Inserting Account',
          }),
          run('op-clone', 'clone', 'completed', { percentage: 100 }),
          run('op-csv', 'csv', 'failed', { error: 'REQUIRED_FIELD_MISSING: Name' }),
          run('op-frozen', 'frozen', 'cancelled', { processedRecords: 0, recordsPerSecond: 0 }),
          // A run that ended with part of its work not done.
          run('op-seed-partial', 'seed', 'partial', { percentage: 80 }),
          // A clone that stopped part way, offered to be taken up where it stopped.
          run('op-forge-stopped', 'forge', 'failed', {
            error: 'Forge execution finished with a failure status.',
            resumeRun: 'forge-run-stopped',
          }),
          // A sync running and one paused: the runs Live Operations can pause.
          run('op-sync', 'sync', 'running', { pausable: true }),
          run('op-sync-paused', 'sync', 'paused', { pausable: true }),
        ],
      });
      await page.getByTestId('live-op-op-frozen').waitFor({ timeout: 10_000 });
      await expect(page.getByTestId('cancel-op-forge')).toBeVisible();
      await expect(page.getByTestId('pause-op-sync')).toBeVisible();
      await expect(page.getByTestId('resume-op-sync-paused')).toBeVisible();
      await expect(page.getByTestId('pause-op-forge')).toHaveCount(0);
      await expect(page.getByTestId('resume-run-op-forge-stopped')).toBeVisible();
      await expect(page.getByRole('img', { name: 'Cancelled' })).toBeVisible();
      await expect(page.getByTestId('live-op-partial-op-seed-partial')).toBeVisible();
      await page.getByTestId('live-op-op-csv').scrollIntoViewIfNeeded();

      const results = await checkAccessibility(page);
      expectNoViolations(results);
      // Text axe cannot see is filed as unmeasured, not failed: the module
      // badges of the new rows must have been measured.
      const measured = results.passes
        .filter((rule) => rule.id === 'color-contrast')
        .flatMap((rule) => rule.nodes)
        .some((node) => node.html.includes('>CSV Import<'));
      expect(measured, 'axe did not measure the badge of the CSV import').toBe(true);
    });

    test('Monitor lists that stop at their bound, and the record counts per object', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'monitor', theme);
      await bridge.seedOrgs([DEV_SANDBOX, QA_SANDBOX]);
      await bridge.waitForMessage('monitor:refresh', { timeout: 10_000 });
      const job = (id: string): Record<string, unknown> => ({
        id,
        jobType: 'Queueable',
        status: 'Completed',
        createdBy: 'Admin',
        createdDate: '2026-03-13T11:00:00Z',
        failedRecords: 0,
      });
      await answerAll(page, 'monitor:refresh', 'monitor:data', {
        healthScore: 66,
        jobs: [job('707000000000001'), job('707000000000002')],
        jobsTruncated: true,
        limits: [{ name: 'DailyApiRequests', max: 100000, remaining: 45000, usedPercent: 55 }],
        orgInfo: {
          orgId: '00D000000000001',
          name: 'DevSandbox',
          type: 'Sandbox',
          edition: 'Enterprise Edition',
          instanceName: 'CS42',
          apiVersion: '68.0',
          userCount: 25,
          customObjectCount: 45,
          apexClassCount: 120,
          flowCount: 30,
          namespacePrefix: 'acme',
          createdDate: '2026-04-24T10:20:51.000Z',
        },
        // Failed Jobs says how many of the latest jobs it was counted among;
        // the KPI tile draws its score, under the status it stands for.
        orgHealthStatus: {
          orgId: DEV_SANDBOX.id,
          overall: 'degraded',
          score: 66,
          apiLimitsStatus: 'ok',
          storageStatus: 'ok',
          failedJobs: 2,
          failedJobsOutOf: 50,
          recentErrorLogs: 0,
          lastChecked: '2026-03-13T11:05:00Z',
        },
        trends: {},
        lastUpdated: '2026-03-13T11:05:00Z',
      });
      await page.getByTestId('monitor-page').waitFor({ state: 'visible', timeout: 10_000 });

      const panels: Array<[string, string, Record<string, unknown>]> = [
        [
          'monitor:storage',
          'monitor:storage:response',
          {
            success: true,
            totalRecords: 81100,
            objectCount: 216,
            objects: [
              { objectName: 'ObjectPermissions', label: 'Object Permissions', recordCount: 37000 },
              { objectName: 'FieldPermissions', label: 'Field Permissions', recordCount: 36900 },
              { objectName: 'LoginHistory', label: 'Login History', recordCount: 7200 },
            ],
          },
        ],
        [
          'monitor:error-logs',
          'monitor:error-logs:response',
          {
            success: true,
            totalCount: 1,
            truncated: true,
            errorsByType: [{ type: 'Failed', count: 1 }],
            errors: [
              {
                id: 'log-1',
                errorType: 'Failed',
                message: 'Api - Failed',
                timestamp: '2026-03-13T10:00:00Z',
              },
            ],
          },
        ],
        [
          'monitor:deployments',
          'monitor:deployments:response',
          {
            success: true,
            truncated: true,
            deployments: [
              {
                id: '0Af000000000001',
                status: 'Succeeded',
                startDate: '2026-03-13T09:00:00Z',
                createdBy: 'Admin',
                componentCount: 12,
                errorCount: 0,
              },
            ],
          },
        ],
        [
          'monitor:sandbox-refresh',
          'monitor:sandbox-refresh:response',
          {
            success: true,
            supported: true,
            inProgress: false,
            truncated: true,
            refreshes: [
              {
                orgId: DEV_SANDBOX.id,
                sandboxName: 'uat',
                refreshDate: '2026-03-12T08:00:00Z',
                status: 'Completed',
              },
            ],
          },
        ],
      ];
      for (const [request, response, payload] of panels) {
        await bridge.waitForMessage(request, { timeout: 10_000 });
        await answerAll(page, request, response, payload);
      }
      for (const note of [
        'jobs-list-cap',
        'storage-scope',
        'error-logs-list-cap',
        'deployment-list-cap',
        'refresh-list-cap',
      ]) {
        await page.getByTestId(note).waitFor({ state: 'visible', timeout: 10_000 });
      }
      await expect(page.getByTestId('org-info-panel')).toContainText('Namespace: acme');
      await expect(page.getByTestId('health-failed-jobs-out-of')).toHaveText(
        'of the 50 latest jobs',
      );
      await expect(page.getByTestId('monitor-health-tile')).toContainText('66');
      await expect(page.getByTestId('monitor-health-tile')).toContainText('Degraded');

      // Each slice of the donut painted in the theme's hue of the dot on its
      // row: a slice took its class from a Recharts `Cell`, which Recharts 3
      // deprecates, and is drawn through the Pie's shape instead.
      await expect(
        page.getByTestId('storage-donut-chart').locator('path.recharts-sector'),
      ).toHaveCount(3);
      const painted = await page.evaluate(() => {
        const slices = document.querySelectorAll(
          '[data-testid="storage-donut-chart"] path.recharts-sector',
        );
        const dots = ['ObjectPermissions', 'FieldPermissions', 'LoginHistory'].map((name) =>
          document.querySelector(`[data-testid="storage-row-${name}"] > span`),
        );
        return {
          slices: [...slices].map((slice) => getComputedStyle(slice).fill),
          dots: dots.map((dot) => (dot ? getComputedStyle(dot).backgroundColor : '')),
        };
      });
      expect(painted.slices).toEqual(painted.dots);
      expect(new Set(painted.slices).size).toBe(3);
      // Not the grey Recharts fills a slice with when nothing else does.
      expect(painted.slices).not.toContain('rgb(128, 128, 128)');

      // The anomaly scan says which sample its findings come from.
      await page.getByTestId('anomaly-scan-btn').click();
      await bridge.waitForMessage('ai:anomaly-scan', { timeout: 10_000 });
      await answerAll(page, 'ai:anomaly-scan', 'ai:anomaly-scan:response', {
        success: true,
        anomalies: [{ field: 'Email', type: 'duplicate', description: 'Twice', severity: 'low' }],
        sample: { read: 200, limit: 200 },
      });
      await expect(
        page.getByTestId('anomaly-scan-results').getByTestId('anomaly-scan-sample'),
      ).toHaveText('Scanned 200 records; a scan reads at most 200.');

      expectNoViolations(await checkAccessibility(page));
    });

    test('Monitor whose refresh failed, read again with the failure kept and its Retry busy', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'monitor', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await bridge.waitForMessage('monitor:refresh', { timeout: 10_000 });
      await answerAll(page, 'monitor:refresh', 'monitor:data', {
        healthScore: 85,
        healthReport: null,
        jobs: [],
        limits: [{ name: 'DailyApiRequests', max: 100000, remaining: 45000, usedPercent: 55 }],
        trends: {},
        lastUpdated: '2026-03-13T11:05:00Z',
      });
      await page.getByTestId('monitor-page').waitFor({ state: 'visible', timeout: 10_000 });

      const asked = (await bridge.getMessages('monitor:refresh')).length;
      await page.getByTestId('refresh-btn').click();
      await expect
        .poll(async () => (await bridge.getMessages('monitor:refresh')).length)
        .toBeGreaterThan(asked);
      await answerAll(page, 'monitor:refresh', 'monitor:error', {
        message: 'Server error',
        code: 'UNKNOWN',
        retryable: true,
      });
      await page.getByTestId('monitor-error').waitFor({ state: 'visible', timeout: 10_000 });

      // Read again: the banner stays with its Retry, which says the read is on its way.
      await page.getByTestId('error-retry-btn').click();
      await expect(page.getByTestId('error-retry-btn')).toHaveAttribute('aria-busy', 'true');
      await expect(page.getByTestId('monitor-error')).toBeVisible();
      expectNoViolations(await checkAccessibility(page));
    });

    test('Monitor sandbox refresh panel with a refresh SandForge noticed', async ({ page }) => {
      await openPanel(bridge, page, 'monitor', theme);
      await bridge.seedOrgs([DEV_SANDBOX, QA_SANDBOX]);
      await bridge.waitForMessage('monitor:refresh', { timeout: 10_000 });
      await answerAll(page, 'monitor:refresh', 'monitor:data', {
        healthScore: 85,
        healthReport: null,
        jobs: [],
        limits: [],
        trends: {},
        lastUpdated: '2026-03-13T11:05:00Z',
      });
      await page.getByTestId('monitor-page').waitFor({ state: 'visible', timeout: 10_000 });
      await bridge.waitForMessage('monitor:sandbox-refresh', { timeout: 10_000 });
      // A sandbox: no history of its own to list, one refresh it revealed.
      await answerAll(page, 'monitor:sandbox-refresh', 'monitor:sandbox-refresh:response', {
        success: true,
        supported: false,
        refreshes: [],
        inProgress: false,
        detected: [
          {
            detectedAt: '2026-03-13T09:15:00Z',
            evidence: 'connection',
            previousOrganizationId: '00D000000000001',
            organizationId: '00D000000000002',
            previousInstanceName: 'CS42',
            instanceName: 'CS44',
          },
        ],
      });
      const noticed = page.getByTestId('refresh-detected');
      await noticed.waitFor({ state: 'visible', timeout: 10_000 });
      await noticed.scrollIntoViewIfNeeded();

      const results = await checkAccessibility(page);
      expectNoViolations(results);
      const measured = results.passes
        .filter((rule) => rule.id === 'color-contrast')
        .flatMap((rule) => rule.nodes)
        .some((node) => node.html.includes('Was org'));
      expect(measured, 'axe did not measure the noticed refresh').toBe(true);
    });

    test('Monitor dashboard led by a sandbox refreshed this week, with its ways on', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'monitor', theme);
      await bridge.seedOrgs([DEV_SANDBOX, QA_SANDBOX]);
      await bridge.waitForMessage('monitor:refresh', { timeout: 10_000 });
      await answerAll(page, 'monitor:refresh', 'monitor:data', {
        healthScore: 85,
        healthReport: null,
        jobs: [],
        limits: [],
        trends: {},
        lastUpdated: '2026-03-13T11:05:00Z',
      });
      await page.getByTestId('monitor-page').waitFor({ state: 'visible', timeout: 10_000 });
      await bridge.waitForMessage('monitor:sandbox-refresh', { timeout: 10_000 });
      await answerAll(page, 'monitor:sandbox-refresh', 'monitor:sandbox-refresh:response', {
        success: true,
        supported: false,
        refreshes: [],
        inProgress: false,
        detected: [
          {
            detectedAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
            evidence: 'connection',
            previousOrganizationId: '00D000000000001',
            organizationId: '00D000000000002',
          },
        ],
      });
      await page
        .getByTestId('monitor-after-refresh')
        .waitFor({ state: 'visible', timeout: 10_000 });

      const results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="monitor-after-refresh"]'),
      ).toBeGreaterThan(0);
    });

    test('Automation schedule and sandbox refresh triggers saying what they will do, and a saved webhook trigger why it starts nothing', async ({
      page,
    }) => {
      await navigateToModule(bridge, page, 'automation', 'automation-page', { theme, orgs: true });
      // The panel adds no webhook trigger; a pipeline an older release saved
      // can hold one, and its card says why it starts nothing.
      await answerAll(page, 'pipeline:list', 'pipeline:list:response', {
        pipelines: [PIPELINE_WITH_A_WEBHOOK_TRIGGER],
        triggers: [],
      });
      await page.getByTestId(`saved-pipeline-${PIPELINE_WITH_A_WEBHOOK_TRIGGER.id}`).click();
      await page.getByRole('tab', { name: 'Start' }).click();
      for (const type of ['schedule', 'sandbox_refresh']) {
        await page.getByTestId('trigger-type-select').selectOption(type);
        await page.getByTestId('add-trigger-btn').click();
      }
      await page
        .locator('[data-testid^="trigger-soon-reason-"]')
        .first()
        .waitFor({ state: 'visible', timeout: 5000 });
      await expect(page.getByTestId('trigger-config')).not.toContainText('Coming soon');
      // The time zone and sandbox pickers are named, the notes are measured.
      await expect(page.getByLabel('Time zone')).toBeVisible();
      await expect(page.getByLabel('Sandbox')).toBeVisible();

      const results = await checkAccessibility(page);
      expectNoViolations(results);
      const measured = results.passes
        .filter((rule) => rule.id === 'color-contrast')
        .flatMap((rule) => rule.nodes)
        .map((node) => node.html);
      for (const note of [
        'trigger-unsaved-',
        'trigger-soon-reason-',
        'trigger-badge-trig-webhook',
      ]) {
        expect(
          measured.some((html) => html.includes(note)),
          `axe did not measure ${note}`,
        ).toBe(true);
      }
      // A webhook card said Active right above "Starts nothing".
      await expect(page.getByTestId('trigger-badge-trig-webhook')).toHaveText('Starts nothing');
      await expect(page.getByTestId('toggle-trigger-trig-webhook')).toHaveCount(0);
    });

    test('Quick Seed run reported partition by partition in its Grappe panel', async ({ page }) => {
      // The Grappe page drew these partitions apart from the run, naming
      // neither its module nor its org. It is retired: they are read in the
      // panel of the run's own screen, under the run's progress.
      await openQuickSeedRunning(bridge, page, theme);
      await bridge.stream([
        {
          type: 'grappe:started',
          payload: { operationId: 'grappe-1', totalPartitions: 2, totalRecords: 100 },
        },
        {
          type: 'grappe:partitionProgress',
          payload: { grappeId: 'Account-1', percentage: 40, processedRecords: 20 },
        },
      ]);
      const panel = page.getByTestId('quick-seed-executing').getByTestId('grappe-panel');
      await expect(panel.getByRole('progressbar', { name: 'Account-1' })).toBeVisible({
        timeout: 10_000,
      });

      expectNoViolations(await checkAccessibility(page));
    });

    // ── The first five minutes: one org, or none ──────────────────────────

    test('Side panel with no org: the card that connects the first one', async ({ page }) => {
      await openPanel(bridge, page, 'sidepanel', theme);
      await page.getByTestId('sidepanel-root').waitFor({ timeout: 10_000 });
      await bridge.stream([
        { type: 'org:list:response', payload: { orgs: [], selectedOrgId: null } },
        { type: 'sidebar:cliOrgs', payload: { count: 3 } },
      ]);
      const card = page.getByTestId('sidepanel-first-org');
      await expect(card).toContainText('Import up to 3 orgs from Salesforce CLI');

      await expectReadable(page, theme);
    });

    test('Side panel with one Developer Edition: the Seed hero, every group, and a second org to add', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'sidepanel', theme);
      await page.getByTestId('sidepanel-root').waitFor({ timeout: 10_000 });
      await bridge.stream([
        {
          type: 'org:list:response',
          payload: {
            orgs: [{ ...DEV_SANDBOX, orgType: 'Developer' }],
            selectedOrgId: DEV_SANDBOX.id,
          },
        },
      ]);
      // What the org received, told before the hero leads with anything:
      // nothing wrote to it, no checkpoint was taken of it.
      await page.waitForFunction(() =>
        ['sidebar:requestLastRun', 'sidebar:requestLastCheckpoint'].every((wanted) =>
          ((window as unknown as Record<string, unknown[]>).__SANDFORGE_MESSAGES__ ?? []).some(
            (m) => (m as { type?: unknown }).type === wanted,
          ),
        ),
      );
      await bridge.stream([
        { type: 'sidebar:lastRun', payload: { orgId: DEV_SANDBOX.id } },
        { type: 'sidebar:lastCheckpoint', payload: { orgId: DEV_SANDBOX.id } },
      ]);
      const hero = page.getByTestId('sidepanel-seed-hero');
      await expect(hero).toContainText('Fill with demo data');
      await expect(page.getByTestId('sidepanel-seed-hero-alias')).toHaveText(DEV_SANDBOX.alias);
      await expect(hero).toHaveAttribute('title', `Fill ${DEV_SANDBOX.alias} with demo data`);
      await expect(page.getByTestId('sidepanel-nav-compare')).toBeVisible();
      await expect(page.getByRole('group', { name: 'Watch and compare' })).toBeVisible();
      await expect(page.getByTestId('sidepanel-needs-second-org')).toHaveText('Needs a second org');

      await expectReadable(page, theme);
    });

    test('Side panel with an org new in the CLI: its line, Import and fill, and Not now', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'sidepanel', theme);
      await page.getByTestId('sidepanel-root').waitFor({ timeout: 10_000 });
      await bridge.stream([
        {
          type: 'org:list:response',
          payload: { orgs: [DEV_SANDBOX, QA_SANDBOX], selectedOrgId: DEV_SANDBOX.id },
        },
        {
          type: 'sidebar:newCliOrgs',
          payload: {
            orgs: [{ username: 'scratch@example.test', name: 'feature-x', presumed: 'scratch' }],
          },
        },
      ]);
      const line = page.getByTestId('sidepanel-new-cli-org');
      await expect(line).toContainText('New in your CLI');
      await expect(page.getByTestId('sidepanel-new-cli-org-name')).toHaveText('feature-x');
      await expect(page.getByTestId('sidepanel-new-cli-org-import')).toHaveText('Import and fill');
      await expect(page.getByRole('button', { name: 'Not now: hide feature-x' })).toBeVisible();

      await expectReadable(page, theme);
    });

    test("Organizations with the CLI's orgs to tick: production unticked, Import counting the rest", async ({
      page,
    }) => {
      await openPanel(bridge, page, 'orgs', theme);
      await bridge.seedOrgs([]);
      await page.getByTestId('org-auth-sfdx_import').click();
      const request = await bridge.waitForMessage('org:connect', { timeout: 10_000 });
      await sendExtensionMessage(page, {
        type: 'org:cli-orgs',
        id: 'cli-orgs-1',
        correlationId: String(request.id),
        payload: {
          orgs: [
            {
              username: 'scratch@example.test',
              alias: 'feature-x',
              host: 'fresh-dev-ed.scratch.my.salesforce.com',
              presumed: 'scratch',
              registered: false,
            },
            {
              username: 'admin@client.example.test',
              alias: 'client-prod',
              host: 'client.my.salesforce.com',
              presumed: 'production',
              registered: false,
            },
            {
              username: 'dev@example.test',
              host: 'acme-dev-ed.develop.my.salesforce.com',
              presumed: 'developer',
              registered: true,
            },
          ],
        },
      });
      const picker = page.getByTestId('cli-org-picker');
      await expect(picker).toContainText('Choose the orgs to import');
      await expect(page.getByTestId('cli-org-option-admin@client.example.test')).not.toBeChecked();
      await expect(page.getByTestId('cli-org-option-scratch@example.test')).toBeChecked();
      await expect(picker).toContainText('Already in SandForge');
      await expect(page.getByTestId('cli-org-picker-import')).toHaveText('Import 1 org');

      await expectReadable(page, theme);
    });

    test('Side panel with Agentforce test data under Fill an org, and how an AI agent reaches SandForge opened under Automate', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'sidepanel', theme);
      await page.getByTestId('sidepanel-root').waitFor({ timeout: 10_000 });
      await bridge.stream([
        {
          type: 'org:list:response',
          payload: { orgs: [DEV_SANDBOX, QA_SANDBOX], selectedOrgId: DEV_SANDBOX.id },
        },
      ]);
      await expect(page.getByTestId('sidepanel-agentforce-test-data')).toHaveText(
        'Test data for an Agentforce agent',
      );
      const toggle = page.getByTestId('sidepanel-agent-toggle');
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-expanded', 'true');
      // The sandbox selected holds the line it copies to that org alone.
      await expect(page.getByTestId('sidepanel-agent-setup-line')).toHaveText(
        `claude mcp add sandforge -- npx -y sandforge mcp --write-orgs ${DEV_SANDBOX.alias}`,
      );

      await expectReadable(page, theme);
    });

    test('Side panel after a refresh: the hero that brings the sandbox back into service', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'sidepanel', theme);
      await page.getByTestId('sidepanel-root').waitFor({ timeout: 10_000 });
      await bridge.stream([
        { type: 'org:list:response', payload: { orgs: MOCK_ORGS, selectedOrgId: DEV_SANDBOX.id } },
      ]);
      // A list, raw: the extension's answer, which `bridge.stream` does not carry.
      await sendExtensionMessage(page, {
        type: 'sidebar:afterRefresh',
        payload: [
          {
            orgId: DEV_SANDBOX.id,
            alias: DEV_SANDBOX.alias,
            detectedAt: new Date(Date.now() - 3 * 3_600_000).toISOString(),
            done: 2,
            total: 9,
          },
        ],
      });
      const hero = page.getByTestId('sidepanel-after-refresh-hero');
      await expect(hero).toContainText(`Bring ${DEV_SANDBOX.alias} back into service`);
      await expect(hero).toContainText('Refreshed 3 hours ago · 2/9 steps');
      await expect(page.getByTestId('sidepanel-nav-recovery')).toHaveAccessibleName(
        'Back into service',
      );

      await expectReadable(page, theme);
    });

    test('Side panel with a production org alone: the sandbox to add, never Forge', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'sidepanel', theme);
      await page.getByTestId('sidepanel-root').waitFor({ timeout: 10_000 });
      await bridge.stream([
        {
          type: 'org:list:response',
          payload: {
            orgs: [{ ...DEV_SANDBOX, alias: 'Live', orgType: 'Production' }],
            selectedOrgId: DEV_SANDBOX.id,
          },
        },
      ]);
      const hero = page.getByTestId('sidepanel-add-sandbox-hero');
      await expect(hero).toContainText('Add the sandbox to fill');
      await expect(hero).toContainText('Forge copies real records from Live into it');
      await expect(page.getByTestId('sidepanel-forge')).toHaveCount(0);

      await expectReadable(page, theme);
    });

    test('Side panel with a checkpoint of the selected sandbox: the line under Checkpoints', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'sidepanel', theme);
      await page.getByTestId('sidepanel-root').waitFor({ timeout: 10_000 });
      await bridge.stream([
        {
          type: 'org:list:response',
          payload: { orgs: MOCK_ORGS, selectedOrgId: DEV_SANDBOX.id },
        },
      ]);
      // Asked on the raw lane, of the org selected: unenveloped, which
      // `bridge.waitForMessage` does not see.
      const asked = await page.waitForFunction(
        () =>
          ((window as unknown as Record<string, unknown[]>).__SANDFORGE_MESSAGES__ ?? []).find(
            (m) => (m as { type?: unknown }).type === 'sidebar:requestLastCheckpoint',
          ),
        undefined,
        { timeout: 10_000 },
      );
      expect(((await asked.jsonValue()) as { payload: unknown }).payload).toEqual({
        orgId: DEV_SANDBOX.id,
      });
      await bridge.stream([
        {
          type: 'sidebar:lastCheckpoint',
          payload: {
            orgId: DEV_SANDBOX.id,
            checkpoint: {
              checkpointId: 'ck-20261028-120000-0001',
              name: 'Before UAT',
              takenAt: new Date(Date.now() - 2 * 3_600_000).toISOString(),
            },
          },
        },
      ]);
      const sentence = `Last checkpoint of ${DEV_SANDBOX.alias}: 2 hours ago`;
      await expect(page.getByTestId('sidepanel-last-checkpoint')).toHaveText(sentence);
      const row = page.getByTestId('sidepanel-nav-checkpoint');
      await expect(row).toHaveAccessibleName('Checkpoints');
      await expect(row).toHaveAccessibleDescription(sentence);

      await expectReadable(page, theme);
    });

    test('Side panel after a fill of its one org and a checkpoint: the line of state, with Rewind… and Fill again', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'sidepanel', theme);
      await page.getByTestId('sidepanel-root').waitFor({ timeout: 10_000 });
      await bridge.stream([
        {
          type: 'org:list:response',
          payload: { orgs: [DEV_SANDBOX], selectedOrgId: DEV_SANDBOX.id },
        },
      ]);
      // Both asked on the raw lane, of the org selected.
      await page.waitForFunction(() =>
        ['sidebar:requestLastRun', 'sidebar:requestLastCheckpoint'].every((wanted) =>
          ((window as unknown as Record<string, unknown[]>).__SANDFORGE_MESSAGES__ ?? []).some(
            (m) => (m as { type?: unknown }).type === wanted,
          ),
        ),
      );
      const filledAt = Date.now() - 3 * 3_600_000;
      // The store's id, from this machine's clock as the take begins (UTC): the
      // hero orders the take and the fill by it, both on this machine's clock.
      const checkpointIdAt = (at: number): string => {
        const iso = new Date(at).toISOString();
        return `ck-${iso.slice(0, 10).replace(/-/g, '')}-${iso.slice(11, 19).replace(/:/g, '')}-a1b2`;
      };
      await bridge.stream([
        {
          type: 'sidebar:lastRun',
          payload: {
            orgId: DEV_SANDBOX.id,
            run: {
              id: 'e-seed',
              action: 'seed_execute',
              module: 'seed',
              outcome: 'success',
              timestamp: new Date(filledAt).toISOString(),
            },
          },
        },
        {
          type: 'sidebar:lastCheckpoint',
          payload: {
            orgId: DEV_SANDBOX.id,
            checkpoint: {
              checkpointId: checkpointIdAt(filledAt + 3_600_000),
              name: 'After CRM Starter',
              takenAt: new Date(filledAt + 3_600_000).toISOString(),
            },
          },
        },
      ]);
      const state = page.getByTestId('sidepanel-rewind-hero');
      await expect(state).toHaveAccessibleName(
        `Checkpoint of ${DEV_SANDBOX.alias} taken 2 hours ago`,
      );
      await expect(state.getByRole('button', { name: 'Rewind…' })).toBeVisible();
      await expect(state.getByRole('button', { name: 'Fill again' })).toBeVisible();
      // The hero says the checkpoint: the line under Checkpoints does not again.
      await expect(page.getByTestId('sidepanel-last-checkpoint')).toHaveCount(0);

      await expectReadable(page, theme);
    });

    test.describe('in German, in a sidebar column about 125 pixels wide', () => {
      test.use({ locale: 'de-DE', viewport: { width: 215, height: 900 } });

      test('Side panel with one scratch org: the fill verb whole, each module name wrapped, none cut', async ({
        page,
      }) => {
        // "Mit Demodaten füllen: <alias>" truncated to one line, and
        // "Eingefrorenes Dataset", 134 pixels, read "Eingefrorenes Dat…".
        // A long alias of its own: one shaped like a username is never
        // shown, the org being named by its name or Id instead.
        const alias = 'test-abcdefghijklmnop-scratch-org';
        await openPanel(bridge, page, 'sidepanel', theme);
        await bridge.respondToNext(
          'i18n:locale',
          'i18n:locale:response',
          { lng: 'de', bundle: DE_BUNDLE },
          { timeout: 10_000 },
        );
        await page.getByTestId('sidepanel-root').waitFor({ timeout: 10_000 });
        await bridge.stream([
          {
            type: 'org:list:response',
            payload: {
              orgs: [{ ...DEV_SANDBOX, alias, orgType: 'Scratch' }],
              selectedOrgId: DEV_SANDBOX.id,
            },
          },
        ]);
        // What the org received, told before the hero leads with anything:
        // nothing wrote to it, no checkpoint was taken of it.
        await page.waitForFunction(() =>
          ['sidebar:requestLastRun', 'sidebar:requestLastCheckpoint'].every((wanted) =>
            ((window as unknown as Record<string, unknown[]>).__SANDFORGE_MESSAGES__ ?? []).some(
              (m) => (m as { type?: unknown }).type === wanted,
            ),
          ),
        );
        await bridge.stream([
          { type: 'sidebar:lastRun', payload: { orgId: DEV_SANDBOX.id } },
          { type: 'sidebar:lastCheckpoint', payload: { orgId: DEV_SANDBOX.id } },
        ]);
        const hero = page.getByTestId('sidepanel-seed-hero');
        const verb = hero.getByText('Mit Demodaten füllen', { exact: true });
        await expect(verb).toBeVisible();
        await expect(hero).toHaveAttribute('title', `Mit Demodaten füllen: ${alias}`);
        const frozen = page.getByTestId('sidepanel-nav-frozen').getByText('Eingefrorenes Dataset');
        const names = [
          verb,
          frozen,
          page.getByTestId('sidepanel-nav-automation').getByText('Automatisierung'),
          page.getByTestId('sidepanel-nav-orgs').getByText('Organisationen'),
        ];
        for (const name of names) {
          const box = await name.evaluate((el) => ({
            text: el.textContent,
            cut: el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight,
          }));
          expect(box).toEqual({ text: box.text, cut: false });
        }
        // Wider than the column on one line, the name takes two; in fonts that
        // set it narrower, as a CI runner's do, one. Never more, never cut.
        const { lines, wider } = await frozen.evaluate((el) => {
          const lines =
            el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight);
          const range = document.createRange();
          range.selectNodeContents(el);
          const words = [...range.getClientRects()].reduce((sum, rect) => sum + rect.width, 0);
          return { lines: Math.round(lines), wider: words > el.clientWidth + 0.5 };
        });
        expect(lines).toBe(wider ? 2 : 1);

        await expectReadable(page, theme);
      });
    });

    test('Organizations before a click: the CLI that does not answer, and More methods open', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'orgs', theme);
      await bridge.seedOrgs([]);
      await bridge.waitForMessage('org:cli-status', { timeout: 10_000 });
      await answerAll(page, 'org:cli-status', 'org:cli-status:response', {
        available: false,
        orgCount: 0,
      });
      await expect(page.getByTestId('org-cli-missing')).toBeVisible({ timeout: 10_000 });
      await page.getByTestId('org-auth-more').click();
      await expect(page.getByTestId('org-auth-jwt')).toBeVisible();

      await expectReadable(page, theme);
    });

    test('Organizations with a CLI Check again still does not find: restart, what to check, a report', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'orgs', theme);
      await bridge.seedOrgs([]);
      const missing = { available: false, orgCount: 0 };
      await bridge.waitForMessage('org:cli-status', { timeout: 10_000 });
      await answerAll(page, 'org:cli-status', 'org:cli-status:response', missing);
      await page.getByTestId('org-cli-check-again').click();
      await expect(page.getByTestId('org-cli-check-again')).toHaveAttribute('aria-busy', 'true');
      await answerAll(page, 'org:cli-status', 'org:cli-status:response', missing);
      await expect(page.getByTestId('org-cli-restart')).toBeVisible({ timeout: 10_000 });
      await expect(page.getByTestId('org-cli-help-link')).toBeVisible();

      await expectReadable(page, theme);
    });

    test('Organizations, the browser sign-in: which kind of org, then the wait for the login', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'orgs', theme);
      await bridge.seedOrgs([]);
      await page.getByTestId('org-auth-oauth_web').click();
      await expect(page.getByTestId('org-web-sandbox')).toBeVisible();
      await expectReadable(page, theme);

      await page.getByTestId('org-web-sandbox').click();
      await expect(page.getByTestId('org-web-wait')).toBeVisible();
      await expectReadable(page, theme);
    });

    test('Organizations, Username / Password: which orgs refuse it, said before a login and after one that failed', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'orgs', theme);
      await bridge.seedOrgs([]);
      await page.getByTestId('org-auth-more').click();
      await page.getByTestId('org-auth-usernamePassword').click();
      await expect(page.getByTestId('org-browser-instead')).toBeVisible();
      await expectReadable(page, theme);

      await page.getByTestId('inline-alias-input').fill('dev');
      await page.getByTestId('inline-username-input').fill('dev@example.com');
      await page.getByTestId('inline-password-input').fill('typed');
      await page.getByTestId('org-inline-connect').click();
      const request = await bridge.waitForMessage('org:connect', { timeout: 10_000 });
      await sendExtensionMessage(page, {
        type: 'org:error',
        id: 'err-password',
        correlationId: String(request.id),
        payload: { message: 'Login failed', code: 'AUTH_FAILED', retryable: false },
      });
      await expect(
        page.getByTestId('org-connect-error').getByTestId('org-browser-instead'),
      ).toBeVisible();
      await expect(page.getByTestId('org-connect-help-link')).toBeVisible();
      await expectReadable(page, theme);
    });

    test('Organizations, Reconnect of an org whose CLI login has ended: the browser sign-in filled in for it', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'orgs', theme);
      const ended = { ...DEV_SANDBOX, status: 'expired', authMethod: 'sfdx_import' };
      await bridge.seedOrgs([ended]);
      await page.getByTestId(`org-reconnect-${ended.id}`).click();
      const request = await bridge.waitForMessage('org:connect', { timeout: 10_000 });
      await sendExtensionMessage(page, {
        type: 'org:error',
        id: 'err-login-ended',
        correlationId: String(request.id),
        payload: { message: 'Login ended', code: 'CLI_LOGIN_ENDED', retryable: false },
      });
      await expect(page.getByTestId('org-cli-login-ended')).toContainText(ended.alias);
      await expect(page.getByTestId('inline-alias-input')).toHaveValue(ended.alias);

      await expectReadable(page, theme);
    });

    test('Organizations after an import that found no org: the browser sign-in opened', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'orgs', theme);
      await bridge.seedOrgs([]);
      await page.getByTestId('org-auth-sfdx_import').click();
      const request = await bridge.waitForMessage('org:connect', { timeout: 10_000 });
      await sendExtensionMessage(page, {
        type: 'org:error',
        id: 'err-no-cli-orgs',
        correlationId: String(request.id),
        payload: {
          message: 'The Salesforce CLI holds no connected org yet.',
          code: 'NO_CLI_ORGS',
          retryable: false,
        },
      });
      await expect(page.getByTestId('org-inline-form')).toBeVisible({ timeout: 10_000 });
      // Information, not a red connection error: a CLI with no org is how a
      // first run starts.
      await expect(page.getByTestId('org-cli-empty')).toContainText('Log in with your browser');
      await expect(page.getByTestId('org-connect-error')).toHaveCount(0);

      await expectReadable(page, theme);
    });

    test('Organizations with a My Domain login URL refused, said why under the field', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'orgs', theme);
      await bridge.seedOrgs([]);
      await page.getByTestId('org-auth-oauth_web').click();
      await page.getByTestId('org-web-custom').click();
      const field = page.getByTestId('inline-my-domain-input');
      await field.fill('https://login.example.com');
      await expect(field).toHaveAttribute('aria-invalid', 'true');
      await expect(page.getByTestId('org-inline-form')).toContainText(
        'Not a Salesforce login domain',
      );
      await expect(page.getByTestId('org-inline-connect')).toBeDisabled();

      await expectReadable(page, theme);
    });

    test('Organizations after the first org connects: what to do with it', async ({ page }) => {
      await openPanel(bridge, page, 'orgs', theme);
      await bridge.seedOrgs([]);
      await page.getByTestId('org-auth-oauth_web').click();
      await page.getByTestId('org-web-developer').click();
      const request = await bridge.waitForMessage('org:connect', { timeout: 10_000 });
      const developer = { ...DEV_SANDBOX, orgType: 'Developer' };
      await sendExtensionMessage(page, {
        type: 'org:list:response',
        id: 'list-after-connect',
        payload: { orgs: [developer] },
      });
      await sendExtensionMessage(page, {
        type: 'org:statusChanged',
        id: 'connected',
        correlationId: String(request.id),
        payload: { orgId: developer.id, status: 'connected' },
      });
      const card = page.getByTestId('org-connected-next');
      await expect(card).toContainText(`${DEV_SANDBOX.alias} is connected`, { timeout: 10_000 });
      await expect(page.getByTestId('org-connected-next-fill')).toBeVisible();

      await expectReadable(page, theme);
    });

    test('Forge with one org: the way to Seed', async ({ page }) => {
      await openPanel(bridge, page, 'forge', theme);
      await bridge.seedOrgs([DEV_SANDBOX]);
      await expect(page.getByTestId('forge-seed-instead')).toBeVisible({ timeout: 10_000 });

      await expectReadable(page, theme);
    });

    test('Sync with one org: the way to Seed under its empty state', async ({ page }) => {
      await openPanel(bridge, page, 'sync', theme);
      await bridge.seedOrgs([DEV_SANDBOX]);
      await expect(page.getByTestId('empty-tour-link')).toContainText(
        'Only one org? Generate realistic data with Seed',
        { timeout: 10_000 },
      );

      await expectReadable(page, theme);
    });

    test('Autopilot with one org: the way to Seed on its first step', async ({ page }) => {
      await openPanel(bridge, page, 'autopilot', theme);
      await bridge.seedOrgs([DEV_SANDBOX]);
      await expect(page.getByTestId('autopilot-seed-instead')).toBeVisible({ timeout: 10_000 });

      await expectReadable(page, theme);
    });

    test('Checkpoint preview of a rewind limited to some objects: an object unticked, what the plan leaves and the object it needs, with Add', async ({
      page,
    }) => {
      const checkpoint = readyCheckpoint({ checkpointId: 'ck-axe-pick' });
      await openPanel(bridge, page, 'checkpoint', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await bridge.waitForMessage('checkpoint:list', { timeout: 10_000 });
      await answerAll(page, 'checkpoint:list', 'checkpoint:list:response', {
        checkpoints: [listEntry(checkpoint)],
      });
      await page.getByTestId('checkpoint-rewind-ck-axe-pick').click();
      await bridge.waitForMessage('checkpoint:preview', { timeout: 10_000 });
      await answerAll(page, 'checkpoint:preview', 'checkpoint:preview:response', {
        ...plainPreview('ck-axe-pick', 'pv-axe-pick'),
      });
      await page.getByRole('checkbox', { name: 'Rewind Account' }).uncheck();
      await bridge.waitForMessage('checkpoint:plan-selection', { timeout: 10_000 });
      // The contacts alone: the one made since deleted, one deleted with its
      // account left, which needs the account.
      await answerAll(page, 'checkpoint:plan-selection', 'checkpoint:plan-selection:response', {
        checkpointId: 'ck-axe-pick',
        previewId: 'pv-axe-pick',
        plan: {
          objects: ['Contact'],
          acts: [
            {
              objectApiName: 'Contact',
              picked: true,
              toDelete: 5,
              toGiveBack: 2,
              toBringBack: 0,
              toRecreate: 0,
            },
          ],
          left: [{ objectApiName: 'Contact', reason: 'needsUnpickedParent', count: 1 }],
          needs: [{ objectApiName: 'Account', records: 1 }],
          undoCannot: [],
        },
      });
      await expect(page.getByTestId('checkpoint-preview-not-rewound-Account')).toHaveText(
        'Not rewound',
      );
      await expect(page.getByRole('button', { name: 'Add Account' })).toBeVisible();
      await expect(page.getByTestId('checkpoint-preview-rewind')).toBeEnabled();
      await page.getByTestId('checkpoint-preview-selection').scrollIntoViewIfNeeded();

      const results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="checkpoint-preview-selection"]'),
        'axe measured no text of what the plan leaves',
      ).toBeGreaterThan(2);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="checkpoint-preview-row-Account"]'),
        'axe measured no text of the row not rewound',
      ).toBeGreaterThan(0);
      const shortfalls = await themeContrastShortfalls(page, vscodeTheme(theme));
      expect(shortfalls, shortfalls.join('\n')).toEqual([]);
    });

    test('Checkpoint preview of a rewind limited to some objects that keeps records for what hangs outside them: what it keeps, under its numbers', async ({
      page,
    }) => {
      const checkpoint = readyCheckpoint({ checkpointId: 'ck-axe-kept' });
      await openPanel(bridge, page, 'checkpoint', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await bridge.waitForMessage('checkpoint:list', { timeout: 10_000 });
      await answerAll(page, 'checkpoint:list', 'checkpoint:list:response', {
        checkpoints: [listEntry(checkpoint)],
      });
      await page.getByTestId('checkpoint-rewind-ck-axe-kept').click();
      await bridge.waitForMessage('checkpoint:preview', { timeout: 10_000 });
      await answerAll(page, 'checkpoint:preview', 'checkpoint:preview:response', {
        ...plainPreview('ck-axe-kept', 'pv-axe-kept'),
      });
      await page.getByRole('checkbox', { name: 'Rewind Account' }).uncheck();
      await bridge.waitForMessage('checkpoint:plan-selection', { timeout: 10_000 });
      // The contacts alone: a feed item made since under one holds it.
      await answerAll(page, 'checkpoint:plan-selection', 'checkpoint:plan-selection:response', {
        checkpointId: 'ck-axe-kept',
        previewId: 'pv-axe-kept',
        plan: {
          objects: ['Contact'],
          acts: [
            {
              objectApiName: 'Contact',
              picked: true,
              toDelete: 0,
              toGiveBack: 2,
              toBringBack: 0,
              toRecreate: 0,
            },
          ],
          left: [{ objectApiName: 'Contact', reason: 'outsideNotAccepted', count: 1 }],
          needs: [],
          undoCannot: [],
        },
      });
      await expect(page.getByTestId('checkpoint-preview-kept-for-outside')).toContainText(
        '1 record kept of what this rewind would delete',
      );

      const results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(
        await contrastMeasuredIn(
          page,
          results,
          '[data-testid="checkpoint-preview-kept-for-outside"]',
        ),
        'axe measured no text of what the rewind keeps',
      ).toBeGreaterThan(0);
      const shortfalls = await themeContrastShortfalls(page, vscodeTheme(theme));
      expect(shortfalls, shortfalls.join('\n')).toEqual([]);
    });

    test('Checkpoint preview holding Rewind: the boxes it waits for said under it, each a link to its box', async ({
      page,
    }) => {
      const checkpoint = readyCheckpoint({
        checkpointId: 'ck-axe-held',
        scope: { mode: 'picked', leftOut: [] },
      });
      await openPanel(bridge, page, 'checkpoint', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await bridge.waitForMessage('checkpoint:list', { timeout: 10_000 });
      await answerAll(page, 'checkpoint:list', 'checkpoint:list:response', {
        checkpoints: [listEntry(checkpoint)],
      });
      await page.getByTestId('checkpoint-rewind-ck-axe-held').click();
      await bridge.waitForMessage('checkpoint:preview', { timeout: 10_000 });
      await answerAll(
        page,
        'checkpoint:preview',
        'checkpoint:preview:response',
        previewOfEverything('ck-axe-held'),
      );
      const needs = page.getByTestId('checkpoint-preview-rewind-needs');
      await expect(page.getByTestId('checkpoint-preview-rewind')).toBeDisabled();
      await expect(needs.getByRole('button')).toHaveCount(3);
      await needs.scrollIntoViewIfNeeded();

      const results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="checkpoint-preview-rewind-needs"]'),
        'axe measured no text of the line under Rewind',
      ).toBeGreaterThan(1);
      const shortfalls = await themeContrastShortfalls(page, vscodeTheme(theme));
      expect(shortfalls, shortfalls.join('\n')).toEqual([]);
    });

    test('Checkpoints list with a row’s More open: Rename, Replay into an org…, Export…, Stop comparing fields… and Delete', async ({
      page,
    }) => {
      const checkpoint = readyCheckpoint({ checkpointId: 'ck-axe-more' });
      await openPanel(bridge, page, 'checkpoint', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await bridge.waitForMessage('checkpoint:list', { timeout: 10_000 });
      await answerAll(page, 'checkpoint:list', 'checkpoint:list:response', {
        checkpoints: [listEntry(checkpoint)],
      });
      const more = page.getByTestId('checkpoint-more-ck-axe-more');
      await more.click();
      await expect(more).toHaveAttribute('aria-expanded', 'true');
      const actions = page.getByTestId('checkpoint-more-actions-ck-axe-more');
      await expect(actions.getByRole('button')).toHaveText([
        'Rename',
        'Replay into an org…',
        'Export…',
        'Stop comparing fields…',
        'Delete',
      ]);

      const results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(
        await contrastMeasuredIn(
          page,
          results,
          '[data-testid="checkpoint-more-actions-ck-axe-more"]',
        ),
        'axe measured no text under More',
      ).toBeGreaterThan(2);
      const shortfalls = await themeContrastShortfalls(page, vscodeTheme(theme));
      expect(shortfalls, shortfalls.join('\n')).toEqual([]);
    });
  });

  test.describe(`axe-core WCAG 2.1 AA — ${theme} — Interactive Flows`, () => {
    test.describe.configure({ timeout: 60000 });
    let bridge: MockBridge;

    test.beforeEach(() => {
      bridge = new MockBridge();
    });

    test('Autopilot wizard step progression', async ({ page }) => {
      await navigateToModule(bridge, page, 'autopilot', 'autopilot-page', { theme, orgs: true });

      // Step 1: Connect — scan
      await page.getByTestId('step1-connect').waitFor({ state: 'visible', timeout: 5000 });
      const step1 = await checkAccessibility(page);
      expectNoViolations(step1);

      // Select orgs and advance to Step 2. `next` fires `autopilot:list-objects`
      // through useBridgeMutation, which drops any response whose
      // `correlationId` is not the request's id — hence respondToNext rather
      // than a bare respond on the result channel.
      await page.getByTestId('source-org-org-src-1').click();
      await page.getByTestId('target-org-org-tgt-1').click();
      await page.getByTestId('seed-wizard-next').click();
      // With an object the target lacks: its row says so, and the count of
      // the objects shown is offered.
      await bridge.respondToNext('autopilot:list-objects', 'autopilot:objects-listed', {
        objects: [...MOCK_LISTING, MISSING_IN_TARGET, NOT_CREATEABLE_IN_TARGET],
      });

      await page.getByTestId('step2-objects').waitFor({ state: 'visible', timeout: 5000 });
      await page.getByTestId('object-Shipment__c-missing').waitFor({ state: 'visible' });
      await page.getByTestId('object-Warranty__c-not-createable').waitFor({ state: 'visible' });
      await page.getByTestId('count-shown-button').waitFor({ state: 'visible' });
      // And the copy of what the two need of the target's admin.
      await page.getByTestId('step2-admin-copy').waitFor({ state: 'visible' });
      const step2 = await checkAccessibility(page);
      expectNoViolations(step2);

      // Nothing is picked for the user: every listed object is picked, the
      // selection scanned, and its plan asked for at once.
      await pickAutopilotObjectsAndScan(bridge, page);

      // Step 3: Review — the plan's numbers, the neutralization of emails and
      // phone numbers, the target's validation rules, one its user cannot
      // lift said in the warning colour, and the framework behind its
      // disclosure, opened.
      await bridge.respondToNext('autopilot:generate-plan', 'autopilot:plan-ready', {
        plan: MOCK_PLAN,
        graph: MOCK_GRAPH,
        validationRules: {
          rules: [
            {
              objectApiName: 'Account',
              name: 'Partner_Only',
              message: 'Only partners may be edited.',
              liftedBy: ['Account_Bypass'],
            },
            {
              objectApiName: 'Account',
              name: 'Phone_Required',
              message: 'A phone is required.',
              field: 'Phone',
              liftedBy: ['Edit_Partners'],
              held: ['Edit_Partners'],
              readsUnreachable: ['Phone'],
            },
          ],
          onChangeOnly: [{ objectApiName: 'Contact', names: ['Locked_Once_Sent'] }],
        },
      });
      await page.getByTestId('step4-review').waitFor({ state: 'visible', timeout: 5000 });
      await page.getByTestId('step4-validation-rules').waitFor({ state: 'visible' });
      // The rule that reads the phone the run writes unreachable says so.
      await toMiddle(page, 'step4-validation-rule-unreachable');
      const review = await checkAccessibility(page);
      expectNoViolations(review);
      expect(
        await contrastMeasuredIn(page, review, '[data-testid="step4-validation-rule-unreachable"]'),
      ).toBeGreaterThan(0);
      await page.getByTestId('step4-compliance-advanced').locator('summary').click();
      await page.getByTestId('compliance-picker').waitFor({ state: 'visible', timeout: 5000 });
      const advanced = await checkAccessibility(page);
      expectNoViolations(advanced);
    });

    test('Autopilot wizard while its scan runs, then while its plan is built, saying so', async ({
      page,
    }) => {
      await navigateToModule(bridge, page, 'autopilot', 'autopilot-page', { theme, orgs: true });
      await page.getByTestId('source-org-org-src-1').click();
      await page.getByTestId('target-org-org-tgt-1').click();
      await page.getByTestId('seed-wizard-next').click();
      // Not answered yet: the scan stays under way while the page is scanned.
      await page.getByTestId('autopilot-scan-loading').waitFor({ timeout: 5000 });
      const scanning = await checkAccessibility(page);
      expectNoViolations(scanning);
      expect(
        await contrastMeasuredIn(page, scanning, '[data-testid="autopilot-scan-loading"]'),
      ).toBeGreaterThan(0);

      await bridge.respondToNext('autopilot:list-objects', 'autopilot:objects-listed', {
        objects: MOCK_LISTING,
      });
      await page.getByTestId('step2-objects').waitFor({ state: 'visible', timeout: 5000 });
      await pickAutopilotObjectsAndScan(bridge, page);
      await page.getByTestId('autopilot-plan-loading').waitFor({ timeout: 5000 });
      const planning = await checkAccessibility(page);
      expectNoViolations(planning);
      expect(
        await contrastMeasuredIn(page, planning, '[data-testid="autopilot-plan-loading"]'),
      ).toBeGreaterThan(0);
    });

    test('Autopilot review given back with the keyboard when the Production Guard refuses the run', async ({
      page,
    }) => {
      await navigateToModule(bridge, page, 'autopilot', 'autopilot-page', { theme, orgs: true });
      await page.getByTestId('source-org-org-src-1').click();
      await page.getByTestId('target-org-org-tgt-1').click();
      await page.getByTestId('seed-wizard-next').click();
      await bridge.respondToNext('autopilot:list-objects', 'autopilot:objects-listed', {
        objects: MOCK_LISTING,
      });
      await page.getByTestId('step2-objects').waitFor({ state: 'visible', timeout: 5000 });
      await pickAutopilotObjectsAndScan(bridge, page);
      await bridge.respondToNext('autopilot:generate-plan', 'autopilot:plan-ready', {
        plan: MOCK_PLAN,
        graph: MOCK_GRAPH,
      });
      await page.getByTestId('execute-button').focus();
      await page.keyboard.press('Enter');
      await bridge.respondToNext('autopilot:execute', 'autopilot:error', {
        message: 'Operation blocked by Production Guard: production org',
        code: 'EXECUTE_ERROR',
        retryable: false,
      });

      const error = page.getByTestId('autopilot-execute-error');
      await error.waitFor({ state: 'visible', timeout: 5000 });
      await expect(page.getByRole('group', { name: 'Review plan', exact: true })).toBeFocused();
      const refused = await checkAccessibility(page);
      expectNoViolations(refused);
      expect(
        await contrastMeasuredIn(page, refused, '[data-testid="autopilot-execute-error"]'),
      ).toBeGreaterThan(0);
    });

    test('Autopilot review saying what the plan copies, the lookups it leaves empty, and the personal data no rule covers', async ({
      page,
    }) => {
      await navigateToModule(bridge, page, 'autopilot', 'autopilot-page', { theme, orgs: true });
      await page.getByTestId('source-org-org-src-1').click();
      await page.getByTestId('target-org-org-tgt-1').click();
      await page.getByTestId('seed-wizard-next').click();
      await bridge.respondToNext('autopilot:list-objects', 'autopilot:objects-listed', {
        objects: MOCK_LISTING,
      });
      await page.getByTestId('step2-objects').waitFor({ state: 'visible', timeout: 5000 });
      await pickAutopilotObjectsAndScan(bridge, page);
      await bridge.respondToNext('autopilot:generate-plan', 'autopilot:plan-ready', {
        plan: {
          ...MOCK_PLAN,
          anonymizationSummary: {
            ...MOCK_PLAN.anonymizationSummary,
            notCovered: [{ objectApiName: 'Contact', missing: ['phone'] }],
          },
          scope: {
            maxDepth: 5,
            maxObjects: 50,
            selected: ['Contact', 'Lead'],
            parents: [{ objectApiName: 'Account', records: 12 }],
            leftEmpty: [
              {
                objectApiName: 'Account',
                fieldApiName: 'OperatingHoursId',
                target: 'OperatingHours',
                reason: 'standard',
              },
              {
                objectApiName: 'Account',
                fieldApiName: 'Region__c',
                target: 'Region__c',
                reason: 'objects',
                required: true,
              },
            ],
            standardNeeded: [{ objectApiName: 'Account', neededBy: 'Contact.AccountId' }],
            followedByDefault: [{ objectApiName: 'Account', referencedBy: ['Contact.AccountId'] }],
            currencies: { notInTarget: ['GBP'], writtenIn: 'USD', objects: ['Account'] },
            cutShort: [{ objectApiName: 'Lead', copied: 50_000, total: 2_000_000 }],
          },
        },
        graph: MOCK_GRAPH,
      });
      await page.getByTestId('step4-scope').waitFor({ state: 'visible', timeout: 5000 });
      const review = await checkAccessibility(page);
      expectNoViolations(review);
      for (const testId of [
        'step4-scope',
        'step4-scope-currencies',
        'step4-scope-followed-by-default',
        'step4-scope-cut-short',
        'step4-not-covered',
        'step4-no-framework',
      ]) {
        expect(await contrastMeasuredIn(page, review, `[data-testid="${testId}"]`)).toBeGreaterThan(
          0,
        );
      }
    });

    test('Autopilot review naming both orgs by alias, type and instance, a Staging target in its tier colour, and the button that copies into it', async ({
      page,
    }) => {
      // It named them by the ids the store keeps: "Source: org-src-1 →
      // Target: org-tgt-1", on the screen where the target is checked.
      await openPanel(bridge, page, 'autopilot', theme);
      await bridge.seedOrgs([DEV_SANDBOX, { ...QA_SANDBOX, staging: true }]);
      await page.getByTestId('step1-connect').waitFor({ state: 'visible', timeout: 10_000 });
      await page.getByTestId('source-org-org-src-1').click();
      await page.getByTestId('target-org-org-tgt-1').click();
      await page.getByTestId('seed-wizard-next').click();
      await bridge.respondToNext('autopilot:list-objects', 'autopilot:objects-listed', {
        objects: MOCK_LISTING,
      });
      await page.getByTestId('step2-objects').waitFor({ state: 'visible', timeout: 5000 });
      await pickAutopilotObjectsAndScan(bridge, page);
      await bridge.respondToNext('autopilot:generate-plan', 'autopilot:plan-ready', {
        plan: MOCK_PLAN,
        graph: MOCK_GRAPH,
      });
      await page.getByTestId('step4-review').waitFor({ state: 'visible', timeout: 5000 });
      await expect(page.getByTestId('org-ribbon-source-name')).toHaveText('DevSandbox');
      await expect(page.getByTestId('org-ribbon-target').getByTestId('org-badge-type')).toHaveText(
        'STAGING',
      );
      await expect(page.getByTestId('execute-button')).toHaveText('Copy into QASandbox');
      await expect(page.getByTestId('stat-personal-data')).toContainText(
        'Emails and phones neutralized',
      );

      await toMiddle(page, 'org-ribbon');
      const review = await checkAccessibility(page);
      expectNoViolations(review);
      for (const testId of ['org-ribbon-source', 'org-ribbon-target', 'stat-personal-data']) {
        expect(await contrastMeasuredIn(page, review, `[data-testid="${testId}"]`)).toBeGreaterThan(
          0,
        );
      }
    });

    test('Autopilot compliance report dating each finished object by the message that finished it', async ({
      page,
    }) => {
      // Every object read the time the report was drawn, the same for all.
      await navigateToModule(bridge, page, 'autopilot', 'autopilot-page', { theme, orgs: true });
      await page.evaluate((graph) => {
        const store = (window as unknown as Record<string, unknown>).__AUTOPILOT_STORE__ as
          | { setState: (state: Record<string, unknown>) => void }
          | undefined;
        store?.setState({
          step: 'completed',
          executionStatus: 'completed',
          graph,
          nodeFinishes: {
            Account: { status: 'completed', at: Date.UTC(2026, 9, 31, 8, 4, 12) },
            Contact: { status: 'failed', at: Date.UTC(2026, 9, 31, 8, 9, 30) },
          },
        });
      }, MOCK_GRAPH);
      await page.getByTestId('view-compliance-report').click();
      await bridge.waitForMessage('autopilot:compliance-report', { timeout: 10_000 });
      await answerAll(page, 'autopilot:compliance-report', 'autopilot:compliance-report', {
        report: FORGE_COMPLIANCE_REPORT,
      });
      await page.getByTestId('compliance-timeline').waitFor({ state: 'visible', timeout: 10_000 });
      await expect(page.getByRole('heading', { name: 'When each object finished' })).toBeVisible();

      await toMiddle(page, 'compliance-timeline');
      const report = await checkAccessibility(page);
      expectNoViolations(report);
      expect(
        await contrastMeasuredIn(page, report, '[data-testid="compliance-timeline"]'),
      ).toBeGreaterThan(0);
    });

    test('Autopilot graph fitted clear of its minimap, legend and controls, on the run and from its fit button', async ({
      page,
    }) => {
      // At 1280×720 the contact lay under a corner of the minimap and one of
      // the legend: the graph was fitted to the whole of a pane the two stand
      // on, along its bottom.
      const clear = Object.fromEntries(AUTOPILOT_GRAPH_OVERLAYS.map((overlay) => [overlay, []]));
      await startAutopilotRun(bridge, page, theme);
      await graphFitted(page, AUTOPILOT_GRAPH);
      // A height of its own, 683px at 1280×720, where the Forge graph's pane
      // took that of the panel beside it.
      expect(await graphPaneHeight(page, AUTOPILOT_GRAPH)).toBeGreaterThanOrEqual(350);
      expect(await autopilotNodesUnderItsOverlays(page)).toEqual(clear);
      expectNoViolations(await checkAccessibility(page));

      // The fit button fits it the same way.
      await page.getByTestId('zoom-out-btn').click();
      await graphFitted(page, AUTOPILOT_GRAPH);
      const zoomedOut = await graphTransform(page, AUTOPILOT_GRAPH);
      await page.getByTestId('fit-view-btn').click();
      await expect.poll(() => graphTransform(page, AUTOPILOT_GRAPH)).not.toBe(zoomedOut);
      await graphFitted(page, AUTOPILOT_GRAPH);
      expect(await autopilotNodesUnderItsOverlays(page)).toEqual(clear);
    });

    test('AI chat after conversation creation', async ({ page }) => {
      await navigateToModule(bridge, page, 'ai', 'ai-chat-panel', { theme, ai: true });

      await createConversation(bridge, page, 'axe-conv', 'Axe Test');

      // Scan with conversation active
      const results = await checkAccessibility(page);
      expectNoViolations(results);
    });

    test('AI page saying what it sends and keeps, with Delete all conversations asked', async ({
      page,
    }) => {
      await navigateToModule(bridge, page, 'ai', 'ai-chat-panel', { theme, ai: true });
      await createConversation(bridge, page, 'axe-conv-del', 'To delete');
      await page.getByTestId('delete-all-conversations-btn').click();
      await expect(page.getByTestId('delete-all-conversations-confirm')).toBeVisible();

      const results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="ai-privacy-note"]'),
      ).toBeGreaterThan(0);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="delete-all-conversations"]'),
      ).toBeGreaterThan(0);
    });

    test('AI chat with assistant response', async ({ page }) => {
      await navigateToModule(bridge, page, 'ai', 'ai-chat-panel', { theme, ai: true });

      await createConversation(bridge, page, 'axe-conv-2', 'Chat');

      // Send message and receive response
      await page.getByTestId('chat-input').fill('Test query');
      await page.getByTestId('send-btn').click();
      await bridge.respond('ai:chat:response', {
        conversationId: 'axe-conv-2',
        message: {
          id: 'msg-axe',
          role: 'assistant',
          content:
            'Here is a test response with a code block:\n```sql\nSELECT Id FROM Account\n```',
          timestamp: new Date().toISOString(),
        },
        title: 'Test query',
      });
      await page
        .getByTestId('message-bubble-assistant')
        .waitFor({ state: 'visible', timeout: 5000 });
      // The block is code, its Copy beside it, and the conversation is named
      // after its first question.
      await expect(page.getByTestId('answer-code').locator('pre code')).toHaveText(
        'SELECT Id FROM Account',
      );
      await expect(page.getByTestId('conversation-item-axe-conv-2')).toContainText('Test query');

      const results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="answer-code"]'),
        'axe measured neither the code nor its Copy',
      ).toBeGreaterThan(1);

      // A conversation's deletion asked, beside the list.
      await page.getByTestId('delete-conversation-axe-conv-2').click();
      await expect(page.getByTestId('delete-conversation-question-axe-conv-2')).toBeVisible();
      const asked = await checkAccessibility(page);
      expectNoViolations(asked);
      expect(
        await contrastMeasuredIn(
          page,
          asked,
          '[data-testid="delete-conversation-question-axe-conv-2"]',
        ),
      ).toBeGreaterThan(1);
    });

    test('Welcome overlay open over a page', async ({ page }) => {
      await navigateToModule(bridge, page, 'home', 'home-page', { theme });
      await bridge.stream([{ type: 'onboarding:show', payload: {} }]);

      const dialog = page.getByRole('dialog', { name: 'Welcome wizard' });
      await dialog.getByTestId('welcome-page').waitFor({ state: 'visible', timeout: 5000 });
      // The trap moved focus into the overlay when it opened.
      await expect
        .poll(() => dialog.evaluate((el) => el.contains(document.activeElement)))
        .toBe(true);

      const results = await checkAccessibility(page);
      expectNoViolations(results);

      // Its last step, which suggests a start for the selected org and has no
      // "Don't show again" box any more: four steps with no org connected.
      for (let step = 0; step < 3; step++) {
        await dialog.getByRole('button', { name: 'Next' }).click();
      }
      await dialog.getByTestId('welcome-step-4').waitFor({ state: 'visible', timeout: 5000 });
      await expect(dialog.getByTestId('dont-show-again')).toHaveCount(0);
      // No org connected: the step asks for one, and its way out is Done.
      await expect(dialog.getByTestId('welcome-connect-org-btn')).toBeVisible();
      await expect(dialog.getByTestId('done-button')).toBeVisible();
      expectNoViolations(await checkAccessibility(page));
    });

    test('Welcome overlay for two connected orgs: no step asks for one, its three ways and its last step', async ({
      page,
    }) => {
      await navigateToModule(bridge, page, 'home', 'home-page', { theme });
      // The tour names no org to fill before its kind is read.
      const kindRead = { ...DEV_SANDBOX, sandboxType: 'Developer' };
      await bridge.seedOrgs([kindRead, QA_SANDBOX]);
      await bridge.stream([{ type: 'onboarding:show', payload: {} }]);

      const dialog = page.getByRole('dialog', { name: 'Welcome wizard' });
      await dialog.getByTestId('welcome-page').waitFor({ state: 'visible', timeout: 5000 });
      // The first step's box opens Seed: a button, read as one.
      await expect(dialog.getByRole('button', { name: /CRM Starter/ })).toBeVisible();
      // Seed leads the three ways, its icons drawn as the side panel's: the
      // step that asks for an org is skipped, two being connected.
      await dialog.getByRole('button', { name: 'Next' }).click();
      await expect(dialog.locator('[data-testid^="path-card-"]').first()).toHaveAttribute(
        'data-testid',
        'path-card-seed',
      );
      expectNoViolations(await checkAccessibility(page));

      await dialog.getByRole('button', { name: 'Next' }).click();
      await expect(dialog.getByTestId('welcome-open-seed-btn')).toBeVisible();
      await expect(dialog.getByTestId('welcome-start-forge-btn')).toBeVisible();
      await expect(dialog.getByTestId('welcome-suggestion')).toContainText('CRM Starter');
      expectNoViolations(await checkAccessibility(page));
    });

    test("What's New overlay open over a page", async ({ page }) => {
      await navigateToModule(bridge, page, 'home', 'home-page', { theme });
      // The panel opens only for a version that has highlights: the newest listed has them.
      await bridge.stream([{ type: 'whats-new:show', payload: { version: NEWEST_WHATS_NEW } }]);

      const dialog = page.getByRole('dialog', { name: "What's new" });
      await dialog.getByTestId('whats-new-page').waitFor({ state: 'visible', timeout: 5000 });
      await expect
        .poll(() => dialog.evaluate((el) => el.contains(document.activeElement)))
        .toBe(true);

      const results = await checkAccessibility(page);
      expectNoViolations(results);
    });

    test("What's New after an upgrade that skipped releases, with the changelog link", async ({
      page,
    }) => {
      await navigateToModule(bridge, page, 'home', 'home-page', { theme });
      const since = WHATS_NEW_RELEASES[2] ?? '';
      await bridge.stream([
        { type: 'whats-new:show', payload: { version: NEWEST_WHATS_NEW, since } },
      ]);

      const dialog = page.getByRole('dialog', { name: "What's new" });
      await dialog.getByTestId('whats-new-page').waitFor({ state: 'visible', timeout: 5000 });
      // Two releases were skipped: the newest is shown, the one between counted
      // in a line that opens the changelog.
      await expect(dialog.getByTestId(`release-${NEWEST_WHATS_NEW}`)).toBeVisible();
      await expect(dialog.getByTestId(`release-${WHATS_NEW_RELEASES[1] ?? ''}`)).toHaveCount(0);
      await expect(dialog.getByTestId('whats-new-before')).toHaveText(
        `And 1 feature release before it, since ${since}, in the changelog`,
      );
      for (const link of ['whats-new-before', 'changelog-link']) {
        await expect(dialog.getByTestId(link)).toHaveAttribute(
          'href',
          'https://marketplace.visualstudio.com/items/StephaneBerthoz.sandforge/changelog',
        );
      }

      // Each link is read in view, where axe can measure what it draws on.
      await dialog.getByTestId('whats-new-before').scrollIntoViewIfNeeded();
      const top = await checkAccessibility(page);
      expectNoViolations(top);
      expect(
        await contrastMeasuredIn(page, top, '[data-testid="whats-new-before"]'),
      ).toBeGreaterThan(0);
      await dialog.getByTestId('changelog-link').scrollIntoViewIfNeeded();
      const bottom = await checkAccessibility(page);
      expectNoViolations(bottom);
      expect(
        await contrastMeasuredIn(page, bottom, '[data-testid="changelog-link"]'),
      ).toBeGreaterThan(0);
    });

    test('Automation generate dialog open', async ({ page }) => {
      await navigateToModule(bridge, page, 'automation', 'automation-page', { theme, orgs: true });
      await page.getByTestId('generate-pipeline-btn').click();

      const dialog = page.getByRole('dialog', { name: 'Generate with AI' });
      await dialog.waitFor({ state: 'visible', timeout: 5000 });
      await expect(dialog.getByRole('textbox')).toBeFocused();

      const results = await checkAccessibility(page);
      expectNoViolations(results);

      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
    });

    test('Automation pipeline that cannot run yet', async ({ page }) => {
      await navigateToModule(bridge, page, 'automation', 'automation-page', { theme, orgs: true });
      await page.getByTestId('create-pipeline-btn').click();
      // A Delay step with no seconds: the notice, the canvas marker and the
      // palette, which offers only the steps a pipeline runs, are all on
      // screen for the scan.
      await expect(page.getByTestId('step-palette').getByRole('button')).toHaveCount(12);
      await page.getByTestId('palette-delay').click();
      await page.getByTestId('pipeline-blocked').waitFor({ state: 'visible', timeout: 5000 });

      const results = await checkAccessibility(page);
      expectNoViolations(results);
    });

    test('Automation step panel of the steps that run a module', async ({ page }) => {
      await navigateToModule(bridge, page, 'automation', 'automation-page', { theme, orgs: true });
      await page.getByTestId('create-pipeline-btn').click();
      // The org choice, the object list, the checks and the Compare page's own
      // selectors, each in the narrow side panel, for the scan.
      for (const type of ['backup', 'precheck', 'compare']) {
        await page.getByTestId(`palette-${type}`).click();
        await page.locator('[data-testid^="canvas-step-"]').last().click();
        await page.getByTestId('step-type-config').waitFor({ state: 'visible', timeout: 5000 });
        expectNoViolations(await checkAccessibility(page));
      }
    });

    test('Automation step panel of an Approval, a Condition and a Sync step', async ({ page }) => {
      await navigateToModule(bridge, page, 'automation', 'automation-page', { theme, orgs: true });
      await bridge.waitForMessage('pipeline:sync-configs', { timeout: 10_000 });
      await answerAll(page, 'pipeline:sync-configs', 'pipeline:sync-configs:response', {
        configs: [
          {
            id: 'cfg-1',
            name: 'Dev to QA',
            valid: true,
            sourceOrgId: DEV_SANDBOX.id,
            targetOrgId: QA_SANDBOX.id,
            guard: 'asks',
          },
        ],
      });
      await page.getByTestId('create-pipeline-btn').click();
      // The wait and message of an Approval, the test and threshold of a
      // Condition, the saved configuration of a Sync, each in the side panel.
      await page.getByTestId('palette-approval').click();
      await page.locator('[data-testid^="canvas-step-"]').last().click();
      await page.getByTestId('config-timeoutMinutes').waitFor({ state: 'visible', timeout: 5000 });
      expectNoViolations(await checkAccessibility(page));

      await page.getByTestId('palette-condition').click();
      await page.locator('[data-testid^="canvas-step-"]').last().click();
      await page.getByTestId('config-condition-kind').selectOption('compareDifferences');
      await page.getByTestId('config-condition-threshold').waitFor({ state: 'visible' });
      expectNoViolations(await checkAccessibility(page));

      await page.getByTestId('palette-sync').click();
      await page.locator('[data-testid^="canvas-step-"]').last().click();
      await page.getByTestId('config-configId').selectOption('cfg-1');
      expectNoViolations(await checkAccessibility(page));
    });

    test('Automation run waiting for an Approval, answered beside the step', async ({ page }) => {
      await navigateToModule(bridge, page, 'automation', 'automation-page', { theme, orgs: true });
      await page.getByTestId('create-pipeline-btn').click();
      await page.getByTestId('palette-approval').click();
      await page.getByTestId('run-pipeline-btn').click();
      const request = await bridge.waitForMessage('pipeline:execute');
      const stepId = (request.payload as { pipeline: { steps: Array<{ id: string }> } }).pipeline
        .steps[0].id;
      await sendExtensionMessage(page, {
        type: 'pipeline:step',
        id: 'approval-waiting',
        payload: {
          operationId: request.id,
          stepId,
          status: 'running',
          approval: {
            message: 'Read the comparison first.',
            expiresAt: '2026-10-13T09:00:00.000Z',
          },
        },
      });
      await page.getByTestId(`exec-approve-${stepId}`).waitFor({ state: 'visible', timeout: 5000 });

      expectNoViolations(await checkAccessibility(page));
    });

    test('Automation pipeline while a run is in progress', async ({ page }) => {
      await navigateToModule(bridge, page, 'automation', 'automation-page', { theme, orgs: true });
      await page.getByTestId('create-pipeline-btn').click();
      await page.getByTestId('palette-delay').click();
      await page.locator('[data-testid^="canvas-step-"]').first().click();
      await page.getByTestId('config-seconds').fill('5');

      // `pipeline:execute` is left unanswered, so the run stays in flight and
      // the canvas shows the execution view for the whole scan.
      await page.getByTestId('run-pipeline-btn').click();
      await bridge.waitForMessage('pipeline:execute');
      await page.getByTestId('execution-view').waitFor({ state: 'visible', timeout: 5000 });

      const results = await checkAccessibility(page);
      expectNoViolations(results);
    });

    test('Automation pipeline with a step stopped before it finished', async ({ page }) => {
      await navigateToModule(bridge, page, 'automation', 'automation-page', { theme, orgs: true });
      await page.getByTestId('create-pipeline-btn').click();
      await page.getByTestId('palette-delay').click();
      await page.locator('[data-testid^="canvas-step-"]').first().click();
      await page.getByTestId('config-seconds').fill('5');
      await page.getByTestId('run-pipeline-btn').click();
      const request = await bridge.waitForMessage('pipeline:execute');
      const stepId = (request.payload as { pipeline: { steps: Array<{ id: string }> } }).pipeline
        .steps[0].id;
      await sendExtensionMessage(page, {
        type: 'pipeline:step',
        id: 'step-stopped',
        payload: {
          operationId: request.id,
          stepId,
          status: 'stopped',
          error: 'Step "Delay" was stopped before it finished.',
        },
      });
      await page.getByTestId(`exec-error-${stepId}`).waitFor({ state: 'visible', timeout: 5000 });

      expectNoViolations(await checkAccessibility(page));
    });

    test('Compare deployment confirmation open over the Deploy tab', async ({ page }) => {
      await openDeployTab(bridge, page, theme);
      await validateInvoicing(page);
      await bridge.waitForMessage('compare:validate-deployment', { timeout: 10_000 });
      await answerAll(page, 'compare:validate-deployment', 'compare:validate-deployment:response', {
        report: validationReport(),
      });
      await page.getByTestId('deploy-deploy-btn').click();

      const dialog = page.getByRole('dialog', { name: 'Deploy to QASandbox' });
      await dialog.waitFor({ state: 'visible', timeout: 5000 });

      const results = await checkAccessibility(page);
      expectNoViolations(results);
    });

    test('Compare deployment the target goes on with past the wait, said as no failure', async ({
      page,
    }) => {
      await openDeployTab(bridge, page, theme);
      await validateInvoicing(page);
      await bridge.waitForMessage('compare:validate-deployment', { timeout: 10_000 });
      await answerAll(page, 'compare:validate-deployment', 'compare:validate-deployment:response', {
        report: validationReport(),
      });
      await page.getByTestId('deploy-deploy-btn').click();
      await page.getByTestId('danger-input').fill('QASandbox');
      await page.getByTestId('danger-confirm-btn').click();
      await bridge.waitForMessage('compare:deploy', { timeout: 10_000 });
      await answerAll(page, 'compare:deploy', 'compare:error', {
        message:
          'Deployment 0Af000000000002 was still InProgress after 30 min; it goes on in the ' +
          'target org, and Setup › Deployment Status follows it.',
        code: 'STILL_RUNNING',
        retryable: false,
        leftRunning: true,
        deployId: '0Af000000000002',
      });
      await page
        .getByTestId('deploy-deployment-left-running')
        .waitFor({ state: 'visible', timeout: 5000 });

      expectNoViolations(await checkAccessibility(page));
    });

    test('Forge History offering to take a stopped run up where it stopped', async ({ page }) => {
      const stopped = {
        ...FORGE_REMOVABLE_RUN,
        forgeId: 'forge-run-stopped',
        cancelled: true,
        resumable: true,
        sourceOrgId: DEV_SANDBOX.id,
      };
      await openForgeHistory(bridge, page, theme, stopped);
      await expect(page.getByTestId('forge-history-resume-forge-run-stopped')).toBeVisible();

      expectNoViolations(await checkAccessibility(page));
    });

    test('Forge run removal confirmation open over the history', async ({ page }) => {
      await openForgeHistory(bridge, page, theme);
      await page.getByTestId(`forge-history-remove-${FORGE_REMOVABLE_RUN.forgeId}`).click();

      const dialog = page.getByRole('dialog', {
        name: `Delete this run's records from ${QA_SANDBOX.alias}`,
      });
      await dialog.waitFor({ state: 'visible', timeout: 5000 });
      await expect(dialog.getByTestId('forge-removal-plan')).toBeVisible();
      await expect(dialog.getByTestId('forge-removal-linked')).toBeVisible();
      // Reading what the target runs as the records go, then what it found.
      await expect(dialog.getByTestId('forge-removal-automation-loading')).toBeVisible();
      expectNoViolations(await checkAccessibility(page));
      await bridge.waitForMessage('forge:undo-automation:request', { timeout: 10_000 });
      await answerAll(page, 'forge:undo-automation:request', 'forge:undo-automation:response', {
        forgeId: FORGE_REMOVABLE_RUN.forgeId,
        automation: {
          objectsRead: ['Contact', 'Account'],
          objects: [
            {
              objectApiName: 'Account',
              flows: [],
              triggers: [{ name: 'AccountCleanup', events: ['beforeDelete', 'afterDelete'] }],
            },
            {
              objectApiName: 'Contact',
              flows: [
                {
                  apiName: 'Contact_Gone',
                  label: 'Contact gone',
                  timing: 'beforeSave',
                  startsOn: 'delete',
                  condition: 'read',
                  permissions: [{ name: 'Skip_Delete', bypass: true, held: false }],
                },
              ],
              triggers: [],
            },
          ],
          unread: [],
          conditionsNotRead: 0,
          conditionsBound: 25,
          bypassGrants: [
            {
              permission: 'Skip_Delete',
              permissionSets: [{ name: 'Delete_Quietly', label: 'Delete quietly', grants: 1 }],
            },
          ],
          requests: 7,
        },
        drafted: [],
      });
      await expect(dialog.getByTestId('forge-removal-automation-delete-Account')).toHaveText(
        'Account: Apex trigger: AccountCleanup · before and after delete',
      );
      await expect(dialog.getByTestId('bypass-assistant-command')).toBeVisible();

      const results = await checkAccessibility(page);
      expectNoViolations(results);

      // The command run, the target is read again from the confirmation, and
      // the delete flow the bypass keeps quiet is no longer listed.
      const automationReads = (await bridge.getMessages('forge:undo-automation:request')).length;
      await dialog.getByTestId('bypass-assistant-read-again').click();
      await expect
        .poll(async () => (await bridge.getMessages('forge:undo-automation:request')).length)
        .toBeGreaterThan(automationReads);
      await expect(dialog.getByTestId('bypass-assistant-read-again')).toHaveText('Reading again…');
      await expect(dialog.getByTestId('forge-removal-automation-delete-Contact')).toBeVisible();
      expectNoViolations(await checkAccessibility(page));
      await answerAll(page, 'forge:undo-automation:request', 'forge:undo-automation:response', {
        forgeId: FORGE_REMOVABLE_RUN.forgeId,
        automation: {
          objectsRead: ['Contact', 'Account'],
          objects: [
            {
              objectApiName: 'Account',
              flows: [],
              triggers: [{ name: 'AccountCleanup', events: ['beforeDelete', 'afterDelete'] }],
            },
            {
              objectApiName: 'Contact',
              flows: [
                {
                  apiName: 'Contact_Gone',
                  label: 'Contact gone',
                  timing: 'beforeSave',
                  startsOn: 'delete',
                  condition: 'read',
                  permissions: [{ name: 'Skip_Delete', bypass: true, held: true }],
                },
              ],
              triggers: [],
            },
          ],
          unread: [],
          conditionsNotRead: 0,
          conditionsBound: 25,
          bypassGrants: [],
          requests: 6,
        },
        drafted: [],
      });
      await expect(dialog.getByTestId('forge-removal-automation-delete-Contact')).toHaveCount(0);
      await expect(dialog.getByTestId('bypass-assistant')).toHaveCount(0);
      expectNoViolations(await checkAccessibility(page));
    });

    test('Forge run removal result, per object, with what the org refused', async ({ page }) => {
      await openForgeHistory(bridge, page, theme);
      await askByKeyboard(
        page,
        page.getByTestId(`forge-history-remove-${FORGE_REMOVABLE_RUN.forgeId}`),
      );
      await confirmByKeyboard(page, QA_SANDBOX.alias);
      await bridge.waitForMessage('forge:undo', { timeout: 10_000 });
      // Under way, under the run, with its Stop: the next Tab goes to it.
      await expectWorkFocused(page.getByTestId('forge-history-removing'));
      await page.keyboard.press('Tab');
      await expect(page.getByTestId('forge-history-removing-stop')).toBeFocused();
      expectNoViolations(await checkAccessibility(page));
      await answerAll(page, 'forge:undo', 'forge:undo:response', {
        result: FORGE_REMOVAL_RESULT,
        operationId: 'forge-undo-1',
      });
      await page.getByTestId('forge-removal-result').waitFor({ timeout: 10_000 });
      await expect(page.getByTestId('forge-removal-unchecked')).toBeVisible();
      await expectOutcomeFocused(
        page.getByTestId('forge-removal-result').getByRole('heading').first(),
      );

      const results = await checkAccessibility(page);
      expectNoViolations(results);
    });

    test('Forge run removal confirmation with the sweep ticked, listing what it would take', async ({
      page,
    }) => {
      await openForgeHistory(bridge, page, theme);
      await page.getByTestId(`forge-history-remove-${FORGE_REMOVABLE_RUN.forgeId}`).click();
      const dialog = page.getByRole('dialog', {
        name: `Delete this run's records from ${QA_SANDBOX.alias}`,
      });
      await dialog.waitFor({ state: 'visible', timeout: 5000 });
      await dialog.getByTestId('forge-removal-sweep-toggle').check();
      await expect(dialog.getByTestId('forge-sweep-loading')).toBeVisible();
      expectNoViolations(await checkAccessibility(page));
      await bridge.waitForMessage('forge:undo-sweep:request', { timeout: 10_000 });
      await answerAll(page, 'forge:undo-sweep:request', 'forge:undo-sweep:response', {
        forgeId: FORGE_REMOVABLE_RUN.forgeId,
        listing: {
          window: { from: '2026-09-20T09:59:59Z', to: '2026-09-20T10:06:00Z' },
          looked: ['Contact', 'Account', 'Task', 'FeedItem', 'ContentDocumentLink', 'Asset'],
          found: [
            { objectApiName: 'Task', count: 35, names: ['Welcome call', 'Follow up', 'Check'] },
            { objectApiName: 'Asset', count: 66, names: ['Insured risk'] },
            { objectApiName: 'FeedItem', count: 10_000, names: [], overBound: true },
          ],
          unread: [
            {
              objectApiName: 'ContentDocumentLink',
              reason: 'It keeps no creator or creation date.',
            },
          ],
          automationGaps: { flowsNotRead: 2, triggers: 1 },
          handWork: [],
        },
      });
      await expect(dialog.getByTestId('forge-sweep-found-Task')).toBeVisible();
      await dialog.getByTestId('forge-sweep-found-Task').locator('summary').click();
      await expect(dialog.getByText('Welcome call, Follow up, Check, …')).toBeVisible();
      expectNoViolations(await checkAccessibility(page));
    });

    test('Forge run removal result followed by what the sweep did', async ({ page }) => {
      await openForgeHistory(bridge, page, theme);
      await askByKeyboard(
        page,
        page.getByTestId(`forge-history-remove-${FORGE_REMOVABLE_RUN.forgeId}`),
      );
      await page.getByTestId('forge-removal-sweep-toggle').check();
      await confirmByKeyboard(page, QA_SANDBOX.alias);
      await bridge.waitForMessage('forge:undo', { timeout: 10_000 });
      await answerAll(page, 'forge:undo', 'forge:undo:response', {
        result: {
          ...FORGE_REMOVAL_RESULT,
          sweep: {
            status: 'refused',
            refusal:
              'The run’s user created records in the run’s window that neither the run nor the target’s automation writes (Opportunity: 2): hand work, likely.',
            objects: [],
            unread: [],
            handWork: [{ objectApiName: 'Opportunity', count: 2 }],
          },
        },
        operationId: 'forge-undo-1',
      });
      await page.getByTestId('forge-sweep-result').waitFor({ timeout: 10_000 });
      await expect(page.getByTestId('forge-sweep-hand-work-Opportunity')).toBeVisible();
      // The removal's title, which says how the whole went, over its sweep's.
      await expectOutcomeFocused(
        page.getByTestId('forge-removal-result').getByRole('heading').first(),
      );

      expectNoViolations(await checkAccessibility(page));
    });

    test('Frozen load removal confirmation open over the last load', async ({ page }) => {
      await openFrozenLastLoad(bridge, page, theme);
      await page.getByTestId('frozen-removal-remove').click();

      const dialog = page.getByRole('dialog', {
        name: `Delete this load's records from ${QA_SANDBOX.alias}`,
      });
      await dialog.waitFor({ state: 'visible', timeout: 5000 });
      await expect(dialog.getByTestId('forge-removal-plan')).toBeVisible();
      await expect(dialog.getByTestId('forge-removal-linked')).toBeVisible();
      await expect(dialog.getByTestId('frozen-removal-include-changed')).toBeVisible();

      const results = await checkAccessibility(page);
      expectNoViolations(results);
    });

    test('Frozen load removal confirmation listing what the target runs as the records go, with the box that mutes it', async ({
      page,
    }) => {
      await openFrozenLastLoad(bridge, page, theme);
      await page.getByTestId('frozen-removal-remove').click();
      const dialog = page.getByRole('dialog', {
        name: `Delete this load's records from ${QA_SANDBOX.alias}`,
      });
      await expect(dialog.getByTestId('frozen-removal-automation-loading')).toBeVisible();
      expectNoViolations(await checkAccessibility(page));
      await bridge.waitForMessage('frozen:remove:automation', { timeout: 10_000 });
      await answerAll(page, 'frozen:remove:automation', 'frozen:remove:automation:response', {
        loadedAt: FROZEN_LAST_LOAD_RECORDS.loadedAt,
        steps: { setToDraft: [], delete: ['Contact', 'Account'] },
        automation: {
          objectsRead: ['Contact', 'Account'],
          objects: [
            {
              objectApiName: 'Account',
              flows: [],
              triggers: [{ name: 'AccountCleanup', events: ['beforeDelete', 'afterDelete'] }],
            },
            {
              objectApiName: 'Contact',
              flows: [
                {
                  apiName: 'Contact_Gone',
                  label: 'Contact gone',
                  timing: 'beforeSave',
                  startsOn: 'delete',
                  condition: 'read',
                  permissions: [{ name: 'Skip_Delete', bypass: true, held: false }],
                },
              ],
              triggers: [],
            },
          ],
          unread: [],
          conditionsNotRead: 0,
          conditionsBound: 25,
          bypassGrants: [
            {
              permission: 'Skip_Delete',
              permissionSets: [{ name: 'Delete_Bypass', label: 'Delete bypass', grants: 1 }],
            },
          ],
        },
      });
      await dialog
        .getByTestId('frozen-removal-automation-mute-toggle')
        .waitFor({ timeout: 10_000 });
      await expect(dialog.getByTestId('frozen-removal-automation-delete-Account')).toBeVisible();

      expectNoViolations(await checkAccessibility(page));
    });

    test('Frozen load removal confirmation saying why no mute is offered to a user who cannot assign permission sets', async ({
      page,
    }) => {
      await openFrozenLastLoad(bridge, page, theme);
      await page.getByTestId('frozen-removal-remove').click();
      const dialog = page.getByRole('dialog', {
        name: `Delete this load's records from ${QA_SANDBOX.alias}`,
      });
      await bridge.waitForMessage('frozen:remove:automation', { timeout: 10_000 });
      await answerAll(page, 'frozen:remove:automation', 'frozen:remove:automation:response', {
        loadedAt: FROZEN_LAST_LOAD_RECORDS.loadedAt,
        steps: { setToDraft: [], delete: ['Contact'] },
        automation: {
          objectsRead: ['Contact'],
          objects: [
            {
              objectApiName: 'Contact',
              flows: [
                {
                  apiName: 'Contact_Gone',
                  label: 'Contact gone',
                  timing: 'beforeSave',
                  startsOn: 'delete',
                  condition: 'read',
                  permissions: [{ name: 'Skip_Delete', bypass: true, held: false }],
                },
              ],
              triggers: [],
            },
          ],
          unread: [],
          conditionsNotRead: 0,
          conditionsBound: 25,
          bypassGrants: [
            {
              permission: 'Skip_Delete',
              permissionSets: [{ name: 'Delete_Bypass', label: 'Delete bypass', grants: 1 }],
            },
          ],
          cannotAssign: true,
        },
      });
      await dialog
        .getByTestId('frozen-removal-automation-mute-no-right')
        .waitFor({ timeout: 10_000 });
      await expect(dialog.getByTestId('frozen-removal-automation-mute-toggle')).toHaveCount(0);

      expectNoViolations(await checkAccessibility(page));
    });

    test('Frozen load removal confirmation with a sweep ticked, listing what it would take', async ({
      page,
    }) => {
      await openFrozenLastLoad(bridge, page, theme);
      await page.getByTestId('frozen-removal-remove').click();
      await page.getByTestId('frozen-removal-sweep-toggle').check();
      // Held while the sweep's list is read: the line that says so, and the
      // button it disables.
      await expect(page.getByTestId('danger-held')).toBeVisible();
      await expect(page.getByTestId('danger-confirm-btn')).toBeDisabled();
      expectNoViolations(await checkAccessibility(page));
      await bridge.waitForMessage('frozen:remove:sweep', { timeout: 10_000 });
      await answerAll(page, 'frozen:remove:sweep', 'frozen:remove:sweep:response', {
        loadedAt: FROZEN_LAST_LOAD_RECORDS.loadedAt,
        listing: {
          window: { from: '2026-09-24T09:59:59Z', to: '2026-09-24T10:06:01Z' },
          looked: ['Contact', 'Account', 'Task', 'FeedItem'],
          found: [
            { objectApiName: 'Task', count: 3, names: ['Follow-up'], overBound: false },
            { objectApiName: 'FeedItem', count: 2, names: [], overBound: false },
          ],
          unread: [],
          handWork: [],
        },
      });
      await page.getByTestId('forge-sweep-found-Task').waitFor({ timeout: 10_000 });

      expectNoViolations(await checkAccessibility(page));
    });

    test('Frozen load removal result, per object, with what the org refused', async ({ page }) => {
      await openFrozenLastLoad(bridge, page, theme);
      await page.getByTestId('frozen-removal-remove').click();
      await page.getByTestId('danger-input').fill(QA_SANDBOX.alias);
      await page.getByTestId('danger-confirm-btn').click();
      await bridge.waitForMessage('frozen:remove', { timeout: 10_000 });
      await answerAll(page, 'frozen:remove', 'frozen:remove:response', {
        result: FROZEN_REMOVAL_RESULT,
        operationId: 'frozen-remove-1',
      });
      await page.getByTestId('forge-removal-result').waitFor({ timeout: 10_000 });
      await expect(page.getByTestId('forge-removal-result')).toContainText(
        'changed since the load',
      );
      await expect(page.getByTestId('forge-removal-files-Order')).toBeVisible();

      const results = await checkAccessibility(page);
      expectNoViolations(results);
    });

    test('Frozen load removal under way, stopped from its card, with what it stopped at', async ({
      page,
    }) => {
      await openFrozenLastLoad(bridge, page, theme);
      await page.getByTestId('frozen-removal-remove').click();
      await page.getByTestId('danger-input').fill(QA_SANDBOX.alias);
      await page.getByTestId('danger-confirm-btn').click();
      const removal = await bridge.waitForMessage('frozen:remove', { timeout: 10_000 });
      await expect(page.getByTestId('frozen-removal-cancel')).toHaveText('Stop the removal');
      expectNoViolations(await checkAccessibility(page));

      await page.getByTestId('frozen-removal-cancel').click();
      const abort = await bridge.waitForMessage('execution:abort', { timeout: 10_000 });
      expect(abort.payload).toEqual({ operationId: removal.id });
      await answerAll(page, 'execution:abort', 'execution:abort:response', {
        success: true,
        operationId: removal.id,
      });
      await expect(page.getByTestId('frozen-removal-removing')).toContainText('Stopping:');
      await expect(page.getByTestId('frozen-removal-cancel')).toHaveAttribute(
        'aria-disabled',
        'true',
      );
      const stopping = await checkAccessibility(page);
      expectNoViolations(stopping);
      expect(
        await contrastMeasuredIn(page, stopping, '[data-testid="frozen-removal"]'),
      ).toBeGreaterThan(0);

      await answerAll(page, 'frozen:remove', 'frozen:remove:response', {
        result: {
          status: 'cancelled',
          includeChanged: false,
          finishedAt: '2026-09-24T11:00:00.000Z',
          objects: [
            {
              objectApiName: 'OrderItem',
              planned: 24,
              deleted: 24,
              alreadyGone: 0,
              keptChanged: 0,
              keptDependents: 0,
              refused: 0,
              heldBy: [],
              unchecked: [],
              reasons: [],
            },
          ],
        },
        operationId: removal.id,
      });
      await expect(page.getByTestId('forge-removal-result')).toContainText(
        'Stopped before the end',
      );
      await expect(page.getByTestId('frozen-removal-cancel')).toHaveCount(0);
      expectNoViolations(await checkAccessibility(page));
    });

    test('Frozen Load tab offering Verify only for a target a load went into', async ({ page }) => {
      await navigateToModule(bridge, page, 'frozen', 'frozen-page', { theme, orgs: true });
      await bridge.waitForMessage('frozen:status', { timeout: 10_000 });
      await answerAll(page, 'frozen:status', 'frozen:status:response', {
        status: FROZEN_STATUS_AFTER_LOAD,
      });
      await page.getByTestId('page-tab-load').click();
      // No target until one is picked, and nothing to verify.
      await expect(page.getByTestId('frozen-load-pick-target')).toHaveText(
        'Pick the sandbox to fill.',
      );
      await expect(page.getByTestId('frozen-verify-run')).toHaveAttribute('aria-disabled', 'true');
      // An org the load did not go into.
      await pickFrozenTarget(page, DEV_SANDBOX.id);
      await expect(page.getByTestId('frozen-verify-no-load')).toContainText(
        'is recorded: load the dataset into it before verifying it.',
      );
      await expect(page.getByTestId('frozen-verify-run')).toHaveAttribute('aria-disabled', 'true');
      const none = await checkAccessibility(page);
      expectNoViolations(none);
      expect(
        await contrastMeasuredIn(page, none, '[data-testid="frozen-verify-no-load"]'),
      ).toBeGreaterThan(0);

      await pickFrozenTarget(page);
      await expect(page.getByTestId('frozen-verify-no-load')).toHaveCount(0);
      await expect(page.getByTestId('frozen-verify-run')).not.toHaveAttribute('aria-disabled');
      expectNoViolations(await checkAccessibility(page));
    });

    test('Frozen last load whose records were removed', async ({ page }) => {
      await openFrozenLastLoad(bridge, page, theme, {
        ...FROZEN_STATUS_AFTER_LOAD,
        loadRecords: [
          {
            ...FROZEN_LAST_LOAD_RECORDS,
            created: [],
            removed: {
              removedAt: '2026-09-24T11:00:00.000Z',
              deleted: 36,
              alreadyGone: 1,
              kept: 1,
              refused: 0,
            },
            // What the platform does not delete, kept by every removal and said.
            keptByThePlatform: [{ objectApiName: 'BusinessHours', count: 1 }],
          },
        ],
      });
      await expect(page.getByTestId('forge-removal-mark')).toBeVisible();
      await expect(page.getByTestId('frozen-removal-kept')).toBeVisible();
      // What a sweep that failed left in the org, offered alone.
      await expect(page.getByTestId('frozen-removal-sweep-alone')).toBeVisible();

      expectNoViolations(await checkAccessibility(page));
    });

    test('Frozen reload confirmation listing what the target runs as its purge deletes, with the box that mutes it', async ({
      page,
    }) => {
      await openFrozenLastLoad(bridge, page, theme, {
        ...FROZEN_STATUS_WITH_DATASET,
        lastLoads: FROZEN_STATUS_AFTER_LOAD.lastLoads,
        loadRecords: [FROZEN_LAST_LOAD_RECORDS],
      });
      await page.getByTestId('frozen-load-reload').check();
      await page.getByTestId('frozen-load-run').click();
      await bridge.waitForMessage('frozen:load:preview', { timeout: 10_000 });
      await answerAll(page, 'frozen:load:preview', 'frozen:load:preview:response', {
        plan: FROZEN_RELOAD_PLAN,
      });
      const dialog = page.getByRole('dialog', {
        name: `Delete and load the same data again into ${QA_SANDBOX.alias}`,
      });
      await dialog.waitFor({ state: 'visible', timeout: 10_000 });
      await expect(dialog.getByTestId('frozen-removal-automation-loading')).toBeVisible();
      await bridge.waitForMessage('frozen:remove:automation', { timeout: 10_000 });
      await answerAll(page, 'frozen:remove:automation', 'frozen:remove:automation:response', {
        loadedAt: FROZEN_LAST_LOAD_RECORDS.loadedAt,
        steps: { setToDraft: [], delete: ['Contact'] },
        automation: {
          objectsRead: ['Contact'],
          objects: [
            {
              objectApiName: 'Contact',
              flows: [
                {
                  apiName: 'Contact_Gone',
                  label: 'Contact gone',
                  timing: 'beforeSave',
                  startsOn: 'delete',
                  condition: 'read',
                  permissions: [{ name: 'Skip_Delete', bypass: true, held: false }],
                },
              ],
              triggers: [],
            },
          ],
          unread: [],
          conditionsNotRead: 0,
          conditionsBound: 25,
          bypassGrants: [
            {
              permission: 'Skip_Delete',
              permissionSets: [{ name: 'Delete_Bypass', label: 'Delete bypass', grants: 1 }],
            },
          ],
        },
      });
      await dialog
        .getByTestId('frozen-removal-automation-mute-toggle')
        .waitFor({ timeout: 10_000 });

      expectNoViolations(await checkAccessibility(page));

      // Its sweep ticked: what it would take for each load the reload replaces, listed.
      await dialog.getByTestId('frozen-reload-sweep-toggle').check();
      await bridge.waitForMessage('frozen:remove:sweep', { timeout: 10_000 });
      await answerAll(page, 'frozen:remove:sweep', 'frozen:remove:sweep:response', {
        loadedAt: FROZEN_LAST_LOAD_RECORDS.loadedAt,
        reload: true,
        loads: [
          {
            loadedAt: FROZEN_LAST_LOAD_RECORDS.loadedAt,
            listing: {
              looked: ['Contact', 'Task'],
              found: [
                {
                  objectApiName: 'Task',
                  count: 2,
                  names: ['Follow up'],
                  classes: { made: 2, madeOver: 0, late: 0, untied: 0 },
                },
              ],
              unread: [],
              handWork: [],
              untied: { objects: [] },
            },
          },
        ],
      });
      await dialog.getByTestId('frozen-reload-sweep-load').waitFor({ timeout: 10_000 });

      expectNoViolations(await checkAccessibility(page));
    });

    test('Frozen reload refused while records would be left, then the take-back confirmation it opens', async ({
      page,
    }) => {
      await openFrozenLastLoad(bridge, page, theme, {
        ...FROZEN_STATUS_WITH_DATASET,
        lastLoads: FROZEN_STATUS_AFTER_LOAD.lastLoads,
        loadRecords: [FROZEN_LAST_LOAD_RECORDS],
      });
      await page.getByTestId('frozen-load-reload').check();
      await page.getByTestId('frozen-load-run').click();
      // A reload reads the plan of its purge first, and is refused there.
      const preview = await bridge.waitForMessage('frozen:load:preview', { timeout: 10_000 });
      await sendExtensionMessage(page, {
        type: 'frozen:load:preview:error',
        id: 'err-frozen-preview',
        correlationId: preview.id,
        payload: {
          message:
            'A removal of the loads this reload replaces would leave 3 of their records in the ' +
            "org — Contact (2: 1 changed since the load, 1 out of the user's sight); Order (1: 1 " +
            'changed since the load): loaded again, the dataset would stand beside them, and the ' +
            'reload would delete what was changed since. Nothing was written.',
          code: 'REPLACE_LEAVES_RECORDS',
          retryable: false,
        },
      });
      const refused = page.getByTestId('frozen-reload-refused');
      await refused.waitFor({ timeout: 10_000 });
      const said = await checkAccessibility(page);
      expectNoViolations(said);
      expect(
        await contrastMeasuredIn(page, said, '[data-testid="frozen-reload-refused"]'),
      ).toBeGreaterThan(0);

      await page.getByTestId('frozen-reload-take-back').click();
      const dialog = page.getByRole('dialog', {
        name: `Delete this load's records from ${QA_SANDBOX.alias}`,
      });
      await dialog.waitFor({ state: 'visible', timeout: 5000 });
      await expect(dialog.getByTestId('frozen-removal-include-changed')).toBeChecked();
      expectNoViolations(await checkAccessibility(page));
    });

    test('Frozen last load recorded before loads kept what they created', async ({ page }) => {
      await openFrozenLastLoad(bridge, page, theme, {
        ...FROZEN_STATUS_AFTER_LOAD,
        loadRecords: [{ ...FROZEN_LAST_LOAD_RECORDS, created: [], linked: 0, recorded: false }],
      });
      await expect(page.getByTestId('frozen-removal-not-recorded')).toBeVisible();

      expectNoViolations(await checkAccessibility(page));
    });

    test('Frozen load before the last one, offered once the last one was removed', async ({
      page,
    }) => {
      await openFrozenLastLoad(bridge, page, theme, {
        ...FROZEN_STATUS_AFTER_LOAD,
        loadRecords: [{ ...FROZEN_LAST_LOAD_RECORDS, earlier: true }],
      });
      await expect(page.getByTestId('frozen-removal-earlier')).toBeVisible();
      await expect(page.getByTestId('frozen-removal-remove')).toBeVisible();

      expectNoViolations(await checkAccessibility(page));
    });

    test('Forge run a removal left records of, offering and confirming the removal of what is left', async ({
      page,
    }) => {
      await openForgeHistory(bridge, page, theme, FORGE_PARTLY_REMOVED_RUN);
      await expect(page.getByTestId('forge-removal-mark')).toBeVisible();
      await expect(
        page.getByTestId(`forge-history-remove-${FORGE_PARTLY_REMOVED_RUN.forgeId}`),
      ).toHaveText("Delete what is left of this run's records");
      expectNoViolations(await checkAccessibility(page));

      await page.getByTestId(`forge-history-remove-${FORGE_PARTLY_REMOVED_RUN.forgeId}`).click();
      const dialog = page.getByRole('dialog', {
        name: `Delete this run's records from ${QA_SANDBOX.alias}`,
      });
      await dialog.waitFor({ state: 'visible', timeout: 5000 });
      await expect(dialog.getByTestId('forge-removal-left-by')).toBeVisible();
      expectNoViolations(await checkAccessibility(page));
    });

    test('Forge removal of what an earlier one left, with its result', async ({ page }) => {
      await openForgeHistory(bridge, page, theme, FORGE_PARTLY_REMOVED_RUN);
      await page.getByTestId(`forge-history-remove-${FORGE_PARTLY_REMOVED_RUN.forgeId}`).click();
      await page.getByTestId('danger-input').fill(QA_SANDBOX.alias);
      await page.getByTestId('danger-confirm-btn').click();
      await bridge.waitForMessage('forge:undo', { timeout: 10_000 });
      await answerAll(page, 'forge:undo', 'forge:undo:response', {
        result: FORGE_REMOVAL_OF_WHAT_WAS_LEFT,
        operationId: 'forge-undo-2',
      });
      await page.getByTestId('forge-removal-result-left-by').waitFor({ timeout: 10_000 });

      expectNoViolations(await checkAccessibility(page));
    });

    test('Frozen last load a removal left records of, offering and confirming the removal of what is left', async ({
      page,
    }) => {
      await openFrozenLastLoad(bridge, page, theme, FROZEN_STATUS_PARTLY_REMOVED);
      await expect(page.getByTestId('forge-removal-mark')).toBeVisible();
      await expect(page.getByTestId('frozen-removal-remove')).toHaveText(
        "Delete what is left of this load's records",
      );
      expectNoViolations(await checkAccessibility(page));

      await page.getByTestId('frozen-removal-remove').click();
      const dialog = page.getByRole('dialog', {
        name: `Delete this load's records from ${QA_SANDBOX.alias}`,
      });
      await dialog.waitFor({ state: 'visible', timeout: 5000 });
      await expect(dialog.getByTestId('forge-removal-left-by')).toBeVisible();
      expectNoViolations(await checkAccessibility(page));
    });

    test('Frozen removal of what an earlier one left, with its result', async ({ page }) => {
      await openFrozenLastLoad(bridge, page, theme, FROZEN_STATUS_PARTLY_REMOVED);
      await page.getByTestId('frozen-removal-remove').click();
      await page.getByTestId('danger-input').fill(QA_SANDBOX.alias);
      await page.getByTestId('danger-confirm-btn').click();
      await bridge.waitForMessage('frozen:remove', { timeout: 10_000 });
      await answerAll(page, 'frozen:remove', 'frozen:remove:response', {
        result: {
          ...FROZEN_REMOVAL_RESULT,
          status: 'success',
          includeChanged: true,
          finishedAt: '2026-09-24T12:00:00.000Z',
          leftBy: FROZEN_REMOVAL_RESULT.finishedAt,
          objects: FORGE_REMOVAL_OF_WHAT_WAS_LEFT.objects,
        },
        operationId: 'frozen-remove-2',
      });
      await page.getByTestId('forge-removal-result-left-by').waitFor({ timeout: 10_000 });

      expectNoViolations(await checkAccessibility(page));
    });

    test('Forge History with a run that failed and one a cancel stopped, each removable', async ({
      page,
    }) => {
      await navigateToModule(bridge, page, 'forge', 'forge-page', { theme, orgs: true });
      await bridge.waitForMessage('forge:history:list', { timeout: 10_000 });
      await answerAll(page, 'forge:history:list', 'forge:history:list:response', {
        history: [
          { ...FORGE_REMOVABLE_RUN, forgeId: 'forge-run-cancelled', cancelled: true },
          { ...FORGE_REMOVABLE_RUN, forgeId: 'forge-run-failed', status: 'failure' },
        ],
      });
      await page.getByTestId('forge-history-remove-forge-run-failed').waitFor({ timeout: 10_000 });
      const cancelled = page.getByTestId('forge-history-entry-forge-run-cancelled');
      await expect(cancelled).toContainText('Cancelled');
      await cancelled.scrollIntoViewIfNeeded();

      const results = await checkAccessibility(page);
      expectNoViolations(results);
      // Text axe cannot see is filed as unmeasured, not failed: the status
      // a cancelled run reads by must have been measured.
      const measured = results.passes
        .filter((rule) => rule.id === 'color-contrast')
        .flatMap((rule) => rule.nodes)
        .some((node) => node.html.includes('>Cancelled<'));
      expect(measured, 'axe did not measure the status of the cancelled run').toBe(true);
    });

    test('Settings page', async ({ page }) => {
      await navigateToModule(bridge, page, 'settings', 'settings-page', { theme });

      // Scan initial state
      const initial = await checkAccessibility(page);
      expectNoViolations(initial);
    });

    test('Settings, each section in view', async ({ page }) => {
      // One page of four sections: each is brought to the middle of the
      // window and measured there, the text below the fold left unmeasured
      // by a scan from the top.
      await navigateToModule(bridge, page, 'settings', 'settings-page', { theme });
      for (const section of ['general', 'ai', 'profiles', 'telemetry']) {
        await toMiddle(page, `${section}-settings`);

        const results = await checkAccessibility(page);
        expectNoViolations(results);
        expect(
          await contrastMeasuredIn(page, results, `[data-testid="${section}-settings"]`),
          `axe measured no text of the ${section} section`,
        ).toBeGreaterThan(0);
      }
      // What lives in VS Code's Settings, in General, and what Diagnostics
      // records, with its Open log, were both measured.
      await toMiddle(page, 'vscode-settings');
      expect(
        await contrastMeasuredIn(
          page,
          await checkAccessibility(page),
          '[data-testid="vscode-settings"]',
        ),
      ).toBeGreaterThan(1);
      await toMiddle(page, 'telemetry-settings');
      expect(
        await contrastMeasuredIn(
          page,
          await checkAccessibility(page),
          '[data-testid="telemetry-description"]',
        ),
      ).toBeGreaterThan(0);
    });

    test('Settings, Share setup with an export read from a file', async ({ page }) => {
      await navigateToModule(bridge, page, 'settings', 'settings-page', { theme });
      await page.getByTestId('import-file-input').setInputFiles({
        name: 'team-setup.json',
        mimeType: 'application/json',
        buffer: Buffer.from('{"version":1,"categories":{}}'),
      });
      await expect(page.getByTestId('import-file-read')).toBeVisible();
      await toMiddle(page, 'config-import-section');

      const results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="config-import-section"]'),
      ).toBeGreaterThan(1);
    });

    test('Settings AI section with a key stored and AI on: what is sent, its switches, and the removal of the key asked', async ({
      page,
    }) => {
      await navigateToModule(bridge, page, 'settings', 'settings-page', { theme });
      await bridge.waitForMessage('ai:status', { timeout: 10_000 });
      await answerAll(page, 'ai:status', 'ai:status:response', {
        enabled: true,
        provider: 'anthropic',
        model: 'claude-sonnet-4-5',
        hasKey: true,
        errorResolution: true,
      });
      await expect(page.getByTestId('ai-error-resolution-toggle')).toBeChecked();
      await page.getByTestId('ai-remove-key-btn').click();
      await expect(page.getByTestId('ai-remove-key-question')).toBeVisible();
      await toMiddle(page, 'ai-settings');

      const results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="ai-what-is-sent"]'),
      ).toBeGreaterThan(0);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="ai-key-actions"]'),
      ).toBeGreaterThan(0);
    });

    test('Command palette open over a page, with results', async ({ page }) => {
      await navigateToModule(bridge, page, 'home', 'home-page', { theme });
      await page.keyboard.press('Control+k');
      const palette = page.getByTestId('command-palette');
      await palette.waitFor({ state: 'visible', timeout: 5000 });
      await page.getByTestId('command-palette-input').pressSequentially('se');
      await page
        .locator('[data-testid^="command-palette-item-"]')
        .first()
        .waitFor({ state: 'visible', timeout: 5000 });

      const results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="command-palette"]'),
        'axe measured no text of the palette',
      ).toBeGreaterThan(1);
    });

    test('Sync schedule builder, in simple and in advanced mode', async ({ page }) => {
      await navigateToModule(bridge, page, 'automation', 'automation-page', { theme, orgs: true });
      await page.getByTestId('page-tab-triggers').click();
      await bridge.waitForMessage('sync:schedule:list', { timeout: 10_000 });
      await answerAll(page, 'sync:config:list', 'sync:config:list:response', {
        configs: [
          { id: 'cfg-1', name: 'Dev to QA', description: '', updatedAt: '2026-09-01T09:00:00Z' },
        ],
      });
      await answerAll(page, 'sync:schedule:list', 'sync:schedule:list:response', {
        schedules: [
          {
            id: 'nightly',
            name: 'Accounts',
            configId: 'cfg-1',
            cron: '0 2 * * *',
            timezone: 'UTC',
            enabled: true,
            maxRetries: 3,
            notifyOnComplete: false,
            notifyOnFailure: true,
            createdAt: '2026-09-01T00:00:00Z',
            updatedAt: '2026-09-01T00:00:00Z',
            version: 1,
          },
        ],
      });
      // Edited where Automation lists it: a new one is made on the Sync page.
      await page.getByTestId('edit-btn-nightly').click();
      const builder = '[data-testid="cron-schedule-builder"]';
      await page.locator(builder).waitFor({ state: 'visible', timeout: 5000 });

      // Weekly: the day toggles, picked and not, and the preview that names them.
      await page.getByTestId('preset-selector').selectOption('weekly');
      await page.getByTestId('day-btn-WED').click();
      await expect(page.getByTestId('day-btn-WED')).toHaveAttribute('aria-pressed', 'true');
      const simple = await checkAccessibility(page);
      expectNoViolations(simple);
      expect(
        await contrastMeasuredIn(page, simple, builder),
        'axe measured no text of the builder',
      ).toBeGreaterThan(5);
      for (const measured of ['[data-testid="day-btn-MON"]', '[data-testid="day-btn-TUE"]']) {
        expect(await contrastMeasuredIn(page, simple, measured), measured).toBe(1);
      }

      await page.getByTestId('mode-advanced-btn').click();
      await page.getByTestId('advanced-mode-panel').waitFor({ state: 'visible', timeout: 5000 });
      const advanced = await checkAccessibility(page);
      expectNoViolations(advanced);
      expect(
        await contrastMeasuredIn(page, advanced, '[data-testid="advanced-mode-panel"]'),
        'axe measured no text of the cron field or its help',
      ).toBeGreaterThan(0);
    });

    test('DataOps Empty objects and Empty the org: what may be picked, what is never touched, the delete for good greyed out, the history', async ({
      page,
    }) => {
      await openEmptying(bridge, page, theme);
      await page.getByTestId('empty-objects-not-pickable').locator('summary').click();
      await page.getByTestId('empty-org-left-out').locator('summary').click();
      await expect(page.getByTestId('empty-objects-hard')).toBeDisabled();

      const results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="empty-panel"]'),
        'axe measured no text of the emptying',
      ).toBeGreaterThan(10);
    });

    test('DataOps emptying preview of objects: what goes along, what the org refuses and what blocks it, what fires, its cost', async ({
      page,
    }) => {
      await openEmptying(bridge, page, theme);
      await answerEmptyPreview(page, 'objects', objectsPreview());
      await expect(page.getByTestId('empty-preview-blockers')).toBeVisible();
      await toMiddle(page, 'empty-preview');

      const results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="empty-preview"]'),
        'axe measured no text of the preview',
      ).toBeGreaterThan(10);
    });

    test('DataOps emptying preview saying what blocks stays and what it keeps, a count whose routes were not read, then an undo naming what its preview said would not come back', async ({
      page,
    }) => {
      await openEmptying(bridge, page, theme);
      const answer = objectsPreview();
      await answerEmptyPreview(page, 'objects', {
        ...answer,
        preview: {
          ...answer.preview,
          passes: answer.preview.passes.map((pass) =>
            pass.objectApiName === 'Account' ? { ...pass, blocked: { records: 2 } } : pass,
          ),
          along: answer.preview.along.map((object) =>
            object.objectApiName === 'Task'
              ? {
                  ...object,
                  records: { records: 96, atMost: true, atLeast: true },
                  routesNotRead: ['AssetWarranty', 'MaintenanceAsset'],
                }
              : object.objectApiName === 'Opportunity'
                ? { ...object, blocking: { records: 1 } }
                : object,
          ),
          blockers: answer.preview.blockers.map((blocker) => ({
            ...blocker,
            keeps: { records: 2 },
          })),
          total: { ...answer.preview.total, atLeast: true },
        },
      });
      await expect(page.getByTestId('empty-preview-along-not-read-Task')).toBeVisible();
      await toMiddle(page, 'empty-preview-along');
      const along = await checkAccessibility(page);
      expectNoViolations(along);
      expect(
        await contrastMeasuredIn(page, along, '[data-testid="empty-preview-along"]'),
        'axe measured no text of what goes along',
      ).toBeGreaterThan(2);
      await toMiddle(page, 'empty-preview-blocked-Account');
      const blocked = await checkAccessibility(page);
      expectNoViolations(blocked);
      expect(
        await contrastMeasuredIn(page, blocked, '[data-testid="empty-preview-blocked-Account"]'),
        'axe measured no text of what blocks keeps',
      ).toBeGreaterThan(0);

      await page.getByTestId('empty-preview-empty').click();
      await page.getByTestId('danger-input').fill(EMPTY_ORG.alias);
      await page.getByTestId('danger-confirm-btn').click();
      const run = await bridge.waitForMessage('dataops:empty:run', { timeout: 10_000 });
      await answerAll(page, 'dataops:empty:run', 'dataops:empty:run:response', {
        operationId: run.id,
        result: runResult(),
      });
      await page.getByTestId('empty-result-undo').click();
      await page.getByTestId('empty-act-accept-automation').check();
      await page.getByTestId('danger-input').fill(EMPTY_ORG.alias);
      await page.getByTestId('danger-confirm-btn').click();
      const undo = await bridge.waitForMessage('dataops:empty:undo', { timeout: 10_000 });
      await answerAll(page, 'dataops:empty:undo', 'dataops:empty:undo:response', {
        operationId: undo.id,
        result: {
          ...undoResult(),
          status: 'partial',
          previewedLost: [
            {
              objectApiName: 'Opportunity',
              field: 'Pricebook2Id',
              parent: 'Pricebook2',
              reason: 'restricted',
              records: { records: 1 },
            },
          ],
        },
      });
      await page.getByTestId('empty-undo-previewed-lost').waitFor({ timeout: 10_000 });
      await toMiddle(page, 'empty-undo-previewed-lost');
      const undone = await checkAccessibility(page);
      expectNoViolations(undone);
      expect(
        await contrastMeasuredIn(page, undone, '[data-testid="empty-undo-previewed-lost"]'),
        'axe measured no text of what the undo did not bring back',
      ).toBeGreaterThan(1);
    });

    test('DataOps emptying preview with people at work: each named with when, the box that lets their work go, the resume that asks it', async ({
      page,
    }) => {
      await openEmptying(bridge, page, theme);
      await answerEmptyPreview(page, 'objects', {
        ...peopleAtWork(),
        openRun: { runId: RUN_ID, startedAt: '2026-11-12T14:05:12.000Z' },
      });
      await page.getByTestId('empty-preview-accept-people-active').check();
      await toMiddle(page, 'empty-preview-people');

      const people = await checkAccessibility(page);
      expectNoViolations(people);
      expect(
        await contrastMeasuredIn(page, people, '[data-testid="empty-preview-people"]'),
        'axe measured no text of the people at work',
      ).toBeGreaterThan(2);

      await page.getByTestId('empty-preview-resume').click();
      await page.getByTestId('empty-act-accept-people-active').waitFor({ timeout: 5000 });
      const resume = await checkAccessibility(page);
      expectNoViolations(resume);
    });

    test('DataOps emptying preview of the whole org: what Undo leaves with its box, a recycle bin past its size, the refusal it holds', async ({
      page,
    }) => {
      await openEmptying(bridge, page, theme);
      await answerEmptyPreview(page, 'org', orgPreview());
      await expect(page.getByTestId('empty-preview-holding-NO_UNDO')).toBeVisible();
      await page.getByTestId('empty-preview-left-out').locator('summary').click();
      await toMiddle(page, 'empty-preview-cost');

      const results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="empty-preview-cost"]'),
        'axe measured no text of the cost',
      ).toBeGreaterThan(2);
    });

    test('DataOps emptying confirmation for good: the org name typed, the act and its size, no Undo', async ({
      page,
    }) => {
      await openEmptying(bridge, page, theme, emptyScope({ permitted: true }));
      await page.getByTestId('empty-objects-hard').check();
      const hard = objectsPreview();
      await answerEmptyPreview(page, 'objects', {
        ...hard,
        preview: { ...hard.preview, deleteMode: 'hard', undo: false },
        hardDelete: { permitted: true },
      });
      await page.getByTestId('empty-preview-empty').click();
      const dialog = page.getByRole('dialog', { name: `Empty ${EMPTY_ORG.alias}?` });
      await dialog.waitFor({ state: 'visible', timeout: 5000 });
      await expect(dialog.getByTestId('empty-confirm-no-undo')).toBeVisible();
      await page.getByTestId('danger-input').fill(EMPTY_ORG.alias);

      const results = await checkAccessibility(page);
      expectNoViolations(results);
    });

    test('DataOps emptying under way with its Stop, then its result with Undo', async ({
      page,
    }) => {
      await openEmptying(bridge, page, theme);
      await answerEmptyPreview(page, 'objects', objectsPreview());
      await page.getByTestId('empty-preview-empty').click();
      await page.getByTestId('danger-input').fill(EMPTY_ORG.alias);
      await page.getByTestId('danger-confirm-btn').click();
      const run = await bridge.waitForMessage('dataops:empty:run', { timeout: 10_000 });
      await sendExtensionMessage(page, {
        type: 'operation:progress',
        payload: {
          operationId: run.id,
          percentage: 40,
          processedRecords: 0,
          totalRecords: 0,
          currentStep: 'Contact: 10 of about 25 settled',
        },
      });
      await page.getByTestId('empty-outcome-running').waitFor({ timeout: 10_000 });
      const running = await checkAccessibility(page);
      expectNoViolations(running);

      await answerAll(page, 'dataops:empty:run', 'dataops:empty:run:response', {
        operationId: run.id,
        result: runResult({
          status: 'partial',
          passes: [
            {
              objectApiName: 'Account',
              planned: 120,
              deleted: 118,
              gone: 0,
              refused: 2,
              madeSince: 3,
              reasons: ['DELETE_FAILED: a Case still names it in AccountId'],
            },
          ],
          totals: { deleted: 118, gone: 0, refused: 2, notReached: 0 },
        }),
      });
      await page.getByTestId('empty-result-undo').waitFor({ timeout: 10_000 });
      const done = await checkAccessibility(page);
      expectNoViolations(done);
      expect(
        await contrastMeasuredIn(page, done, '[data-testid="empty-outcome"]'),
        'axe measured no text of the result',
      ).toBeGreaterThan(5);
    });

    test('DataOps emptying refused on a production org', async ({ page }) => {
      await openPanel(bridge, page, 'dataops', theme);
      await bridge.seedOrgs([
        { ...DEV_SANDBOX, id: 'org-prod-1', alias: 'Prod', orgType: 'Production' },
      ]);
      await page.getByTestId('dataops-page').waitFor({ timeout: 10_000 });
      await page.getByTestId('page-tab-emptying').click();
      await page.getByTestId('empty-production-refusal').waitFor({ timeout: 10_000 });

      const results = await checkAccessibility(page);
      expectNoViolations(results);
      expect(
        await contrastMeasuredIn(page, results, '[data-testid="empty-production"]'),
        'axe measured no text of the refusal',
      ).toBeGreaterThan(0);
    });
  });
}

/**
 * Hold what is painted to the bar: the full axe scan on the scanned themes, and
 * on every state theme the contrast of each text, symbol and placeholder
 * against the bar or the theme's own contrast for its colour.
 */
async function expectReadable(page: Page, theme: StateTheme, include?: string): Promise<void> {
  if ((SCANNED_THEMES as readonly string[]).includes(theme)) {
    expectNoViolations(await checkAccessibility(page));
  }
  const shortfalls = await themeContrastShortfalls(page, vscodeTheme(theme), include);
  expect(shortfalls, shortfalls.join('\n')).toEqual([]);
}

/**
 * Open the Sync panel on a saved draft at its Execute step: a bidirectional
 * upsert of accounts between the two sandboxes, ready to simulate or run.
 */
/**
 * Save the configuration on the Sync page's execute step, back on its Review
 * step, and come back: a configuration that copies files is run, and
 * simulated, once it is saved, and Run waits for the save until then.
 */
async function saveSyncConfigFromExecuteStep(bridge: MockBridge, page: Page): Promise<void> {
  await page.getByTestId('sync-wizard-back').click();
  await page.getByTestId('sync-save-config').click();
  const request = await bridge.waitForMessage('sync:config:save');
  const config = (request.payload as { config: { id: string } }).config;
  await bridge.respond(
    'sync:config:save:response',
    { success: true, id: config.id },
    String(request.id),
  );
  await page.getByTestId('sync-config-saved').waitFor({ timeout: 10_000 });
  await page.getByTestId('sync-wizard-next').click();
  await page.getByTestId('sync-step-execute').waitFor({ timeout: 10_000 });
}

async function openSyncExecuteStep(
  bridge: MockBridge,
  page: Page,
  theme: StateTheme,
  draft: Record<string, unknown> = {},
  ready = 'sync-step-execute',
): Promise<void> {
  await bridge.setup(page);
  await paintHostTheme(page, theme);
  await page.addInitScript(
    (args: { source: string; target: string; draft: Record<string, unknown> }) => {
      const host = window as unknown as {
        acquireVsCodeApi: () => { setState: (state: unknown) => void };
        __SANDFORGE_MODULE__?: string;
      };
      host.acquireVsCodeApi().setState({
        syncDraft: {
          currentStep: 4,
          direction: 'bidirectional',
          mode: 'full',
          conflictStrategy: 'target_wins',
          sourceOrgId: args.source,
          targetOrgId: args.target,
          objectEntries: [
            {
              objectApiName: 'Account',
              operation: 'upsert',
              externalIdField: 'Legacy_Key__c',
              batchSize: 200,
              where: '',
            },
          ],
          mappingsByObject: {},
          transforms: [],
          ...args.draft,
        },
      });
      host.__SANDFORGE_MODULE__ = 'sync';
    },
    { source: DEV_SANDBOX.id, target: QA_SANDBOX.id, draft },
  );
  await page.goto('/');
  await bridge.seedOrgs(MOCK_ORGS);
  await page.getByTestId(ready).first().waitFor({ timeout: 10_000 });
}

/** Open the Org Manager's JWT form, with its key file hint and placeholders on screen. */
async function openJwtForm(bridge: MockBridge, page: Page, theme: StateTheme): Promise<void> {
  await openPanel(bridge, page, 'orgs', theme);
  await page.getByTestId('org-manager-page').waitFor({ timeout: 10_000 });
  // JWT is under More methods: it needs a connected app of the user's own.
  await page.getByTestId('org-auth-more').click();
  await page.getByTestId('org-auth-jwt').click();
  await page.getByTestId('inline-key-file-input').waitFor({ state: 'visible', timeout: 5000 });
}

/**
 * Start a device sign-in in the Org Manager and answer it with a code, the
 * way the host does while it waits for the approval. `org:connect` itself is
 * left unanswered, so the code stays on screen for the scan.
 */
async function openDeviceCode(bridge: MockBridge, page: Page, theme: StateTheme): Promise<void> {
  await openPanel(bridge, page, 'orgs', theme);
  await page.getByTestId('org-manager-page').waitFor({ timeout: 10_000 });
  await page.getByTestId('org-auth-more').click();
  await page.getByTestId('org-auth-oauth_device').click();
  await page.getByTestId('inline-alias-input').fill('uat');
  await page.getByTestId('inline-client-id-input').fill('3MVG9FakeConsumerKey.ForTests_Only');
  await page.getByTestId('org-inline-connect').click();
  await bridge.respondToNext('org:connect', 'org:device-code', {
    userCode: 'AB12CD34',
    verificationUri: 'https://test.salesforce.com/setup/connect',
    expiresAt: Date.now() + 10 * 60_000,
  });
  await page.getByTestId('org-device-code').waitFor({ state: 'visible', timeout: 5000 });
}

/**
 * Open Compare's Deploy tab on a comparison holding a component of each kind
 * the tab lists: one that differs, one only the source holds, one only the
 * target holds, and one it could not read. Into the QA sandbox, or into the
 * target given.
 */
async function openDeployTab(
  bridge: MockBridge,
  page: Page,
  theme: StateTheme,
  target: MockOrg = QA_SANDBOX,
): Promise<void> {
  await openPanel(bridge, page, 'compare', theme);
  await bridge.seedOrgs([DEV_SANDBOX, target]);
  await page.getByTestId('compare-page').waitFor({ timeout: 10_000 });
  await page.getByLabel('Source Org').selectOption(DEV_SANDBOX.id);
  await page.getByLabel('Target Org').selectOption(target.id);
  await page.getByTestId('cat-ApexClass').click();
  await page.getByTestId('run-compare-btn').click();
  await bridge.waitForMessage('compare:execute', { timeout: 10_000 });
  await answerAll(page, 'compare:execute', 'compare:execute:response', {
    configId: '4f1a2b3c-0000-4000-8000-000000000004',
    sourceOrgId: DEV_SANDBOX.id,
    targetOrgId: target.id,
    mode: 'metadata',
    summary: {
      totalItems: 4,
      added: 1,
      removed: 1,
      modified: 1,
      unchanged: 0,
      notCompared: 1,
      byType: {},
    },
    content: {
      compared: 1,
      notCompared: { unreadable: 1, read_failed: 0, over_budget: 0 },
      budget: { components: 500, seconds: 90 },
    },
    diffs: [
      {
        componentType: 'ApexClass',
        fullName: 'Invoicing',
        status: 'modified',
        severity: 'breaking',
        deployable: true,
      },
      {
        componentType: 'ApexClass',
        fullName: 'Billing',
        status: 'removed',
        severity: 'info',
        deployable: true,
      },
      {
        componentType: 'ApexClass',
        fullName: 'Legacy',
        status: 'added',
        severity: 'breaking',
        deployable: true,
      },
      {
        componentType: 'ApexClass',
        fullName: 'pkg__Engine',
        status: 'not_compared',
        notComparedReason: 'unreadable',
        severity: 'info',
        deployable: false,
        managed: true,
      },
    ],
    timestamp: '2026-09-10T09:00:00.000Z',
    duration: 1200,
  });
  await page.getByTestId('page-tab-deploy').click();
  await page.getByTestId('compare-deploy').waitFor({ timeout: 10_000 });
}

/** A validation report, as the extension answers `compare:validate-deployment`. */
function validationReport(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    deployId: '0Af000000000001',
    checkOnly: true,
    status: 'Succeeded',
    success: true,
    sourceOrgId: DEV_SANDBOX.id,
    targetOrgId: QA_SANDBOX.id,
    testLevel: 'RunSpecifiedTests',
    runTests: ['InvoicingTest'],
    components: [{ componentType: 'ApexClass', fullName: 'Invoicing', outcome: 'changed' }],
    counts: {
      componentsTotal: 1,
      componentsDeployed: 1,
      componentErrors: 0,
      testsTotal: 1,
      testsCompleted: 1,
      testErrors: 0,
    },
    testFailures: [],
    coverageWarnings: [],
    ...overrides,
  };
}

/** Pick one class, name its test, and send the validation. */
async function validateInvoicing(page: Page): Promise<void> {
  await page.getByTestId('deploy-pick-ApexClass:Invoicing').check();
  await page.getByTestId('deploy-test-level-RunSpecifiedTests').check();
  await page.getByTestId('deploy-test-names').fill('InvoicingTest');
  await page.getByTestId('deploy-validate-btn').click();
}

/** Open the CSV import with a target org picked, so the drop zone takes files. */
async function openCsvImport(bridge: MockBridge, page: Page, theme: StateTheme): Promise<void> {
  await openPanel(bridge, page, 'seed', theme);
  await bridge.seedOrgs(MOCK_ORGS);
  await page.getByTestId('mode-card-csv').click();
  await page.getByTestId('csv-org-selector').selectOption(QA_SANDBOX.id);
  await bridge.waitForMessage('seed:describe-global', { timeout: 10_000 });
  await answerAll(page, 'seed:describe-global', 'seed:describe-global:response', {
    objects: [{ apiName: 'Account', label: 'Account' }],
  });
  await expect(page.getByTestId('browse-button')).toBeEnabled({ timeout: 10_000 });
}

/** Describes of the two objects the Seed relation state seeds, as `seed:describe-object` answers. */
const SEED_DESCRIBES: Record<string, Record<string, unknown>> = {
  Account: {
    objectApiName: 'Account',
    objectLabel: 'Account',
    fields: [
      {
        fieldApiName: 'Name',
        label: 'Account Name',
        type: 'string',
        required: true,
        picklistValues: [],
        referenceTo: [],
        length: 255,
      },
      {
        fieldApiName: 'ParentId',
        label: 'Parent Account ID',
        type: 'reference',
        required: false,
        picklistValues: [],
        referenceTo: ['Account'],
        length: 18,
      },
      // A person account's names, which an org with person accounts lists on Account.
      {
        fieldApiName: 'FirstName',
        label: 'First Name',
        type: 'string',
        required: false,
        picklistValues: [],
        referenceTo: [],
        length: 40,
      },
      {
        fieldApiName: 'LastName',
        label: 'Last Name',
        type: 'string',
        required: false,
        picklistValues: [],
        referenceTo: [],
        length: 80,
      },
    ],
    // The record types the wizard offers, a person account's marked.
    recordTypes: [
      {
        recordTypeId: '012000000000001AAA',
        developerName: 'PersonAccount',
        label: 'Person Account',
        person: true,
        isDefault: false,
      },
      {
        recordTypeId: '012000000000002AAA',
        developerName: 'Customer',
        label: 'Customer',
        person: false,
        isDefault: true,
      },
    ],
  },
  Contact: {
    objectApiName: 'Contact',
    objectLabel: 'Contact',
    fields: [
      {
        fieldApiName: 'LastName',
        label: 'Last Name',
        type: 'string',
        required: true,
        picklistValues: [],
        referenceTo: [],
        length: 80,
      },
      {
        fieldApiName: 'AccountId',
        label: 'Account ID',
        type: 'reference',
        required: false,
        picklistValues: [],
        referenceTo: ['Account'],
        length: 18,
      },
    ],
  },
};

/**
 * The latest message of `type` the page posted to the host whose payload
 * `matches`, waited for: the page posts it on a click, a render later.
 */
async function postedMessage(
  page: Page,
  type: string,
  matches: (payload: Record<string, unknown>) => boolean = () => true,
): Promise<{ id: string; payload: Record<string, unknown> }> {
  const read = () =>
    page.evaluate((wanted) => {
      const posted = (window as unknown as Record<string, unknown[]>).__SANDFORGE_MESSAGES__ ?? [];
      return posted
        .map((m) => ((m as Record<string, unknown>).payload ?? m) as Record<string, unknown>)
        .filter((m) => m.type === wanted)
        .map((m) => ({ id: String(m.id), payload: (m.payload ?? {}) as Record<string, unknown> }));
    }, type);
  await expect.poll(async () => (await read()).some((m) => matches(m.payload))).toBe(true);
  const found = (await read()).filter((m) => matches(m.payload)).pop();
  if (!found) throw new Error(`no '${type}' message was posted`);
  return found;
}

/**
 * Answer each `seed:describe-object` not answered yet with the describe of the
 * object it names. The wizard describes one object per request and asks again
 * for any object whose answer it dropped, so this runs until each is on screen.
 */
async function answerSeedDescribes(
  page: Page,
  answered: Set<string>,
  describes: Record<string, Record<string, unknown>> = SEED_DESCRIBES,
): Promise<void> {
  const requests = await page.evaluate(() => {
    const posted = (window as unknown as Record<string, unknown[]>).__SANDFORGE_MESSAGES__ ?? [];
    return posted
      .map((m) => ((m as Record<string, unknown>).payload ?? m) as Record<string, unknown>)
      .filter((m) => m.type === 'seed:describe-object')
      .map((m) => ({
        id: String(m.id),
        objectApiName: String((m.payload as Record<string, unknown>).objectApiName),
      }));
  });
  for (const request of requests) {
    if (answered.has(request.id)) continue;
    answered.add(request.id);
    await sendExtensionMessage(page, {
      type: 'seed:describe-object:response',
      id: `resp-${request.id}`,
      correlationId: request.id,
      payload: describes[request.objectApiName],
    });
  }
}

/**
 * Open the Seed wizard's relation editor with Account and Contact selected:
 * one row fills Contact.AccountId from the accounts the run creates, the other
 * fills Account.ParentId from accounts already in the org, at a ratio that
 * plans no child — so a planned line, the filter fields and a problem line are
 * all on screen.
 */
async function openSeedRelations(bridge: MockBridge, page: Page, theme: StateTheme): Promise<void> {
  await openSeedConfigure(bridge, page, theme);
  await page.getByRole('button', { name: 'Advanced Settings' }).click();
  await page.getByTestId('add-relation-btn').click();
  await page.getByTestId('add-relation-btn').click();
  await page.getByTestId('relation-1-mode').selectOption('ratio');
  await page.getByTestId('relation-1-ratio').fill('0.05');
  await expect(page.getByTestId('relation-0-planned')).toHaveText(
    'Contact: up to 300 records — parents: 100 × Account, created by this run.',
  );
  const problem = page.getByTestId('relation-1-problem');
  await problem.waitFor({ state: 'visible', timeout: 10_000 });
  await problem.scrollIntoViewIfNeeded();
}

/**
 * Open the Seed wizard's configure step with Account and Contact selected,
 * both described.
 */
async function openSeedConfigure(
  bridge: MockBridge,
  page: Page,
  theme: StateTheme,
  describes: Record<string, Record<string, unknown>> = SEED_DESCRIBES,
): Promise<void> {
  await openPanel(bridge, page, 'seed', theme);
  await bridge.seedOrgs(MOCK_ORGS);
  await page.getByTestId('mode-card-generate').click();
  await page.getByTestId('org-selector').selectOption(DEV_SANDBOX.id);
  await bridge.waitForMessage('seed:describe-global', { timeout: 10_000 });
  await answerAll(page, 'seed:describe-global', 'seed:describe-global:response', {
    objects: [
      { apiName: 'Account', label: 'Account', recordCount: 0, dependencies: [] },
      { apiName: 'Contact', label: 'Contact', recordCount: 0, dependencies: [] },
    ],
  });
  await page.getByTestId('obj-Account').click();
  await page.getByTestId('obj-Contact').click();
  await page.getByTestId('seed-wizard-next').click();
  // Two objects skip the configure step; the link on the next one leads back.
  await page.getByTestId('adaptive-customize-link').click();
  const answered = new Set<string>();
  for (const objectApiName of Object.keys(describes)) {
    await expect
      .poll(
        async () => {
          await answerSeedDescribes(page, answered, describes);
          return page.getByTestId(`obj-header-${objectApiName}`).count();
        },
        { timeout: 10_000 },
      )
      .toBe(1);
  }
}

/**
 * Open the Seed wizard's execute step as a run of Account and Contact reaches
 * it: the configure step skipped, both objects described, the banner saying
 * the run uses the default rules, and a relation added on the step itself.
 */
/** What the host answers to the run `openSeedExecuteSkipped` starts: the ids posted are capped. */
const SEED_RUN_RESULT = {
  templateId: 'tpl-axe',
  operationId: 'op-axe',
  status: 'partial',
  objectResults: [
    {
      objectApiName: 'Account',
      recordsCreated: 100,
      recordsFailed: 0,
      createdIds: ['001000000000001AAA', '001000000000002AAA'],
      errors: [],
      truncated: true,
    },
    {
      objectApiName: 'Contact',
      recordsCreated: 290,
      recordsFailed: 10,
      createdIds: [],
      errors: ['REQUIRED_FIELD_MISSING: LastName'],
    },
    {
      // Every role linked to the one the platform wrote with its opportunity:
      // none created, none refused.
      objectApiName: 'OpportunityContactRole',
      recordsCreated: 0,
      recordsFailed: 0,
      createdIds: [],
      errors: [],
      writtenByThePlatform: { records: 50, given: 50 },
    },
  ],
  totalRecordsCreated: 390,
  totalRecordsFailed: 10,
  duration: 4200,
  timestamp: '2026-10-01T10:00:00.000Z',
};

async function openSeedExecuteSkipped(
  bridge: MockBridge,
  page: Page,
  theme: StateTheme,
): Promise<void> {
  await openPanel(bridge, page, 'seed', theme);
  await bridge.seedOrgs(MOCK_ORGS);
  await page.getByTestId('mode-card-generate').click();
  await page.getByTestId('org-selector').selectOption(DEV_SANDBOX.id);
  await bridge.waitForMessage('seed:describe-global', { timeout: 10_000 });
  await answerAll(page, 'seed:describe-global', 'seed:describe-global:response', {
    objects: [
      { apiName: 'Account', label: 'Account', recordCount: 0, dependencies: [] },
      { apiName: 'Contact', label: 'Contact', recordCount: 0, dependencies: [] },
    ],
  });
  await page.getByTestId('obj-Account').click();
  await page.getByTestId('obj-Contact').click();
  await page.getByTestId('seed-wizard-next').click();
  const answered = new Set<string>();
  await expect
    .poll(
      async () => {
        await answerSeedDescribes(page, answered);
        return page.getByTestId('seed-fields-status').textContent();
      },
      { timeout: 10_000 },
    )
    .toBe('Using default field rules.');
  await page.getByTestId('add-relation-btn').click();
  await page.getByTestId('relation-0-planned').waitFor({ state: 'visible', timeout: 10_000 });
}

/**
 * Open the Seed page on its start, the saved templates answered: the gallery,
 * the recommended template first, the other ways to seed under it.
 */
async function openSeedStart(bridge: MockBridge, page: Page, theme: StateTheme): Promise<void> {
  await openPanel(bridge, page, 'seed', theme);
  await bridge.seedOrgs(MOCK_ORGS);
  await bridge.waitForMessage('seed:template:list', { timeout: 10_000 });
  await answerAll(page, 'seed:template:list', 'seed:template:list:response', { templates: [] });
  await bridge.waitForMessage('seed:removal:list', { timeout: 10_000 });
  await answerAll(page, 'seed:removal:list', 'seed:removal:list:response', { runs: [] });
  await page
    .getByTestId('template-card-prebuilt-minimal-demo')
    .waitFor({ state: 'visible', timeout: 10_000 });
}

/** The Quick Seed confirmation of the small demo: its counts, and the org selected in the panel. */
async function openQuickSeedConfirm(
  bridge: MockBridge,
  page: Page,
  theme: StateTheme,
): Promise<void> {
  await openSeedStart(bridge, page, theme);
  await page
    .getByTestId('template-card-prebuilt-minimal-demo')
    .getByTestId('btn-use-template')
    .click();
  await page.getByTestId('quick-seed-confirm').waitFor({ state: 'visible', timeout: 10_000 });
}

/**
 * What `seed:automation` answers for an org whose contacts each make it send
 * three single emails — a workflow rule and a flow, both quiet for a holder
 * of a bypass the user lacks — beside a flow that opens a task, with fifteen
 * left today: past them, the confirmation holds Start.
 */
function contactAutomationAnswer(asked: {
  orgId: string;
  objects: string[];
}): Record<string, unknown> {
  const bypasses = [{ name: 'Trap_Bypass_Flow', held: false }];
  const entry = (over: Record<string, unknown>) => ({
    kind: 'flow',
    when: 'after',
    emails: 0,
    messages: [],
    creates: [],
    afterCommit: false,
    bypasses: [],
    keptQuiet: false,
    unread: false,
    ...over,
  });
  return {
    orgId: asked.orgId,
    objects: asked.objects,
    preview: {
      org: 'DevSandbox',
      objectsRead: asked.objects,
      objects: [
        {
          objectApiName: 'Contact',
          entries: [
            entry({ kind: 'workflowRule', name: 'Contact_Welcome', emails: 1, bypasses }),
            entry({ name: 'Follow Up Task', creates: ['Task'] }),
            entry({
              name: 'Welcome Email',
              emails: 2,
              afterCommit: true,
              bypasses,
              messages: ['notification'],
            }),
          ],
        },
      ],
      emailsPerRecord: [
        {
          objectApiName: 'Contact',
          limit: 'DailyWorkflowEmails',
          perRecord: 1,
          sentBy: ['Contact_Welcome'],
        },
        {
          objectApiName: 'Contact',
          limit: 'SingleEmail',
          perRecord: 3,
          sentBy: ['Contact_Welcome', 'Welcome Email'],
          alertsAmong: true,
        },
      ],
      limits: {
        SingleEmail: { max: 15, remaining: 15 },
        DailyWorkflowEmails: { max: 8040, remaining: 8040 },
      },
      alertsAsSingle: true,
      bypasses: [{ permission: 'Trap_Bypass_Flow', permissionSet: 'Trap_Bypass' }],
      bypassesHeld: [],
      unread: [{ part: 'triggers', reason: 'INSUFFICIENT_ACCESS' }],
      blinded: true,
      conditionsNotRead: 1,
    },
  };
}

/** The Quick Seed of the small demo running, the progress it reported, its Cancel offered. */
async function openQuickSeedRunning(
  bridge: MockBridge,
  page: Page,
  theme: StateTheme,
): Promise<string> {
  await openQuickSeedConfirm(bridge, page, theme);
  await page.getByTestId('btn-quick-seed-start').click();
  const request = await bridge.waitForMessage('seed:execute', { timeout: 10_000 });
  const operationId = String(request.id);
  await bridge.stream([
    {
      type: 'operation:progress',
      payload: {
        operationId,
        percentage: 30,
        processedRecords: 105,
        totalRecords: 350,
        currentStep: 'Insert Contact',
      },
    },
  ]);
  await page.getByTestId('btn-quick-seed-cancel').waitFor({ state: 'visible', timeout: 10_000 });
  return operationId;
}

/**
 * The Seed wizard's run of accounts and contacts, under way: its execute
 * unanswered, the progress it reported, its Cancel offered.
 */
async function openSeedWizardRunning(
  bridge: MockBridge,
  page: Page,
  theme: StateTheme,
): Promise<void> {
  await openPanel(bridge, page, 'seed', theme);
  await bridge.seedOrgs(MOCK_ORGS);
  await page.getByTestId('mode-card-generate').click();
  await page.getByTestId('org-selector').selectOption(DEV_SANDBOX.id);
  await bridge.waitForMessage('seed:describe-global', { timeout: 10_000 });
  await answerAll(page, 'seed:describe-global', 'seed:describe-global:response', {
    objects: [
      { apiName: 'Account', label: 'Account', recordCount: 0, dependencies: [] },
      { apiName: 'Contact', label: 'Contact', recordCount: 0, dependencies: [] },
    ],
  });
  await page.getByTestId('obj-Account').click();
  await page.getByTestId('obj-Contact').click();
  await page.getByTestId('seed-wizard-next').click();
  const answered = new Set<string>();
  await expect
    .poll(
      async () => {
        await answerSeedDescribes(page, answered);
        return page.getByTestId('seed-fields-status').textContent();
      },
      { timeout: 10_000 },
    )
    .toBe('Using default field rules.');
  await page.getByTestId('seed-wizard-next').click();
  await page.getByTestId('seed-wizard-finish').click();
  const request = await bridge.waitForMessage('seed:execute', { timeout: 10_000 });
  await bridge.stream([
    {
      type: 'operation:progress',
      payload: {
        operationId: String(request.id),
        percentage: 40,
        processedRecords: 40,
        totalRecords: 100,
        currentStep: 'Insert Account',
      },
    },
  ]);
  await page.getByTestId('seed-wizard-cancel').waitFor({ state: 'visible', timeout: 10_000 });
}

/**
 * A run's stop question, as stopping one's own run asks it: nothing to type —
 * it asked to type "Cancel", the label of the button beside it that stops
 * nothing — and the focus on the button that keeps the run going.
 */
async function expectPlainStopQuestion(page: Page, title = 'Stop the run'): Promise<void> {
  const dialog = page.getByRole('dialog', { name: title });
  await dialog.waitFor({ state: 'visible', timeout: 10_000 });
  await expect(dialog.getByTestId('danger-input')).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Stop the run' })).toBeEnabled();
  await expect(dialog.getByRole('button', { name: 'Keep running' })).toBeFocused();
}

/** What the run of the small demo answers: accounts created, contacts refused for two reasons. */
function quickSeedResult(operationId: string): Record<string, unknown> {
  return {
    templateId: 'prebuilt-minimal-demo',
    operationId,
    status: 'partial',
    objectResults: [
      {
        objectApiName: 'Account',
        recordsCreated: 50,
        recordsFailed: 0,
        createdIds: ['001000000000001AAA', '001000000000002AAA'],
        errors: [],
      },
      {
        objectApiName: 'Contact',
        recordsCreated: 40,
        recordsFailed: 60,
        createdIds: [],
        errors: [
          ...Array.from(
            { length: 55 },
            () =>
              'FIELD_CUSTOM_VALIDATION_EXCEPTION: Phone must be written +33 X XX XX XX XX. [Phone]',
          ),
          ...Array.from(
            { length: 5 },
            () => 'REQUIRED_FIELD_MISSING: Required fields are missing: [LastName]',
          ),
        ],
      },
    ],
    totalRecordsCreated: 90,
    totalRecordsFailed: 60,
    duration: 3_000,
    timestamp: '2026-10-01T10:00:00.000Z',
  };
}

/** The run of the small demo that wrote every record it set out to. */
function quickSeedSuccess(operationId: string): Record<string, unknown> {
  return {
    templateId: 'prebuilt-minimal-demo',
    operationId,
    status: 'success',
    objectResults: [
      {
        objectApiName: 'Account',
        recordsCreated: 50,
        recordsFailed: 0,
        createdIds: ['001000000000001AAA', '001000000000002AAA'],
        errors: [],
      },
      {
        objectApiName: 'Contact',
        recordsCreated: 100,
        recordsFailed: 0,
        createdIds: [],
        errors: [],
      },
    ],
    totalRecordsCreated: 150,
    totalRecordsFailed: 0,
    duration: 3_000,
    timestamp: '2026-10-01T10:00:00.000Z',
  };
}

/**
 * "Report this run" under `testId`, drawn by a part fetched the first time a
 * page draws it, and filled by the host's two answers: one at once, one once
 * the CLI has said its version.
 */
async function expectReportLinkFilled(
  bridge: MockBridge,
  page: Page,
  testId: string,
): Promise<void> {
  const link = page.getByTestId(testId);
  await link.waitFor({ state: 'visible', timeout: 10_000 });
  await expect
    .poll(async () => (await bridge.getMessages('report:context')).length, { timeout: 10_000 })
    .toBeGreaterThanOrEqual(2);
  await answerAll(page, 'report:context', 'report:context:response', createReportContextResponse());
  await expect(link).toHaveAttribute('href', /[?&]vscode=1\.106\.0&os=Linux&/);
  await expect(link).toHaveAttribute('href', /[?&]sfcli=%40salesforce%2Fcli%2F2\.159\.7\+wsl-x64/);
}

/**
 * Open the Seed wizard's select step with a contact ticked: the common objects
 * pinned above the others, the contact's account offered, the persona folded.
 */
async function openSeedSelectWithSuggestion(
  bridge: MockBridge,
  page: Page,
  theme: StateTheme,
): Promise<void> {
  await openPanel(bridge, page, 'seed', theme);
  await bridge.seedOrgs(MOCK_ORGS);
  await page.getByTestId('mode-card-generate').click();
  await page.getByTestId('org-selector').selectOption(DEV_SANDBOX.id);
  await bridge.waitForMessage('seed:describe-global', { timeout: 10_000 });
  await answerAll(page, 'seed:describe-global', 'seed:describe-global:response', {
    objects: ['AcceptedEventRelation', 'Invoice__c', 'Opportunity', 'Account', 'Contact'].map(
      (apiName) => ({ apiName, label: apiName, recordCount: 0, dependencies: [] }),
    ),
  });
  await page.getByTestId('obj-Contact').click();
  await page
    .getByTestId('seed-parent-suggestion-Account')
    .waitFor({ state: 'visible', timeout: 10_000 });
}

/**
 * What `checkpoint:rewinds` answers of an org: a checkpoint taken on
 * 2026-09-21 at 09:00 of its accounts and contacts, a rewind to it on the
 * 23rd that left some records, and its undo. The Forge run of the 22nd it
 * took back whole, but for its cases; a seed that ran as the checkpoint was
 * taken, in part.
 */
function rewindLedgerOf(orgId: string): Array<Record<string, unknown>> {
  const common = {
    rewindId: 'rw-20260923-090000-aaaa',
    checkpointId: 'ck-20260921-090000-aaaa',
    organizationId: '00D000000000001AAA',
    orgIds: [orgId],
  };
  return [
    {
      ...common,
      kind: 'rewind',
      checkpointName: 'Before UAT',
      mode: 'picked',
      objects: ['Account', 'Contact'],
      readFrom: '2026-09-21T09:00:00.000Z',
      takenAt: '2026-09-21T09:03:00.000Z',
      startedAt: '2026-09-23T09:00:00.000Z',
      endedAt: '2026-09-23T09:06:00.000Z',
      orgAheadMs: 800,
      status: 'partial',
      totals: { deleted: 7, restored: 1, undeleted: 0, recreated: 0 },
    },
    { ...common, kind: 'undo', status: 'success', undoneAt: '2026-09-23T11:00:00.000Z' },
  ];
}

for (const theme of STATE_THEMES) {
  test.describe(`rendered contrast — ${theme} — states`, () => {
    test.describe.configure({ timeout: 60000 });
    let bridge: MockBridge;

    test.beforeEach(() => {
      bridge = new MockBridge();
    });

    test('Home recent operations, one of each status', async ({ page }) => {
      await openPanel(bridge, page, 'home', theme);
      await page.getByTestId('home-page').waitFor({ timeout: 10_000 });
      // Each status writes its own badge; a cancelled one is the neutral
      // pill. The run in flight is this window's; the others are the runs
      // this machine's audit trail keeps, which Home reads as Reports does.
      await bridge.stream([started('op-running', 'forge', 'Discovering object graph')]);
      await bridge.waitForMessage('reports:audit', { timeout: 10_000 });
      const ran = (id: string, module: string, outcome: string) => ({
        id,
        action: `${module}_execute`,
        module,
        orgId: DEV_SANDBOX.id,
        outcome,
        details: {},
        timestamp: '2026-09-23T09:00:00.000Z',
      });
      await answerAll(page, 'reports:audit', 'reports:audit:response', {
        entries: [
          ran('e-ok', 'seed', 'success'),
          ran('e-failed', 'sync', 'failure'),
          ran('e-cancelled', 'dataops', 'cancelled'),
          ran('e-stopped', 'autopilot', 'stopped'),
        ],
        total: 4,
        offset: 0,
        facets: { modules: [], orgs: [] },
      });
      const card = page.getByTestId('recent-ops-card');
      await expect(card.getByTestId('recent-op-item')).toHaveCount(5);
      await expect(card).toContainText('Cancelled');
      await expect(card).toContainText('Stopped');

      await expectReadable(page, theme, '[data-testid="recent-ops-card"]');
    });

    test('Side panel last operation, said by its module and how it ended', async ({ page }) => {
      await openPanel(bridge, page, 'sidepanel', theme);
      await page.getByTestId('sidepanel-root').waitFor({ timeout: 10_000 });
      // The panel shows the last operation only: each ending in turn, said in
      // words beside its module, and each state scanned.
      const endings: Array<[string, { type: string; payload: Record<string, unknown> }]> = [
        [
          'Succeeded',
          { type: 'operation:completed', payload: { operationId: 'op-ok', result: {} } },
        ],
        [
          'Failed',
          {
            type: 'operation:failed',
            payload: { operationId: 'op-failed', error: 'refused', retryable: false },
          },
        ],
        [
          'Cancelled',
          {
            type: 'operation:completed',
            payload: { operationId: 'op-cancelled', result: { aborted: true } },
          },
        ],
      ];
      for (const [name, ended] of endings) {
        await bridge.stream([
          started(String(ended.payload.operationId), 'seed', 'Seed data generation'),
          ended,
        ]);
        const lastOp = page.getByTestId('sidepanel-last-op');
        await expect(lastOp).toContainText(`Seed · ${name}`);

        await expectReadable(page, theme, '[data-testid="sidepanel-last-op"]');
      }
    });

    test('Compare Org overview, read with no comparison run', async ({ page }) => {
      await openPanel(bridge, page, 'compare', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await page.getByTestId('compare-page').waitFor({ timeout: 10_000 });
      await page.getByLabel('Source Org').selectOption(DEV_SANDBOX.id);
      await page.getByLabel('Target Org').selectOption(QA_SANDBOX.id);
      await page.getByTestId('page-tab-overview').click();
      await bridge.waitForMessage('compare:drift', { timeout: 10_000 });
      // Every row each section can paint: an object, a permission set and a
      // profile on each side and on both, a setting that differs and one
      // that matches, under the share that differ and the time they were read.
      await answerAll(page, 'compare:snapshots', 'compare:snapshots:response', {
        snapshot: {
          source: {
            orgId: DEV_SANDBOX.id,
            totalObjects: 812,
            customObjects: 44,
            standardObjects: 768,
            queryableObjects: 790,
          },
          target: {
            orgId: QA_SANDBOX.id,
            totalObjects: 806,
            customObjects: 41,
            standardObjects: 765,
            queryableObjects: 784,
          },
          diff: { sourceOnly: ['Legacy__c'], targetOnly: ['Survey__c'], sharedCount: 805 },
          capturedAt: '2026-09-10T09:05:00.000Z',
        },
      });
      await answerAll(page, 'compare:permissions', 'compare:permissions:response', {
        permissions: {
          permissionSets: {
            sourceOnly: [{ name: 'Sales_Admin', label: 'Sales Admin' }],
            targetOnly: [{ name: 'Billing_Clerk', label: 'Billing Clerk' }],
            shared: [{ name: 'Support_Agent', label: 'Support Agent' }],
          },
          profiles: {
            sourceOnly: [],
            targetOnly: [{ name: 'Read Only' }],
            shared: [{ name: 'System Administrator' }],
          },
        },
      });
      await answerAll(page, 'compare:drift', 'compare:drift:response', {
        drift: {
          items: [
            {
              setting: 'Organization.DefaultLocaleSidKey',
              sourceValue: 'fr_FR',
              targetValue: 'en_US',
              status: 'drift',
            },
            {
              setting: 'Organization.TimeZoneSidKey',
              sourceValue: 'Europe/Paris',
              targetValue: 'Europe/Paris',
              status: 'match',
            },
          ],
          totalChecked: 2,
          driftCount: 1,
          matchCount: 1,
          missingCount: 0,
          detectedAt: '2026-09-10T09:06:00.000Z',
        },
      });
      await expect(page.getByTestId('drift-detected-at')).toBeVisible({ timeout: 10_000 });
      await expect(page.getByTestId('perm-presence-matrix')).toBeVisible();
      await expect(page.getByTestId('snapshot-captured-at')).toBeVisible();

      await expectReadable(page, theme);
    });

    test('Compare result with its risk score card', async ({ page }) => {
      await openPanel(bridge, page, 'compare', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await page.getByTestId('compare-page').waitFor({ timeout: 10_000 });
      await page.getByLabel('Source Org').selectOption(DEV_SANDBOX.id);
      await page.getByLabel('Target Org').selectOption(QA_SANDBOX.id);
      await page.getByTestId('cat-ApexClass').click();
      await page.getByTestId('run-compare-btn').click();
      await bridge.waitForMessage('compare:execute', { timeout: 10_000 });
      // One new class: a low risk score, whose label is written in the success colour.
      await answerAll(page, 'compare:execute', 'compare:execute:response', {
        configId: '4f1a2b3c-0000-4000-8000-000000000002',
        sourceOrgId: DEV_SANDBOX.id,
        targetOrgId: QA_SANDBOX.id,
        mode: 'metadata',
        summary: {
          totalItems: 2,
          added: 0,
          removed: 1,
          modified: 0,
          unchanged: 0,
          notCompared: 1,
          byType: {},
        },
        // One class past the read budget, so the not-compared count and the
        // coverage lines are painted and read against the theme too.
        content: {
          compared: 0,
          notCompared: { unreadable: 0, read_failed: 0, over_budget: 1 },
          budget: { components: 500, seconds: 90 },
        },
        diffs: [
          {
            componentType: 'ApexClass',
            fullName: 'MyClass',
            status: 'removed',
            sourceValue: 'public class MyClass { }',
            severity: 'info',
            deployable: true,
          },
          {
            componentType: 'ApexClass',
            fullName: 'Billing',
            status: 'not_compared',
            notComparedReason: 'over_budget',
            severity: 'info',
            deployable: false,
          },
        ],
        timestamp: '2026-09-10T09:00:00.000Z',
        duration: 1200,
      });
      await expect(page.getByTestId('risk-score-label')).toHaveText('Low risk', {
        timeout: 10_000,
      });
      await expect(page.getByTestId('compare-coverage-over-budget')).toBeVisible();

      await expectReadable(page, theme);
    });

    test('Compare result with every kind of difference, its groups open', async ({ page }) => {
      await openPanel(bridge, page, 'compare', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await page.getByTestId('compare-page').waitFor({ timeout: 10_000 });
      await page.getByLabel('Source Org').selectOption(DEV_SANDBOX.id);
      await page.getByLabel('Target Org').selectOption(QA_SANDBOX.id);
      await page.getByTestId('cat-ApexClass').click();
      await page.getByTestId('run-compare-btn').click();
      await bridge.waitForMessage('compare:execute', { timeout: 10_000 });
      // A class only the source holds, one both hold differently, and a field
      // only the target holds whose removal would break: drawn as a deployment
      // reads them, a plus, a tilde and a minus, each on the tint of its risk.
      await answerAll(page, 'compare:execute', 'compare:execute:response', {
        configId: '4f1a2b3c-0000-4000-8000-000000000005',
        sourceOrgId: DEV_SANDBOX.id,
        targetOrgId: QA_SANDBOX.id,
        mode: 'metadata',
        summary: {
          totalItems: 3,
          added: 1,
          removed: 1,
          modified: 1,
          unchanged: 0,
          notCompared: 0,
          byType: {},
        },
        content: {
          compared: 1,
          notCompared: { unreadable: 0, read_failed: 0, over_budget: 0 },
          budget: { components: 500, seconds: 90 },
        },
        diffs: [
          {
            componentType: 'ApexClass',
            fullName: 'Billing',
            status: 'removed',
            sourceValue: 'public class Billing { }',
            severity: 'info',
            deployable: true,
          },
          {
            componentType: 'ApexClass',
            fullName: 'Invoicing',
            status: 'modified',
            sourceValue: 'public class Invoicing { }',
            targetValue: 'public class Invoicing { Integer total; }',
            severity: 'breaking',
            deployable: true,
          },
          {
            componentType: 'CustomField',
            fullName: 'Account.Legacy__c',
            status: 'added',
            targetValue: '<CustomField />',
            severity: 'breaking',
            deployable: true,
          },
        ],
        timestamp: '2026-09-10T09:00:00.000Z',
        duration: 1200,
      });
      await expect(page.getByTestId('compare-change-legend')).toBeVisible({ timeout: 10_000 });
      await page.getByTestId('diff-group-toggle-Apex Code').click();
      await page.getByTestId('diff-group-toggle-Data Model').click();
      await expect(page.getByTestId('diff-item-Billing')).toContainText('Only in the source');
      await expect(page.getByTestId('diff-item-Account.Legacy__c')).toContainText(
        'Only in the target',
      );
      await expect(page.getByTestId('diff-item-Invoicing')).toContainText('High risk');
      // The field only the target holds is rated nowhere, and said apart on
      // the card; the breaking change the card names under its gauge.
      await expect(page.getByTestId('diff-item-Account.Legacy__c')).not.toContainText('risk');
      await expect(page.getByTestId('risk-score-label')).toHaveText('High risk');
      await expect(page.getByTestId('risk-target-only')).toHaveText(
        '1 component only in the target: a deployment leaves it; deleting it by hand may lose data.',
      );
      await expect(page.getByTestId('deployment-advice')).not.toContainText('Safe to deploy');

      await expectReadable(page, theme);
    });

    test('Compare result that found nothing different, managed packages left out', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'compare', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await page.getByTestId('compare-page').waitFor({ timeout: 10_000 });
      await page.getByLabel('Source Org').selectOption(DEV_SANDBOX.id);
      await page.getByLabel('Target Org').selectOption(QA_SANDBOX.id);
      await page.getByTestId('cat-ApexClass').click();
      await page.getByLabel('Include managed package components').uncheck();
      await page.getByTestId('run-compare-btn').click();
      await bridge.waitForMessage('compare:execute', { timeout: 10_000 });
      await answerAll(page, 'compare:execute', 'compare:execute:response', {
        configId: '4f1a2b3c-0000-4000-8000-000000000003',
        sourceOrgId: DEV_SANDBOX.id,
        targetOrgId: QA_SANDBOX.id,
        mode: 'metadata',
        summary: {
          totalItems: 1,
          added: 0,
          removed: 0,
          modified: 0,
          unchanged: 1,
          notCompared: 0,
          byType: {},
        },
        content: {
          compared: 1,
          notCompared: { unreadable: 0, read_failed: 0, over_budget: 0 },
          managedLeftOut: 8,
          budget: { components: 500, seconds: 90 },
        },
        diffs: [
          {
            componentType: 'ApexClass',
            fullName: 'Invoicing',
            status: 'unchanged',
            severity: 'info',
            deployable: false,
          },
        ],
        timestamp: '2026-09-10T09:00:00.000Z',
        duration: 900,
      });
      await expect(page.getByTestId('no-diffs')).toBeVisible({ timeout: 10_000 });
      await expect(page.getByTestId('compare-coverage-managed-left-out')).toBeVisible();

      await expectReadable(page, theme);
    });

    test('Compare deploy tab refusing a production target, naming the orgs it deploys to', async ({
      page,
    }) => {
      await openDeployTab(bridge, page, theme, {
        ...QA_SANDBOX,
        id: 'org-prod-1',
        alias: 'Production',
        orgType: 'Production',
      });
      await expect(page.getByTestId('deploy-target-refused')).toContainText(
        'a sandbox, a scratch org or a Developer Edition org',
      );
      // Said alone: no picker, no tests and no Validate in front of it.
      await expect(page.getByTestId('deploy-pick-another-target')).toBeVisible();
      await expect(page.getByTestId('deploy-candidates')).toHaveCount(0);
      await expect(page.getByTestId('deploy-validate-btn')).toHaveCount(0);

      await expectReadable(page, theme);
    });

    test('Compare deploy tab after a validation that failed', async ({ page }) => {
      await openDeployTab(bridge, page, theme);
      await validateInvoicing(page);
      await bridge.waitForMessage('compare:validate-deployment', { timeout: 10_000 });
      // Every line a failed validation can paint: a component that failed on
      // a line, a warning, one the source did not return, a failed test, a
      // coverage warning, and what the source said.
      await answerAll(page, 'compare:validate-deployment', 'compare:validate-deployment:response', {
        report: validationReport({
          status: 'Failed',
          success: false,
          components: [
            {
              componentType: 'ApexClass',
              fullName: 'Invoicing',
              outcome: 'failed',
              problem: 'Variable does not exist: total',
              problemType: 'Error',
              fileName: 'classes/Invoicing.cls',
              line: 12,
              column: 5,
            },
            {
              componentType: 'Layout',
              fullName: 'Order-Order Layout',
              outcome: 'failed',
              problem: 'Cannot find the field in the target',
              problemType: 'Warning',
            },
            {
              componentType: 'ApexClass',
              fullName: 'Billing',
              outcome: 'not_retrieved',
              problem: "Entity of type 'ApexClass' named 'Billing' cannot be found",
            },
          ],
          counts: {
            componentsTotal: 2,
            componentsDeployed: 0,
            componentErrors: 2,
            testsTotal: 1,
            testsCompleted: 0,
            testErrors: 1,
          },
          testFailures: [
            {
              className: 'InvoicingTest',
              methodName: 'charges',
              message: 'System.AssertException: Assertion Failed',
              line: 21,
            },
          ],
          coverageWarnings: ['Invoicing: Test coverage of 40%'],
          retrieveProblems: ['classes/Invoicing.cls: Unable to read file'],
        }),
      });
      await expect(page.getByTestId('deploy-validation-report-test-failures')).toBeVisible({
        timeout: 10_000,
      });

      await expectReadable(page, theme);
    });

    test('Automation Start tab laying the sync schedules out by day, with the way to Sync', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'automation', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await page.getByTestId('automation-page').waitFor({ timeout: 10_000 });
      await page.getByTestId('page-tab-triggers').click();
      await bridge.waitForMessage('sync:schedule:list', { timeout: 10_000 });
      await answerAll(page, 'sync:config:list', 'sync:config:list:response', {
        configs: [
          { id: 'cfg-1', name: 'Dev to QA', description: '', updatedAt: '2026-09-01T09:00:00Z' },
        ],
      });
      const now = Date.now();
      const at = (offsetMs: number): string => new Date(now + offsetMs).toISOString();
      const schedule = (id: string, name: string, extra: Record<string, unknown>) => ({
        id,
        name,
        configId: 'cfg-1',
        cron: '0 2 * * *',
        timezone: 'UTC',
        enabled: true,
        maxRetries: 3,
        notifyOnComplete: false,
        notifyOnFailure: true,
        createdAt: '2026-09-01T00:00:00Z',
        updatedAt: '2026-09-01T00:00:00Z',
        version: 1,
        ...extra,
      });
      // A run past its time, one to come, one days away and one paused, with
      // a last result of each kind: every group and every badge is painted.
      // The paused one was cancelled, at a time the panel cannot read.
      await answerAll(page, 'sync:schedule:list', 'sync:schedule:list:response', {
        schedules: [
          schedule('due', 'Accounts', {
            nextRunAt: at(-5 * 60_000),
            lastRunAt: at(-86_400_000),
            lastResult: 'failure',
          }),
          schedule('soon', 'Contacts', {
            nextRunAt: at(2 * 3_600_000),
            lastRunAt: at(-3_600_000),
            lastResult: 'success',
          }),
          schedule('later', 'Cases', {
            nextRunAt: at(4 * 86_400_000),
            lastRunAt: at(-2 * 86_400_000),
            lastResult: 'partial',
          }),
          schedule('paused', 'Leads', {
            enabled: false,
            nextRunAt: at(3_600_000),
            lastRunAt: 'not a date',
            lastResult: 'cancelled',
          }),
        ],
      });
      await expect(page.getByTestId('scheduler-group-due')).toBeVisible({ timeout: 10_000 });
      await expect(page.getByTestId('scheduler-group-paused')).toBeVisible();
      const cancelled = page.getByTestId('scheduler-entry-paused');
      await expect(cancelled).toContainText('Cancelled');
      await expect(cancelled).toContainText('Last run: unknown');
      await expect(page.getByTestId('scheduler-manage-sync')).toBeVisible();

      await expectReadable(page, theme);
    });

    test('Sync real-time tab while a session writes, with a refused object and every outcome', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'sync', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await page.getByTestId('sync-page').waitFor({ timeout: 10_000 });
      await page.getByLabel('Source', { exact: true }).selectOption(DEV_SANDBOX.id);
      await page.getByLabel('Target', { exact: true }).selectOption(QA_SANDBOX.id);
      await page.getByTestId('tab-realtime').click();
      await bridge.waitForMessage('realtime:objects', { timeout: 10_000 });
      await answerAll(page, 'realtime:objects', 'realtime:objects:response', {
        objects: [
          {
            objectApiName: 'Lead',
            channel: 'ActivityEngagementVirtualChannel',
            inTarget: true,
            externalIdFields: ['Legacy_Key__c'],
            syncConfigs: [{ id: 'cfg-1', name: 'Leads nightly' }],
          },
          {
            objectApiName: 'Case',
            channel: 'ChangeEvents',
            inTarget: true,
            externalIdFields: [],
            syncConfigs: [],
          },
          {
            objectApiName: 'ListEmailSentResult',
            channel: 'ActivityEngagementVirtualChannel',
            inTarget: false,
            externalIdFields: [],
            syncConfigs: [],
          },
        ],
      });
      // Every control of a written object on screen: its match, its strategy,
      // its deletions — and one object the target does not have.
      await page.getByTestId('cdc-object-checkbox-Lead').check();
      await page.getByTestId('cdc-object-checkbox-Case').check();
      await page.getByTestId('cdc-object-checkbox-ListEmailSentResult').check();
      await page.getByTestId('cdc-autosync-toggle-Lead').check();
      // What a session writes is kept, and the box says where it is taken back.
      await expect(page.getByTestId('cdc-kept')).toBeVisible();
      // Neutralized unless unticked, as on a Sync run, with what it covers.
      await expect(page.getByTestId('cdc-contact-points-toggle')).toBeChecked();
      await expect(page.getByTestId('cdc-contact-points-hint')).toBeVisible();
      await page.getByTestId('cdc-start-btn').click();
      await sendExtensionMessage(page, {
        type: 'realtime:started',
        id: 'evt-realtime-started',
        payload: {
          success: true,
          sessionId: 'session-1',
          watchedObjects: ['Lead', 'ListEmailSentResult'],
          refused: [
            {
              objectApiName: 'Case',
              reason: '403::User not allowed to subscribe CDC without required permissions',
            },
          ],
          notes: ['Lead: the org no longer holds the point the last session stopped at.'],
          encryptedLeftOut: [{ objectApiName: 'Lead', fields: ['Tax_Id__c'] }],
        },
      });
      await answerAll(page, 'realtime:metrics', 'realtime:metrics:response', {
        metrics: {
          eventsReceived: 7,
          eventsApplied: 2,
          eventsFailed: 1,
          recordsKept: 1,
          recordsHeld: 2,
          eventsPerMinute: 7,
          averageLagMs: 850,
          currentLagMs: 2400,
          errorRate: 33.3,
          startedAt: new Date(Date.now() - 90_000).toISOString(),
        },
      });
      const outcomes = [
        'applied',
        'failed',
        'watched',
        'kept-target',
        'held',
        'deletes-off',
        'own-write',
        'nothing-to-write',
        'undecided',
        'in-part',
      ];
      await sendExtensionMessage(page, {
        type: 'realtime:events-batch',
        id: 'evt-batch',
        payload: {
          events: outcomes.map((outcome, i) => ({
            replayId: 100 + i,
            objectApiName: 'Lead',
            changeType: i === 5 ? 'DELETE' : 'UPDATE',
            recordIds: [`00Q00000000000${i}AAA`],
            commitTimestamp: new Date().toISOString(),
            changedFields: { Title: 'Buyer' },
            commitUser: '005000000000001AAA',
            transactionKey: `txn-${i}`,
            applied: outcome === 'applied',
            outcome,
            ...(outcome === 'failed' ? { error: 'ENTITY_IS_LOCKED: the record is locked' } : {}),
            ...(outcome === 'in-part'
              ? {
                  parts: [
                    { outcome: 'applied', recordIds: ['00Q000000000021AAA'] },
                    { outcome: 'kept-target', recordIds: ['00Q000000000022AAA'] },
                    { outcome: 'held', recordIds: ['00Q000000000023AAA'] },
                  ],
                }
              : {}),
          })),
        },
      });
      await expect(page.getByTestId('cdc-event-row-9')).toBeVisible({ timeout: 10_000 });
      await expect(page.getByTestId('cdc-metric-kept')).toBeVisible();
      await expect(page.getByTestId('cdc-metric-held')).toBeVisible();
      await expect(page.getByTestId('realtime-refused')).toBeVisible();
      await expect(page.getByTestId('realtime-refused-hint')).toContainText('View All Data');
      await expect(page.getByTestId('realtime-encrypted')).toContainText('Lead.Tax_Id__c');
      await expect(page.getByTestId('cdc-metric-throughput')).toBeVisible();
      // An earlier session that wrote, at the bottom of the tab with a run's removal card.
      const earlier = {
        runId: 'session-0',
        configId: 'realtime:session-0',
        configName: '',
        sourceOrgId: DEV_SANDBOX.id,
        targetOrgId: QA_SANDBOX.id,
        startedAt: '2026-10-24T08:00:00.000Z',
        endedAt: '2026-10-24T09:30:00.000Z',
        realtime: true,
        created: 2,
        left: [{ objectApiName: 'Lead', count: 2 }],
        overwritten: 1,
        putBack: [{ objectApiName: 'Lead', count: 1 }],
        deleted: 1,
        bringBack: [{ objectApiName: 'Lead', count: 1 }],
      };
      await bridge.waitForMessage('sync:removal:list', { timeout: 10_000 });
      await answerAll(page, 'sync:removal:list', 'sync:removal:list:response', {
        runs: [earlier],
      });
      await bridge.waitForMessage('sync:removal:info', { timeout: 10_000 });
      await answerAll(page, 'sync:removal:info', 'sync:removal:info:response', { info: earlier });
      await expect(page.getByTestId('realtime-session-removal-session-0')).toBeVisible();

      await expectReadable(page, theme);
    });

    test('Sync conflicts, on the Real-Time tab, with a change held for a decision', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'sync', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await page.getByTestId('sync-page').waitFor({ timeout: 10_000 });
      for (const [replayId, recordId] of [
        [201, '00Q000000000001AAA'],
        [202, '00Q000000000002AAA'],
      ] as const) {
        await sendExtensionMessage(page, {
          type: 'realtime:conflict',
          id: `conflict-${replayId}`,
          payload: {
            replayId,
            objectApiName: 'Lead',
            recordIds: [recordId],
            changeType: 'UPDATE',
            sourceValues: { Title: 'Buyer', Company: 'Acme' },
            targetValues: { Title: 'Head of purchasing', Company: 'Acme' },
            targetLastModified: '2026-09-23T11:00:00.000Z',
          },
        });
      }
      await page.getByTestId('tab-realtime').click();
      await page.getByTestId('conflict-list-panel').waitFor({ timeout: 10_000 });
      await page.getByTestId('data-table').locator('[data-testid^="table-row-"]').first().click();
      await page.getByTestId('conflict-resolution-panel').waitFor({ timeout: 10_000 });
      await page.getByTestId('pick-source-Title').click();

      await expectReadable(page, theme);
    });

    test('Sync results of a simulation, with conflicts, a refused record and why', async ({
      page,
    }) => {
      await openSyncExecuteStep(bridge, page, theme);
      await page.getByTestId('sync-simulate').click();
      await bridge.respondToNext('sync:simulate', 'sync:simulate:response', {
        configId: 'cfg-axe',
        operationId: 'sim-axe',
        direction: 'bidirectional',
        conflictStrategy: 'target_wins',
        objects: [
          {
            objectApiName: 'Account',
            operation: 'upsert',
            read: 12,
            insert: 4,
            update: 7,
            delete: 0,
            skipped: 2,
            refused: 1,
            conflicts: 3,
            conflictFields: ['Phone', 'Name'],
            notes: [
              '2 tracked changes left out: the platform writes them itself',
              '1 record(s) carry no value in Legacy_Key__c: an upsert matches on it, and the target refuses a record without one.',
            ],
          },
        ],
        duration: 840,
        timestamp: '2026-10-06T09:00:00.000Z',
      });
      await page.getByTestId('sync-simulation-results').waitFor({ timeout: 10_000 });

      await expectReadable(page, theme);
    });

    test('Sync first step in delta mode, deletions on, with an object a delta run cannot write', async ({
      page,
    }) => {
      await openSyncExecuteStep(
        bridge,
        page,
        theme,
        {
          currentStep: 0,
          mode: 'delta',
          propagateDeletes: true,
          objectEntries: [
            {
              objectApiName: 'Account',
              operation: 'upsert',
              externalIdField: 'Legacy_Key__c',
              batchSize: 200,
              where: '',
            },
            {
              objectApiName: 'Contact',
              operation: 'insert',
              externalIdField: '',
              batchSize: 200,
              where: '',
            },
          ],
        },
        'sync-delta-settings',
      );
      await page.getByTestId('sync-delta-blockers').waitFor({ timeout: 10_000 });

      await expectReadable(page, theme);
    });

    test('Sync results of a delta run, with a deletion carried and one refused', async ({
      page,
    }) => {
      await openSyncExecuteStep(bridge, page, theme, { mode: 'delta', propagateDeletes: true });
      await page.getByTestId('sync-run').click();
      await bridge.respondToNext('sync:execute', 'sync:execute:response', {
        configId: 'cfg-axe',
        operationId: 'run-axe',
        status: 'partial',
        objectResults: [
          {
            objectApiName: 'Account',
            operation: 'upsert',
            processed: 3,
            success: 3,
            failed: 0,
            skipped: 0,
            conflictCount: 0,
            errors: ['ENTITY_IS_LOCKED: locked'],
            delta: {
              read: 'delta',
              since: '2026-10-13T09:00:00.000Z',
              changed: 3,
              deletionsChecked: true,
              deleted: 1,
              deleteFailed: 1,
            },
          },
        ],
        totalProcessed: 3,
        totalSuccess: 3,
        totalFailed: 0,
        totalSkipped: 0,
        duration: 900,
        timestamp: '2026-10-13T10:00:00.000Z',
      });
      await page.getByTestId('sync-result-delta-Account').waitFor({ timeout: 10_000 });

      await expectReadable(page, theme);
    });

    test('Sync results of a delta run whose watermark stays for records left without a lookup', async ({
      page,
    }) => {
      await openSyncExecuteStep(bridge, page, theme, { mode: 'delta' });
      await page.getByTestId('sync-run').click();
      await bridge.respondToNext('sync:execute', 'sync:execute:response', {
        configId: 'cfg-axe',
        operationId: 'run-axe',
        status: 'success',
        objectResults: [
          {
            objectApiName: 'Account',
            operation: 'upsert',
            processed: 3,
            success: 3,
            failed: 0,
            skipped: 0,
            conflictCount: 0,
            errors: [],
            lookupsLeftOut: [
              {
                records: 2,
                fields: ['ParentId'],
                reason: 'notSet',
                refusal: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: locked',
              },
            ],
            delta: {
              read: 'delta',
              since: '2026-10-13T09:00:00.000Z',
              changed: 3,
              deletionsChecked: false,
              deleted: 0,
              deleteFailed: 0,
              lookupsOwed: 2,
            },
          },
        ],
        totalProcessed: 3,
        totalSuccess: 3,
        totalFailed: 0,
        totalSkipped: 0,
        duration: 900,
        timestamp: '2026-10-13T10:00:00.000Z',
      });
      await page.getByTestId('sync-result-delta-Account-owed').waitFor({ timeout: 10_000 });

      await expectReadable(page, theme);
    });

    test('Sync results of prices read in a currency the target lacks, said apart from the refusals', async ({
      page,
    }) => {
      await openSyncExecuteStep(bridge, page, theme);
      await page.getByTestId('sync-run').click();
      await bridge.respondToNext('sync:execute', 'sync:execute:response', {
        configId: 'cfg-axe',
        operationId: 'run-axe',
        status: 'success',
        objectResults: [
          {
            // The standard price book matched: a line beside the price books,
            // not a refusal among them.
            objectApiName: 'Pricebook2',
            operation: 'insert',
            processed: 1,
            success: 1,
            failed: 0,
            skipped: 0,
            conflictCount: 0,
            errors: [],
            standardPricebookMatched: true,
          },
          {
            objectApiName: 'PricebookEntry',
            operation: 'insert',
            processed: 2,
            success: 2,
            failed: 0,
            skipped: 0,
            conflictCount: 0,
            errors: [],
            currenciesReplaced: [
              {
                objectApiName: 'PricebookEntry',
                from: 'GBP',
                to: 'USD',
                chosenBy: 'corporate',
                rows: 1,
                fields: ['UnitPrice'],
              },
            ],
            pricesSettled: [
              { from: 'GBP', to: 'USD', how: 'replaced', forLines: false, prices: 2 },
              { from: 'GBP', to: 'EUR', how: 'converted', forLines: true, prices: 1 },
            ],
          },
        ],
        totalProcessed: 2,
        totalSuccess: 2,
        totalFailed: 0,
        totalSkipped: 0,
        duration: 900,
        timestamp: '2026-10-13T10:00:00.000Z',
      });
      await page.getByTestId('results-price-currencies').waitFor({ timeout: 10_000 });
      await expect(page.getByTestId('results-price-currencies-row')).toHaveCount(2);
      await expect(page.getByTestId('sync-result-pricebook-Pricebook2')).toHaveText(
        "Standard price book: matched to the target org's, never written.",
      );
      await expect(page.getByTestId('sync-result-errors-Pricebook2')).toHaveCount(0);

      await expectReadable(page, theme);
    });

    test('Quick Sync results of prices read in a currency the target lacks, said as the Sync tab says them', async ({
      page,
    }) => {
      await bridge.setup(page);
      await paintHostTheme(page, theme);
      await page.addInitScript(
        (args: { source: string; target: string }) => {
          const host = window as unknown as {
            acquireVsCodeApi: () => { setState: (state: unknown) => void };
            __SANDFORGE_MODULE__?: string;
          };
          // The flow on its preview, as a reader who picked the orgs and the
          // object left it.
          host.acquireVsCodeApi().setState({
            quickSyncDraft: {
              sourceOrgId: args.source,
              targetOrgId: args.target,
              selectedObjects: ['PricebookEntry'],
              parentObjects: [],
            },
            quickSyncStep: 'preview',
            quickSyncPreview: {
              objects: [
                {
                  objectApiName: 'PricebookEntry',
                  recordCount: 2,
                  estimatedApiCalls: 1,
                  isParentDependency: false,
                },
              ],
              totalRecords: 2,
              totalApiCalls: 1,
              estimatedDurationSec: 1,
            },
          });
          host.__SANDFORGE_MODULE__ = 'sync';
        },
        { source: DEV_SANDBOX.id, target: QA_SANDBOX.id },
      );
      await page.goto('/');
      await bridge.seedOrgs(MOCK_ORGS);
      await page.getByTestId('quick-sync-start-btn').click();
      await page.getByTestId('quick-sync-go-btn').click();
      await bridge.respondToNext('quicksync:execute', 'quicksync:execute:response', {
        syncConfig: { id: 'cfg-quick-axe' },
        objectCount: 1,
      });
      await bridge.respondToNext('sync:execute', 'sync:execute:response', {
        configId: 'cfg-quick-axe',
        operationId: 'run-quick-axe',
        status: 'success',
        objectResults: [
          {
            objectApiName: 'PricebookEntry',
            operation: 'insert',
            processed: 2,
            success: 2,
            failed: 0,
            skipped: 0,
            conflictCount: 0,
            errors: [],
            currenciesReplaced: [
              {
                objectApiName: 'PricebookEntry',
                from: 'GBP',
                to: 'USD',
                chosenBy: 'corporate',
                rows: 1,
                fields: ['UnitPrice'],
              },
            ],
            pricesSettled: [
              { from: 'GBP', to: 'USD', how: 'replaced', forLines: false, prices: 2 },
              { from: 'GBP', to: 'EUR', how: 'converted', forLines: true, prices: 1 },
            ],
          },
        ],
        totalProcessed: 2,
        totalSuccess: 2,
        totalFailed: 0,
        totalSkipped: 0,
        duration: 900,
        timestamp: '2026-10-13T10:00:00.000Z',
      });
      await page.getByTestId('quick-sync-results').waitFor({ timeout: 10_000 });
      await expect(page.getByTestId('forge-results-currencies')).toBeVisible();
      await expect(page.getByTestId('results-price-currencies-row')).toHaveCount(2);
      await expect(page.getByTestId('quick-sync-result-errors-PricebookEntry')).toHaveCount(0);

      await expectReadable(page, theme);
    });

    test('Sync first step asking what to do when the target already holds the record, once an object finds one', async ({
      page,
    }) => {
      await openSyncExecuteStep(bridge, page, theme, { currentStep: 0 }, 'sync-held-records');
      await expect(page.getByLabel('Direction')).toHaveCount(0);
      await expect(page.getByLabel('When the target already holds the record')).toHaveValue(
        'target_wins',
      );

      await expectReadable(page, theme);
    });

    test('Sync first step listing, not selectable, the objects the target user may not create', async ({
      page,
    }) => {
      await openSyncExecuteStep(bridge, page, theme, { currentStep: 0 }, 'sync-step-orgs');
      await bridge.waitForMessage('sync:describe-global', { timeout: 10_000 });
      await answerAll(page, 'sync:describe-global', 'sync:describe-global:response', {
        objects: ['Account', 'Contact'],
        unwritable: [
          { objectApiName: 'Case', why: 'notCreateable' },
          { objectApiName: 'Invoice__c', why: 'notInTarget' },
        ],
      });
      await expect(page.getByTestId('unwritable-objects-note')).toContainText('Case, Invoice__c');

      await expectReadable(page, theme);
    });

    test('Sync results saying the emails and phone numbers neutralized, and the rows linked or written without their owner, apart from the refusals', async ({
      page,
    }) => {
      await openSyncExecuteStep(bridge, page, theme);
      await page.getByTestId('sync-run').click();
      await bridge.respondToNext('sync:execute', 'sync:execute:response', {
        configId: 'cfg-axe',
        operationId: 'run-axe',
        status: 'success',
        objectResults: [
          {
            objectApiName: 'Contact',
            operation: 'upsert',
            processed: 13,
            success: 12,
            failed: 0,
            skipped: 1,
            conflictCount: 0,
            errors: [],
            linkedToExisting: {
              records: 1,
              refusal: 'DUPLICATE_VALUE: duplicate value found: Legacy_Key__c',
            },
            lookupsLeftOut: [{ records: 12, fields: ['OwnerId'], reason: 'ownerRefusedEarlier' }],
          },
        ],
        totalProcessed: 13,
        totalSuccess: 12,
        totalFailed: 0,
        totalSkipped: 1,
        duration: 900,
        timestamp: '2026-10-21T10:00:00.000Z',
        contactPoints: {
          neutralized: true,
          fields: [
            { objectApiName: 'Contact', field: 'Email', kind: 'email', values: 12 },
            { objectApiName: 'Contact', field: 'Phone', kind: 'phone', values: 9 },
          ],
          values: 21,
        },
      });
      await page.getByTestId('sync-result-written-Contact').waitFor({ timeout: 10_000 });
      await expect(page.getByTestId('forge-results-contact-points-row')).toHaveCount(2);
      await expect(page.getByTestId('sync-result-written-Contact-ownerRefusedEarlier')).toHaveText(
        '12 records written without OwnerId from the start: the target org refused the same ' +
          'owner earlier in this run, a user it does not have.',
      );
      await expect(page.getByTestId('sync-result-errors-Contact')).toHaveCount(0);

      await expectReadable(page, theme);
    });

    test('Sync results saying the records written again without a field the target refused, and the lookups a cycle set later or left, apart from the refusals', async ({
      page,
    }) => {
      await openSyncExecuteStep(bridge, page, theme);
      await page.getByTestId('sync-run').click();
      await bridge.respondToNext('sync:execute', 'sync:execute:response', {
        configId: 'cfg-axe',
        operationId: 'run-axe-cycle',
        status: 'success',
        objectResults: [
          {
            objectApiName: 'Account',
            operation: 'insert',
            processed: 4,
            success: 4,
            failed: 0,
            skipped: 0,
            conflictCount: 0,
            errors: [],
            lookupsSetAfter: { records: 2, fields: ['Primary_Contact__c'], after: ['Contact'] },
            lookupsLeftOut: [
              { records: 1, fields: ['Primary_Contact__c'], reason: 'parentRefused' },
              {
                records: 1,
                fields: ['ParentId'],
                reason: 'notSet',
                refusal: 'FIELD_INTEGRITY_EXCEPTION: parent loop',
              },
            ],
          },
          {
            objectApiName: 'Contact',
            operation: 'insert',
            processed: 3,
            success: 3,
            failed: 0,
            skipped: 0,
            conflictCount: 0,
            errors: [],
            writtenWithoutFields: {
              rows: 2,
              fields: [
                {
                  field: 'Phone',
                  refusedBy: 'validation-rule',
                  reason:
                    'FIELD_CUSTOM_VALIDATION_EXCEPTION: Phone must be written +33 X XX XX XX XX.',
                  rows: 2,
                },
              ],
            },
          },
        ],
        totalProcessed: 7,
        totalSuccess: 7,
        totalFailed: 0,
        totalSkipped: 0,
        duration: 900,
        timestamp: '2026-10-21T10:00:00.000Z',
      });
      await page.getByTestId('sync-result-written-Account').waitFor({ timeout: 10_000 });
      await expect(page.getByTestId('sync-result-written-Account-setAfter')).toBeVisible();
      await expect(page.getByTestId('sync-result-written-Account-notSet')).toContainText(
        'FIELD_INTEGRITY_EXCEPTION: parent loop',
      );
      await expect(
        page.getByTestId('sync-result-written-Contact-withoutFields-Phone'),
      ).toContainText('a validation rule refused it');
      await expect(page.getByTestId('sync-result-errors-Account')).toHaveCount(0);
      await expect(page.getByTestId('sync-result-errors-Contact')).toHaveCount(0);

      await expectReadable(page, theme);
    });

    test('Sync run removal confirmation with the sweep ticked, listing what the target’s automation created', async ({
      page,
    }) => {
      await openSyncExecuteStep(bridge, page, theme);
      await page.getByTestId('sync-run').click();
      await bridge.respondToNext('sync:execute', 'sync:execute:response', {
        configId: 'cfg-axe',
        operationId: 'run-axe-sweep',
        status: 'success',
        objectResults: [
          {
            objectApiName: 'Contact',
            operation: 'insert',
            processed: 2,
            success: 2,
            failed: 0,
            skipped: 0,
            conflictCount: 0,
            errors: [],
          },
        ],
        totalProcessed: 2,
        totalSuccess: 2,
        totalFailed: 0,
        totalSkipped: 0,
        duration: 900,
        timestamp: '2026-10-21T10:00:00.000Z',
        created: {
          runId: 'run-axe-sweep',
          objects: [{ objectApiName: 'Contact', count: 2 }],
          files: 0,
        },
      });
      // Every request answered: a development build mounts the card twice.
      await bridge.waitForMessage('sync:removal:info', { timeout: 10_000 });
      await answerAll(page, 'sync:removal:info', 'sync:removal:info:response', {
        info: {
          runId: 'run-axe-sweep',
          configId: 'cfg-axe',
          configName: 'Contacts',
          sourceOrgId: DEV_SANDBOX.id,
          targetOrgId: QA_SANDBOX.id,
          startedAt: '2026-10-21T09:59:59.000Z',
          endedAt: '2026-10-21T10:00:00.000Z',
          created: 2,
          left: [{ objectApiName: 'Contact', count: 2 }],
        },
      });
      const removal = page.getByTestId('sync-result-removal');
      await removal.getByTestId('sync-removal-remove').click();
      await page.getByTestId('sync-removal-sweep-toggle').check();
      await bridge.waitForMessage('sync:remove:sweep', { timeout: 10_000 });
      await answerAll(page, 'sync:remove:sweep', 'sync:remove:sweep:response', {
        runId: 'run-axe-sweep',
        listing: {
          window: { from: '2026-10-21T09:59:58Z', to: '2026-10-21T10:01:00Z' },
          looked: ['Contact', 'Task', 'FeedItem'],
          found: [{ objectApiName: 'Task', count: 2, names: ['Follow up'], overBound: false }],
          unread: [],
          handWork: [],
        },
      });
      await page.getByTestId('forge-sweep-found-Task').waitFor({ timeout: 10_000 });
      await expect(page.getByTestId('sync-removal-sweep')).toContainText('Follow up');

      await expectReadable(page, theme);
    });

    test('Sync run removal of a run that wrote over and deleted records, then what it gave back and brought back', async ({
      page,
    }) => {
      await openSyncExecuteStep(bridge, page, theme);
      await page.getByTestId('sync-run').click();
      await bridge.respondToNext('sync:execute', 'sync:execute:response', {
        configId: 'cfg-axe',
        operationId: 'run-axe-over',
        status: 'success',
        objectResults: [
          {
            objectApiName: 'Contact',
            operation: 'upsert',
            processed: 3,
            success: 3,
            failed: 0,
            skipped: 0,
            conflictCount: 0,
            errors: [],
          },
        ],
        totalProcessed: 3,
        totalSuccess: 3,
        totalFailed: 0,
        totalSkipped: 0,
        duration: 900,
        timestamp: '2026-10-21T10:00:00.000Z',
        created: {
          runId: 'run-axe-over',
          objects: [],
          files: 0,
          overwritten: 3,
          deleted: 2,
        },
      });
      // Every request answered: a development build mounts the card twice.
      await bridge.waitForMessage('sync:removal:info', { timeout: 10_000 });
      await answerAll(page, 'sync:removal:info', 'sync:removal:info:response', {
        info: {
          runId: 'run-axe-over',
          configId: 'cfg-axe',
          configName: 'Contacts',
          sourceOrgId: DEV_SANDBOX.id,
          targetOrgId: QA_SANDBOX.id,
          startedAt: '2026-10-21T09:59:59.000Z',
          endedAt: '2026-10-21T10:00:00.000Z',
          created: 0,
          left: [],
          overwritten: 3,
          putBack: [{ objectApiName: 'Contact', count: 2 }],
          putBackNotKept: 1,
          putBackKeptUntil: '2026-11-20T10:00:00.000Z',
          deleted: 2,
          bringBack: [{ objectApiName: 'Contact', count: 2 }],
          notKeptEncrypted: ['Contact.Tax__c'],
          writtenAgain: [
            {
              runId: 'run-axe-later',
              configName: 'Contacts nightly',
              startedAt: '2026-10-22T02:00:00.000Z',
              records: 2,
            },
          ],
        },
      });
      const removal = page.getByTestId('sync-result-removal');
      await removal.getByTestId('sync-removal-written-again').waitFor({ timeout: 10_000 });
      await expect(removal.getByTestId('sync-removal-remove')).toHaveText(
        'Give back what this run wrote over',
      );
      await expect(removal.getByTestId('sync-removal-put-back-not-kept')).toBeVisible();
      await expect(removal.getByTestId('sync-removal-deleted')).toBeVisible();
      await expect(removal.getByTestId('sync-removal-not-kept-encrypted')).toBeVisible();
      await expectReadable(page, theme);

      await removal.getByTestId('sync-removal-remove').click();
      await expect(page.getByTestId('sync-removal-bring-back-Contact')).toBeVisible();
      await expect(page.getByTestId('sync-removal-confirm-written-again')).toBeVisible();
      await expect(page.getByTestId('sync-removal-confirm-not-kept')).toBeVisible();
      await expectReadable(page, theme);

      await page.getByTestId('danger-input').fill(QA_SANDBOX.alias);
      await page.getByTestId('danger-confirm-btn').click();
      await bridge.waitForMessage('sync:remove', { timeout: 10_000 });
      await answerAll(page, 'sync:remove', 'sync:remove:response', {
        result: {
          runId: 'run-axe-over',
          status: 'partial',
          includeChanged: false,
          finishedAt: '2026-10-21T11:00:00.000Z',
          objects: [],
          undeleted: [
            {
              objectApiName: 'Contact',
              planned: 2,
              undeleted: 1,
              alreadyBack: 0,
              goneForGood: 1,
              refused: 0,
              reasons: [],
            },
          ],
          restored: [
            {
              objectApiName: 'Contact',
              planned: 2,
              restored: 1,
              restoredWithout: 1,
              keptChanged: 0,
              alreadyGone: 0,
              refused: 0,
              notKept: 0,
              reasons: [
                'Contact.LeadSource: the value from before is no longer taken ' +
                  '(INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value) — left as the run wrote it',
              ],
            },
          ],
        },
        operationId: 'req-axe',
      });
      await removal.getByTestId('sync-removal-undeleted-Contact').waitFor({ timeout: 10_000 });
      await expect(removal.getByTestId('sync-removal-restored-Contact')).toContainText(
        'no longer takes',
      );
      await expectReadable(page, theme);
    });

    test('Sync History tab listing a run another window is writing beside one a closed window stopped', async ({
      page,
    }) => {
      await openSyncExecuteStep(bridge, page, theme);
      await page.getByTestId('tab-history').click();
      await bridge.respondToNext('sync:history:list', 'sync:history:list:response', {
        entries: [],
      });
      const run = {
        configId: 'cfg-axe',
        configName: 'Contacts',
        sourceOrgId: DEV_SANDBOX.id,
        targetOrgId: QA_SANDBOX.id,
        created: 2,
        left: [{ objectApiName: 'Contact', count: 2 }],
      };
      await bridge.waitForMessage('sync:removal:list', { timeout: 10_000 });
      await answerAll(page, 'sync:removal:list', 'sync:removal:list:response', {
        runs: [
          {
            ...run,
            runId: 'run-axe-elsewhere',
            startedAt: '2026-10-21T10:00:00.000Z',
            runningElsewhere: true,
            refusal: {
              code: 'RUNNING',
              message: 'The run is still writing in another window.',
            },
          },
          { ...run, runId: 'run-axe-stopped', startedAt: '2026-10-20T10:00:00.000Z' },
        ],
      });
      await bridge.waitForMessage('sync:removal:info', { timeout: 10_000 });
      await answerAll(page, 'sync:removal:info', 'sync:removal:info:response', {
        info: { ...run, runId: 'run-axe-stopped', startedAt: '2026-10-20T10:00:00.000Z' },
      });
      await page.getByTestId('sync-unfinished-elsewhere-run-axe-elsewhere').waitFor({
        timeout: 10_000,
      });
      await expect(page.getByTestId('sync-unfinished-removal-run-axe-elsewhere')).toHaveCount(0);
      await page
        .getByTestId('sync-unfinished-removal-run-axe-stopped')
        .getByTestId('sync-removal-remove')
        .waitFor({ timeout: 10_000 });

      await expectReadable(page, theme, '[data-testid="sync-unfinished-runs"]');
    });

    test('Quick Sync results offering to remove what the run created and the way to its history entry, then that entry', async ({
      page,
    }) => {
      await bridge.setup(page);
      await paintHostTheme(page, theme);
      await page.addInitScript(
        (args: { source: string; target: string }) => {
          const host = window as unknown as {
            acquireVsCodeApi: () => { setState: (state: unknown) => void };
            __SANDFORGE_MODULE__?: string;
          };
          host.acquireVsCodeApi().setState({
            quickSyncDraft: {
              sourceOrgId: args.source,
              targetOrgId: args.target,
              selectedObjects: ['Contact'],
              parentObjects: [],
            },
            quickSyncStep: 'preview',
            quickSyncPreview: {
              objects: [
                {
                  objectApiName: 'Contact',
                  recordCount: 13,
                  estimatedApiCalls: 1,
                  isParentDependency: false,
                },
              ],
              totalRecords: 13,
              totalApiCalls: 1,
              estimatedDurationSec: 1,
            },
          });
          host.__SANDFORGE_MODULE__ = 'sync';
        },
        { source: DEV_SANDBOX.id, target: QA_SANDBOX.id },
      );
      await page.goto('/');
      await bridge.seedOrgs(MOCK_ORGS);
      await page.getByTestId('quick-sync-start-btn').click();
      await page.getByTestId('quick-sync-go-btn').click();
      await bridge.respondToNext('quicksync:execute', 'quicksync:execute:response', {
        syncConfig: { id: 'cfg-quick-axe' },
        objectCount: 1,
      });
      const result = {
        configId: 'cfg-quick-axe',
        operationId: 'run-quick-axe',
        status: 'success',
        objectResults: [
          {
            objectApiName: 'Contact',
            operation: 'insert',
            processed: 13,
            success: 12,
            failed: 0,
            skipped: 1,
            conflictCount: 0,
            errors: [],
            linkedToExisting: { records: 1 },
            lookupsLeftOut: [{ records: 12, fields: ['OwnerId'], reason: 'notInTarget' }],
          },
        ],
        totalProcessed: 13,
        totalSuccess: 12,
        totalFailed: 0,
        totalSkipped: 1,
        duration: 900,
        timestamp: '2026-10-21T10:00:00.000Z',
        created: {
          runId: 'run-quick-axe',
          objects: [{ objectApiName: 'Contact', count: 12 }],
          files: 0,
        },
        contactPoints: {
          neutralized: true,
          fields: [{ objectApiName: 'Contact', field: 'Email', kind: 'email', values: 12 }],
          values: 12,
        },
      };
      await bridge.respondToNext('sync:execute', 'sync:execute:response', result);
      const removalInfo = {
        info: {
          runId: 'run-quick-axe',
          configId: 'cfg-quick-axe',
          configName: 'Quick Sync',
          sourceOrgId: DEV_SANDBOX.id,
          targetOrgId: QA_SANDBOX.id,
          startedAt: '2026-10-21T09:59:59.000Z',
          endedAt: '2026-10-21T10:00:00.000Z',
          created: 12,
          left: [{ objectApiName: 'Contact', count: 12 }],
        },
      };
      // Every request answered: a development build mounts the card twice.
      await bridge.waitForMessage('sync:removal:info', { timeout: 10_000 });
      await answerAll(page, 'sync:removal:info', 'sync:removal:info:response', removalInfo);
      const removal = page.getByTestId('quick-sync-result-removal');
      await removal.getByTestId('sync-removal-remove').waitFor({ timeout: 10_000 });
      await expect(page.getByTestId('quick-sync-again-inserts')).toBeVisible();
      await expect(page.getByTestId('quick-sync-result-written-Contact')).toBeVisible();
      await expect(page.getByTestId('quick-sync-result-errors-Contact')).toHaveCount(0);

      await expectReadable(page, theme);

      // The run's entry on the History tab, opened from the results.
      const askedBefore = (await bridge.getMessages('sync:removal:info')).length;
      await page.getByTestId('quick-sync-open-history').click();
      await bridge.respondToNext('sync:history:list', 'sync:history:list:response', {
        entries: [
          {
            id: 'h-quick-axe',
            configSnapshot: {
              id: 'cfg-quick-axe',
              name: 'Quick Sync',
              description: 'Auto-generated by Quick Sync',
              sourceOrgId: DEV_SANDBOX.id,
              targetOrgId: QA_SANDBOX.id,
              direction: 'source_to_target',
              mode: 'full',
              conflictStrategy: 'source_wins',
              objects: [
                {
                  objectApiName: 'Contact',
                  operation: 'insert',
                  fieldMappings: [],
                  transformRules: [],
                  excludedFields: [],
                  addOnFields: [],
                  batchSize: 200,
                  insertOrder: 1,
                },
              ],
              enableRollback: false,
              createdAt: '2026-10-21T09:59:59.000Z',
              updatedAt: '2026-10-21T09:59:59.000Z',
            },
            result,
            startTime: '2026-10-21T09:59:59.000Z',
            endTime: '2026-10-21T10:00:00.000Z',
            triggeredBy: 'manual',
          },
        ],
      });
      await page.getByTestId('sync-history-detail').waitFor({ timeout: 10_000 });
      await expect
        .poll(async () => (await bridge.getMessages('sync:removal:info')).length)
        .toBeGreaterThan(askedBefore);
      await answerAll(page, 'sync:removal:info', 'sync:removal:info:response', removalInfo);
      await page
        .getByTestId('history-removal')
        .getByTestId('sync-removal-remove')
        .waitFor({ timeout: 10_000 });
      await expect(page.getByTestId('history-written-Contact')).toBeVisible();

      await expectReadable(page, theme);
    });

    test('Sync history detail of a run whose price books matched the standard one, apart from the refusals', async ({
      page,
    }) => {
      const result = {
        configId: 'cfg-axe',
        operationId: 'run-axe',
        status: 'partial',
        objectResults: [
          {
            objectApiName: 'Pricebook2',
            operation: 'insert',
            processed: 1,
            success: 1,
            failed: 0,
            skipped: 0,
            conflictCount: 0,
            errors: [],
            standardPricebookMatched: true,
          },
          {
            objectApiName: 'PricebookEntry',
            operation: 'insert',
            processed: 2,
            success: 1,
            failed: 1,
            skipped: 0,
            conflictCount: 0,
            errors: ['STANDARD_PRICE_NOT_DEFINED: No standard price defined for this product'],
          },
        ],
        totalProcessed: 3,
        totalSuccess: 2,
        totalFailed: 1,
        totalSkipped: 0,
        duration: 900,
        timestamp: '2026-10-13T10:00:00.000Z',
      };
      const entry = {
        id: 'h-axe',
        configSnapshot: {
          id: 'cfg-axe',
          name: 'Catalog',
          sourceOrgId: DEV_SANDBOX.id,
          targetOrgId: QA_SANDBOX.id,
          direction: 'source_to_target',
          mode: 'full',
          conflictStrategy: 'source_wins',
          objects: [],
          enableRollback: false,
          createdAt: '2026-10-13T09:00:00.000Z',
          updatedAt: '2026-10-13T09:00:00.000Z',
        },
        result,
        startTime: '2026-10-13T09:59:59.000Z',
        endTime: '2026-10-13T10:00:00.000Z',
        triggeredBy: 'manual',
      };
      await openSyncExecuteStep(bridge, page, theme);
      await page.getByTestId('tab-history').click();
      await bridge.respondToNext('sync:history:list', 'sync:history:list:response', {
        entries: [entry],
      });
      await page.getByTestId('table-row-0').click();
      await bridge.respondToNext('sync:history:detail', 'sync:history:detail:response', {
        entry,
      });
      await expect(page.getByTestId('history-pricebook-Pricebook2')).toHaveText(
        "Standard price book: matched to the target org's, never written.",
      );
      await expect(page.getByTestId('sync-history-errors-Pricebook2')).toHaveCount(0);

      await expectReadable(page, theme);
    });

    test('Sync review listing each object in the order the run writes it, a delete among them, of a configuration not saved', async ({
      page,
    }) => {
      await openSyncExecuteStep(
        bridge,
        page,
        theme,
        {
          currentStep: 3,
          direction: 'source_to_target',
          conflictStrategy: 'source_wins',
          objectEntries: [
            {
              objectApiName: 'Case',
              operation: 'insert',
              externalIdField: '',
              batchSize: 200,
              where: '',
            },
            {
              objectApiName: 'Contact',
              operation: 'upsert',
              externalIdField: 'Legacy_Key__c',
              batchSize: 200,
              where: '',
            },
            {
              objectApiName: 'Lead',
              operation: 'delete',
              externalIdField: '',
              batchSize: 200,
              where: '',
            },
          ],
        },
        'sync-step-review',
      );
      await bridge.waitForMessage('sync:write-order', { timeout: 10_000 });
      await answerAll(page, 'sync:write-order', 'sync:write-order:response', {
        order: {
          objects: ['Contact', 'Case', 'Lead'],
          moved: [{ objectApiName: 'Case', after: 'Contact', field: 'ContactId' }],
          cycles: [],
        },
      });
      await expect(page.getByTestId('sync-review-object-Case')).toContainText(
        'Written after Contact, which its ContactId names.',
      );
      await expect(page.getByTestId('sync-review-inserts')).toBeVisible();
      // The upsert's records written over are kept first, and a removal puts them back.
      await expect(page.getByTestId('sync-review-overwrites')).toBeVisible();

      await expectReadable(page, theme);
    });

    test('Sync review naming the configuration it saves, numbered past a name taken, then refused one another has', async ({
      page,
    }) => {
      await openSyncExecuteStep(
        bridge,
        page,
        theme,
        { currentStep: 3, direction: 'source_to_target', conflictStrategy: 'source_wins' },
        'sync-step-review',
      );
      await bridge.waitForMessage('sync:config:list', { timeout: 10_000 });
      await answerAll(page, 'sync:config:list', 'sync:config:list:response', {
        configs: [
          {
            id: 'cfg-pair',
            name: 'DevSandbox → QASandbox',
            description: '',
            updatedAt: '2026-10-01T09:00:00.000Z',
          },
          {
            id: 'cfg-nightly',
            name: 'Nightly accounts',
            description: '',
            updatedAt: '2026-10-02T09:00:00.000Z',
          },
        ],
      });
      const name = page.getByLabel('Name of the Sync configuration');
      await expect(name).toHaveValue('DevSandbox → QASandbox (2)');
      await expect(page.getByTestId('sync-save-config')).toHaveText('Save as a Sync configuration');
      await expectReadable(page, theme);

      await name.fill('Nightly accounts');
      await page.getByTestId('sync-save-config').click();
      const save = await bridge.waitForMessage('sync:config:save', { timeout: 10_000 });
      const sent = (save.payload as { config: { id: string; name: string } }).config;
      expect(sent.name).toBe('Nightly accounts');
      await bridge.respond(
        'sync:config:save:response',
        { success: false, id: sent.id, code: 'DUPLICATE_NAME' },
        String(save.id),
      );
      await expect(page.getByTestId('sync-step-review').getByRole('alert')).toHaveText(
        'A saved Sync configuration is already named “Nightly accounts”. Pick another name: nothing was saved.',
      );
      await expect(page.getByTestId('sync-config-saved')).toHaveCount(0);

      await expectReadable(page, theme);
    });

    test('Sync results of a simulation measured before its first write, past the daily emails, with records an earlier run copied', async ({
      page,
    }) => {
      await openSyncExecuteStep(bridge, page, theme);
      await page.getByTestId('sync-simulate').click();
      await bridge.respondToNext('sync:simulate', 'sync:simulate:response', {
        configId: 'cfg-axe',
        operationId: 'sim-axe',
        direction: 'source_to_target',
        conflictStrategy: 'source_wins',
        objects: [
          {
            objectApiName: 'Account',
            operation: 'insert',
            read: 5,
            insert: 3,
            update: 0,
            delete: 0,
            skipped: 2,
            refused: 0,
            conflicts: 0,
            conflictFields: [],
            notes: [],
            alreadyCopied: 2,
          },
          {
            objectApiName: 'Contact',
            operation: 'insert',
            read: 30,
            insert: 30,
            update: 0,
            delete: 0,
            skipped: 0,
            refused: 0,
            conflicts: 0,
            conflictFields: [],
            notes: [],
          },
        ],
        duration: 840,
        timestamp: '2026-10-21T09:00:00.000Z',
        writeOrder: {
          objects: ['Account', 'Contact'],
          moved: [{ objectApiName: 'Contact', after: 'Account', field: 'AccountId' }],
          cycles: [],
        },
        writeCheck: {
          objects: [
            { objectApiName: 'Contact', rows: 30 },
            { objectApiName: 'Account', rows: 3 },
          ],
          total: 33,
          alreadyCopied: 2,
          overwrites: 3,
          storage: { verdict: 'near', estimateMB: 0.07, maxMB: 5, remainingMB: 0.08 },
          emails: [
            {
              limit: 'SingleEmail',
              emails: 90,
              verdict: 'exceeds',
              remaining: 15,
              max: 15,
              alertsCounted: true,
              objects: [{ objectApiName: 'Contact', perRecord: 3 }],
            },
          ],
          unwritable: [{ objectApiName: 'Case', rows: 120, why: 'notCreateable' }],
          apiRequests: { verdict: 'near', estimate: 15, remaining: 900, max: 15_000 },
          verdict: 'asks',
        },
      });
      await page.getByTestId('sync-write-check').waitFor({ timeout: 10_000 });
      await expect(page.getByTestId('sync-simulation-copied-Account')).toBeVisible();
      await expect(page.getByTestId('sync-write-check-overwrites')).toBeVisible();
      await expect(page.getByTestId('sync-write-check-unwritable-Case')).toBeVisible();
      await expect(page.getByTestId('sync-write-check-api')).toBeVisible();

      await expectReadable(page, theme);
    });

    test('Sync results of a run that left records an earlier run of its configuration copied', async ({
      page,
    }) => {
      await openSyncExecuteStep(bridge, page, theme);
      await page.getByTestId('sync-run').click();
      await bridge.respondToNext('sync:execute', 'sync:execute:response', {
        configId: 'cfg-axe',
        operationId: 'run-axe',
        status: 'success',
        objectResults: [
          {
            objectApiName: 'Account',
            operation: 'upsert',
            processed: 1,
            success: 1,
            failed: 0,
            skipped: 2,
            conflictCount: 0,
            errors: [],
            alreadyCopied: 2,
          },
        ],
        totalProcessed: 1,
        totalSuccess: 1,
        totalFailed: 0,
        totalSkipped: 2,
        duration: 900,
        timestamp: '2026-10-21T10:00:00.000Z',
      });
      await page.getByTestId('sync-result-copied-Account').waitFor({ timeout: 10_000 });

      await expectReadable(page, theme);
    });

    test('Quick Sync preview saying what the last sync between the two orgs left in the target', async ({
      page,
    }) => {
      await bridge.setup(page);
      await paintHostTheme(page, theme);
      await page.addInitScript(
        (args: { source: string; target: string }) => {
          const host = window as unknown as {
            acquireVsCodeApi: () => { setState: (state: unknown) => void };
            __SANDFORGE_MODULE__?: string;
          };
          host.acquireVsCodeApi().setState({
            quickSyncDraft: {
              sourceOrgId: args.source,
              targetOrgId: args.target,
              selectedObjects: ['Contact'],
              parentObjects: ['Account'],
            },
            quickSyncStep: 'preview',
            quickSyncPreview: {
              objects: [
                {
                  objectApiName: 'Account',
                  recordCount: 2,
                  estimatedApiCalls: 1,
                  isParentDependency: true,
                },
                {
                  objectApiName: 'Contact',
                  recordCount: 30,
                  estimatedApiCalls: 1,
                  isParentDependency: false,
                },
              ],
              totalRecords: 32,
              totalApiCalls: 2,
              estimatedDurationSec: 2,
            },
          });
          host.__SANDFORGE_MODULE__ = 'sync';
        },
        { source: DEV_SANDBOX.id, target: QA_SANDBOX.id },
      );
      await page.goto('/');
      await bridge.seedOrgs(MOCK_ORGS);
      await page.getByTestId('quick-sync-start-btn').click();
      await bridge.waitForMessage('sync:earlier-copies', { timeout: 10_000 });
      await answerAll(page, 'sync:earlier-copies', 'sync:earlier-copies:response', {
        copies: {
          leftAsIs: false,
          run: {
            runId: 'run-axe',
            configName: 'Quick Sync',
            startedAt: '2026-10-14T08:00:00.000Z',
          },
          objects: [
            { objectApiName: 'Account', count: 2 },
            { objectApiName: 'Contact', count: 30 },
          ],
        },
      });
      await page.getByTestId('quick-sync-earlier-copies').waitFor({ timeout: 10_000 });

      await expectReadable(page, theme);
    });

    test('Quick Sync preview naming its two orgs, in the header too while the wizard’s draft is on the other way round', async ({
      page,
    }) => {
      await bridge.setup(page);
      await paintHostTheme(page, theme);
      await page.addInitScript(
        (args: { source: string; target: string }) => {
          const host = window as unknown as {
            acquireVsCodeApi: () => { setState: (state: unknown) => void };
            __SANDFORGE_MODULE__?: string;
          };
          host.acquireVsCodeApi().setState({
            // The wizard's draft left from the target to the source...
            syncDraft: {
              currentStep: 0,
              direction: 'source_to_target',
              mode: 'full',
              conflictStrategy: 'source_wins',
              sourceOrgId: args.target,
              targetOrgId: args.source,
              objectEntries: [],
              mappingsByObject: {},
              transforms: [],
            },
            // ...and Quick Sync on its preview from the source to the target.
            quickSyncDraft: {
              sourceOrgId: args.source,
              targetOrgId: args.target,
              selectedObjects: ['Contact', 'Account'],
              parentObjects: ['Account'],
            },
            quickSyncStep: 'preview',
            quickSyncPreview: {
              objects: [
                {
                  objectApiName: 'Account',
                  recordCount: 2,
                  estimatedApiCalls: 1,
                  isParentDependency: true,
                },
                {
                  objectApiName: 'Contact',
                  recordCount: 30,
                  estimatedApiCalls: 1,
                  isParentDependency: false,
                },
              ],
              totalRecords: 32,
              totalApiCalls: 2,
              estimatedDurationSec: 2,
            },
          });
          host.__SANDFORGE_MODULE__ = 'sync';
        },
        { source: DEV_SANDBOX.id, target: QA_SANDBOX.id },
      );
      await page.goto('/');
      await bridge.seedOrgs(MOCK_ORGS);
      const header = page.getByTestId('org-ribbon').locator('[data-testid$="-name"]');
      await expect(header).toHaveText([QA_SANDBOX.alias, DEV_SANDBOX.alias]);
      // One way into Quick Sync on the first step.
      await expect(page.getByTestId('quick-sync-card')).toHaveCount(1);
      await expect(page.getByTestId('guided-first-step-card')).toHaveCount(0);

      await page.getByTestId('quick-sync-start-btn').click();
      await page.getByTestId('quick-sync-preview-step').waitFor({ timeout: 10_000 });
      await expect(header).toHaveText([DEV_SANDBOX.alias, QA_SANDBOX.alias]);
      // Named once, by the ribbon: the preview drew two badges under it.
      await expect(page.getByTestId('quick-sync-preview-orgs')).toHaveCount(0);
      await expect(
        page.getByTestId('quick-sync-preview-step').getByTestId('org-badge-alias'),
      ).toHaveCount(0);
      await expect(page.getByTestId('quick-sync-inserts-note')).toHaveText(
        'Inserts every record; emails and phone numbers are neutralized.',
      );
      await expect(page.getByTestId('quick-sync-go-btn')).toHaveText(
        `Sync into ${QA_SANDBOX.alias}`,
      );

      await expectReadable(page, theme);

      // Back to the objects, then to the orgs: nothing picked is lost, and
      // each object's remove button is drawn.
      await page.getByTestId('quick-sync-preview-back').click();
      await page.getByTestId('quick-sync-object-step').waitFor({ timeout: 10_000 });
      await page.getByTestId('quick-sync-object-back').click();
      await page.getByTestId('quick-sync-org-step').waitFor({ timeout: 10_000 });
      await expect(page.getByTestId('quick-sync-source-select')).toHaveValue(DEV_SANDBOX.id);
      await expect(page.getByTestId('quick-sync-target-select')).toHaveValue(QA_SANDBOX.id);
      await page.getByTestId('quick-sync-org-next').click();
      await page.getByTestId('quick-sync-object-step').waitFor({ timeout: 10_000 });
      await expect(
        page
          .getByRole('button', { name: 'Remove Contact' })
          .locator('svg[data-testid="icon-close"]'),
      ).toHaveCount(1);
      await expect(page.getByRole('button', { name: 'Remove Account' })).toBeVisible();

      await expectReadable(page, theme);
    });

    test('Sync history detail saying, before Run again, what the last run between the orgs left', async ({
      page,
    }) => {
      const result = {
        configId: 'cfg-axe-unsaved',
        operationId: 'run-axe',
        status: 'success',
        objectResults: [
          {
            objectApiName: 'Account',
            operation: 'insert',
            processed: 3,
            success: 3,
            failed: 0,
            skipped: 2,
            conflictCount: 0,
            errors: [],
            alreadyCopied: 2,
          },
        ],
        totalProcessed: 3,
        totalSuccess: 3,
        totalFailed: 0,
        totalSkipped: 2,
        duration: 900,
        timestamp: '2026-10-21T10:00:00.000Z',
      };
      const entry = {
        id: 'h-axe-copies',
        configSnapshot: {
          id: 'cfg-axe-unsaved',
          name: 'Accounts',
          sourceOrgId: DEV_SANDBOX.id,
          targetOrgId: QA_SANDBOX.id,
          direction: 'source_to_target',
          mode: 'full',
          conflictStrategy: 'source_wins',
          objects: [
            {
              objectApiName: 'Account',
              operation: 'insert',
              fieldMappings: [],
              transformRules: [],
              excludedFields: [],
              addOnFields: [],
              batchSize: 200,
              insertOrder: 0,
            },
          ],
          enableRollback: false,
          createdAt: '2026-10-21T09:00:00.000Z',
          updatedAt: '2026-10-21T09:00:00.000Z',
        },
        result,
        startTime: '2026-10-21T09:59:59.000Z',
        endTime: '2026-10-21T10:00:00.000Z',
        triggeredBy: 'manual',
      };
      await openSyncExecuteStep(bridge, page, theme);
      await page.getByTestId('tab-history').click();
      await bridge.respondToNext('sync:history:list', 'sync:history:list:response', {
        entries: [entry],
      });
      await page.getByTestId('table-row-0').click();
      await bridge.respondToNext('sync:history:detail', 'sync:history:detail:response', {
        entry,
      });
      await bridge.waitForMessage('sync:earlier-copies', { timeout: 10_000 });
      await answerAll(page, 'sync:earlier-copies', 'sync:earlier-copies:response', {
        copies: {
          leftAsIs: false,
          run: { runId: 'run-axe', configName: 'Accounts', startedAt: '2026-10-21T09:59:59.000Z' },
          objects: [{ objectApiName: 'Account', count: 3 }],
          unread: 'INVALID_SESSION_ID',
        },
      });
      await page.getByTestId('history-earlier-copies').waitFor({ timeout: 10_000 });
      await expect(page.getByTestId('history-copied-Account')).toBeVisible();

      await expectReadable(page, theme);
    });

    test('Sync first step copying files, with its two caps', async ({ page }) => {
      await openSyncExecuteStep(
        bridge,
        page,
        theme,
        { currentStep: 0, files: { maxFileSizeMB: 10, maxRunMB: 100 } },
        'sync-files-settings',
      );
      await page.getByTestId('sync-files-max-run').waitFor({ timeout: 10_000 });

      await expectReadable(page, theme);
    });

    test('Sync transforms step: a rule on one field of the object, one saved before rules named a field with its field to pick, and the next one being added', async ({
      page,
    }) => {
      await openSyncExecuteStep(
        bridge,
        page,
        theme,
        {
          currentStep: 2,
          direction: 'source_to_target',
          conflictStrategy: 'source_wins',
          objectEntries: [
            {
              objectApiName: 'Account',
              operation: 'upsert',
              externalIdField: 'Legacy_Key__c',
              batchSize: 200,
              where: '',
            },
            {
              objectApiName: 'Contact',
              operation: 'insert',
              externalIdField: '',
              batchSize: 200,
              where: '',
            },
          ],
          transforms: [
            {
              type: 'prefix',
              field: 'Description',
              objectApiName: 'Account',
              config: { prefix: 'QA-' },
            },
            { type: 'trim', config: {} },
          ],
        },
        'transform-builder',
      );
      await bridge.waitForMessage('sync:describe-fields', { timeout: 10_000 });
      await answerAll(page, 'sync:describe-fields', 'sync:describe-fields:response', {
        objectApiName: 'Account',
        sourceFields: [],
        targetFields: [
          { apiName: 'Name', label: 'Account Name', type: 'string' },
          { apiName: 'Description', label: 'Description', type: 'textarea' },
          { apiName: 'Legacy_Key__c', label: 'Legacy Key', type: 'string' },
        ],
      });
      await page.getByTestId('add-transform-field').selectOption('Name');
      await expect(page.getByTestId('transform-1-pick-field')).toBeEnabled();
      await expect(page.getByTestId('transform-needs-field')).toBeVisible();

      await expectReadable(page, theme);
    });

    test('Sync execute step held by a rule that names no field, with why beside Simulate and Run', async ({
      page,
    }) => {
      await openSyncExecuteStep(bridge, page, theme, {
        transforms: [{ type: 'uppercase', config: {} }],
      });
      await page.getByTestId('sync-transforms-need-field').waitFor({ timeout: 10_000 });
      await expect(page.getByTestId('sync-run')).toBeDisabled();
      await expect(page.getByTestId('sync-simulate')).toBeDisabled();

      await expectReadable(page, theme);
    });

    test('Sync results of a run that copied files, some skipped past the caps and one failed', async ({
      page,
    }) => {
      // Not saved: the step says so, and Run waits for the save.
      await openSyncExecuteStep(bridge, page, theme, {
        files: { maxFileSizeMB: 10, maxRunMB: 100 },
      });
      await page.getByTestId('sync-files-needs-save').waitFor({ timeout: 10_000 });
      await expect(page.getByTestId('sync-run')).toBeDisabled();
      await expectReadable(page, theme);
      await saveSyncConfigFromExecuteStep(bridge, page);
      await page.getByTestId('sync-run').click();
      await bridge.respondToNext('sync:execute', 'sync:execute:response', {
        configId: 'cfg-axe',
        operationId: 'run-axe',
        status: 'partial',
        objectResults: [
          {
            objectApiName: 'Account',
            operation: 'upsert',
            processed: 3,
            success: 3,
            failed: 0,
            skipped: 0,
            conflictCount: 0,
            errors: ['ContentDocument: Report (4 B): STORAGE_LIMIT_EXCEEDED'],
            files: {
              copied: 2,
              versions: 1,
              bytes: 1_258_291,
              links: 1,
              unchanged: 1,
              tooLarge: 1,
              pastRunCap: 2,
              external: 0,
              recordNotWritten: 1,
              failed: 1,
            },
          },
        ],
        totalProcessed: 3,
        totalSuccess: 3,
        totalFailed: 0,
        totalSkipped: 0,
        duration: 900,
        timestamp: '2026-10-13T10:00:00.000Z',
      });
      await page.getByTestId('sync-result-files-Account').waitFor({ timeout: 10_000 });

      await expectReadable(page, theme);
    });

    test('Sync simulation whose files would not fit in the target', async ({ page }) => {
      await openSyncExecuteStep(bridge, page, theme, {
        files: { maxFileSizeMB: 10, maxRunMB: 100 },
      });
      await saveSyncConfigFromExecuteStep(bridge, page);
      await page.getByTestId('sync-simulate').click();
      await bridge.respondToNext('sync:simulate', 'sync:simulate:response', {
        configId: 'cfg-axe',
        operationId: 'sim-axe',
        direction: 'bidirectional',
        conflictStrategy: 'target_wins',
        objects: [
          {
            objectApiName: 'Account',
            operation: 'upsert',
            read: 3,
            insert: 3,
            update: 0,
            delete: 0,
            skipped: 0,
            refused: 0,
            conflicts: 0,
            conflictFields: [],
            notes: [],
            files: {
              copied: 3,
              versions: 0,
              bytes: 3 * 1_048_576,
              links: 0,
              unchanged: 0,
              tooLarge: 0,
              pastRunCap: 0,
              external: 0,
              recordNotWritten: 0,
              failed: 0,
            },
          },
        ],
        files: { remainingBytes: 1_048_576, plannedBytes: 3 * 1_048_576, shortfall: 'no room' },
        duration: 900,
        timestamp: '2026-10-13T10:00:00.000Z',
      });
      await page.getByTestId('sync-simulation-files-storage').waitFor({ timeout: 10_000 });

      await expectReadable(page, theme);
    });

    test('Sync run paused from its page, with Resume and Cancel', async ({ page }) => {
      await openSyncExecuteStep(bridge, page, theme);
      await page.getByTestId('sync-run').click();
      const run = await bridge.waitForMessage('sync:execute', { timeout: 10_000 });
      await page.getByTestId('sync-pause').click();
      await bridge.respondToNext('sync:pause', 'sync:pause:response', {
        success: true,
        operationId: run.id,
        paused: true,
      });
      await page.getByTestId('sync-resume').waitFor({ timeout: 10_000 });

      await expectReadable(page, theme);
    });

    test('DataOps template editor over a Constant and a Truncate, with their settings', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'dataops', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await page.getByTestId('dataops-page').waitFor({ timeout: 10_000 });
      await bridge.waitForMessage('dataops:anonymization-templates', { timeout: 10_000 });
      await answerAll(
        page,
        'dataops:anonymization-templates',
        'dataops:anonymization-templates:response',
        {
          templates: [
            {
              id: 'tpl-scrub',
              name: 'Sandbox Data Scrub',
              description: 'Mask all PII for safe development use.',
              complianceFramework: 'custom',
              rules: [
                {
                  fieldPattern: 'Account.Website',
                  ruleType: 'constant',
                  description: '',
                  config: { constantValue: 'https://example.com' },
                },
                {
                  fieldPattern: 'Contact.MailingPostalCode',
                  ruleType: 'truncate',
                  description: '',
                  config: { truncateLength: 3, truncateKeep: 'first' },
                },
                { fieldPattern: 'Contact.FirstName', ruleType: 'fake', description: '' },
              ],
            },
          ],
        },
      );
      await page.getByTestId('page-tab-anonymize').click();
      await page.getByTestId('template-select').selectOption('tpl-scrub');
      await page.getByTestId('create-template-btn').click();
      // Each setting carried over from the template it starts from.
      await expect(page.getByTestId('template-rule-constant-0')).toHaveValue('https://example.com');
      await expect(page.getByTestId('template-rule-truncate-length-1')).toHaveValue('3');
      // A name taken and a Constant with no value: both reasons are on screen.
      await page.getByTestId('template-name-input').fill('Sandbox Data Scrub');
      await page.getByTestId('template-rule-constant-0').fill('');
      await expect(page.getByTestId('template-name-taken')).toBeVisible();
      await expect(page.getByTestId('template-rule-0')).toContainText('needs the value it writes');

      await expectReadable(page, theme);
    });

    test('DataOps template the user saved, with its delete', async ({ page }) => {
      await openPanel(bridge, page, 'dataops', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await page.getByTestId('dataops-page').waitFor({ timeout: 10_000 });
      await bridge.waitForMessage('dataops:anonymization-templates', { timeout: 10_000 });
      await answerAll(
        page,
        'dataops:anonymization-templates',
        'dataops:anonymization-templates:response',
        {
          templates: [
            {
              id: 'tpl-saved-1',
              name: 'Support desk',
              description: '',
              complianceFramework: 'custom',
              rules: [{ fieldPattern: 'Case.SuppliedEmail', ruleType: 'nullify', description: '' }],
              saved: true,
            },
          ],
        },
      );
      await page.getByTestId('page-tab-anonymize').click();
      await page.getByTestId('template-select').selectOption('tpl-saved-1');
      // Preview beside Apply, live: one sat there disabled, under "Coming soon".
      await expect(page.getByTestId('apply-btn')).toBeVisible();
      await expect(page.getByTestId('preview-btn')).toBeEnabled();
      await expect(page.getByTestId('anonymize-panel')).not.toContainText('Coming soon');
      await page.getByTestId('delete-template-btn').click();
      await expect(page.getByTestId('delete-template-question')).toBeVisible();

      await expectReadable(page, theme);
    });

    test('DataOps emptying sections and a preview of objects, each text against the theme', async ({
      page,
    }) => {
      await openEmptying(bridge, page, theme);
      await page.getByTestId('empty-objects-not-pickable').locator('summary').click();
      await expectReadable(page, theme, '[data-testid="empty-panel"]');
      await answerEmptyPreview(page, 'objects', objectsPreview());
      await toMiddle(page, 'empty-preview');
      await expectReadable(page, theme, '[data-testid="empty-preview"]');
    });

    test('DataOps backups a cap stopped short, on Backups, in the restore question and the restore check', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'dataops', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await page.getByTestId('dataops-page').waitFor({ timeout: 10_000 });
      await bridge.waitForMessage('backup:list', { timeout: 10_000 });
      await answerAll(page, 'backup:list', 'backup:list:result', {
        backups: [
          {
            operationId: 'bk-cap',
            orgId: MOCK_ORGS[0].id,
            timestamp: '2026-10-01T10:00:00.000Z',
            totalRecords: 1_000,
            totalSize: 0,
            status: 'completed',
            partial: true,
            objectResults: [
              {
                objectApiName: 'Contact',
                recordCount: 700,
                orgCount: 1_234,
                truncated: true,
                stoppedAt: 'cap',
              },
              {
                objectApiName: 'Lead',
                recordCount: 300,
                orgCount: 900,
                truncated: true,
                stoppedAt: 'failure',
              },
            ],
          },
        ],
      });
      await bridge.waitForMessage('dataops:anonymization-templates', { timeout: 10_000 });
      await answerAll(
        page,
        'dataops:anonymization-templates',
        'dataops:anonymization-templates:response',
        {
          templates: [
            {
              id: 'tpl-gdpr',
              name: 'GDPR Standard',
              description: 'Mask the people.',
              complianceFramework: 'gdpr',
              rules: [
                { fieldPattern: 'Contact.Email', ruleType: 'hash', description: '' },
                { fieldPattern: 'Lead.Email', ruleType: 'hash', description: '' },
              ],
            },
          ],
        },
      );
      await page.getByTestId('page-tab-backup').click();
      await expect(page.getByTestId('backup-partial-bk-cap')).toContainText('stopped at the cap');
      await expect(page.getByTestId('backup-partial-bk-cap')).toContainText('the read failed');
      // Marked Partial in amber, not a green "completed"; and a checkpoint
      // offered as the way back from a run on any object.
      await expect(page.getByTestId('backup-status-bk-cap')).toHaveText('Partial');
      await expect(page.getByTestId('backup-checkpoint')).toBeVisible();
      await expectReadable(page, theme);

      await page.getByTestId('restore-btn-bk-cap').click();
      // Asked first, naming the org and what each object holds, with the
      // choice to write every row back.
      await expect(page.getByTestId('restore-confirm-objects')).toContainText(
        'Contact: 700 records',
      );
      await expect(page.getByRole('dialog').getByTestId('restore-rewrite-all')).toBeVisible();
      await nothingFires(page);
      await expectReadable(page, theme);
      await page.getByTestId('danger-confirm-btn').click();
      await bridge.waitForMessage('dataops:rollback', { timeout: 10_000 });
      await answerAll(page, 'dataops:rollback', 'dataops:rollback:response', {
        operationId: 'bk-cap',
        status: 'success',
        message: "Rollback completed: 3 records restored; 997 already held the backup's values",
        totalRestored: 3,
        totalFailed: 0,
        totalUnchanged: 997,
      });
      await expect(page.getByTestId('restore-result')).toContainText('997');
      await expectReadable(page, theme);

      await page.getByTestId('page-tab-anonymize').click();
      await page.getByTestId('template-select').selectOption('tpl-gdpr');
      await bridge.waitForMessage('dataops:anonymize:coverage', { timeout: 10_000 });
      await answerAll(page, 'dataops:anonymize:coverage', 'dataops:anonymize:coverage:response', {
        templateId: 'tpl-gdpr',
        backup: { operationId: 'bk-cap', timestamp: '2026-10-01T10:00:00.000Z' },
        objects: [
          {
            objectApiName: 'Contact',
            count: 1_234,
            backedUp: 700,
            truncated: true,
            stoppedAt: 'cap',
          },
          {
            objectApiName: 'Lead',
            count: 900,
            backedUp: 300,
            truncated: true,
            stoppedAt: 'failure',
          },
        ],
      });
      await expect(page.getByTestId('restore-coverage-cap')).toBeVisible();
      await expectReadable(page, theme);
    });

    test('DataOps Anonymize preview, each original beside its masked value', async ({ page }) => {
      await openPanel(bridge, page, 'dataops', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await page.getByTestId('dataops-page').waitFor({ timeout: 10_000 });
      await bridge.waitForMessage('dataops:anonymization-templates', { timeout: 10_000 });
      await answerAll(
        page,
        'dataops:anonymization-templates',
        'dataops:anonymization-templates:response',
        {
          templates: [
            {
              id: 'tpl-gdpr',
              name: 'GDPR Standard',
              description: 'Mask the people.',
              complianceFramework: 'gdpr',
              rules: [
                { fieldPattern: 'Contact.Email', ruleType: 'hash', description: '' },
                { fieldPattern: 'Contact.Phone', ruleType: 'mask', description: '' },
                { fieldPattern: 'Lead.Email', ruleType: 'hash', description: '' },
              ],
            },
          ],
        },
      );
      await page.getByTestId('page-tab-anonymize').click();
      await page.getByTestId('template-select').selectOption('tpl-gdpr');
      await page.getByTestId('preview-btn').click();
      await bridge.waitForMessage('dataops:anonymize:preview', { timeout: 10_000 });
      await answerAll(page, 'dataops:anonymize:preview', 'dataops:anonymize:preview:response', {
        templateId: 'tpl-gdpr',
        objects: [
          {
            objectApiName: 'Contact',
            fields: ['Email', 'Phone'],
            rows: [
              {
                id: '003000000000001',
                before: { Email: 'ada@example.org', Phone: '+1 415 555 0142' },
                after: {
                  Email: 'sha256-0123456789abcdef0123456789abcdef@example.invalid',
                  Phone: '***********0142',
                },
              },
              {
                id: '003000000000002',
                before: { Email: null, Phone: '+1 415 555 0199' },
                after: { Email: null, Phone: '***********0199' },
              },
            ],
          },
          { objectApiName: 'Lead', fields: [], rows: [], error: 'INVALID_TYPE: Lead' },
        ],
        fieldsNotFound: [{ objectApiName: 'Contact', fieldApiName: 'Loyalty__c' }],
      });
      await expect(page.getByTestId('preview-object-Contact')).toContainText('ada@example.org');
      await expect(page.getByTestId('preview-object-Lead')).toContainText('Not read');
      await expect(page.getByTestId('preview-fields-not-found')).toContainText('Loyalty__c');

      await expectReadable(page, theme);

      // Said again where Apply is confirmed: the run is refused, and masks nothing.
      await page.getByTestId('apply-btn').click();
      await expect(page.getByTestId('confirm-fields-not-found')).toContainText(
        'Apply will be refused',
      );
      await expectReadable(page, theme);
    });

    test('DataOps Backups deleting a backup, and every backup of the org, each asked first', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'dataops', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await page.getByTestId('dataops-page').waitFor({ timeout: 10_000 });
      await bridge.waitForMessage('backup:list', { timeout: 10_000 });
      await answerAll(page, 'backup:list', 'backup:list:result', {
        backups: [
          {
            operationId: 'bk-1',
            orgId: MOCK_ORGS[0].id,
            timestamp: '2026-10-01T10:00:00.000Z',
            totalRecords: 120,
            totalSize: 0,
            status: 'completed',
            objectResults: [{ objectApiName: 'Contact', recordCount: 120, truncated: false }],
          },
          {
            operationId: 'bk-2',
            orgId: MOCK_ORGS[0].id,
            timestamp: '2026-10-02T10:00:00.000Z',
            totalRecords: 80,
            totalSize: 0,
            status: 'completed',
            objectResults: [{ objectApiName: 'Lead', recordCount: 80, truncated: false }],
          },
        ],
      });
      await answerAll(
        page,
        'dataops:anonymization-templates',
        'dataops:anonymization-templates:response',
        { templates: [] },
      );
      await page.getByTestId('page-tab-backup').click();
      await page.getByTestId('delete-backup-btn-bk-1').click();
      await expect(page.getByTestId('delete-backup-question')).toBeVisible();
      await expectReadable(page, theme);

      await page.getByTestId('delete-backup-cancel').click();
      await page.getByTestId('delete-all-backups-btn').click();
      await expect(page.getByTestId('delete-backup-question')).toContainText('2 backups');
      await expectReadable(page, theme);
    });

    test('DataOps Backups of an org with no backup, offering to take one', async ({ page }) => {
      await openPanel(bridge, page, 'dataops', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await page.getByTestId('dataops-page').waitFor({ timeout: 10_000 });
      await bridge.waitForMessage('backup:list', { timeout: 10_000 });
      await answerAll(page, 'backup:list', 'backup:list:result', { backups: [] });
      await answerAll(
        page,
        'dataops:anonymization-templates',
        'dataops:anonymization-templates:response',
        { templates: [] },
      );
      await page.getByTestId('page-tab-backup').click();
      await expect(page.getByTestId('backup-panel')).toContainText(
        `No backup of ${MOCK_ORGS[0].alias} yet`,
      );
      await expect(page.getByTestId('empty-action-button')).toHaveText('Create a backup');
      await expectReadable(page, theme);
    });

    test('DataOps Backups read again once a backup is deleted, its list kept and said busy', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'dataops', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await page.getByTestId('dataops-page').waitFor({ timeout: 10_000 });
      await bridge.waitForMessage('backup:list', { timeout: 10_000 });
      const backup = (operationId: string, day: number, objectApiName: string) => ({
        operationId,
        orgId: MOCK_ORGS[0].id,
        timestamp: `2026-10-0${day}T10:00:00.000Z`,
        totalRecords: 100,
        totalSize: 0,
        status: 'completed',
        objectResults: [{ objectApiName, recordCount: 100, truncated: false }],
      });
      await answerAll(page, 'backup:list', 'backup:list:result', {
        backups: [backup('bk-1', 1, 'Contact'), backup('bk-2', 2, 'Lead')],
      });
      await answerAll(
        page,
        'dataops:anonymization-templates',
        'dataops:anonymization-templates:response',
        { templates: [] },
      );
      await page.getByTestId('page-tab-backup').click();
      await page.getByTestId('delete-backup-btn-bk-2').click();
      await page.getByTestId('delete-backup-confirm').click();
      const deletion = await bridge.waitForMessage('backup:delete', { timeout: 10_000 });
      await sendExtensionMessage(page, {
        type: 'backup:delete:result',
        id: 'axe-backup-deleted',
        correlationId: String(deletion.id),
        payload: { orgId: MOCK_ORGS[0].id, deleted: ['bk-2'] },
      });

      // The list is read again: the panel stays, and says it is busy.
      await expect(page.getByTestId('dataops-content')).toHaveAttribute('aria-busy', 'true');
      await expect(page.getByTestId('dataops-skeleton')).toHaveCount(0);
      await expect(page.getByTestId('backup-bk-1')).toBeVisible();
      await expectReadable(page, theme);
    });

    test('DataOps Backups with the Delete that asked holding the keyboard while the deletion runs', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'dataops', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await page.getByTestId('dataops-page').waitFor({ timeout: 10_000 });
      await bridge.waitForMessage('backup:list', { timeout: 10_000 });
      await answerAll(page, 'backup:list', 'backup:list:result', {
        backups: [
          {
            operationId: 'bk-1',
            orgId: MOCK_ORGS[0].id,
            timestamp: '2026-10-01T10:00:00.000Z',
            totalRecords: 100,
            totalSize: 0,
            status: 'completed',
            objectResults: [{ objectApiName: 'Contact', recordCount: 100, truncated: false }],
          },
        ],
      });
      await answerAll(
        page,
        'dataops:anonymization-templates',
        'dataops:anonymization-templates:response',
        { templates: [] },
      );
      await page.getByTestId('page-tab-backup').click();
      const remove = page.getByTestId('delete-backup-btn-bk-1');
      await remove.click();
      await page.getByTestId('delete-backup-cancel').click();
      await expect(remove).toBeFocused();
      await expectReadable(page, theme);

      await remove.click();
      await page.getByTestId('delete-backup-confirm').click();
      await bridge.waitForMessage('backup:delete', { timeout: 10_000 });
      await expect(remove).toBeFocused();
      await expect(remove).toHaveAttribute('aria-disabled', 'true');
      await expectReadable(page, theme);
    });

    test('DataOps Backups listing the backup a Sync run kept of what it wrote over, said to be its', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'dataops', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await page.getByTestId('dataops-page').waitFor({ timeout: 10_000 });
      await bridge.waitForMessage('backup:list', { timeout: 10_000 });
      await answerAll(page, 'backup:list', 'backup:list:result', {
        backups: [
          {
            operationId: 'sync-before-run-1',
            orgId: MOCK_ORGS[0].id,
            timestamp: '2026-10-02T10:00:00.000Z',
            totalRecords: 3,
            totalSize: 0,
            status: 'completed',
            objectResults: [{ objectApiName: 'Account', recordCount: 3, truncated: false }],
            origin: 'sync',
          },
          {
            operationId: 'bk-1',
            orgId: MOCK_ORGS[0].id,
            timestamp: '2026-10-01T10:00:00.000Z',
            totalRecords: 100,
            totalSize: 0,
            status: 'completed',
            objectResults: [{ objectApiName: 'Contact', recordCount: 100, truncated: false }],
          },
        ],
      });
      await answerAll(
        page,
        'dataops:anonymization-templates',
        'dataops:anonymization-templates:response',
        { templates: [] },
      );
      await page.getByTestId('page-tab-backup').click();
      await expect(page.getByTestId('restore-sync-badge-sync-before-run-1')).toHaveText('Sync run');
      await expect(page.getByTestId('restore-sync-sync-before-run-1')).toContainText(
        'Removing that run in Sync puts them back too.',
      );
      await expect(page.getByTestId('restore-sync-bk-1')).toHaveCount(0);
      await expect(page.getByTestId('restore-btn-sync-before-run-1')).toBeVisible();
      await expectReadable(page, theme);
    });

    test('DataOps Backups verifying a masking run’s backup: values left, found elsewhere, its attestation saved', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'dataops', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await page.getByTestId('dataops-page').waitFor({ timeout: 10_000 });
      await bridge.waitForMessage('backup:list', { timeout: 10_000 });
      await answerAll(page, 'backup:list', 'backup:list:result', {
        backups: [
          {
            operationId: 'run-1-snapshot',
            orgId: MOCK_ORGS[0].id,
            timestamp: '2026-10-02T10:00:00.000Z',
            totalRecords: 3,
            totalSize: 0,
            status: 'completed',
            objectResults: [{ objectApiName: 'Contact', recordCount: 3, truncated: false }],
            masking: { templateId: 'tpl-gdpr-standard', templateName: 'GDPR Standard' },
          },
        ],
      });
      await answerAll(
        page,
        'dataops:anonymization-templates',
        'dataops:anonymization-templates:response',
        { templates: [] },
      );
      await page.getByTestId('page-tab-backup').click();
      await page.getByTestId('masking-verify-btn').click();
      await bridge.waitForMessage('dataops:anonymize:verify', { timeout: 10_000 });
      await answerAll(page, 'dataops:anonymize:verify', 'dataops:anonymize:verify:response', {
        verificationId: 'v-1',
        backupId: 'run-1-snapshot',
        from: 'snapshot',
        org: { name: 'dev1', type: 'Sandbox' },
        template: { id: 'tpl-gdpr-standard', name: 'GDPR Standard' },
        rules: [{ objectApiName: 'Contact', fieldApiName: 'Email', method: 'fake' }],
        runId: 'run-1',
        objects: [
          {
            objectApiName: 'Contact',
            kept: 3,
            verified: 2,
            gone: 1,
            notRead: 0,
            fields: [
              {
                fieldApiName: 'Email',
                method: 'fake',
                compared: 2,
                left: 1,
                asItsRuleWrites: 0,
                leftIds: ['003000000000001AAA'],
              },
            ],
            elsewhere: [
              { fieldApiName: 'Description', as: 'email', records: 1, ids: ['003000000000002AAA'] },
            ],
            textFields: 4,
          },
        ],
        totals: {
          kept: 3,
          verified: 2,
          valuesLeft: 1,
          foundElsewhere: 1,
          gone: 1,
          notRead: 0,
          notKept: 0,
          historyLeft: 2,
        },
        reads: { requests: 3, maxRequests: 1000, stoppedAtBound: false, durationMs: 1400 },
        verdict: 'left',
        verifiedAt: '2026-10-02T11:00:00.000Z',
        history: [
          { objectApiName: 'Contact', historyObject: 'ContactHistory', left: 2 },
          { objectApiName: 'Lead', notTracked: true },
        ],
      });
      await expect(page.getByTestId('masking-verify-verdict')).toContainText('Values left');
      await page.getByTestId('masking-verify-export-md').click();
      await bridge.waitForMessage('dataops:anonymize:verify:export', { timeout: 10_000 });
      await answerAll(
        page,
        'dataops:anonymize:verify:export',
        'dataops:anonymize:verify:export:response',
        {
          verificationId: 'v-1',
          format: 'markdown',
          sha256: 'ab'.repeat(32),
          saved: { status: 'saved', path: '/home/me/attestation.md' },
        },
      );
      await expect(page.getByTestId('masking-verify-exported')).toContainText('SHA-256');
      await expectReadable(page, theme);
    });

    test('DataOps Backups with a Sync run’s backup cut short, asked whether to delete it', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'dataops', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await page.getByTestId('dataops-page').waitFor({ timeout: 10_000 });
      await bridge.waitForMessage('backup:list', { timeout: 10_000 });
      await answerAll(page, 'backup:list', 'backup:list:result', {
        backups: [
          {
            operationId: 'sync-before-run-cut',
            orgId: MOCK_ORGS[0].id,
            timestamp: '2026-10-02T10:00:00.000Z',
            totalRecords: 40,
            totalSize: 0,
            status: 'completed',
            partial: true,
            objectResults: [{ objectApiName: 'Account', recordCount: 40, truncated: false }],
            origin: 'sync',
            runId: 'run-cut',
          },
        ],
      });
      await answerAll(
        page,
        'dataops:anonymization-templates',
        'dataops:anonymization-templates:response',
        { templates: [] },
      );
      await page.getByTestId('page-tab-backup').click();
      await expect(page.getByTestId('restore-sync-partial-sync-before-run-cut')).toBeVisible();
      await page.getByTestId('delete-backup-btn-sync-before-run-cut').click();
      await expect(page.getByTestId('delete-backup-question')).toContainText(
        'will no longer put these values back',
      );
      await expectReadable(page, theme);
    });

    test('DataOps restore of a Sync run’s backup that left what changed since the run as it is', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'dataops', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await page.getByTestId('dataops-page').waitFor({ timeout: 10_000 });
      await bridge.waitForMessage('backup:list', { timeout: 10_000 });
      await answerAll(page, 'backup:list', 'backup:list:result', {
        backups: [
          {
            operationId: 'sync-before-run-1',
            orgId: MOCK_ORGS[0].id,
            timestamp: '2026-10-02T10:00:00.000Z',
            totalRecords: 3,
            totalSize: 0,
            status: 'completed',
            objectResults: [{ objectApiName: 'Account', recordCount: 3, truncated: false }],
            origin: 'sync',
          },
        ],
      });
      await answerAll(
        page,
        'dataops:anonymization-templates',
        'dataops:anonymization-templates:response',
        { templates: [] },
      );
      await page.getByTestId('page-tab-backup').click();
      await page.getByTestId('restore-btn-sync-before-run-1').click();
      // Asked in the question, unticked.
      const includeChanged = page.getByTestId('restore-include-changed-sync-before-run-1');
      await expect(includeChanged).not.toBeChecked();
      await expect(
        page.getByLabel('Also restore the records changed or deleted since the run'),
      ).toBeVisible();
      // Asked first: what changed since the run is left as it is.
      await expect(page.getByRole('dialog')).toContainText(
        'those changed or deleted since the run are left as they are',
      );
      await nothingFires(page);
      await expectReadable(page, theme);
      await page.getByTestId('danger-confirm-btn').click();
      const restore = await bridge.waitForMessage('dataops:rollback', { timeout: 10_000 });
      expect(restore.payload).not.toHaveProperty('includeChanged');
      await answerAll(page, 'dataops:rollback', 'dataops:rollback:response', {
        operationId: 'sync-before-run-1',
        status: 'partial',
        message: 'Rollback completed: 2 records restored',
        totalRestored: 2,
        totalFailed: 0,
        totalUnchanged: 0,
        keptChanged: { total: 1, objects: [{ objectApiName: 'Account', count: 1 }] },
        errors: [],
      });
      await expect(page.getByTestId('restore-kept-changed')).toContainText(
        'Left as they are, changed or deleted since the Sync run: Account 1.',
      );
      await expectReadable(page, theme);
    });

    test('Monitor reading again, its Refresh holding the keyboard while it reads', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'monitor', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await bridge.waitForMessage('monitor:refresh', { timeout: 10_000 });
      await answerAll(page, 'monitor:refresh', 'monitor:data', {
        healthScore: 85,
        healthReport: null,
        jobs: [],
        limits: [{ name: 'DailyApiRequests', max: 100000, remaining: 45000, usedPercent: 55 }],
        trends: {},
        lastUpdated: '2026-03-13T11:05:00Z',
      });
      await page.getByTestId('monitor-page').waitFor({ state: 'visible', timeout: 10_000 });
      /** The texts axe leaves incomplete because something is drawn over them. */
      const overlapped = async (): Promise<string[]> =>
        (await checkAccessibility(page)).incomplete
          .filter((rule) => rule.id === 'color-contrast')
          .flatMap((rule) => rule.nodes)
          .filter((node) =>
            node.any.some(
              (check) => (check.data as { messageKey?: string } | null)?.messageKey === 'bgOverlap',
            ),
          )
          .map((node) => node.html.slice(0, 120))
          .sort();
      // The health gauge's labels sit on its drawing, read or not.
      const settled = await overlapped();
      const refresh = page.getByTestId('refresh-btn');
      const asked = (await bridge.getMessages('monitor:refresh')).length;
      await refresh.focus();
      await page.keyboard.press('Enter');
      await expect
        .poll(async () => (await bridge.getMessages('monitor:refresh')).length)
        .toBeGreaterThan(asked);

      await expect(refresh).toBeFocused();
      await expect(refresh).toHaveAttribute('aria-disabled', 'true');
      // The panels read again under a bar along their top edge, drawn as they
      // were: a veil laid over them halved the contrast of every word, which
      // axe can only leave incomplete, overlapped, and the checker below
      // measures from what lies under a text, not over it.
      await expect(page.getByTestId('panel-overlay').first()).toBeVisible();
      await expect(page.getByTestId('kpi-row').locator('xpath=..')).toHaveAttribute(
        'aria-busy',
        'true',
      );
      expect(await overlapped()).toEqual(settled);
      await expectReadable(page, theme);
    });

    test('DataOps Anonymize saying what a restore of the latest backup brings back', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'dataops', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await page.getByTestId('dataops-page').waitFor({ timeout: 10_000 });
      await bridge.waitForMessage('dataops:anonymization-templates', { timeout: 10_000 });
      await answerAll(
        page,
        'dataops:anonymization-templates',
        'dataops:anonymization-templates:response',
        {
          templates: [
            {
              id: 'tpl-gdpr',
              name: 'GDPR Standard',
              description: 'Mask the people.',
              complianceFramework: 'gdpr',
              rules: [
                { fieldPattern: 'Contact.Email', ruleType: 'hash', description: '' },
                { fieldPattern: 'Lead.Email', ruleType: 'hash', description: '' },
                { fieldPattern: 'Account.Phone', ruleType: 'mask', description: '' },
              ],
            },
          ],
        },
      );
      await page.getByTestId('page-tab-anonymize').click();
      await page.getByTestId('template-select').selectOption('tpl-gdpr');
      await bridge.waitForMessage('dataops:anonymize:coverage', { timeout: 10_000 });
      await answerAll(page, 'dataops:anonymize:coverage', 'dataops:anonymize:coverage:response', {
        templateId: 'tpl-gdpr',
        backup: { operationId: 'bk-1', timestamp: '2026-10-01T10:00:00.000Z' },
        objects: [
          { objectApiName: 'Contact', count: 30000, backedUp: 2000, truncated: true },
          { objectApiName: 'Lead', count: null, backedUp: 0, truncated: false },
          { objectApiName: 'Account', count: 120, backedUp: 120, truncated: false },
        ],
      });
      await expect(page.getByTestId('restore-coverage-shortfall')).toContainText('Contact');
      await expect(page.getByTestId('restore-coverage-Lead')).toContainText('Not counted');

      await expectReadable(page, theme);
    });

    test('DataOps Anonymize offering to resume a run, and a confirmation naming what no restore brings back', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'dataops', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await page.getByTestId('dataops-page').waitFor({ timeout: 10_000 });
      await bridge.waitForMessage('dataops:anonymization-templates', { timeout: 10_000 });
      await answerAll(
        page,
        'dataops:anonymization-templates',
        'dataops:anonymization-templates:response',
        {
          templates: [
            {
              id: 'tpl-gdpr',
              name: 'GDPR Standard',
              description: 'Mask the people.',
              complianceFramework: 'gdpr',
              rules: [
                { fieldPattern: 'Contact.Email', ruleType: 'hash', description: '' },
                { fieldPattern: 'Lead.Email', ruleType: 'hash', description: '' },
              ],
            },
          ],
        },
      );
      await page.getByTestId('page-tab-anonymize').click();
      await page.getByTestId('template-select').selectOption('tpl-gdpr');
      await bridge.waitForMessage('dataops:anonymize:coverage', { timeout: 10_000 });
      await answerAll(page, 'dataops:anonymize:coverage', 'dataops:anonymize:coverage:response', {
        templateId: 'tpl-gdpr',
        backup: { operationId: 'bk-1', timestamp: '2026-10-01T10:00:00.000Z' },
        objects: [
          { objectApiName: 'Contact', count: 1220, backedUp: 500, truncated: true },
          { objectApiName: 'Lead', count: null, backedUp: 0, truncated: false },
        ],
        checkpoint: { id: 'run-1', savedAt: '2026-10-09T10:00:00.000Z' },
      });
      await expect(page.getByTestId('resume-btn')).toBeVisible();
      await expect(page.getByTestId('resume-hint')).toContainText('stopped before the end');
      await expectReadable(page, theme);

      await page.getByTestId('resume-btn').click();
      await expect(page.getByTestId('confirm-unrestorable')).toContainText('Contact: 720 records');
      await expectReadable(page, theme);
    });

    test('Monitor predictions tile at every urgency', async ({ page }) => {
      await openPanel(bridge, page, 'monitor', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await bridge.waitForMessage('monitor:refresh', { timeout: 10_000 });
      const trend = (limitName: string, predictedTimeToLimit: number): Record<string, unknown> => ({
        limitName,
        direction: 'up',
        changePercent: 12,
        predictedTimeToLimit,
        sparklineData: [40, 45, 52],
        timestamps: ['2026-03-13T10:30:00Z', '2026-03-13T10:45:00Z', '2026-03-13T11:00:00Z'],
      });
      await answerAll(page, 'monitor:refresh', 'monitor:data', {
        healthScore: 85,
        healthReport: null,
        jobs: [],
        limits: [
          { name: 'DailyApiRequests', max: 100000, remaining: 10000, usedPercent: 90 },
          { name: 'DataStorageMB', max: 5120, remaining: 1024, usedPercent: 80 },
          { name: 'FileStorageMB', max: 5120, remaining: 3072, usedPercent: 40 },
        ],
        orgInfo: null,
        // Under 2 hours, under 12 and beyond: the three urgencies the tile colours.
        trends: {
          DailyApiRequests: trend('DailyApiRequests', 1),
          DataStorageMB: trend('DataStorageMB', 6),
          FileStorageMB: trend('FileStorageMB', 48),
        },
        lastUpdated: '2026-03-13T11:05:00Z',
      });
      const tile = page.getByTestId('predictions-tile');
      await tile.waitFor({ state: 'visible', timeout: 10_000 });
      await tile.scrollIntoViewIfNeeded();
      await expect(tile.getByTestId('prediction-time-FileStorageMB')).toHaveText('2d 0h');

      await expectReadable(page, theme);
    });

    test('Autopilot graph controls while a run is in progress', async ({ page }) => {
      await openPanel(bridge, page, 'autopilot', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await page.getByTestId('step1-connect').waitFor({ state: 'visible', timeout: 10_000 });
      await page.getByTestId('source-org-org-src-1').click();
      await page.getByTestId('target-org-org-tgt-1').click();
      await page.getByTestId('seed-wizard-next').click();
      await bridge.respondToNext('autopilot:list-objects', 'autopilot:objects-listed', {
        objects: MOCK_LISTING,
      });
      await page.getByTestId('step2-objects').waitFor({ state: 'visible', timeout: 5000 });
      await pickAutopilotObjectsAndScan(bridge, page);
      await bridge.respondToNext('autopilot:generate-plan', 'autopilot:plan-ready', {
        plan: MOCK_PLAN,
        graph: MOCK_GRAPH,
      });
      await page.getByTestId('execute-button').click();
      // `autopilot:execute` is left unanswered: the run stays in flight on the graph.
      await bridge.waitForMessage('autopilot:execute', { timeout: 10_000 });
      // The minimap is shown from the start, so its toggle is drawn pressed.
      await page.getByTestId('minimap-toggle-btn').waitFor({ state: 'visible', timeout: 10_000 });

      await expectReadable(page, theme);
    });

    test('Autopilot review saying a selected table is copied from its first records by Id, of how many', async ({
      page,
    }) => {
      // Said in the log alone, Step 4 showed 50 000 beside a count of millions.
      await openPanel(bridge, page, 'autopilot', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await page.getByTestId('step1-connect').waitFor({ state: 'visible', timeout: 10_000 });
      await page.getByTestId('source-org-org-src-1').click();
      await page.getByTestId('target-org-org-tgt-1').click();
      await page.getByTestId('seed-wizard-next').click();
      await bridge.respondToNext('autopilot:list-objects', 'autopilot:objects-listed', {
        objects: MOCK_LISTING,
      });
      await page.getByTestId('step2-objects').waitFor({ state: 'visible', timeout: 5000 });
      await pickAutopilotObjectsAndScan(bridge, page);
      await bridge.respondToNext('autopilot:generate-plan', 'autopilot:plan-ready', {
        plan: {
          ...MOCK_PLAN,
          scope: {
            maxDepth: 5,
            maxObjects: 50,
            selected: ['Account', 'Contact'],
            parents: [],
            leftEmpty: [],
            standardNeeded: [],
            cutShort: [
              { objectApiName: 'Account', copied: 50_000, total: 2_000_000 },
              { objectApiName: 'Contact', copied: 50_000 },
            ],
          },
        },
        graph: MOCK_GRAPH,
      });
      await expect(page.getByTestId('step4-scope-cut-short')).toHaveCount(2);

      await expectReadable(page, theme, '[data-testid="step4-scope"]');
    });

    test('Seed relations, a row planning its children beside one that plans none', async ({
      page,
    }) => {
      await openSeedRelations(bridge, page, theme);

      await expectReadable(page, theme, '[data-testid="seed-relations"]');
    });

    test('Autopilot node detail saying why records were refused', async ({ page }) => {
      await openPanel(bridge, page, 'autopilot', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await page.getByTestId('step1-connect').waitFor({ state: 'visible', timeout: 10_000 });
      await page.getByTestId('source-org-org-src-1').click();
      await page.getByTestId('target-org-org-tgt-1').click();
      await page.getByTestId('seed-wizard-next').click();
      await bridge.respondToNext('autopilot:list-objects', 'autopilot:objects-listed', {
        objects: MOCK_LISTING,
      });
      await page.getByTestId('step2-objects').waitFor({ state: 'visible', timeout: 5000 });
      await pickAutopilotObjectsAndScan(bridge, page);
      await bridge.respondToNext('autopilot:generate-plan', 'autopilot:plan-ready', {
        plan: MOCK_PLAN,
        graph: MOCK_GRAPH,
      });
      await page.getByTestId('execute-button').click();
      await bridge.waitForMessage('autopilot:execute', { timeout: 10_000 });
      // A node as the handler settles it: written, linked, refused by code and
      // fields, left to the platform, and the statuses given back once its
      // children were in.
      await bridge.stream([
        {
          type: 'autopilot:node-progress',
          payload: {
            nodeId: 'Contact',
            objectName: 'Contact',
            status: 'completed',
            wave: 1,
            recordCount: 1180,
            failureCount: 20,
            linkedCount: 3,
            leftToThePlatform: 4,
            refusals: [
              {
                statusCode: 'REQUIRED_FIELD_MISSING',
                fields: ['LastName'],
                count: 12,
                message: 'Required fields are missing: [LastName]',
              },
              {
                statusCode: 'INVALID_CROSS_REFERENCE_KEY',
                fields: [],
                count: 8,
                message: 'invalid cross reference id',
              },
            ],
            statusesApplied: 2,
            statusRefusals: [
              {
                statusCode: 'FIELD_INTEGRITY_EXCEPTION',
                fields: ['Status'],
                count: 1,
                message: 'Cannot activate a record without its products',
              },
            ],
            lookupsFilled: 40,
            lookupRefusals: [
              {
                statusCode: 'PARENT_REFUSED',
                fields: ['ReportsToId'],
                count: 3,
                message:
                  'the Contact record its ReportsToId names was refused in this run, and this ' +
                  'record, written before it, keeps its ReportsToId empty.',
              },
            ],
          },
        },
      ]);
      await page.evaluate(() => {
        const store = (window as unknown as Record<string, unknown>).__AUTOPILOT_STORE__ as
          | { getState: () => { selectNode: (name: string) => void } }
          | undefined;
        store?.getState().selectNode('Contact');
      });
      await page.getByTestId('control-tab-node').click();
      await page.getByTestId('node-status-refusals').waitFor({ state: 'visible', timeout: 10_000 });
      await page.getByTestId('node-lookup-refusals').waitFor({ state: 'visible', timeout: 10_000 });
      await page
        .getByTestId('node-left-to-the-platform')
        .waitFor({ state: 'visible', timeout: 10_000 });

      await expectReadable(page, theme);
    });

    test('Autopilot result of a run left partial, a node skipped on the graph and in its legend', async ({
      page,
    }) => {
      // Skipped drew as Pending in a shade of grey, the legend did not name
      // it, and nothing said a run that left records without their lookup.
      await startAutopilotRun(bridge, page, theme);
      await bridge.stream([
        {
          type: 'autopilot:node-progress',
          payload: {
            nodeId: 'Account',
            objectName: 'Account',
            status: 'completed',
            wave: 0,
            recordCount: 500,
            failureCount: 0,
          },
        },
        {
          type: 'autopilot:node-progress',
          payload: {
            nodeId: 'Contact',
            objectName: 'Contact',
            status: 'skipped',
            wave: 1,
            recordCount: 0,
            failureCount: 0,
            notSent: 1200,
          },
        },
      ]);
      await sendExtensionMessage(page, {
        type: 'autopilot:completed',
        id: 'autopilot-run-end',
        timestamp: Date.now(),
        payload: {
          status: 'partial',
          totalRecords: 1700,
          totalSuccessCount: 500,
          totalFailureCount: 0,
          totalElapsedMs: 4000,
          totalApiCalls: 0,
          lookupsNotFilled: [
            {
              objectApiName: 'Account',
              records: 3,
              refusals: [
                {
                  statusCode: 'PARENT_REFUSED',
                  fields: ['ParentId'],
                  count: 3,
                  message: 'the Account record its ParentId names was refused in this run',
                },
              ],
            },
          ],
        },
      });
      await page.getByTestId('control-run-status').waitFor({ state: 'visible', timeout: 10_000 });
      await page.getByTestId('control-lookups-not-filled').waitFor({ state: 'visible' });
      await page.getByTestId('node-skipped').waitFor({ state: 'visible' });
      await expect(page.getByTestId('graph-legend')).toContainText('Skipped');
      // What the graph is fitted clear of, as the legend comes to draw.
      expect((await page.getByTestId('graph-legend').boundingBox())?.height).toBe(198);

      await expectReadable(page, theme);
      expect(await autopilotNodesUnderItsOverlays(page)).toEqual(
        Object.fromEntries(AUTOPILOT_GRAPH_OVERLAYS.map((overlay) => [overlay, []])),
      );
    });

    test('Autopilot minimap drawing an object skipped hollow and dashed, apart from one waiting', async ({
      page,
    }) => {
      // Both were filled in neighbouring greys, 1.46:1 apart on the
      // fallbacks, in a minimap shown from the start that draws no word.
      await startAutopilotRun(bridge, page, theme);
      await bridge.stream([
        {
          type: 'autopilot:node-progress',
          payload: {
            nodeId: 'Contact',
            objectName: 'Contact',
            status: 'skipped',
            wave: 1,
            recordCount: 0,
            notSent: 1200,
          },
        },
      ]);
      await page.getByTestId('node-skipped').waitFor({ state: 'visible', timeout: 10_000 });
      await graphFitted(page, AUTOPILOT_GRAPH);

      // Account waits, filled; Contact was skipped, hollow, its outline dashed.
      const [waiting, skipped] = await minimapNodesAsPainted(page, AUTOPILOT_GRAPH);
      expect(waiting).toMatchObject({ outline: null, dashed: false });
      expect(waiting.fill).toBeGreaterThanOrEqual(3);
      expect(skipped).toMatchObject({ fill: null, dashed: true });
      expect(skipped.outline).toBeGreaterThanOrEqual(3);
      expect(skipped.outlinePx).toBeGreaterThanOrEqual(1);

      await expectReadable(page, theme);
    });

    test('Seed execute step of a run that skipped configure, with its rules and a relation', async ({
      page,
    }) => {
      await openSeedExecuteSkipped(bridge, page, theme);

      await expectReadable(page, theme, '[data-testid="seed-step-execute-content"]');
    });

    test('Seed wizard on its Run step, Fields said skipped, the objects to write and Start seeding', async ({
      page,
    }) => {
      // Fields, passed over below five objects, was ticked as done; the run
      // started on a Confirm from Results.
      await openSeedExecuteSkipped(bridge, page, theme);
      await page.getByTestId('seed-wizard-next').click();
      await expect(page.getByTestId('seed-skipped-configure')).toHaveText('Skipped');
      await expect(page.getByTestId('seed-wizard-finish')).toHaveText('Start seeding');
      await page.getByTestId('step-execute').waitFor({ timeout: 10_000 });

      await expectReadable(page, theme, '[data-testid="seed-wizard"]');
    });

    test('Seed select step saying by its field a count past what the host takes, its Next held', async ({
      page,
    }) => {
      // Sent, such a run was refused as a payload the host did not take.
      await openPanel(bridge, page, 'seed', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await page.getByTestId('mode-card-generate').click();
      await page.getByTestId('org-selector').selectOption(DEV_SANDBOX.id);
      await bridge.waitForMessage('seed:describe-global', { timeout: 10_000 });
      await answerAll(page, 'seed:describe-global', 'seed:describe-global:response', {
        objects: [{ apiName: 'Account', label: 'Account', recordCount: 0, dependencies: [] }],
      });
      await page.getByTestId('obj-Account').click();
      await page.getByTestId('volume-Account').fill('1000001');
      await page.getByTestId('volume-Account-too-many').waitFor({ state: 'visible' });
      await expect(page.getByTestId('volume-Account')).toHaveAttribute('aria-invalid', 'true');
      await expect(page.getByTestId('seed-wizard-next')).toHaveAttribute('aria-disabled', 'true');

      await expectReadable(page, theme, '[data-testid="seed-step-select-content"]');
    });

    test('Seed execute step whose fields could not be read, then read again with its Retry held', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'seed', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await page.getByTestId('mode-card-generate').click();
      await page.getByTestId('org-selector').selectOption(DEV_SANDBOX.id);
      await bridge.waitForMessage('seed:describe-global', { timeout: 10_000 });
      await answerAll(page, 'seed:describe-global', 'seed:describe-global:response', {
        objects: [
          { apiName: 'Account', label: 'Account', recordCount: 0, dependencies: [] },
          { apiName: 'Contact', label: 'Contact', recordCount: 0, dependencies: [] },
        ],
      });
      await page.getByTestId('obj-Account').click();
      await page.getByTestId('obj-Contact').click();
      await page.getByTestId('seed-wizard-next').click();
      await bridge.waitForMessage('seed:describe-object', { timeout: 10_000 });
      await answerAll(page, 'seed:describe-object', 'seed:error', {
        message: 'INVALID_SESSION_ID',
        code: 'UNKNOWN',
        retryable: true,
      });
      const retry = page.getByTestId('seed-fields-retry');
      await retry.waitFor({ state: 'visible', timeout: 10_000 });
      await expectReadable(page, theme, '[data-testid="seed-step-execute-content"]');

      // Read again: Retry stays, held, while the status says the fields are read.
      const asked = (await bridge.getMessages('seed:describe-object')).length;
      await retry.click();
      await expect
        .poll(async () => (await bridge.getMessages('seed:describe-object')).length)
        .toBeGreaterThan(asked);
      await expect(retry).toHaveAttribute('aria-disabled', 'true');
      await expect(page.getByTestId('seed-fields-status')).toHaveText(
        'Reading the fields of the selected objects...',
      );
      await expectReadable(page, theme, '[data-testid="seed-step-execute-content"]');
    });

    test('Seed record types of the accounts, a person type and a business one refused together', async ({
      page,
    }) => {
      await openSeedExecuteSkipped(bridge, page, theme);
      await page.getByTestId('seed-record-type-Account-PersonAccount').check();
      await page.getByTestId('seed-record-type-Account-Customer').check();
      await page.getByTestId('seed-record-types-mixed-Account').waitFor({ timeout: 10_000 });

      await expectReadable(page, theme, '[data-testid="seed-record-types"]');

      await page.getByTestId('seed-record-type-Account-Customer').uncheck();
      await page.getByTestId('seed-record-types-person-Account').waitFor({ timeout: 10_000 });
      await expectReadable(page, theme, '[data-testid="seed-record-types"]');
    });

    test("Seed configure step, an account's fields for the person account type chosen", async ({
      page,
    }) => {
      await openSeedConfigure(bridge, page, theme);
      await page.getByTestId('seed-record-type-Account-PersonAccount').check();
      const fields = page.getByTestId('step-configure-fields');
      await fields.getByTestId('field-Account-LastName').waitFor({ timeout: 10_000 });
      await expect(fields.getByTestId('field-Account-Name')).toHaveCount(0);

      await expectReadable(page, theme, '[data-testid="seed-step-configure-content"]');
    });

    test('Seed History, one opened onto its removal', async ({ page }) => {
      await openPanel(bridge, page, 'seed', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await bridge.waitForMessage('seed:removal:list', { timeout: 10_000 });
      await answerAll(page, 'seed:removal:list', 'seed:removal:list:response', {
        runs: [
          {
            runId: 'op-axe-2',
            targetOrgId: 'org-src-1',
            startedAt: '2026-10-02T09:59:00.000Z',
            endedAt: '2026-10-02T10:00:00.000Z',
            // Its window closed before it ended: listed as partial.
            unfinished: true,
            created: 12,
            left: [{ objectApiName: 'Contact', count: 12 }],
          },
          {
            runId: 'op-axe-1',
            targetOrgId: 'org-src-1',
            startedAt: '2026-10-01T09:59:00.000Z',
            endedAt: '2026-10-01T10:00:00.000Z',
            created: 3,
            left: [],
            removed: {
              removedAt: '2026-10-01T11:00:00.000Z',
              deleted: 3,
              alreadyGone: 0,
              kept: 0,
              refused: 0,
            },
          },
        ],
      });
      await page.getByTestId('seed-run-history-toggle-op-axe-2').click();
      await bridge.waitForMessage('seed:removal:info', { timeout: 10_000 });
      await answerAll(page, 'seed:removal:info', 'seed:removal:info:response', {
        info: {
          runId: 'op-axe-2',
          targetOrgId: 'org-src-1',
          startedAt: '2026-10-02T09:59:00.000Z',
          endedAt: '2026-10-02T10:00:00.000Z',
          created: 12,
          left: [{ objectApiName: 'Contact', count: 12 }],
        },
      });
      await page.getByTestId('seed-removal-remove').waitFor({ timeout: 10_000 });
      await page.getByTestId('seed-run-history-unfinished-op-axe-2').waitFor({ timeout: 10_000 });

      await expectReadable(page, theme, '[data-testid="seed-run-history"]');
    });

    test('Seed History, one a rewind took back in part and an undo brought back', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'seed', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await bridge.waitForMessage('seed:removal:list', { timeout: 10_000 });
      await answerAll(page, 'seed:removal:list', 'seed:removal:list:response', {
        runs: [
          {
            runId: 'op-axe-rw',
            targetOrgId: QA_SANDBOX.id,
            // It ran as the checkpoint was taken: rewound in part.
            startedAt: '2026-09-21T08:59:00.000Z',
            endedAt: '2026-09-21T09:01:00.000Z',
            created: 12,
            objects: ['Account', 'Case'],
            left: [{ objectApiName: 'Case', count: 4 }],
          },
        ],
      });
      await bridge.waitForMessage('checkpoint:rewinds', { timeout: 10_000 });
      await answerAll(page, 'checkpoint:rewinds', 'checkpoint:rewinds:response', {
        rewinds: rewindLedgerOf(QA_SANDBOX.id),
      });
      const mark = page.getByTestId('seed-run-history-rewound-op-axe-rw');
      await expect(mark).toContainText('Rewound in part on');
      await expect(mark).toContainText('Not rewound: Case, outside the checkpoint');

      await expectReadable(page, theme, '[data-testid="seed-run-history"]');
    });

    test('Sync history, a run a rewind took back, its detail open', async ({ page }) => {
      const entry = {
        id: 'h-axe-rw',
        configSnapshot: {
          id: 'cfg-axe-rw',
          name: 'Accounts',
          sourceOrgId: DEV_SANDBOX.id,
          targetOrgId: QA_SANDBOX.id,
          direction: 'source_to_target',
          mode: 'full',
          conflictStrategy: 'source_wins',
          objects: [
            {
              objectApiName: 'Account',
              operation: 'insert',
              fieldMappings: [],
              transformRules: [],
              excludedFields: [],
              addOnFields: [],
              batchSize: 200,
              insertOrder: 1,
            },
          ],
          enableRollback: false,
          createdAt: '2026-09-22T09:00:00.000Z',
          updatedAt: '2026-09-22T09:00:00.000Z',
        },
        result: {
          configId: 'cfg-axe-rw',
          operationId: 'op-axe-sync-rw',
          status: 'success',
          objectResults: [
            {
              objectApiName: 'Account',
              operation: 'insert',
              processed: 4,
              success: 4,
              failed: 0,
              skipped: 0,
              conflictCount: 0,
              errors: [],
            },
          ],
          totalProcessed: 4,
          totalSuccess: 4,
          totalFailed: 0,
          totalSkipped: 0,
          duration: 60_000,
          timestamp: '2026-09-22T10:01:00.000Z',
        },
        startTime: '2026-09-22T10:00:00.000Z',
        endTime: '2026-09-22T10:01:00.000Z',
        triggeredBy: 'manual',
      };
      await openPanel(bridge, page, 'sync', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await page.getByTestId('sync-page').waitFor({ timeout: 10_000 });
      await page.getByTestId('tab-history').click();
      await bridge.respondToNext('sync:history:list', 'sync:history:list:response', {
        entries: [entry],
      });
      await bridge.waitForMessage('checkpoint:rewinds', { timeout: 10_000 });
      await answerAll(page, 'checkpoint:rewinds', 'checkpoint:rewinds:response', {
        rewinds: rewindLedgerOf(QA_SANDBOX.id),
      });
      await expect(page.getByTestId('sync-history-rewound-h-axe-rw')).toHaveText('Rewound');
      await page.getByTestId('table-row-0').click();
      await bridge.respondToNext('sync:history:detail', 'sync:history:detail:response', {
        entry,
      });
      await expect(page.getByTestId('sync-history-detail-rewound')).toContainText('Rewound on');

      await expectReadable(page, theme);
    });

    test('Forge History, one a rewind took back and left some records of', async ({ page }) => {
      await openPanel(bridge, page, 'forge', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await bridge.waitForMessage('forge:history:list', { timeout: 10_000 });
      await answerAll(page, 'forge:history:list', 'forge:history:list:response', {
        history: [FORGE_REMOVABLE_RUN],
      });
      await bridge.waitForMessage('checkpoint:rewinds', { timeout: 10_000 });
      await answerAll(page, 'checkpoint:rewinds', 'checkpoint:rewinds:response', {
        rewinds: rewindLedgerOf(QA_SANDBOX.id),
      });
      const mark = page.getByTestId(`forge-history-rewound-${FORGE_REMOVABLE_RUN.forgeId}`);
      await expect(mark).toContainText('the rewind left some records');
      await expect(mark).toContainText('undone on');
      await mark.scrollIntoViewIfNeeded();

      await expectReadable(page, theme);
    });

    test('Forge History, one whose records an undo brought back after its removal, removed again', async ({
      page,
    }) => {
      // Its removal on the 23rd at 10:00, after the rewind, found its records
      // gone; the rewind's undo at 11:00 brought them back.
      const removed = {
        ...FORGE_REMOVABLE_RUN,
        undo: {
          removedAt: '2026-09-23T10:00:00.000Z',
          deleted: 0,
          alreadyGone: 4,
          kept: 0,
          refused: 0,
        },
        removalLeft: [],
      };
      await openPanel(bridge, page, 'forge', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await bridge.waitForMessage('forge:history:list', { timeout: 10_000 });
      await answerAll(page, 'forge:history:list', 'forge:history:list:response', {
        history: [removed],
      });
      await bridge.waitForMessage('checkpoint:rewinds', { timeout: 10_000 });
      await answerAll(page, 'checkpoint:rewinds', 'checkpoint:rewinds:response', {
        rewinds: rewindLedgerOf(QA_SANDBOX.id),
      });
      const mark = page.getByTestId(`forge-history-rewound-${FORGE_REMOVABLE_RUN.forgeId}`);
      await expect(mark).toContainText('Its records came back with the undo of');
      const again = page.getByTestId(`forge-history-remove-again-${FORGE_REMOVABLE_RUN.forgeId}`);
      await again.scrollIntoViewIfNeeded();
      await expectReadable(page, theme);

      await again.click();
      const dialog = page.getByRole('dialog', {
        name: `Delete this run's records from ${QA_SANDBOX.alias}`,
      });
      await dialog.waitFor({ state: 'visible', timeout: 5000 });
      await expect(dialog.getByTestId('forge-removal-again-note')).toContainText(
        'Every record this run created is read again',
      );
      await expect(dialog.getByTestId('forge-removal-plan')).toBeVisible();

      await expectReadable(page, theme);
    });

    test('Seed History, one another window is writing', async ({ page }) => {
      await openPanel(bridge, page, 'seed', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await bridge.waitForMessage('seed:removal:list', { timeout: 10_000 });
      await answerAll(page, 'seed:removal:list', 'seed:removal:list:response', {
        runs: [
          {
            runId: 'op-axe-other',
            targetOrgId: 'org-src-1',
            startedAt: '2026-10-02T09:59:00.000Z',
            endedAt: '2026-10-02T10:00:00.000Z',
            runningElsewhere: true,
            created: 40,
            left: [{ objectApiName: 'Contact', count: 40 }],
            refusal: {
              code: 'RUNNING',
              message: 'The seed is still writing in another window.',
            },
          },
        ],
      });
      await page.getByTestId('seed-run-history-elsewhere-op-axe-other').waitFor({
        timeout: 10_000,
      });
      await expect(page.getByTestId('seed-run-history-toggle-op-axe-other')).toHaveCount(0);

      await expectReadable(page, theme, '[data-testid="seed-run-history"]');
    });

    test('Seed results of a run, and the CSV of them the host saves', async ({ page }) => {
      await openSeedExecuteSkipped(bridge, page, theme);
      await page.getByTestId('seed-wizard-next').click();
      await page.getByTestId('seed-wizard-finish').click();
      await bridge.waitForMessage('seed:execute', { timeout: 10_000 });
      await answerAll(page, 'seed:execute', 'seed:execute:response', SEED_RUN_RESULT);
      await page.getByTestId('seed-step-results-content').waitFor({ timeout: 10_000 });
      // What the run created, offered for removal beside its results.
      await bridge.waitForMessage('seed:removal:info', { timeout: 10_000 });
      await answerAll(page, 'seed:removal:info', 'seed:removal:info:response', {
        info: {
          runId: 'op-axe',
          targetOrgId: 'org-src-1',
          startedAt: '2026-10-01T09:59:00.000Z',
          endedAt: '2026-10-01T10:00:00.000Z',
          created: 390,
          left: [
            { objectApiName: 'Contact', count: 290 },
            { objectApiName: 'Account', count: 100 },
          ],
        },
      });
      await page.getByTestId('seed-removal-remove').waitFor({ timeout: 10_000 });

      // The button had no handler.
      await page.getByTestId('btn-export-csv').click();
      const saved = await bridge.waitForMessage('file:save', { timeout: 10_000 });
      const lines = (saved.payload as { content: string }).content.split('\n');
      expect(lines[0]).toBe(
        '"Object","Requested","Created","Failed","Created IDs","Created IDs not listed","Linked to a record the platform wrote"',
      );
      expect(lines[1]).toBe(
        '"Account","100","100","0","001000000000001AAA 001000000000002AAA","98","0"',
      );
      expect(lines[3]).toBe('"OpportunityContactRole","","0","0","","0","50"');
      // The role object whose roles were all linked read a green 0/0.
      await expect(page.getByText('50 linked', { exact: true })).toBeVisible();
      await expect(page.getByText('0/0', { exact: true })).toHaveCount(0);
      await expect(page.getByTestId('seed-checkpoint-now')).toBeVisible();

      await expectReadable(page, theme, '[data-testid="seed-step-results-content"]');
    });

    test('Seed results of a run the bound on the runs’ files dropped: what it left, and the cleanup line that lists it', async ({
      page,
    }) => {
      await openSeedExecuteSkipped(bridge, page, theme);
      await page.getByTestId('seed-wizard-next').click();
      await page.getByTestId('seed-wizard-finish').click();
      await bridge.waitForMessage('seed:execute', { timeout: 10_000 });
      await answerAll(page, 'seed:execute', 'seed:execute:response', SEED_RUN_RESULT);
      await page.getByTestId('seed-step-results-content').waitFor({ timeout: 10_000 });
      await bridge.waitForMessage('seed:removal:info', { timeout: 10_000 });
      await answerAll(page, 'seed:removal:info', 'seed:removal:info:response', {
        info: null,
        dropped: {
          runId: 'op-axe',
          targetOrgId: 'org-src-1',
          startedAt: '2026-10-01T09:59:00.000Z',
          droppedAt: '2026-11-18T09:00:00.000Z',
          left: [
            { objectApiName: 'Contact', count: 290 },
            { objectApiName: 'Account', count: 100 },
          ],
        },
        cleanupLine:
          'npx sandforge cleanup --target DevSandbox --since 2026-10-01 --objects ' +
          'Contact,Account --max 290 --dry-run',
      });
      await page.getByTestId('seed-removal-cleanup-line').waitFor({ timeout: 10_000 });

      await expectReadable(page, theme, '[data-testid="seed-removal-dropped"]');
    });

    test('Seed start: the template gallery first, the CRM starter marked, the other ways under it', async ({
      page,
    }) => {
      await openSeedStart(bridge, page, theme);
      await page.getByTestId('template-recommended').waitFor({ timeout: 10_000 });

      await expectReadable(page, theme, '[data-testid="seed-page"]');
    });

    test('Seed Quick Seed confirmation: the counts, the org preselected, one Start', async ({
      page,
    }) => {
      await openQuickSeedConfirm(bridge, page, theme);

      await expectReadable(page, theme, '[data-testid="quick-seed-confirm"]');
    });

    test('Seed Quick Seed confirmation saying what the org runs, the emails past what it has left, Start held', async ({
      page,
    }) => {
      await openQuickSeedConfirm(bridge, page, theme);
      const asked = await bridge.waitForMessage('seed:automation', { timeout: 10_000 });
      await answerAll(
        page,
        'seed:automation',
        'seed:automation:response',
        contactAutomationAnswer(asked.payload as { orgId: string; objects: string[] }),
      );
      await page
        .getByTestId('seed-automation-refused-SingleEmail')
        .waitFor({ state: 'visible', timeout: 10_000 });

      await expectReadable(page, theme, '[data-testid="quick-seed-confirm"]');
    });

    test('Seed Quick Seed confirmation whose org automation could not be read, Start not held', async ({
      page,
    }) => {
      await openQuickSeedConfirm(bridge, page, theme);
      await bridge.waitForMessage('seed:automation', { timeout: 10_000 });
      await answerAll(page, 'seed:automation', 'seed:automation:error', {
        message: 'INVALID_SESSION_ID',
        code: 'UNKNOWN',
        retryable: true,
      });
      await page
        .getByTestId('seed-automation-unread')
        .waitFor({ state: 'visible', timeout: 10_000 });

      await expectReadable(page, theme, '[data-testid="quick-seed-confirm"]');
    });

    test('Seed Quick Seed confirmation reading the org automation again, what it read kept and Read again busy', async ({
      page,
    }) => {
      await openQuickSeedConfirm(bridge, page, theme);
      const asked = await bridge.waitForMessage('seed:automation', { timeout: 10_000 });
      await answerAll(
        page,
        'seed:automation',
        'seed:automation:response',
        contactAutomationAnswer(asked.payload as { orgId: string; objects: string[] }),
      );
      await page
        .getByTestId('seed-automation-refused-SingleEmail')
        .waitFor({ state: 'visible', timeout: 10_000 });

      // What was read stays drawn while the org is read again, and says so.
      await page.getByTestId('seed-automation-read-again').click();
      await page
        .getByTestId('seed-automation-reading')
        .waitFor({ state: 'visible', timeout: 10_000 });
      await expect(page.getByTestId('seed-automation-read-again')).toHaveAttribute(
        'aria-busy',
        'true',
      );
      await expect(page.getByTestId('seed-automation-refused-SingleEmail')).toBeVisible();

      await expectReadable(page, theme, '[data-testid="quick-seed-confirm"]');
    });

    test('Seed Quick Seed confirmation reading again an org automation that could not be read, Read again busy', async ({
      page,
    }) => {
      await openQuickSeedConfirm(bridge, page, theme);
      await bridge.waitForMessage('seed:automation', { timeout: 10_000 });
      await answerAll(page, 'seed:automation', 'seed:automation:error', {
        message: 'INVALID_SESSION_ID',
        code: 'UNKNOWN',
        retryable: true,
      });
      await page
        .getByTestId('seed-automation-unread')
        .waitFor({ state: 'visible', timeout: 10_000 });

      await page.getByTestId('seed-automation-read-again').click();
      await page
        .getByTestId('seed-automation-reading')
        .waitFor({ state: 'visible', timeout: 10_000 });
      await expect(page.getByTestId('seed-automation-read-again')).toHaveAttribute(
        'aria-busy',
        'true',
      );

      await expectReadable(page, theme, '[data-testid="quick-seed-confirm"]');
    });

    test('Seed Quick Seed running, with its Cancel', async ({ page }) => {
      await openQuickSeedRunning(bridge, page, theme);

      await expectReadable(page, theme, '[data-testid="quick-seed-executing"]');
    });

    test('Seed Quick Seed stop question: nothing to type, Keep running focused', async ({
      page,
    }) => {
      const operationId = await openQuickSeedRunning(bridge, page, theme);
      await page.getByTestId('btn-quick-seed-cancel').click();

      await expectPlainStopQuestion(page, 'Stop the run');
      await expectReadable(page, theme);
      await page.getByRole('dialog').getByRole('button', { name: 'Stop the run' }).click();
      const abort = await bridge.waitForMessage('execution:abort', { timeout: 10_000 });
      expect(abort.payload).toEqual({ operationId });
    });

    test('Seed wizard stop question: nothing to type, Keep running focused', async ({ page }) => {
      await openSeedWizardRunning(bridge, page, theme);
      await page.getByTestId('seed-wizard-cancel').click();

      await expectPlainStopQuestion(page, 'Stop the run');
      await expectReadable(page, theme);
      // Kept going from the keyboard: Enter on the focused button closes it.
      await page.keyboard.press('Enter');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      expect(await bridge.getMessages('execution:abort')).toEqual([]);
    });

    test('Sync run stop question: nothing to type, Keep running focused', async ({ page }) => {
      await openSyncExecuteStep(bridge, page, theme);
      await page.getByTestId('sync-run').click();
      const run = await bridge.waitForMessage('sync:execute', { timeout: 10_000 });
      await page.getByTestId('sync-cancel').click();

      await expectPlainStopQuestion(page);
      await expectReadable(page, theme);
      // Stopped from the keyboard: Tab to Stop the run, Enter.
      await page.keyboard.press('Tab');
      await expect(page.getByRole('button', { name: 'Stop the run' })).toBeFocused();
      await page.keyboard.press('Enter');
      const abort = await bridge.waitForMessage('execution:abort', { timeout: 10_000 });
      expect(abort.payload).toEqual({ operationId: run.id });
    });

    test('Sync tabs walked from the keyboard, each tab’s panel named by it', async ({ page }) => {
      // The bar had the arrows of the tab pattern and no tabpanel.
      await openPanel(bridge, page, 'sync', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await page.getByTestId('tab-sync').focus();
      await expect(page.getByRole('tabpanel', { name: 'Sync' })).toBeVisible();

      await page.keyboard.press('ArrowRight');
      const history = page.getByTestId('tab-history');
      await expect(history).toBeFocused();
      const panel = page.getByRole('tabpanel', { name: 'History' });
      await expect(panel).toBeVisible();
      await expect(history).toHaveAttribute(
        'aria-controls',
        (await panel.getAttribute('id')) ?? '',
      );

      await expectReadable(page, theme);
    });

    test('Monitor skeleton headed by the org it watches, before its first read', async ({
      page,
    }) => {
      // Headed by nothing, the page left a page change's focus on main until
      // the read answered.
      await openPanel(bridge, page, 'monitor', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await bridge.waitForMessage('monitor:refresh', { timeout: 10_000 });
      const skeleton = page.getByTestId('monitor-loading');
      await skeleton.waitFor({ timeout: 10_000 });
      await expect(skeleton.getByRole('heading', { level: 1 })).toHaveText(DEV_SANDBOX.alias);

      await expectReadable(page, theme);
    });

    test('Seed Quick Seed results: refusals grouped by reason, a created account to open', async ({
      page,
    }) => {
      const operationId = await openQuickSeedRunning(bridge, page, theme);
      await answerAll(page, 'seed:execute', 'seed:execute:response', quickSeedResult(operationId));
      await page.getByTestId('seed-result-errors-Contact').waitFor({ timeout: 10_000 });
      await answerAll(page, 'seed:removal:info', 'seed:removal:info:response', { info: null });
      await page.getByTestId('btn-seed-open-record').waitFor({ timeout: 10_000 });
      await expect(page.getByTestId('quick-seed-checkpoint-now')).toBeVisible();
      // A run that partly failed offers Report this run, in a part of its own.
      await expectReportLinkFilled(bridge, page, 'quick-seed-result-report-link');

      await expectReadable(page, theme, '[data-testid="quick-seed-results"]');
    });

    test('Seed Quick Seed failed: Report this run under the error banner', async ({ page }) => {
      const operationId = await openQuickSeedRunning(bridge, page, theme);
      await sendExtensionMessage(page, {
        type: 'seed:error',
        id: 'seed-failed',
        correlationId: operationId,
        payload: {
          message: 'REQUIRED_FIELD_MISSING: Required fields are missing: [LastName]',
          retryable: false,
        },
      });
      await page.getByTestId('quick-seed-error').waitFor({ timeout: 10_000 });
      await expectReportLinkFilled(bridge, page, 'quick-seed-error-report-link');
      // The code the catalogue read in the error, and nothing of its message.
      const href =
        (await page.getByTestId('quick-seed-error-report-link').getAttribute('href')) ?? '';
      expect(new URL(href).searchParams.get('title')).toBe(
        '[Bug]: Seed run failed (REQUIRED_FIELD_MISSING)',
      );
      expect(href).not.toContain('LastName');

      await expectReadable(page, theme, '[data-testid="quick-seed-error"]');
    });

    test('Seed Quick Seed results of a fill that worked: Did it do what you expected?, asked once, and its Yes', async ({
      page,
    }) => {
      const operationId = await openQuickSeedRunning(bridge, page, theme);
      await answerAll(page, 'seed:execute', 'seed:execute:response', quickSeedSuccess(operationId));
      await page.getByTestId('quick-seed-results').waitFor({ timeout: 10_000 });
      await answerAll(page, 'seed:removal:info', 'seed:removal:info:response', { info: null });
      await expect
        .poll(async () => (await bridge.getMessages('report:review:claim')).length, {
          timeout: 10_000,
        })
        .toBeGreaterThanOrEqual(1);
      await answerAll(
        page,
        'report:review:claim',
        'report:review:claim:response',
        createReviewClaimResponse(true),
      );
      const line = page.getByTestId('quick-seed-result-review');
      await line.waitFor({ state: 'visible', timeout: 10_000 });
      await expect(line).toContainText('Did it do what you expected?');
      await expect(line.getByTestId('quick-seed-result-review-no')).toHaveAttribute(
        'href',
        /^https:\/\/github\.com\/StephaneBerthoz\/sandforge\/issues\/new\?/,
      );
      await expect(page.getByTestId('quick-seed-result-report')).toHaveCount(0);
      await expectReadable(page, theme, '[data-testid="quick-seed-results"]');

      await line.getByTestId('quick-seed-result-review-yes').click();
      await expect(line.getByTestId('quick-seed-result-review-discussions')).toHaveAttribute(
        'href',
        'https://github.com/StephaneBerthoz/sandforge/discussions',
      );
      await expectReadable(page, theme, '[data-testid="quick-seed-results"]');
    });

    test('A page heading handed the focus by the call to action that opened its page', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'forge', theme);
      await bridge.seedOrgs([]);
      await page.getByTestId('empty-action-button').focus();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('heading', { level: 1, name: 'Organizations' })).toBeFocused();

      await expectReadable(page, theme);
    });

    test('Quick Sync running: a bar that is busy with no figure, beside its Pause and Cancel', async ({
      page,
    }) => {
      await bridge.setup(page);
      await paintHostTheme(page, theme);
      await page.addInitScript(
        (args: { source: string; target: string }) => {
          const host = window as unknown as {
            acquireVsCodeApi: () => { setState: (state: unknown) => void };
            __SANDFORGE_MODULE__?: string;
          };
          host.acquireVsCodeApi().setState({
            quickSyncDraft: {
              sourceOrgId: args.source,
              targetOrgId: args.target,
              selectedObjects: ['Contact'],
              parentObjects: [],
            },
            quickSyncStep: 'preview',
            quickSyncPreview: {
              objects: [
                {
                  objectApiName: 'Contact',
                  recordCount: 30,
                  estimatedApiCalls: 1,
                  isParentDependency: false,
                },
              ],
              totalRecords: 30,
              totalApiCalls: 1,
              estimatedDurationSec: 2,
            },
          });
          host.__SANDFORGE_MODULE__ = 'sync';
        },
        { source: DEV_SANDBOX.id, target: QA_SANDBOX.id },
      );
      await page.goto('/');
      await bridge.seedOrgs(MOCK_ORGS);
      await page.getByTestId('quick-sync-start-btn').click();
      await page.getByTestId('quick-sync-go-btn').click();
      const bar = page.getByTestId('quick-sync-executing').getByRole('progressbar');
      await expect(bar).toBeVisible();
      await expect(bar).not.toHaveAttribute('aria-valuenow');
      await expect(page.getByTestId('quick-sync-status')).toHaveText('Syncing...');

      await expectReadable(page, theme, '[data-testid="quick-sync-flow"]');
    });

    test('Forge target picker open from the keyboard, the current org marked and focused', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'forge', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await page.getByTestId('forge-page').waitFor({ timeout: 10_000 });
      await page.getByTestId('forge-target-org').click();
      await page.getByTestId(`forge-target-org-option-${QA_SANDBOX.id}`).click();
      await page.getByTestId('forge-target-org').focus();
      await page.keyboard.press('ArrowDown');
      const current = page.getByTestId(`forge-target-org-option-${QA_SANDBOX.id}`);
      await expect(current).toBeFocused();
      await expect(current).toHaveAttribute('aria-current', 'true');

      await expectReadable(page, theme, '[data-testid="forge-target-org-panel"]');
    });

    test('A notification error reached with Alt+N, its Dismiss focused', async ({ page }) => {
      await openPanel(bridge, page, 'home', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await page.getByTestId('home-page').waitFor({ timeout: 10_000 });
      await sendExtensionMessage(page, {
        type: 'notification',
        id: 'axe-toast',
        payload: { level: 'error', title: 'Sync failed', message: 'The session expired.' },
      });
      await page.keyboard.press('Alt+n');
      await expect(
        page.getByTestId('floating-toasts').getByRole('button', { name: 'Dismiss' }),
      ).toBeFocused();

      await expectReadable(page, theme, '[data-testid="floating-toasts"]');
    });

    test('Seed persona preview open over the gallery, its close button focused', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'seed', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await page.getByTestId('mode-card-generate').click();
      await page.getByTestId('seed-persona-choice').locator('summary').click();
      await bridge.waitForMessage('seed:list-personas', { timeout: 10_000 });
      await answerAll(page, 'seed:list-personas', 'seed:list-personas:response', {
        personas: [
          {
            id: 'axe-insurer',
            name: 'Insurer',
            description: 'Policies and claims',
            industry: 'Insurance',
            locale: 'en-US',
            dataPatterns: {
              Name: { fieldType: 'string', generator: 'faker', examples: ['Acme Mutual'] },
              Premium__c: { fieldType: 'currency', generator: 'range', examples: ['450'] },
            },
          },
        ],
      });
      await page.getByTestId('persona-preview-axe-insurer').click();
      const dialog = page.getByRole('dialog', { name: 'Persona Preview' });
      await expect(dialog).toHaveAttribute('aria-modal', 'true');
      await expect(page.getByTestId('preview-close-btn')).toBeFocused();

      await expectReadable(page, theme, '[data-testid="persona-preview-popover"]');
    });

    test('Forge discovery waiting, its counters said and its phase focused', async ({ page }) => {
      await openPanel(bridge, page, 'forge', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await page.getByTestId('forge-page').waitFor({ timeout: 10_000 });
      await page.getByTestId('forge-tab-soql').click();
      await page.getByTestId('forge-input-soql').fill('SELECT Id FROM Account');
      await page.getByTestId('forge-target-org').click();
      await page.getByTestId(`forge-target-org-option-${QA_SANDBOX.id}`).click();
      await page.getByTestId('forge-discover-btn').focus();
      await page.keyboard.press('Enter');
      const discover = await bridge.waitForMessage('forge:discover', { timeout: 10_000 });
      await page.getByTestId('forge-discovery-loading').waitFor({ timeout: 10_000 });
      await sendExtensionMessage(page, {
        type: 'forge:discover:progress',
        id: 'axe-progress',
        timestamp: Date.now(),
        correlationId: String(discover.id),
        payload: {
          phase: 'object',
          objectApiName: 'Account',
          discoveredCount: 42,
          queueRemaining: 7,
        },
      });
      await expect(page.getByTestId('forge-discovery-progress')).toBeVisible();
      await expect(page.getByRole('group', { name: 'Graph discovery' })).toBeFocused();

      await expectReadable(page, theme, '[data-testid="forge-page"]');
    });

    test('Autopilot node picked with Enter: its details open, Skip naming it', async ({ page }) => {
      await openPanel(bridge, page, 'autopilot', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await page.getByTestId('step1-connect').waitFor({ state: 'visible', timeout: 10_000 });
      await page.getByTestId('source-org-org-src-1').click();
      await page.getByTestId('target-org-org-tgt-1').click();
      await page.getByTestId('seed-wizard-next').click();
      await bridge.respondToNext('autopilot:list-objects', 'autopilot:objects-listed', {
        objects: MOCK_LISTING,
      });
      await page.getByTestId('step2-objects').waitFor({ state: 'visible', timeout: 5000 });
      await pickAutopilotObjectsAndScan(bridge, page);
      await bridge.respondToNext('autopilot:generate-plan', 'autopilot:plan-ready', {
        plan: MOCK_PLAN,
        graph: MOCK_GRAPH,
      });
      await page.getByTestId('execute-button').click();
      await bridge.waitForMessage('autopilot:execute', { timeout: 10_000 });
      // Drawn hidden until React Flow has measured it, and not focusable till then.
      const account = page.getByTestId('rf__node-Account');
      await account.waitFor({ state: 'visible', timeout: 10_000 });
      await account.focus();
      await expect(account).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('control-skip')).toHaveText('Skip Account');

      await expectReadable(page, theme);
    });

    test("Seed select step: the common objects pinned, a contact's account offered, the persona an option", async ({
      page,
    }) => {
      await openSeedSelectWithSuggestion(bridge, page, theme);

      await expectReadable(page, theme, '[data-testid="seed-page"]');
    });

    test('AI chat saying where a question awaits its answer, then where the answer went', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'ai', theme);
      await bridge.respondToNext('ai:status', 'ai:status:response', { enabled: true });
      await page.getByTestId('ai-chat-panel').waitFor({ timeout: 10_000 });
      for (const [id, title] of [
        ['axe-cases', 'Cases'],
        ['axe-leads', 'Leads'],
      ]) {
        await createConversation(bridge, page, id, title);
        if (id === 'axe-cases') {
          await page.getByTestId('chat-input').fill('Which object holds cases?');
          await page.getByTestId('send-btn').click();
        }
      }
      // Leads opened while the question in Cases waits: its composer is locked,
      // and its thread says which conversation the wait is for.
      await page.getByTestId('ai-waiting-elsewhere').waitFor({ state: 'visible', timeout: 5000 });
      await expectReadable(page, theme, '[data-testid="ai-chat-panel"]');

      await bridge.respond('ai:chat:response', {
        conversationId: 'axe-cases',
        message: {
          id: 'msg-axe-cases',
          role: 'assistant',
          content: 'Case',
          timestamp: new Date().toISOString(),
        },
      });
      await page.getByTestId('ai-answered-elsewhere').waitFor({ state: 'visible', timeout: 5000 });
      await expectReadable(page, theme, '[data-testid="ai-chat-panel"]');
    });

    test('AI answer holding a code block, its conversation named by its question, and its deletion asked', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'ai', theme);
      await bridge.respondToNext('ai:status', 'ai:status:response', { enabled: true });
      await page.getByTestId('ai-chat-panel').waitFor({ timeout: 10_000 });
      await createConversation(bridge, page, 'axe-code', 'New conversation');
      await page.getByTestId('chat-input').fill('Accounts without contacts?');
      await page.getByTestId('send-btn').click();
      await bridge.respond('ai:chat:response', {
        conversationId: 'axe-code',
        message: {
          id: 'msg-axe-code',
          role: 'assistant',
          content:
            "Run this in Forge's SOQL tab:\n```sql\nSELECT Id, Name FROM Account\nWHERE Id NOT IN (SELECT AccountId FROM Contact)\n```\nIt lists the accounts that have no contact.",
          timestamp: new Date().toISOString(),
        },
        title: 'Accounts without contacts?',
      });
      // The code sits on the input background inside the answer's bubble.
      await page.getByTestId('answer-code').waitFor({ state: 'visible', timeout: 5000 });
      await expect(page.getByTestId('conversation-item-axe-code')).toContainText(
        'Accounts without contacts?',
      );
      await expectReadable(page, theme, '[data-testid="ai-chat-panel"]');

      await page.getByTestId('delete-conversation-axe-code').click();
      await page
        .getByTestId('delete-conversation-question-axe-code')
        .waitFor({ state: 'visible', timeout: 5000 });
      await expectReadable(page, theme, '[data-testid="ai-chat-panel"]');
    });

    test('CSV drop zone while a file is dragged over it', async ({ page }) => {
      await openCsvImport(bridge, page, theme);
      const dropArea = page.getByTestId('drop-area');
      const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
      await dropArea.dispatchEvent('dragover', { dataTransfer });
      await expect(dropArea).toHaveClass(/bg-status-info/);

      await expectReadable(page, theme);
    });

    test('Organizations JWT sign-in form, with its key file hint', async ({ page }) => {
      await openJwtForm(bridge, page, theme);

      await expectReadable(page, theme, '[data-testid="org-inline-form"]');
    });

    test('Organizations device sign-in showing its code while it waits', async ({ page }) => {
      await openDeviceCode(bridge, page, theme);
      // The code replaced the form whose button asked for it: focus is on the code.
      await expect(page.getByRole('status').filter({ hasText: 'AB12CD34' })).toBeFocused();

      await expectReadable(page, theme, '[data-testid="org-device-code"]');
    });

    test('Frozen dataset extraction form with its placeholders', async ({ page }) => {
      await openPanel(bridge, page, 'frozen', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await page.getByTestId('page-tab-extract').click();
      await page.getByTestId('frozen-extract-tab').waitFor({ state: 'visible', timeout: 10_000 });
      await page.getByTestId('frozen-axis-add').click();
      await page.getByTestId('frozen-edge-add').click();
      await expect(
        page.getByTestId('frozen-extract-tab').locator('input[placeholder]'),
      ).toHaveCount(8);

      await expectReadable(page, theme);
    });

    test('Frozen first screen: a skeleton while its status is read, then, nothing frozen yet, what to do, Extract open, how a teammate gets the salt in sight and its fingerprint folded', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'frozen', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      // Unread: no tab selected, the first one in the keyboard's reach, and,
      // once the read outlasts the panel's wait, a skeleton where nothing was
      // drawn.
      await page
        .getByTestId('frozen-tab-loading')
        .getByTestId('skeleton')
        .first()
        .waitFor({ timeout: 10_000 });
      await expect(page.getByTestId('page-tab-extract')).toHaveAttribute('tabindex', '0');
      await expect(page.getByTestId('frozen-status-strip')).toHaveCount(0);
      await expectReadable(page, theme);

      await bridge.waitForMessage('frozen:status', { timeout: 10_000 });
      await answerAll(page, 'frozen:status', 'frozen:status:response', {
        status: { ...FROZEN_STATUS_WITH_DATASET, manifest: null, salt: { present: false } },
      });
      await expect(page.getByTestId('frozen-first-screen')).toHaveText(
        'Nothing is frozen on this machine yet. On Extract: save the dataset settings, choose the root records, then extract and pseudonymize.',
        { timeout: 10_000 },
      );
      await expect(page.getByTestId('frozen-status-strip')).toHaveCount(0);
      await expect(page.getByTestId('frozen-tab-loading')).toHaveCount(0);
      await expect(page.getByTestId('page-tab-extract')).toHaveAttribute('aria-selected', 'true');
      await expectReadable(page, theme);
      // A clean scan proves nothing of a sentence axe did not measure. Under
      // the themes it does not scan, axe holds the secondary text to its own
      // bar and lists it among its violations (Quiet Light): there the bar is
      // the theme's own contrast, which expectReadable holds it to.
      if ((SCANNED_THEMES as readonly string[]).includes(theme)) {
        expect(
          await contrastMeasuredIn(
            page,
            await checkAccessibility(page),
            '[data-testid="frozen-first-screen"]',
          ),
        ).toBeGreaterThan(0);
      }

      // How a teammate's salt is taken, needed before the first extraction,
      // is read with the fold closed; the fold holds the fingerprint and
      // where it is kept.
      await expect(page.getByTestId('frozen-salt-details')).not.toHaveAttribute('open');
      await expect(page.getByTestId('frozen-salt-hint')).toBeVisible();
      await expect(page.getByTestId('frozen-salt-source')).toBeHidden();
      await toMiddle(page, 'frozen-salt-hint');
      await expectReadable(page, theme, '[data-testid="frozen-salt-hint"]');

      await page.getByTestId('frozen-salt-details').locator('summary').click();
      await expect(page.getByTestId('frozen-salt-source')).toHaveText(
        'Made and kept on the first extraction',
      );
      await toMiddle(page, 'frozen-salt-details');
      await expectReadable(page, theme, '[data-testid="frozen-salt-details"]');
    });

    test('Frozen Extract tab saying the rules file is missing, then an edit not saved holding the runs back', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'frozen', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await page.getByTestId('page-tab-extract').click();
      await page.getByTestId('frozen-extract-tab').waitFor({ state: 'visible', timeout: 10_000 });
      await answerFrozenConfig(bridge, page);
      await answerAll(page, 'frozen:status', 'frozen:status:response', {
        status: {
          ...FROZEN_STATUS_WITH_DATASET,
          rules: { path: '/home/qa/.sandforge-sas/rules.json', found: false },
        },
      });
      await expect(page.getByTestId('frozen-rules-missing')).toHaveText(
        'No rules file at /home/qa/.sandforge-sas/rules.json: Run extraction needs one.',
        { timeout: 10_000 },
      );
      await expect(page.getByTestId('frozen-rules-create')).toBeVisible();
      await expect(page.getByTestId('frozen-extract-run')).toHaveAttribute('aria-disabled', 'true');
      await expectReadable(page, theme);

      await page.getByTestId('frozen-config-root-object').fill('Case');
      await expect(page.getByTestId('frozen-config-unsaved')).toHaveText('Unsaved changes');
      await expect(page.getByTestId('frozen-config-saved')).toHaveCount(0);
      await expect(page.getByTestId('frozen-select-run')).toHaveAttribute('aria-disabled', 'true');
      await expect(page.getByTestId('frozen-config-save-first')).toBeVisible();
      await expectReadable(page, theme);
    });

    test('Frozen Load tab with no target picked, the source listed but not offered, and what each option does', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'frozen', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await bridge.waitForMessage('frozen:status', { timeout: 10_000 });
      await answerAll(page, 'frozen:status', 'frozen:status:response', {
        status: FROZEN_STATUS_WITH_DATASET,
      });
      await page.getByTestId('page-tab-load').click();
      await expect(page.getByTestId('frozen-load-pick-target')).toHaveText(
        'Pick the sandbox to fill.',
      );
      await expect(page.getByTestId('frozen-load-run')).toHaveAttribute('aria-disabled', 'true');
      await expect(page.getByTestId('frozen-load-pilot-hint')).toBeVisible();
      await expect(page.getByTestId('frozen-load-reload-hint')).toBeVisible();
      await expectReadable(page, theme);

      await page.getByTestId('frozen-load-target').click();
      await expect(page.getByTestId(`frozen-load-target-option-${DEV_SANDBOX.id}`)).toBeDisabled();
      await expect(page.getByTestId(`frozen-load-target-option-${DEV_SANDBOX.id}-note`)).toHaveText(
        '(source of this dataset)',
      );
      // The open list covers what is under it: read the list.
      await expectReadable(page, theme, '[data-testid="frozen-load-target-panel"]');
    });

    test('Frozen dataset load report naming what the load did not send', async ({ page }) => {
      await openPanel(bridge, page, 'frozen', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await bridge.waitForMessage('frozen:status', { timeout: 10_000 });
      // A frozen dataset to load: the run is offered once the status names one.
      await answerAll(page, 'frozen:status', 'frozen:status:response', {
        status: FROZEN_STATUS_WITH_DATASET,
      });
      await page.getByTestId('page-tab-load').click();
      await pickFrozenTarget(page);
      await expect(page.getByTestId('frozen-load-run')).toBeEnabled({ timeout: 10_000 });
      await page.getByTestId('frozen-load-run').click();
      await bridge.waitForMessage('frozen:load', { timeout: 10_000 });
      // An object the target takes no insert of, records it refused, grouped
      // by why, and feed items the dataset cannot type, beside the lines
      // every report carries.
      await answerAll(page, 'frozen:load', 'frozen:load:response', {
        report: FROZEN_LOAD_REPORT_WITH_LEFT_OUT,
      });
      await page
        .getByTestId('frozen-report-excluded')
        .getByTestId('frozen-report-admin-copy')
        .waitFor({ state: 'visible', timeout: 10_000 });
      await expect(page.getByTestId('frozen-report-failures').locator('tbody tr')).toHaveCount(3, {
        timeout: 10_000,
      });
      await page
        .getByTestId('frozen-report-untyped-feed-items')
        .waitFor({ state: 'visible', timeout: 10_000 });
      // The records it left out for a parent excludedObjects leaves out.
      await page
        .getByTestId('frozen-report-held-for-excluded')
        .waitFor({ state: 'visible', timeout: 10_000 });
      // The opportunities it left unsynced with their quote, their products kept.
      await page
        .getByTestId('frozen-report-quotes-left-unsynced')
        .waitFor({ state: 'visible', timeout: 10_000 });
      // The links it could not make: the lookups left empty, per object, and
      // the one that went with a contact the target refused.
      await expect(page.getByTestId('frozen-report-unresolved').locator('tbody tr')).toHaveCount(
        2,
        { timeout: 10_000 },
      );
      await page
        .getByTestId('frozen-report-unresolved-lost')
        .waitFor({ state: 'visible', timeout: 10_000 });
      // The fields the target refused records on, which went in written again.
      await expect(
        page.getByTestId('frozen-report-written-without-fields').locator('tbody tr'),
      ).toHaveCount(2, { timeout: 10_000 });
      // The records sent again for a record lock, per object.
      await expect(page.getByTestId('frozen-report-sentAgainForALock-Opportunity')).toBeVisible({
        timeout: 10_000,
      });
      await expect(
        page.getByTestId('frozen-report-sentAgainForALock-update-Opportunity'),
      ).toBeVisible({ timeout: 10_000 });
      await expect(
        page.getByTestId('frozen-report-sentAgainForALock-placeholder-Account'),
      ).toBeVisible({ timeout: 10_000 });
      // The calls a trigger refused for a limit, sent again smaller.
      await expect(page.getByTestId('frozen-report-smaller-calls-insert-Contact')).toBeVisible({
        timeout: 10_000,
      });
      // The report closes on a checkpoint of the org the load filled.
      await expect(page.getByTestId('frozen-report-checkpoint-now')).toContainText(
        `keep ${QA_SANDBOX.alias} as it is now`,
      );

      await expectReadable(page, theme);
    });

    test('Frozen dataset reload report naming what its purge took, left and could not take', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'frozen', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await bridge.waitForMessage('frozen:status', { timeout: 10_000 });
      await answerAll(page, 'frozen:status', 'frozen:status:response', {
        status: FROZEN_STATUS_WITH_DATASET,
      });
      await page.getByTestId('page-tab-load').click();
      await pickFrozenTarget(page);
      await expect(page.getByTestId('frozen-load-run')).toBeEnabled({ timeout: 10_000 });
      await page.getByTestId('frozen-load-reload').check();
      await page.getByTestId('frozen-load-run').click();
      // The plan of its purge first, then the question, typed, with what it deletes.
      await bridge.waitForMessage('frozen:load:preview', { timeout: 10_000 });
      await answerAll(page, 'frozen:load:preview', 'frozen:load:preview:response', {
        plan: FROZEN_RELOAD_PLAN,
      });
      const confirm = page.getByRole('dialog', {
        name: `Delete and load the same data again into ${QA_SANDBOX.alias}`,
      });
      await confirm.waitFor({ state: 'visible', timeout: 10_000 });
      await expect(confirm).toContainText(`This reload deletes from ${QA_SANDBOX.alias}`);
      await expectReadable(page, theme, '[role="dialog"]');
      await confirm.getByTestId('danger-input').fill(QA_SANDBOX.alias);
      await confirm.getByTestId('danger-confirm-btn').click();
      await bridge.waitForMessage('frozen:load', { timeout: 10_000 });
      // Per object, what the purge deleted and deactivated; what it left of a
      // load that did not say what it created; and its refusals, grouped by why.
      await answerAll(page, 'frozen:load', 'frozen:load:response', {
        report: FROZEN_RELOAD_REPORT_WITH_PURGE,
      });
      const purge = page.getByTestId('frozen-report-purge');
      await expect(purge.locator('table').first().locator('tbody tr')).toHaveCount(3, {
        timeout: 10_000,
      });
      await expect(
        page.getByTestId('frozen-report-purge-failures').locator('tbody tr'),
      ).toHaveCount(2, { timeout: 10_000 });
      await page
        .getByTestId('frozen-report-purge-left')
        .waitFor({ state: 'visible', timeout: 10_000 });

      await expectReadable(page, theme);
    });

    test('Frozen dataset load a cancel stopped, marking apart the object it cut short', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'frozen', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await bridge.waitForMessage('frozen:status', { timeout: 10_000 });
      await answerAll(page, 'frozen:status', 'frozen:status:response', {
        status: FROZEN_STATUS_WITH_DATASET,
      });
      await page.getByTestId('page-tab-load').click();
      await pickFrozenTarget(page);
      await expect(page.getByTestId('frozen-load-run')).toBeEnabled({ timeout: 10_000 });
      await page.getByTestId('frozen-load-run').click();
      await bridge.waitForMessage('frozen:load', { timeout: 10_000 });
      // A line of each mark: an object written whole, one the target refused
      // a row of, one still going, and the one the cancel cut short.
      for (const line of [
        {
          phase: 'insert',
          objectName: 'Account',
          status: 'done',
          progress: 40,
          message: 'Account: 3 inserted, 0 reused, 0 duplicates skipped, 0 failed',
        },
        {
          phase: 'insert',
          objectName: 'Opportunity',
          status: 'error',
          progress: 50,
          message: 'Opportunity: 1 inserted, 0 reused, 0 duplicates skipped, 1 failed',
        },
        {
          phase: 'insert',
          objectName: 'Contact',
          status: 'started',
          progress: 60,
          message: 'Inserting Contact',
        },
        {
          phase: 'insert',
          objectName: 'Contact',
          status: 'stopped',
          progress: 60,
          message:
            'Contact: 200 inserted, 0 reused, 0 duplicates skipped, 0 failed, ' +
            '99 not inserted: the load was cancelled first',
        },
      ]) {
        await answerAll(page, 'frozen:load', 'frozen:load:progress', line);
      }
      await answerAll(page, 'frozen:load', 'frozen:load:error', {
        message:
          'The load was cancelled after it had created 204 record(s) (Account: 3, Opportunity: ' +
          '1, Contact: 200). What it created is kept in the mapping: a removal deletes it, and a ' +
          'reload deletes it or finds it again.',
        code: 'LOAD_CANCELLED',
        retryable: false,
        // What the sweep asked with the reload took before the cancel, said beside it.
        sweeps: [
          {
            loadedAt: '2026-10-22T09:00:00.000Z',
            result: {
              status: 'cancelled',
              objects: [
                {
                  objectApiName: 'Task',
                  found: 230,
                  deleted: 200,
                  alreadyGone: 0,
                  keptChanged: 0,
                  refused: 0,
                  reasons: [],
                },
              ],
              unread: [],
              handWork: [],
            },
          },
        ],
        // And what it sent again for a record lock before it, said beside it too.
        sentAgainForALock: [
          { objectApiName: 'Contact', write: 'insert', rows: 12, written: 12, stillLocked: 0 },
          { objectApiName: 'Account', write: 'delete', rows: 2, written: 1, stillLocked: 1 },
        ],
        // And what it wrote per object before it, which no report follows.
        writtenPerObject: [
          {
            objectApiName: 'Account',
            inserted: 3,
            placeholders: 0,
            failed: 0,
            deleted: 1,
            deactivated: 0,
          },
          {
            objectApiName: 'Opportunity',
            inserted: 1,
            placeholders: 0,
            failed: 1,
            deleted: 0,
            deactivated: 0,
          },
          {
            objectApiName: 'Contact',
            inserted: 200,
            placeholders: 0,
            failed: 0,
            deleted: 0,
            deactivated: 0,
          },
        ],
      });
      const lines = page.getByTestId('frozen-load-progress').locator('li');
      await expect(lines).toHaveCount(4, { timeout: 10_000 });
      await expect(lines.last().locator('span').first()).toHaveClass(/bg-status-warning/);
      await page.getByTestId('frozen-error').waitFor({ state: 'visible', timeout: 10_000 });
      await page
        .getByTestId('frozen-load-error-sweeps')
        .waitFor({ state: 'visible', timeout: 10_000 });
      await page
        .getByTestId('frozen-load-error-sent-again-for-a-lock')
        .waitFor({ state: 'visible', timeout: 10_000 });
      await page
        .getByTestId('frozen-load-error-written')
        .waitFor({ state: 'visible', timeout: 10_000 });

      await expectReadable(page, theme);
    });

    test('Frozen dataset load running, with its Cancel and the note once it is asked', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'frozen', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await bridge.waitForMessage('frozen:status', { timeout: 10_000 });
      await answerAll(page, 'frozen:status', 'frozen:status:response', {
        status: FROZEN_STATUS_WITH_DATASET,
      });
      await page.getByTestId('page-tab-load').click();
      await pickFrozenTarget(page);
      await expect(page.getByTestId('frozen-load-run')).toBeEnabled({ timeout: 10_000 });
      await page.getByTestId('frozen-load-run').click();
      await bridge.waitForMessage('frozen:load', { timeout: 10_000 });
      await page.getByTestId('frozen-load-cancel').waitFor({ state: 'visible', timeout: 10_000 });
      await expect(page.getByTestId('frozen-load-cancel')).toHaveText('Stop the run');
      await expectReadable(page, theme);

      await page.getByTestId('frozen-load-cancel').click();
      await bridge.waitForMessage('execution:abort', { timeout: 10_000 });
      await page.getByTestId('frozen-load-stopping').waitFor({ state: 'visible', timeout: 10_000 });

      await expectReadable(page, theme);
    });

    test('Frozen dataset preview of a reload, per object, with nothing written', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'frozen', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await bridge.waitForMessage('frozen:status', { timeout: 10_000 });
      await answerAll(page, 'frozen:status', 'frozen:status:response', {
        status: FROZEN_STATUS_WITH_DATASET,
      });
      await page.getByTestId('page-tab-load').click();
      await pickFrozenTarget(page);
      await expect(page.getByTestId('frozen-load-preview')).toBeEnabled({ timeout: 10_000 });
      await page.getByTestId('frozen-load-reload').check();
      await page.getByTestId('frozen-load-preview').click();
      await bridge.waitForMessage('frozen:load:preview', { timeout: 10_000 });
      await answerAll(page, 'frozen:load:preview', 'frozen:load:preview:response', {
        plan: FROZEN_RELOAD_PLAN,
      });
      await expect(page.getByTestId('frozen-preview').locator('tbody tr')).toHaveCount(3, {
        timeout: 10_000,
      });
      await page
        .getByTestId('frozen-preview-excluded')
        .getByTestId('frozen-preview-admin-copy')
        .waitFor({ state: 'visible', timeout: 10_000 });
      // The target's validation rules and the defaults numbered per record, read too.
      await page
        .getByTestId('frozen-preview-rules-Contact')
        .waitFor({ state: 'visible', timeout: 10_000 });
      await page
        .getByTestId('frozen-preview-rules-on-change-Contact')
        .waitFor({ state: 'visible', timeout: 10_000 });
      await page
        .getByTestId('frozen-preview-placeholder-rules-Owner__c')
        .waitFor({ state: 'visible', timeout: 10_000 });
      await page
        .getByTestId('frozen-preview-defaults-per-record')
        .waitFor({ state: 'visible', timeout: 10_000 });
      // The fields it would leave out as maybe masks, and the box that writes them.
      await page
        .getByTestId('frozen-preview-may-hold-masks')
        .waitFor({ state: 'visible', timeout: 10_000 });
      await page
        .getByTestId('frozen-load-write-encrypted')
        .waitFor({ state: 'visible', timeout: 10_000 });

      await expectReadable(page, theme);
    });

    test('Frozen dataset extraction naming what it holds and cannot load as it is', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'frozen', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await page.getByTestId('page-tab-extract').click();
      await page.getByTestId('frozen-extract-tab').waitFor({ state: 'visible', timeout: 10_000 });
      // The runs read the saved configuration, and wait for one.
      await answerFrozenConfig(bridge, page);
      await expect(page.getByTestId('frozen-select-run')).toBeEnabled({ timeout: 10_000 });
      await page.getByTestId('frozen-select-run').click();
      await bridge.waitForMessage('frozen:select', { timeout: 10_000 });
      await answerAll(page, 'frozen:select', 'frozen:select:response', {
        selection: {
          combinations: [{ combinationKey: 'stage=Won', axisValues: { stage: 'Won' } }],
          uncovered: [],
          volumetry: { measured: { Opportunity: 1 }, total: 1, budgetMax: 2500 },
          selectedAt: '2026-09-20T09:00:00.000Z',
          selectionPath: '/home/qa/.sandforge-sas/selection.json',
          graph: { objects: 50, truncated: true, maxNodes: 50 },
        },
      });
      await expect(page.getByTestId('frozen-extract-run')).toBeEnabled({ timeout: 10_000 });
      await page.getByTestId('frozen-extract-run').click();
      await bridge.waitForMessage('frozen:extract', { timeout: 10_000 });
      // Cut at the cap, with records the platform writes itself left out and
      // records that need an object the configuration excludes.
      await answerAll(page, 'frozen:extract', 'frozen:extract:response', {
        datasetDir: '/home/qa/.sandforge-sas/dataset',
        files: ['manifest.json'],
        recordCount: 9,
        manifest: {
          ...FROZEN_STATUS_WITH_DATASET.manifest,
          coverage: {
            objects: 50,
            truncated: true,
            maxNodes: 50,
            unboundedObjects: [],
            filesLeftOut: [],
            leftToThePlatform: [
              {
                objectApiName: 'FeedItem',
                count: 1,
                note: '1 tracked change left out: the platform writes them itself',
              },
            ],
            exclusionCosts: [
              {
                objectApiName: 'OpportunityLineItem',
                excludedObject: 'PricebookEntry',
                count: 3,
                note: '3 OpportunityLineItem records cannot be loaded without their price',
              },
              {
                objectApiName: 'Order',
                excludedObject: 'PricebookEntry',
                count: 2,
                note: '2 Order records past Draft will be loaded as drafts and stay so',
              },
            ],
          },
        },
      });
      await expect(page.getByTestId('frozen-extract-coverage')).toContainText(
        'OpportunityLineItem (3) → PricebookEntry',
        { timeout: 10_000 },
      );

      await expectReadable(page, theme);
    });

    test('Frozen dataset extraction listing what it kept in clear text with no rule, then the rules Clear these wrote', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'frozen', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await page.getByTestId('page-tab-extract').click();
      await page.getByTestId('frozen-extract-tab').waitFor({ state: 'visible', timeout: 10_000 });
      // The runs read the saved configuration, and wait for one.
      await answerFrozenConfig(bridge, page);
      await expect(page.getByTestId('frozen-select-run')).toBeEnabled({ timeout: 10_000 });
      await page.getByTestId('frozen-select-run').click();
      await bridge.waitForMessage('frozen:select', { timeout: 10_000 });
      await answerAll(page, 'frozen:select', 'frozen:select:response', {
        selection: {
          combinations: [{ combinationKey: 'stage=Won', axisValues: { stage: 'Won' } }],
          uncovered: [],
          volumetry: { measured: { Opportunity: 1 }, total: 1, budgetMax: 2500 },
          selectedAt: '2026-09-20T09:00:00.000Z',
          selectionPath: '/home/qa/.sandforge-sas/selection.json',
        },
      });
      await expect(page.getByTestId('frozen-extract-run')).toBeEnabled({ timeout: 10_000 });
      await page.getByTestId('frozen-extract-run').click();
      await bridge.waitForMessage('frozen:extract', { timeout: 10_000 });
      await answerAll(page, 'frozen:extract', 'frozen:extract:response', {
        datasetDir: '/home/qa/.sandforge-sas/dataset',
        files: ['manifest.json'],
        recordCount: 9,
        manifest: {
          ...FROZEN_STATUS_WITH_DATASET.manifest,
          coverage: {
            objects: 4,
            truncated: false,
            maxNodes: 200,
            unboundedObjects: [],
            filesLeftOut: [],
            requiredLeftEmpty: ['OpportunityLineItem.Quantity'],
            keptWithoutARule: ['Contact.GenderIdentity', 'Opportunity.StageName'],
            encryptedNotKept: ['Contact.SSN__c'],
          },
        },
      });
      await expect(page.getByTestId('frozen-kept-without-rule-list')).toContainText(
        'Contact.GenderIdentity, Opportunity.StageName',
        { timeout: 10_000 },
      );
      await expect(page.getByTestId('frozen-extract-encrypted')).toContainText('Contact.SSN__c');
      await expectReadable(page, theme);

      await page.getByTestId('frozen-kept-without-rule-clear').click();
      await bridge.waitForMessage('frozen:rules:clear', { timeout: 10_000 });
      await answerAll(page, 'frozen:rules:clear', 'frozen:rules:clear:response', {
        rulesPath: '/home/qa/.sandforge-sas/rules.json',
        rulesVersion: '1.1.0',
        cleared: ['Contact.GenderIdentity'],
        alreadyRuled: ['Opportunity.StageName'],
      });
      await expect(page.getByTestId('frozen-kept-without-rule-written')).toContainText(
        'rules 1.1.0',
        { timeout: 10_000 },
      );
      await expect(page.getByTestId('frozen-kept-without-rule-already')).toBeVisible();

      await expectReadable(page, theme);
    });

    test('Frozen selection saying the step it is at, then where it stopped and what it kept', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'frozen', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await page.getByTestId('page-tab-extract').click();
      await page.getByTestId('frozen-extract-tab').waitFor({ state: 'visible', timeout: 10_000 });
      // The runs read the saved configuration, and wait for one.
      await answerFrozenConfig(bridge, page);
      await expect(page.getByTestId('frozen-select-run')).toBeEnabled({ timeout: 10_000 });
      await page.getByTestId('frozen-select-run').click();
      const request = await bridge.waitForMessage('frozen:select', { timeout: 10_000 });
      await bridge.respond(
        'frozen:select:progress',
        { phase: 'candidate', combinationKey: 'origin=Email', candidate: 2, candidates: 3 },
        request.id as string,
      );
      await page.getByTestId('frozen-select-progress').waitFor({ timeout: 10_000 });
      await expectReadable(page, theme);

      await bridge.respond(
        'frozen:select:response',
        {
          selection: {
            combinations: [{ combinationKey: 'origin=Chat', axisValues: { origin: 'Chat' } }],
            uncovered: [],
            volumetry: { measured: { Case: 3 }, total: 3, budgetMax: 400, summed: true },
            selectedAt: '2026-10-16T09:00:00.000Z',
            selectionPath: '/home/qa/.sandforge-sas/selection.json',
            stopped: {
              reason: 'timeout',
              during: 'combination',
              combinationKey: 'origin=Email',
              candidate: 2,
              candidates: 3,
              notProbed: ['origin=Phone', 'origin=Web'],
            },
          },
        },
        request.id as string,
      );
      await page.getByTestId('frozen-selection-stopped').waitFor({ timeout: 10_000 });
      await page.getByTestId('frozen-selection-summed').waitFor({ timeout: 10_000 });
      await expectReadable(page, theme);
    });

    test('CSV validation panel listing an error', async ({ page }) => {
      await openCsvImport(bridge, page, theme);
      await page.getByTestId('file-input').setInputFiles({
        name: 'accounts.csv',
        mimeType: 'text/csv',
        buffer: Buffer.from('Name,NumberOfEmployees\nAcme,twelve\nGlobex,40\n'),
      });
      await page.getByTestId('csv-preview').waitFor({ state: 'visible', timeout: 10_000 });
      await page.getByTestId('csv-object-selector').selectOption('Account');
      await bridge.waitForMessage('seed:describe-object', { timeout: 10_000 });
      await answerAll(page, 'seed:describe-object', 'seed:describe-object:response', {
        fields: [
          {
            fieldApiName: 'Name',
            label: 'Account Name',
            type: 'string',
            required: true,
            picklistValues: [],
            referenceTo: [],
            length: 255,
          },
          {
            fieldApiName: 'NumberOfEmployees',
            label: 'Employees',
            type: 'int',
            required: false,
            picklistValues: [],
            referenceTo: [],
            length: 0,
          },
        ],
      });
      await expect(page.getByTestId('csv-next-button')).toBeEnabled({ timeout: 10_000 });
      await page.getByTestId('csv-next-button').click();
      await page.getByTestId('csv-step-map').waitFor({ state: 'visible', timeout: 10_000 });
      await expect(page.getByTestId('csv-next-button')).toBeEnabled({ timeout: 10_000 });
      await page.getByTestId('csv-next-button').click();
      await bridge.waitForMessage('seed:csv:validate', { timeout: 10_000 });
      await answerAll(page, 'seed:csv:validate', 'seed:csv:validate:response', {
        valid: false,
        errors: [
          {
            row: 2,
            column: 'NumberOfEmployees',
            field: 'NumberOfEmployees',
            errorType: 'type_mismatch',
            message: 'Field "NumberOfEmployees" takes a number with a dot and no spaces',
            expected: 'number',
            value: 'twelve',
          },
        ],
        errorCount: 1,
        errorRowCount: 1,
        warningCount: 0,
      });
      await expect(page.getByText('twelve', { exact: true })).toBeVisible({ timeout: 10_000 });

      await expectReadable(page, theme);
    });

    test('DataOps cleanup scan of how filled each field is, with every note a scan can carry', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'dataops', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await page.getByTestId('dataops-page').waitFor({ timeout: 10_000 });
      await bridge.waitForMessage('backup:list', { timeout: 10_000 });
      await answerAll(page, 'backup:list', 'backup:list:result', { backups: [] });
      await answerAll(
        page,
        'dataops:anonymization-templates',
        'dataops:anonymization-templates:response',
        { templates: [] },
      );
      await page.getByTestId('page-tab-cleanup').click();
      await bridge.waitForMessage('seed:describe-global', { timeout: 10_000 });
      await answerAll(page, 'seed:describe-global', 'seed:describe-global:response', {
        objects: [
          { apiName: 'Account', label: 'Account' },
          { apiName: 'Contact', label: 'Contact' },
        ],
      });
      await page.getByTestId('cleanup-object-option-Contact').check();
      await page.getByTestId('cleanup-object-option-Account').check();
      await page.getByTestId('cleanup-scan-btn').click();
      await bridge.waitForMessage('dataops:cleanup:scan', { timeout: 10_000 });
      // One object with every section a scan can fill — a required field left
      // empty, a search that reached its limit, fields of each kind not counted,
      // a refused check — and one the org would not describe.
      await answerAll(page, 'dataops:cleanup:scan', 'dataops:cleanup:scan:response', {
        orgId: DEV_SANDBOX.id,
        staleDays: 365,
        scannedAt: '2026-09-01T10:00:00.000Z',
        orphanThreshold: 0.9,
        bounds: { duplicateGroupLimit: 2000, duplicateSample: 20, singleFieldQueries: 20 },
        objects: [
          {
            status: 'scanned',
            objectApiName: 'Contact',
            label: 'Contact',
            totalRecords: 4200,
            fields: [
              { fieldApiName: 'Fax', label: 'Fax', filled: 0, required: false },
              { fieldApiName: 'Title', label: 'Title', filled: 900, required: false },
              { fieldApiName: 'LastName', label: 'Last Name', filled: 4100, required: true },
              { fieldApiName: 'Email', label: 'Email', filled: 4150, required: false },
            ],
            unmeasured: [
              { fieldApiName: 'Description', label: 'Description', reason: 'not-countable' },
              { fieldApiName: 'Interests__c', label: 'Interests', reason: 'query-budget' },
              { fieldApiName: 'Region__c', label: 'Region', reason: 'refused' },
            ],
            duplicates: {
              keyField: 'Email',
              keyLabel: 'Email',
              groups: [
                { value: 'shared@example.com', count: 4 },
                { value: 'twice@example.com', count: 2 },
              ],
              groupCount: 2000,
              recordCount: 4006,
              truncated: true,
            },
            stale: { days: 365, records: 1300 },
            orphans: [],
            keyFields: [
              { fieldApiName: 'Email', label: 'Email' },
              { fieldApiName: 'Title', label: 'Title' },
            ],
            errors: [
              {
                check: 'fill',
                message: 'QUERY_TIMEOUT: Your query request was running for too long.',
              },
            ],
            deletable: true,
          },
          {
            status: 'failed',
            objectApiName: 'Account',
            message: 'INVALID_TYPE: sObject type is not supported.',
          },
        ],
      });
      const contact = page.getByTestId('cleanup-object-Contact');
      await contact.waitFor({ state: 'visible', timeout: 10_000 });
      await expect(contact.getByTestId('quality-duplicate-table')).toBeVisible();
      await expect(contact.getByTestId('quality-unmeasured-refused')).toBeVisible();
      await contact.getByTestId('quality-all-fields').locator('summary').click();
      await expect(contact.getByTestId('quality-all-fields-table')).toBeVisible();

      await expectReadable(page, theme);
    });

    test('DataOps compliance: an inventory, a request found, its erasure reviewed, and the log', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'dataops', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await page.getByTestId('dataops-page').waitFor({ timeout: 10_000 });
      await bridge.waitForMessage('backup:list', { timeout: 10_000 });
      await answerAll(page, 'backup:list', 'backup:list:result', { backups: [] });
      await answerAll(
        page,
        'dataops:anonymization-templates',
        'dataops:anonymization-templates:response',
        { templates: [] },
      );
      await page.getByTestId('page-tab-gdpr').click();
      await bridge.waitForMessage('seed:describe-global', { timeout: 10_000 });
      await answerAll(page, 'seed:describe-global', 'seed:describe-global:response', {
        objects: [
          { apiName: 'Contact', label: 'Contact' },
          { apiName: 'Case', label: 'Case' },
        ],
      });
      await page.getByTestId('compliance-object-option-Contact').check();
      await page.getByTestId('compliance-object-option-Case').check();
      await page.getByTestId('inventory-run-btn').click();
      await bridge.waitForMessage('dataops:pii-inventory', { timeout: 10_000 });
      // Every note an inventory can carry: a field found from its values, one
      // empty in the sample, a sample the org refused, an object it refused.
      await answerAll(page, 'dataops:pii-inventory', 'dataops:pii-inventory:response', {
        orgId: DEV_SANDBOX.id,
        scannedAt: '2026-09-23T10:00:00.000Z',
        sampleSize: 200,
        objects: [
          {
            status: 'scanned',
            objectApiName: 'Contact',
            label: 'Contact',
            sampled: 18,
            fields: [
              {
                fieldApiName: 'Email',
                label: 'Email',
                classification: 'PII',
                detectedBy: 'name',
                pattern: 'email',
                filled: 17,
                searchedFor: 'email',
              },
              {
                fieldApiName: 'Notes__c',
                label: 'Notes',
                classification: 'PII',
                detectedBy: 'content',
                pattern: 'email_content',
                filled: 12,
                matched: 3,
              },
              {
                fieldApiName: 'Fax',
                label: 'Fax',
                classification: 'PII',
                detectedBy: 'type',
                pattern: 'phone_type',
                filled: 0,
                searchedFor: 'phone',
              },
            ],
            nameField: { fieldApiName: 'Name', label: 'Full Name' },
          },
          {
            status: 'scanned',
            objectApiName: 'Case',
            label: 'Case',
            sampled: 0,
            fields: [],
            nameField: null,
            sampleError: 'QUERY_TIMEOUT: Your query request was running for too long.',
          },
          {
            status: 'failed',
            objectApiName: 'Nope__c',
            message: 'INVALID_TYPE: sObject type is not supported.',
          },
        ],
      });
      await expect(page.getByTestId('inventory-field-Fax')).toBeVisible({ timeout: 10_000 });

      await page.getByLabel('Email address').fill('jane.doe@example.com');
      await page.getByTestId('dsr-search-btn').click();
      await bridge.waitForMessage('dataops:dsr:search', { timeout: 10_000 });
      await answerAll(page, 'dataops:dsr:search', 'dataops:dsr:search:response', {
        requestId: '5b0a9b8c-3333-4000-8000-000000000000',
        orgId: DEV_SANDBOX.id,
        searchedAt: '2026-09-23T10:01:00.000Z',
        limit: 200,
        objects: [
          {
            status: 'searched',
            objectApiName: 'Contact',
            label: 'Contact',
            counted: 350,
            records: [
              { id: '003000000000001AAA', name: 'Jane Doe', matchedBy: ['Email'] },
              { id: '003000000000002AAA', name: null, matchedBy: ['Email'] },
            ],
            truncated: true,
            searched: [{ fieldApiName: 'Email', label: 'Email', kind: 'email' }],
          },
        ],
      });
      await expect(page.getByTestId('dsr-object-truncated')).toBeVisible({ timeout: 10_000 });
      await page.getByTestId('dsr-review-btn').click();
      await bridge.waitForMessage('dataops:dsr:erase', { timeout: 10_000 });
      await answerAll(page, 'dataops:dsr:erase', 'dataops:dsr:erase:response', {
        requestId: '5b0a9b8c-3333-4000-8000-000000000000',
        mode: 'anonymize',
        dryRun: true,
        plan: [
          {
            objectApiName: 'Contact',
            label: 'Contact',
            records: 2,
            fields: [
              { fieldApiName: 'Email', label: 'Email', method: 'fake' },
              { fieldApiName: 'Fax', label: 'Fax', method: 'nullify' },
            ],
            kept: [{ fieldApiName: 'Birthdate', label: 'Birthdate' }],
          },
        ],
      });
      await expect(page.getByTestId('removal-plan-kept')).toBeVisible({ timeout: 10_000 });
      await answerAll(page, 'dataops:dsr:log', 'dataops:dsr:log:response', {
        entries: [
          {
            requestId: '5b0a9b8c-3333-4000-8000-000000000000',
            orgId: DEV_SANDBOX.id,
            openedAt: '2026-09-23T10:01:00.000Z',
            events: [
              {
                kind: 'searched',
                at: '2026-09-23T10:01:00.000Z',
                searchedBy: ['email'],
                objects: [{ objectApiName: 'Contact', found: 2, truncated: true }],
              },
              {
                kind: 'erased',
                at: '2026-09-23T10:02:00.000Z',
                mode: 'delete',
                outcome: 'stopped',
                operationId: 'op-1',
                objects: [],
              },
            ],
          },
        ],
      });
      await expect(page.getByTestId('dsr-log-entries')).toBeVisible({ timeout: 10_000 });

      await expectReadable(page, theme);
    });

    test('DataOps compliance after an erasure, offering to delete the copies taken before it', async ({
      page,
    }) => {
      const requestId = '5b0a9b8c-4444-4000-8000-000000000000';
      await openPanel(bridge, page, 'dataops', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await page.getByTestId('dataops-page').waitFor({ timeout: 10_000 });
      await bridge.waitForMessage('backup:list', { timeout: 10_000 });
      await answerAll(page, 'backup:list', 'backup:list:result', { backups: [] });
      await answerAll(
        page,
        'dataops:anonymization-templates',
        'dataops:anonymization-templates:response',
        { templates: [] },
      );
      await page.getByTestId('page-tab-gdpr').click();
      await bridge.waitForMessage('seed:describe-global', { timeout: 10_000 });
      await answerAll(page, 'seed:describe-global', 'seed:describe-global:response', {
        objects: [{ apiName: 'Contact', label: 'Contact' }],
      });
      await page.getByTestId('compliance-object-option-Contact').check();
      await page.getByTestId('inventory-run-btn').click();
      await bridge.waitForMessage('dataops:pii-inventory', { timeout: 10_000 });
      await answerAll(page, 'dataops:pii-inventory', 'dataops:pii-inventory:response', {
        orgId: DEV_SANDBOX.id,
        scannedAt: '2026-09-23T10:00:00.000Z',
        sampleSize: 200,
        objects: [
          {
            status: 'scanned',
            objectApiName: 'Contact',
            label: 'Contact',
            sampled: 18,
            fields: [
              {
                fieldApiName: 'Email',
                label: 'Email',
                classification: 'PII',
                detectedBy: 'name',
                pattern: 'email',
                filled: 17,
                searchedFor: 'email',
              },
            ],
            nameField: { fieldApiName: 'Name', label: 'Full Name' },
          },
        ],
      });
      await page.getByLabel('Email address').fill('jane.doe@example.com');
      await page.getByTestId('dsr-search-btn').click();
      await bridge.waitForMessage('dataops:dsr:search', { timeout: 10_000 });
      await answerAll(page, 'dataops:dsr:search', 'dataops:dsr:search:response', {
        requestId,
        orgId: DEV_SANDBOX.id,
        searchedAt: '2026-09-23T10:01:00.000Z',
        limit: 200,
        objects: [
          {
            status: 'searched',
            objectApiName: 'Contact',
            label: 'Contact',
            counted: 1,
            records: [{ id: '003000000000001AAA', name: 'Jane Doe', matchedBy: ['Email'] }],
            truncated: false,
            searched: [{ fieldApiName: 'Email', label: 'Email', kind: 'email' }],
          },
        ],
      });
      await page.getByTestId('dsr-review-btn').click();
      await bridge.waitForMessage('dataops:dsr:erase', { timeout: 10_000 });
      await answerAll(page, 'dataops:dsr:erase', 'dataops:dsr:erase:response', {
        requestId,
        mode: 'anonymize',
        dryRun: true,
        plan: [
          {
            objectApiName: 'Contact',
            label: 'Contact',
            records: 1,
            fields: [{ fieldApiName: 'Email', label: 'Email', method: 'fake' }],
            kept: [],
          },
        ],
      });
      await page.getByTestId('dsr-erase-btn').click();
      await page.getByTestId('danger-input').fill(DEV_SANDBOX.alias);
      // The confirmation waits for what the org runs as the records are written over.
      await nothingFires(page);
      const reviews = (await bridge.getMessages('dataops:dsr:erase')).length;
      await page.getByTestId('danger-confirm-btn').click();
      await expect
        .poll(async () => (await bridge.getMessages('dataops:dsr:erase')).length)
        .toBeGreaterThan(reviews);
      const [erasure] = (await bridge.getMessages('dataops:dsr:erase')).slice(-1);
      await sendExtensionMessage(page, {
        type: 'dataops:dsr:erase:response',
        id: 'resp-erasure',
        correlationId: String(erasure?.id),
        payload: {
          requestId,
          mode: 'anonymize',
          dryRun: false,
          plan: [],
          outcome: {
            status: 'success',
            done: 1,
            failed: 0,
            objects: [{ objectApiName: 'Contact', done: 1, failed: 0 }],
            errors: [],
          },
          // What its mute assigned, kept quiet and took back, read with the rest.
          mutedAutomation: {
            state: 'muted',
            assigned: ['Flow_Bypass'],
            held: [],
            permissions: ['Skip_Flows'],
            silenced: [
              {
                objectApiName: 'Contact',
                kind: 'flow',
                name: 'Notify Owner',
                permission: 'Skip_Flows',
              },
            ],
            stillRan: [
              {
                objectApiName: 'Contact',
                kind: 'trigger',
                name: 'ContactTrigger',
                why: 'noBypass',
              },
            ],
            released: true,
            takenBack: ['Flow_Bypass'],
          },
        },
      });
      await expect(page.getByTestId('removal-outcome')).toBeVisible({ timeout: 10_000 });
      await expect(page.getByTestId('dsr-erase-muted-released')).toHaveText(
        'Taken back as the run ended: Flow_Bypass.',
      );
      // What the machine keeps of the org from before, in every store: the
      // panel deletes the backup and the checkpoint, a terminal the snapshot.
      await bridge.waitForMessage('dataops:copies', { timeout: 10_000 });
      await answerAll(page, 'dataops:copies', 'dataops:copies:response', {
        organizationIds: ['00Dxx0000001234EAA'],
        copies: [
          {
            kind: 'backup',
            id: 'bk-before',
            takenAt: '2026-09-20T10:00:00.000Z',
            records: 120,
            objects: ['Contact'],
          },
          {
            kind: 'checkpoint',
            id: 'ck-20260919-080000-a1b2',
            takenAt: '2026-09-19T08:01:00.000Z',
            records: 300,
            objects: ['Account', 'Contact'],
            folder: '/home/me/.sandforge/checkpoints/00Dxx0000001234EAA/ck-20260919-080000-a1b2',
          },
          {
            kind: 'snapshot',
            id: 'cli-op-1',
            takenAt: '2026-09-18T10:00:00.000Z',
            records: 40,
            objects: ['Contact'],
            folder: '/home/me/.sandforge/backups',
          },
          { kind: 'backup', id: 'bk-damaged', objects: ['Contact'], doubt: 'unread' },
          { kind: 'backup', id: 'bk-alike', objects: ['Contact'], doubt: 'alike' },
        ],
        without: 3,
        unread: [{ folder: '/home/me/.sandforge/env', reason: 'EACCES' }],
      });
      await expect(page.getByTestId('dsr-backups-before')).toBeVisible({ timeout: 10_000 });
      await expect(page.getByTestId('dsr-backups-not-read-through')).toBeVisible();
      await expect(page.getByTestId('dsr-backups-alike')).toBeVisible();
      await expect(page.getByTestId('dsr-backups-without')).toBeVisible();
      await expect(page.getByTestId('dsr-backups-terminal')).toBeVisible();
      await expect(page.getByTestId('dsr-backups-unread')).toBeVisible();
      await expectReadable(page, theme);
      await page.getByTestId('dsr-backups-delete').click();
      await expect(page.getByTestId('dsr-backups-delete-confirm')).toBeVisible();
      await expectReadable(page, theme);
    });

    test('DataOps Backups after a masking verified clean, offering to delete the copies taken up to its snapshot', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'dataops', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await page.getByTestId('dataops-page').waitFor({ timeout: 10_000 });
      await bridge.waitForMessage('backup:list', { timeout: 10_000 });
      await answerAll(page, 'backup:list', 'backup:list:result', {
        backups: [
          {
            operationId: 'run-1-snapshot',
            orgId: MOCK_ORGS[0].id,
            timestamp: '2026-10-02T10:00:00.000Z',
            totalRecords: 3,
            totalSize: 0,
            status: 'completed',
            objectResults: [{ objectApiName: 'Contact', recordCount: 3, truncated: false }],
            masking: { templateId: 'tpl-gdpr-standard', templateName: 'GDPR Standard' },
          },
        ],
      });
      await answerAll(
        page,
        'dataops:anonymization-templates',
        'dataops:anonymization-templates:response',
        { templates: [] },
      );
      await page.getByTestId('page-tab-backup').click();
      await page.getByTestId('masking-verify-btn').click();
      await bridge.waitForMessage('dataops:anonymize:verify', { timeout: 10_000 });
      await answerAll(page, 'dataops:anonymize:verify', 'dataops:anonymize:verify:response', {
        verificationId: 'v-1',
        backupId: 'run-1-snapshot',
        from: 'snapshot',
        org: { name: 'dev1', type: 'Sandbox' },
        template: { id: 'tpl-gdpr-standard', name: 'GDPR Standard' },
        rules: [{ objectApiName: 'Contact', fieldApiName: 'Email', method: 'fake' }],
        keptAt: '2026-10-02T10:00:00.000Z',
        runId: 'run-1',
        objects: [
          {
            objectApiName: 'Contact',
            kept: 3,
            verified: 3,
            gone: 0,
            notRead: 0,
            fields: [
              { fieldApiName: 'Email', method: 'fake', compared: 3, left: 0, asItsRuleWrites: 0 },
            ],
            elsewhere: [],
            textFields: 4,
          },
        ],
        totals: {
          kept: 3,
          verified: 3,
          valuesLeft: 0,
          foundElsewhere: 0,
          gone: 0,
          notRead: 0,
          notKept: 0,
          historyLeft: 0,
        },
        reads: { requests: 2, maxRequests: 1000, stoppedAtBound: false, durationMs: 900 },
        verdict: 'clean',
        verifiedAt: '2026-10-02T11:00:00.000Z',
        history: null,
      });
      await bridge.waitForMessage('dataops:copies', { timeout: 10_000 });
      await answerAll(page, 'dataops:copies', 'dataops:copies:response', {
        organizationIds: ['00Dxx0000001234EAA'],
        before: '2026-10-02T10:00:00.000Z',
        copies: [
          {
            kind: 'backup',
            id: 'run-1-snapshot',
            takenAt: '2026-10-02T10:00:00.000Z',
            records: 3,
            objects: ['Contact'],
            origin: 'masking',
          },
          {
            kind: 'environment',
            id: 'cli-env-1',
            takenAt: '2026-10-01T10:00:00.000Z',
            records: 3,
            objects: ['Contact'],
            folder: '/home/me/.sandforge/env/00Dxx0000001234EAA/dev/dataops/contacts',
            environment: { name: 'dev', resource: 'contacts' },
          },
        ],
        unread: [],
      });
      await expect(page.getByTestId('masking-copies-before')).toBeVisible({ timeout: 10_000 });
      await page.getByTestId('masking-copies-delete').click();
      await expect(page.getByTestId('masking-copies-delete-confirm')).toBeVisible();
      await expectReadable(page, theme);
    });

    test('DataOps cleanup: every recommendation, a delete reviewed, and what the org refused', async ({
      page,
    }) => {
      await openPanel(bridge, page, 'dataops', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await page.getByTestId('dataops-page').waitFor({ timeout: 10_000 });
      await bridge.waitForMessage('backup:list', { timeout: 10_000 });
      await answerAll(page, 'backup:list', 'backup:list:result', { backups: [] });
      await answerAll(
        page,
        'dataops:anonymization-templates',
        'dataops:anonymization-templates:response',
        { templates: [] },
      );
      await page.getByTestId('page-tab-cleanup').click();
      await bridge.waitForMessage('seed:describe-global', { timeout: 10_000 });
      await answerAll(page, 'seed:describe-global', 'seed:describe-global:response', {
        objects: [{ apiName: 'Contact', label: 'Contact' }],
      });
      await page.getByTestId('cleanup-object-option-Contact').check();
      await page.getByTestId('cleanup-scan-btn').click();
      await bridge.waitForMessage('dataops:cleanup:scan', { timeout: 10_000 });
      await answerAll(page, 'dataops:cleanup:scan', 'dataops:cleanup:scan:response', {
        orgId: DEV_SANDBOX.id,
        staleDays: 365,
        scannedAt: '2026-09-23T10:00:00.000Z',
        orphanThreshold: 0.9,
        bounds: { duplicateGroupLimit: 2000, duplicateSample: 20, singleFieldQueries: 20 },
        objects: [
          {
            status: 'scanned',
            objectApiName: 'Contact',
            label: 'Contact',
            totalRecords: 4200,
            stale: { days: 365, records: 1300 },
            orphans: [
              {
                fieldApiName: 'AccountId',
                label: 'Account ID',
                referenceTo: 'Account',
                filled: 4150,
                empty: 50,
              },
            ],
            duplicates: {
              keyField: 'Email',
              keyLabel: 'Email',
              groups: [{ value: 'shared@example.com', count: 4 }],
              groupCount: 2000,
              recordCount: 4006,
              truncated: true,
            },
            keyFields: [
              { fieldApiName: 'Email', label: 'Email' },
              { fieldApiName: 'Phone', label: 'Business Phone' },
            ],
            errors: [
              {
                check: 'fill',
                message: 'QUERY_TIMEOUT: Your query request was running for too long.',
              },
            ],
          },
          {
            status: 'failed',
            objectApiName: 'Nope__c',
            message: 'INVALID_TYPE: sObject type is not supported.',
          },
        ],
      });
      await page.getByTestId('cleanup-stale-delete').click();
      await bridge.waitForMessage('dataops:cleanup:delete', { timeout: 10_000 });
      await answerAll(page, 'dataops:cleanup:delete', 'dataops:cleanup:delete:response', {
        objectApiName: 'Contact',
        dryRun: true,
        plan: {
          objectApiName: 'Contact',
          label: 'Contact',
          records: 1000,
          related: [{ objectApiName: 'Task', label: 'Task', records: 1200 }],
          uncounted: ['Actionable List Member'],
        },
        truncated: true,
      });
      await expect(page.getByTestId('cleanup-review-truncated')).toBeVisible({ timeout: 10_000 });
      await expect(page.getByTestId('removal-plan-uncounted')).toBeVisible();

      await expectReadable(page, theme);
    });

    test('Lineage legend and edge labels, on every kind of node the Reports graph draws', async ({
      page,
    }) => {
      await bridge.setup(page);
      await paintHostTheme(page, theme);
      await page.goto('/e2e/harness/unwired-reports.html');
      const lineage = page.getByTestId('lineage-graph');
      await lineage.scrollIntoViewIfNeeded();
      await expect(lineage.locator('.react-flow__edge-text')).toHaveCount(3, { timeout: 10_000 });
      // Read whole: no node covers a label.
      expect(await edgeLabelsUnderNodes(page, 'lineage-flow')).toEqual([]);

      await expectReadable(page, theme, '[data-testid="lineage-graph"]');
    });

    /*
     * A file of the panel that could not be fetched, as a remote window that
     * reconnects or a reinstall leaves it: Chromium's own failure of the
     * dynamic import, on the module the dev server serves for that part.
     */
    test('A page whose file could not be fetched: said in words, no URL, Reload panel', async ({
      page,
    }) => {
      await page.route('**/src/pages/Forge/ForgePage.tsx*', (route) => route.abort());
      await openPanel(bridge, page, 'forge', theme);
      const boundary = page.getByTestId('error-boundary');
      await expect(boundary).toBeVisible({ timeout: 10_000 });
      await expect(boundary.getByRole('heading')).toHaveText('Part of this panel did not load');
      // Recover drew the same failure again, under Chromium's English and a
      // URL spelling the user's home folder.
      await expect(boundary).not.toContainText('dynamically imported');
      await expect(boundary).not.toContainText('ForgePage');
      await expect(page.getByTestId('error-recover-btn')).toHaveCount(0);

      await expectReadable(page, theme);
      await page.getByTestId('error-reload-panel-btn').click();
      const reload = await bridge.waitForMessage('panel:reload');
      expect(reload.payload).toEqual({ moduleId: 'forge' });
    });

    test('Monitor whose storage donut could not be fetched: the failure in its place, Live Operations and its Stop up', async ({
      page,
    }) => {
      await page.route('**/src/pages/Monitor/StorageDonut.tsx*', (route) => route.abort());
      await openPanel(bridge, page, 'monitor', theme);
      await bridge.seedOrgs([DEV_SANDBOX, QA_SANDBOX]);
      await bridge.waitForMessage('monitor:refresh', { timeout: 10_000 });
      await answerAll(page, 'monitor:refresh', 'monitor:data', {
        healthScore: 85,
        healthReport: null,
        jobs: [],
        limits: [],
        trends: {},
        lastUpdated: '2026-03-13T11:05:00Z',
      });
      await page.getByTestId('monitor-page').waitFor({ state: 'visible', timeout: 10_000 });
      await answerAll(page, 'monitor:live-operations', 'monitor:live-operations:response', {
        operations: [
          {
            operationId: 'op-forge',
            module: 'forge',
            description: 'forge run',
            status: 'running',
            percentage: 60,
            processedRecords: 120,
            totalRecords: 0,
            currentStep: 'Inserting Contact',
            startedAt: '2026-03-13T11:00:00Z',
            elapsedMs: 5000,
            recordsPerSecond: 24,
          },
        ],
      });
      await bridge.waitForMessage('monitor:storage', { timeout: 10_000 });
      await answerAll(page, 'monitor:storage', 'monitor:storage:response', {
        success: true,
        totalRecords: 81100,
        objectCount: 216,
        objects: [
          { objectName: 'ObjectPermissions', label: 'Object Permissions', recordCount: 37000 },
          { objectName: 'LoginHistory', label: 'Login History', recordCount: 7200 },
        ],
      });

      // The page's boundary caught it: a chart hidden from readers replaced the
      // whole page, the Stop of a running clone with it.
      const failed = page.getByTestId('storage-donut-failed');
      await expect(failed).toBeVisible({ timeout: 10_000 });
      await expect(failed).toContainText('This part did not load');
      await expect(page.getByTestId('error-boundary')).toHaveCount(0);
      await expect(page.getByTestId('cancel-op-forge')).toBeVisible();
      await expect(page.getByTestId('storage-row-LoginHistory')).toBeVisible();

      await failed.scrollIntoViewIfNeeded();
      await expectReadable(page, theme);
      await page.getByTestId('storage-donut-failed-reload').click();
      expect((await bridge.waitForMessage('panel:reload')).payload).toEqual({
        moduleId: 'monitor',
      });
    });

    test('The welcome tour whose file could not be fetched: closed, the page up, a toast to reload', async ({
      page,
    }) => {
      await page.route('**/src/pages/Welcome/WelcomePage.tsx*', (route) => route.abort());
      await openPanel(bridge, page, 'home', theme);
      await page.getByTestId('home-page').waitFor({ timeout: 10_000 });
      await bridge.stream([{ type: 'onboarding:show', payload: {} }]);

      // It reached the root boundary, which took down the page, and whose
      // Recover threw again on every press, the tour still open in the store.
      const action = page.getByTestId('toast-action-panel-reload');
      await expect(action).toBeVisible({ timeout: 10_000 });
      await expect(page.getByTestId('floating-toasts')).toContainText(
        'Part of this panel did not load',
      );
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(page.getByTestId('error-boundary')).toHaveCount(0);
      await expect(page.getByTestId('home-page')).toBeVisible();

      await expectReadable(page, theme);
      await action.click();
      expect((await bridge.waitForMessage('panel:reload')).payload).toEqual({ moduleId: 'home' });
    });

    test('A page whose chunk takes its time: a spinner once the wait is past a moment', async ({
      page,
    }) => {
      // The panel stayed empty for as long as the chunks took, as each round
      // of fetches is a network round trip on a remote workspace.
      await page.route('**/src/pages/Home/HomePage.tsx*', async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 3000));
        await route.continue();
      });
      await openPanel(bridge, page, 'home', theme);
      const loading = page.getByTestId('panel-loading');
      await expect(loading.getByRole('status', { name: 'Loading...' })).toBeVisible({
        timeout: 2500,
      });

      await expectReadable(page, theme);
    });

    test('CSV file past the rows one import takes, refused in words as it is read', async ({
      page,
    }) => {
      await openCsvImport(bridge, page, theme);
      const rows = Array.from({ length: 50_001 }, (_, i) => `Acme ${i}`);
      await page.getByTestId('file-input').setInputFiles({
        name: 'accounts.csv',
        mimeType: 'text/csv',
        buffer: Buffer.from(['Name', ...rows].join('\n')),
      });

      // Refused at Validate, once mapped, as "Invalid payload — records: Too big".
      await expect(page.getByTestId('csv-file-refusal')).toContainText(
        'This file holds more than 50,000 rows, the most CSV Upload takes at a time.',
        { timeout: 10_000 },
      );
      await expect(page.getByTestId('csv-preview')).toHaveCount(0);
      await expect(page.getByTestId('csv-next-button')).toBeDisabled();

      // The object chosen after the file leaves the refusal said.
      await page.getByTestId('csv-object-selector').selectOption('Account');
      await bridge.waitForMessage('seed:describe-object', { timeout: 10_000 });
      await answerAll(page, 'seed:describe-object', 'seed:describe-object:response', {
        fields: [],
      });
      await expect(page.getByTestId('csv-file-refusal')).toContainText('more than 50,000 rows');
      await expect(page.getByTestId('csv-next-button')).toBeDisabled();

      await expectReadable(page, theme);
    });

    test('CSV file of Excel in Western Europe: how it was read above its preview, and before Execute the values in no picklist', async ({
      page,
    }) => {
      await openCsvImport(bridge, page, theme);
      await page.getByTestId('file-input').setInputFiles({
        name: 'accounts.csv',
        mimeType: 'text/csv',
        buffer: Buffer.from('Name,Rating,City\nSociété,Lukewarm\nGlobex,Hot,Nice\n', 'latin1'),
      });
      await expect(page.getByTestId('csv-file-notes')).toContainText('Société', {
        timeout: 10_000,
      });
      await expect(page.getByTestId('csv-file-notes')).toContainText('fewer cells than the header');
      await expectReadable(page, theme);

      await page.getByTestId('csv-object-selector').selectOption('Account');
      await bridge.waitForMessage('seed:describe-object', { timeout: 10_000 });
      await answerAll(page, 'seed:describe-object', 'seed:describe-object:response', {
        fields: ['Name', 'Rating'].map((fieldApiName) => ({
          fieldApiName,
          label: fieldApiName,
          type: fieldApiName === 'Rating' ? 'picklist' : 'string',
          required: false,
          picklistValues: [],
          referenceTo: [],
          length: 255,
        })),
      });
      await expect(page.getByTestId('csv-next-button')).toBeEnabled({ timeout: 10_000 });
      await page.getByTestId('csv-next-button').click();
      await expect(page.getByTestId('mapping-select-Name')).toHaveValue('Name');
      await page.getByTestId('csv-next-button').click();
      await bridge.waitForMessage('seed:csv:validate', { timeout: 10_000 });
      await answerAll(page, 'seed:csv:validate', 'seed:csv:validate:response', {
        valid: true,
        errors: [],
        errorCount: 0,
        errorRowCount: 0,
        unlistedValues: [{ field: 'Rating', count: 1 }],
        warningCount: 1,
      });
      await expect(page.getByTestId('csv-unlisted-values')).toContainText('(Rating)', {
        timeout: 10_000,
      });
      await expectReadable(page, theme);
    });

    test('CSV map step: one list of fields for every column, and more columns mapped than one import takes', async ({
      page,
    }) => {
      await openCsvImport(bridge, page, theme);
      const headers = Array.from({ length: 501 }, (_, i) => `Field${i}__c`);
      await page.getByTestId('file-input').setInputFiles({
        name: 'wide.csv',
        mimeType: 'text/csv',
        buffer: Buffer.from(`${headers.join(',')}\n${headers.map(() => 'x').join(',')}\n`),
      });
      await page.getByTestId('csv-preview').waitFor({ state: 'visible', timeout: 10_000 });
      await page.getByTestId('csv-object-selector').selectOption('Account');
      await bridge.waitForMessage('seed:describe-object', { timeout: 10_000 });
      await answerAll(page, 'seed:describe-object', 'seed:describe-object:response', {
        fields: headers.map((fieldApiName, i) => ({
          fieldApiName,
          label: `Field ${i}`,
          type: 'string',
          required: false,
          picklistValues: [],
          referenceTo: [],
          length: 255,
        })),
      });
      await expect(page.getByTestId('csv-next-button')).toBeEnabled({ timeout: 10_000 });
      await page.getByTestId('csv-next-button').click();
      await page.getByTestId('csv-step-map').waitFor({ state: 'visible', timeout: 10_000 });

      // A select of every field for each column: 501 × 502 options.
      expect(await page.locator('[data-testid="csv-step-map"] option').count()).toBe(501);
      await expect(page.getByTestId('csv-too-many-columns')).toContainText(
        '501 columns are mapped; CSV Upload takes 500 at a time.',
      );
      await expect(page.getByTestId('csv-next-button')).toBeDisabled();
      await expectReadable(page, theme);

      // One column left unmapped, and the import goes on.
      await page.getByRole('combobox', { name: 'Salesforce field for Field0__c' }).fill('');
      await expect(page.getByTestId('csv-too-many-columns')).toHaveCount(0);
      await expect(page.getByTestId('csv-next-button')).toBeEnabled();
    });

    test('Seed configure step on an Account of 150 fields, found by a filter', async ({ page }) => {
      const account = SEED_DESCRIBES.Account as { fields: Record<string, unknown>[] };
      const wide = {
        ...SEED_DESCRIBES,
        Account: {
          ...SEED_DESCRIBES.Account,
          fields: [
            ...account.fields,
            ...Array.from({ length: 146 }, (_, i) => ({
              fieldApiName: `Region${i}__c`,
              label: `Region ${i}`,
              type: 'string',
              required: i % 10 === 0,
              picklistValues: [],
              referenceTo: [],
              length: 80,
            })),
          ],
        },
      };
      await openSeedConfigure(bridge, page, theme, wide);
      const fields = page.getByTestId('step-configure-fields');
      await fields.getByTestId('field-filter-Account').waitFor({ timeout: 10_000 });
      // Past a hundred, the rows are drawn as they scroll into view.
      await expect(fields.getByTestId('virtual-list')).toBeVisible();
      await expectReadable(page, theme, '[data-testid="seed-step-configure-content"]');

      await page.getByLabel('Find a field of Account').fill('region 12');
      await expect(page.getByTestId('field-filter-count-Account')).toHaveText(
        /^Fields shown: 11 of \d+$/,
      );
      await page.getByLabel('Required only').check();
      await expect(page.getByTestId('field-filter-count-Account')).toHaveText(
        /^Fields shown: 1 of \d+$/,
      );
      await expectReadable(page, theme, '[data-testid="seed-step-configure-content"]');

      await page.getByLabel('Find a field of Account').fill('nothing like it');
      await expect(page.getByTestId('field-filter-none-Account')).toBeVisible();
      await expectReadable(page, theme, '[data-testid="seed-step-configure-content"]');
    });

    test('Seed configure step: the fields set by me, among 150, found by Set by me', async ({
      page,
    }) => {
      // The few fields set sat among the ones left as the describe gave them,
      // found again only by name.
      const account = SEED_DESCRIBES.Account as { fields: Record<string, unknown>[] };
      const wide = {
        ...SEED_DESCRIBES,
        Account: {
          ...SEED_DESCRIBES.Account,
          fields: [
            ...account.fields,
            ...Array.from({ length: 146 }, (_, i) => ({
              fieldApiName: `Region${i}__c`,
              label: `Region ${i}`,
              type: 'string',
              required: false,
              picklistValues: [],
              referenceTo: [],
              length: 80,
            })),
          ],
        },
      };
      await openSeedConfigure(bridge, page, theme, wide);
      const fields = page.getByTestId('step-configure-fields');
      await fields.getByTestId('field-filter-Account').waitFor({ timeout: 10_000 });
      const filter = page.getByLabel('Find a field of Account');

      await filter.fill('region 3');
      await page
        .getByLabel('Generation rule for Region 3', { exact: true })
        .selectOption('sequence');
      await filter.fill('region 5');
      await page.getByLabel('Generation rule for Region 5', { exact: true }).selectOption('static');
      await page.getByLabel('Static Value for Region 5', { exact: true }).fill('North');
      await filter.fill('');

      await page.getByLabel('Set by me').check();
      await expect(page.getByTestId('field-filter-count-Account')).toHaveText(
        /^Fields shown: 2 of \d+$/,
      );
      await expect(fields.getByTestId('field-Account-Region3__c')).toBeVisible();
      await expect(fields.getByTestId('field-Account-Region5__c')).toBeVisible();
      await expectReadable(page, theme, '[data-testid="seed-step-configure-content"]');

      await page.getByLabel('Required only').check();
      await expect(page.getByTestId('field-filter-none-Account')).toBeVisible();
      await expectReadable(page, theme, '[data-testid="seed-step-configure-content"]');
    });

    /*
     * A way to seed is a file fetched the first time it opens: one that could
     * not be fetched took the gallery, the way back and the page's header
     * with it, and only the page's boundary said so.
     */
    test('Seed whose CSV import could not be fetched: the failure in its place, the way back up', async ({
      page,
    }) => {
      await page.route('**/src/pages/Seed/CsvUpload/CsvUploadWizard.tsx*', (route) =>
        route.abort(),
      );
      await openPanel(bridge, page, 'seed', theme);
      await bridge.seedOrgs(MOCK_ORGS);
      await page.getByTestId('mode-card-csv').click();

      const failed = page.getByTestId('seed-csv-failed');
      await expect(failed).toBeVisible({ timeout: 10_000 });
      await expect(failed).toContainText('This part did not load');
      await expect(failed).not.toContainText('dynamically imported');
      await expect(page.getByTestId('error-boundary')).toHaveCount(0);
      await expect(page.getByTestId('back-to-modes')).toBeVisible();
      await expectReadable(page, theme);

      await page.getByTestId('seed-csv-failed-reload').click();
      expect((await bridge.waitForMessage('panel:reload')).payload).toEqual({ moduleId: 'seed' });

      await page.getByTestId('back-to-modes').click();
      await expect(page.getByTestId('seed-mode-selector')).toBeVisible();
    });
  });
}

/**
 * What a refusal offers, and a warning that says why a step holds: each
 * reached as refusal-ways-out.spec.ts reaches it and checks what it does,
 * then scanned on the four themes the page scans run on — every axe rule,
 * the roles and the names among them — with the contrast of what it paints
 * held to the bar, and text axe measured inside each part it adds.
 */
async function expectMeasuredReadable(
  page: Page,
  theme: ScannedTheme,
  ...within: string[]
): Promise<void> {
  const results = await checkAccessibility(page);
  expectNoViolations(results);
  for (const container of within) {
    expect(
      await contrastMeasuredIn(page, results, container),
      `axe measured no text inside ${container}`,
    ).toBeGreaterThan(0);
  }
  const shortfalls = await themeContrastShortfalls(page, vscodeTheme(theme));
  expect(shortfalls, shortfalls.join('\n')).toEqual([]);
}

/**
 * A notification, scanned as one: it floats over the page, and what it
 * covers is held to the bar where the page shows it uncovered.
 */
async function expectNotificationReadable(page: Page, theme: ScannedTheme): Promise<void> {
  const toasts = byTestId('floating-toasts');
  const results = await checkAccessibility(page);
  expectNoViolations(results);
  expect(await contrastMeasuredIn(page, results, toasts)).toBeGreaterThan(0);
  const shortfalls = await themeContrastShortfalls(page, vscodeTheme(theme), toasts);
  expect(shortfalls, shortfalls.join('\n')).toEqual([]);
}

/** The element a test id names, as a scan's selector. */
function byTestId(testId: string): string {
  return `[data-testid="${testId}"]`;
}

for (const theme of SCANNED_THEMES) {
  test.describe(`axe-core WCAG 2.1 AA — ${theme} — refusals and their ways out`, () => {
    test.describe.configure({ timeout: 60000 });
    let bridge: MockBridge;

    test.beforeEach(async ({ page }) => {
      bridge = new MockBridge();
      await paintHostTheme(page, theme);
    });

    test('Quick Sync refused for the data storage the target has left, with its three ways out', async ({
      page,
    }) => {
      await openModule(bridge, page, 'sync', { state: QUICK_SYNC_ON_PREVIEW });
      await refuseQuickSync(bridge, page);
      await page.getByTestId('quick-sync-storage-refusal').waitFor({ timeout: 10_000 });

      await expectMeasuredReadable(
        page,
        theme,
        byTestId('quick-sync-storage-refusal'),
        byTestId('quick-sync-open-in-wizard'),
        byTestId('quick-sync-open-forge'),
        byTestId('quick-sync-empty-first'),
      );
    });

    test('Quick Sync on one org on both sides, saying why Next stays off', async ({ page }) => {
      await openModule(bridge, page, 'sync');
      await page.getByTestId('quick-sync-start-btn').click();
      await page.getByTestId('quick-sync-source-select').selectOption(DEV_SANDBOX.id);
      await page.getByTestId('quick-sync-target-select').selectOption(DEV_SANDBOX.id);
      await page.getByTestId('quick-sync-same-org').waitFor({ timeout: 10_000 });

      await expectMeasuredReadable(page, theme, byTestId('quick-sync-same-org'));
    });

    test('Sync wizard on one org on both sides, saying why Next stays off', async ({ page }) => {
      await openModule(bridge, page, 'sync');
      await page.getByLabel('Source', { exact: true }).selectOption(DEV_SANDBOX.id);
      await page.getByLabel('Target', { exact: true }).selectOption(DEV_SANDBOX.id);
      await page.getByTestId('sync-same-org').waitFor({ timeout: 10_000 });

      await expectMeasuredReadable(page, theme, byTestId('sync-same-org'));
    });

    test('Quick Sync suggestions with one the source does not let SandForge take, struck and focused', async ({
      page,
    }) => {
      await openModule(bridge, page, 'sync', { state: QUICK_SYNC_ON_OBJECTS });
      await openQuickSyncObjects(page);
      // An inactive control is spared the contrast bar: the chips beside it are measured.
      await page.getByTestId('suggestion-chip-Case').focus();

      await expectMeasuredReadable(page, theme, byTestId('quick-sync-suggestions'));
    });

    test('Sync simulation whose target lacks an object, with Open Compare beside the words', async ({
      page,
    }) => {
      await openModule(bridge, page, 'sync', { state: { syncDraft: SYNC_READY_DRAFT } });
      await simulateUnwritable(bridge, page, 'notInTarget');
      await toMiddle(page, 'sync-write-check-open-compare');

      await expectMeasuredReadable(
        page,
        theme,
        byTestId('sync-write-check-unwritable-Invoice__c'),
        byTestId('sync-write-check-open-compare'),
      );
    });

    test('Migration offering to empty what an SFDMU export emptied first, held until a target, then offered', async ({
      page,
    }) => {
      await openModule(bridge, page, 'migration');
      await importDeletingFirst(bridge, page);
      await toMiddle(page, 'migration-empty-first');
      await expectMeasuredReadable(page, theme, byTestId('migration-empty-first-hint'));

      await page.getByTestId('migration-run-source').selectOption(DEV_SANDBOX.id);
      await page.getByTestId('migration-run-target').selectOption(QA_SANDBOX.id);
      await expect(page.getByTestId('migration-empty-first')).toBeEnabled();
      await toMiddle(page, 'migration-empty-first');
      await expectMeasuredReadable(page, theme, byTestId('migration-empty-first'));
    });

    test('Seed Clone refused for its storage, naming its heaviest objects and the ways out', async ({
      page,
    }) => {
      await openModule(bridge, page, 'seed');
      await refuseCloneForStorage(bridge, page);

      await expectMeasuredReadable(page, theme, byTestId('clone-error'));
    });

    test('Seed Clone preview refused for an object the target does not show, and the copy for the admin', async ({
      page,
    }) => {
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
      await openModule(bridge, page, 'seed');
      await refuseClonePreviewForMissingObject(bridge, page);

      await expectMeasuredReadable(
        page,
        theme,
        byTestId('clone-error'),
        byTestId('clone-admin-copy'),
      );

      await page.getByTestId('clone-admin-copy').click();
      await expect(page.getByTestId('clone-admin-copy-copied')).toHaveText('Copied');
      await expectMeasuredReadable(page, theme, byTestId('clone-admin-copy-copied'));
    });

    test('CSV import refused for its storage, saying none of its rows fits', async ({ page }) => {
      await openModule(bridge, page, 'seed');
      await refuseCsvForStorage(bridge, page);
      await toMiddle(page, 'csv-error');

      await expectMeasuredReadable(page, theme, byTestId('csv-error'));
    });

    test('Frozen load refused for its storage, with the ways out of a dataset loaded whole', async ({
      page,
    }) => {
      await openModule(bridge, page, 'frozen');
      await refuseFrozenLoadForStorage(bridge, page);
      await toMiddle(page, 'frozen-error');

      await expectMeasuredReadable(page, theme, byTestId('frozen-error'));
    });

    test('Checkpoint take past its Records at most, then a number it cannot be', async ({
      page,
    }) => {
      await openModule(bridge, page, 'checkpoint');
      await answerOnceAsked(page, 'checkpoint:list', 'checkpoint:list:response', {
        checkpoints: [],
      });
      await page.getByRole('button', { name: 'Take a checkpoint' }).click();
      await answerOnceAsked(
        page,
        'checkpoint:scope',
        'checkpoint:scope:response',
        checkpointScope(),
      );
      await page.getByLabel('Records at most').fill('2000');
      await expect
        .poll(async () => (await sentPayloads(page, 'checkpoint:scope')).at(-1)?.maxTotal)
        .toBe(2000);
      await answerAll(
        page,
        'checkpoint:scope',
        'checkpoint:scope:response',
        checkpointScope({
          refusal: {
            code: 'TOO_MANY_RECORDS',
            message: 'This checkpoint would hold 2424 records, past --max-total (2000).',
          },
        }),
      );
      await page.getByTestId('checkpoint-refusal').waitFor({ timeout: 10_000 });
      await toMiddle(page, 'checkpoint-refusal');
      await expectMeasuredReadable(page, theme, byTestId('checkpoint-refusal'));

      await page.getByLabel('Records at most').fill('0');
      const rule = '[data-testid="checkpoint-take"] span[role="alert"]';
      await expect(page.locator(rule)).toHaveText(
        'A whole number of records, from 1 to 1,000,000.',
      );
      await page.locator(rule).evaluate((element) => element.scrollIntoView({ block: 'center' }));
      await expectMeasuredReadable(page, theme, rule);
    });

    test('Checkpoints of a scratch org about to expire, and of one gone, each saying it replays in another org', async ({
      page,
    }) => {
      const day = daysFromNow(3).slice(0, 10);
      const scratch = {
        ...readyCheckpoint().org,
        tier: 'scratch' as const,
        scratchExpiresAt: day,
      };
      await openModule(bridge, page, 'checkpoint');
      await answerOnceAsked(page, 'checkpoint:list', 'checkpoint:list:response', {
        checkpoints: [
          listEntry(readyCheckpoint({ checkpointId: 'ck-scratch-soon', org: scratch }), {
            scratchExpiresSoon: true,
          }),
          listEntry(readyCheckpoint({ checkpointId: 'ck-scratch-gone', name: 'Last sprint' }), {
            valid: false,
            why: 'scratchExpired',
          }),
        ],
      });
      await page.getByTestId('checkpoint-scratch-expires-ck-scratch-soon').waitFor();

      await expectMeasuredReadable(
        page,
        theme,
        byTestId('checkpoint-scratch-expires-ck-scratch-soon'),
        byTestId('checkpoint-elsewhere-ck-scratch-gone'),
      );
    });

    test('Cleanup of an object its user may not delete, its first export said and the next offered', async ({
      page,
    }) => {
      await openModule(bridge, page, 'dataops');
      await scanCleanup(bridge, page, [cleanupObject('Contact', 1300, false)]);
      await page.getByTestId('cleanup-stale-export').click();
      await answerOnceAsked(
        page,
        'dataops:cleanup:export',
        'dataops:cleanup:export:response',
        CLEANUP_FIRST_EXPORT,
      );
      await page.getByTestId('cleanup-export-next').waitFor({ timeout: 10_000 });
      await toMiddle(page, 'cleanup-export-next');
      await expectMeasuredReadable(
        page,
        theme,
        byTestId('cleanup-export-status'),
        byTestId('cleanup-export-next'),
      );

      await toMiddle(page, 'cleanup-not-deletable');
      await expectMeasuredReadable(page, theme, byTestId('cleanup-not-deletable'));
    });

    test('Automation marketplace of the templates it ships, beside a card that cannot run', async ({
      page,
    }) => {
      await openModule(bridge, page, 'automation');
      await openMarketplace(page, [CARD_THAT_CANNOT_RUN, ...SHIPPED_MARKETPLACE_CARDS]);

      await expectMeasuredReadable(
        page,
        theme,
        byTestId(`marketplace-template-blocked-${CARD_THAT_CANNOT_RUN.id}`),
        byTestId(`marketplace-template-${SHIPPED_MARKETPLACE_CARDS[0].id}`),
      );
    });

    test('Forge SOQL tab, its query choosing more records than a run takes, with the newest offered', async ({
      page,
    }) => {
      const query = "SELECT Id FROM Account WHERE Industry = 'Energy'";
      await openModule(bridge, page, 'forge');
      await page.getByTestId('forge-page').waitFor({ timeout: 10_000 });
      await page.getByTestId('forge-tab-soql').click();
      await page.getByTestId('forge-input-soql').fill(query);
      await bridge.waitForMessage('forge:previewRoots', { timeout: 10_000 });
      await answerAll(page, 'forge:previewRoots', 'forge:previewRoots:response', {
        sourceOrgId: 'org-src-1',
        soqlQuery: query,
        objectApiName: 'Account',
        cap: 200,
        chosen: 200,
        more: true,
        requests: 1,
      });
      await page.getByTestId('forge-roots-newest').waitFor();

      await expectMeasuredReadable(
        page,
        theme,
        byTestId('forge-roots-info'),
        byTestId('forge-roots-line'),
      );
    });

    test('Forge discovery of an object not counted in time, offered to be included anyway', async ({
      page,
    }) => {
      await openModule(bridge, page, 'forge');
      await discoverFromQuery(page, forgeGraph(CASE_NOT_COUNTED));
      await page.getByTestId('forge-view-table').click();
      await page.getByTestId('forge-table-select-Case').click();
      await page.getByTestId('node-include-anyway').waitFor();

      await expectMeasuredReadable(
        page,
        theme,
        byTestId('node-not-counted'),
        byTestId('node-include-anyway'),
      );
    });

    test('Forge Review of a sample, the records drawn of each object whatever the share among its settings', async ({
      page,
    }) => {
      await openModule(bridge, page, 'forge');
      await openWholeOrgReview(page, wholeOrgGraph(), sampleBudget(), true);
      await page.getByTestId('review-sample-more').locator('summary').click();
      await toMiddle(page, 'review-sample-floor');

      await expectMeasuredReadable(page, theme, byTestId('review-sample-more'));
    });

    test('Forge Review of a sample whose drawing was refused, offering the newest first', async ({
      page,
    }) => {
      await openModule(bridge, page, 'forge');
      await openWholeOrgReview(page, wholeOrgGraph(), sampleBudget(), true);
      const run = await startRunFromReview(page);
      await stopAtTheGate(page, run, {
        code: 'API_BUDGET_EXCEEDED',
        api: {
          kind: 'requests',
          org: 'source',
          estimate: 9_000,
          remaining: 14_000,
          drawing: { share: 0.5, draw: 'uniform' },
        },
      });

      await expectMeasuredReadable(
        page,
        theme,
        byTestId('forge-run-gate-reason'),
        byTestId('forge-run-gate-draw-newest'),
      );
    });

    test('Forge Review of every record past the source’s requests, offering the sample that fits', async ({
      page,
    }) => {
      await openModule(bridge, page, 'forge');
      await openWholeOrgReview(page, wholeOrgGraph(), sampleBudget(), false);
      const run = await startRunFromReview(page);
      await stopAtTheGate(page, run, {
        code: 'API_BUDGET_EXCEEDED',
        api: { kind: 'requests', org: 'source', estimate: 120_000, remaining: 4_000 },
      });

      await expectMeasuredReadable(
        page,
        theme,
        byTestId('forge-run-gate-reason'),
        byTestId('forge-run-gate-copy-sample-budget'),
      );
    });

    test('Forge Review owners on a target with more users than it lists, a user given by the id typed', async ({
      page,
    }) => {
      await openModule(bridge, page, 'forge');
      await openForgeReview(bridge, page, []);
      await page.getByTestId('tab-controls').click();
      await page.getByTestId('review-controls-tab').waitFor({ timeout: 10_000 });
      await answerOnceAsked(
        page,
        'forge:users:request',
        'forge:users:response',
        TARGET_USERS_TRUNCATED,
      );
      await page.getByTestId('controls-owner-source').fill('005000000000001AAA');
      await page.getByLabel("Target user's id").fill('005000000000777AAA');
      await toMiddle(page, 'controls-owner-target-id');

      await expectMeasuredReadable(
        page,
        theme,
        byTestId('controls-users-truncated'),
        byTestId('controls-owners'),
      );
    });

    test('Forge Review metadata differences, each with what the page does about it, and the copy for the admin', async ({
      page,
    }) => {
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
      await openModule(bridge, page, 'forge');
      await openForgeReview(bridge, page);
      await page.getByTestId('tab-metadata').click();
      await page.getByTestId('diff-0-leave-field').click();
      await page.getByTestId('diff-0-left-out').waitFor();
      await expectMeasuredReadable(
        page,
        theme,
        byTestId('diff-0-left-out'),
        byTestId('diff-0-leave-field'),
        byTestId('diff-3-leave-object'),
        byTestId('diff-4-compare-again'),
        byTestId('metadata-admin-copy'),
        // Each severity's badge, in the page's language.
        byTestId('diff-0-severity'),
        byTestId('diff-3-severity'),
        byTestId('diff-6-severity'),
      );

      await page.getByTestId('metadata-admin-copy').click();
      await expect(page.getByTestId('metadata-admin-copy-copied')).toHaveText('Copied');
      await expectMeasuredReadable(page, theme, byTestId('metadata-admin-copy-copied'));
    });

    test('Forge Review of the whole org, what it leaves out for rights with what lifts it, and the copy for the admins', async ({
      page,
    }) => {
      await openModule(bridge, page, 'forge');
      await openWholeOrgReview(
        page,
        { ...wholeOrgGraph(), leftOut: LEFT_OUT_FOR_RIGHTS },
        sampleBudget(),
        false,
      );
      await page.getByTestId('tab-plan').click();
      await page.getByTestId('review-left-out-toggle').click();
      await toMiddle(page, 'left-out-admin-copy');

      await expectMeasuredReadable(
        page,
        theme,
        byTestId('left-out-way-notWritable'),
        byTestId('left-out-admin-copy'),
      );
    });

    test('Monitor saying a resume refused because its target could not be read', async ({
      page,
    }) => {
      await openModule(bridge, page, 'monitor');
      await openMonitorWithAStoppedClone(bridge, page);
      await refuseResume(bridge, page, RESUME_TARGET_UNREAD_REFUSAL);
      await expect(page.getByTestId('floating-toasts')).toContainText(
        'The clone could not be taken up',
      );

      await expectNotificationReadable(page, theme);
    });

    test('Monitor saying a resume refused because its journal could not be opened', async ({
      page,
    }) => {
      await openModule(bridge, page, 'monitor');
      await openMonitorWithAStoppedClone(bridge, page);
      await refuseResume(bridge, page, JOURNAL_UNAVAILABLE_REFUSAL);
      await expect(page.getByTestId('floating-toasts')).toContainText(
        "The run's journal on this machine's disk could not be opened.",
      );

      await expectNotificationReadable(page, theme);
    });

    test('Autopilot node detail saying the records a lock refused went again, and what became of them', async ({
      page,
    }) => {
      await openModule(bridge, page, 'autopilot');
      await openAutopilotNode(bridge, page, {
        nodeId: 'Contact',
        objectName: 'Contact',
        status: 'completed',
        wave: 1,
        recordCount: 1198,
        failureCount: 2,
        sentAgainForALock: SENT_AGAIN_FOR_A_LOCK,
      });
      await page.getByTestId('node-sent-again-for-a-lock').waitFor({ timeout: 10_000 });

      await expectMeasuredReadable(page, theme, byTestId('node-sent-again-for-a-lock'));
    });

    test('Sync results saying the records a lock refused went again', async ({ page }) => {
      await openModule(bridge, page, 'sync', { state: { syncDraft: SYNC_READY_DRAFT } });
      await runSyncDraft(bridge, page, syncRunSentAgain());
      await toMiddle(page, 'sync-result-written-Contact-sentAgainForALock');

      await expectMeasuredReadable(
        page,
        theme,
        byTestId('sync-result-written-Contact-sentAgainForALock'),
      );
    });

    test('Quick Sync results saying the records a lock refused went again', async ({ page }) => {
      await openModule(bridge, page, 'sync', { state: QUICK_SYNC_ON_PREVIEW });
      await runQuickSync(bridge, page, syncRunSentAgain());
      await toMiddle(page, 'quick-sync-result-written-Contact-sentAgainForALock');

      await expectMeasuredReadable(
        page,
        theme,
        byTestId('quick-sync-result-written-Contact-sentAgainForALock'),
      );
    });

    test('Sync history detail saying the records a lock refused went again', async ({ page }) => {
      await openModule(bridge, page, 'sync', { state: { syncDraft: SYNC_READY_DRAFT } });
      await openSyncHistoryEntry(bridge, page, syncHistoryEntrySentAgain());
      await page.getByTestId('history-written-Contact-sentAgainForALock').waitFor();
      await toMiddle(page, 'history-written-Contact-sentAgainForALock');

      await expectMeasuredReadable(
        page,
        theme,
        byTestId('history-written-Contact-sentAgainForALock'),
      );
    });

    test('Quick Sync preview saying the bound of each read, and an object read past it', async ({
      page,
    }) => {
      await openModule(bridge, page, 'sync', { state: QUICK_SYNC_ON_A_CUT_PREVIEW });
      await page.getByTestId('quick-sync-start-btn').click();
      await page.getByTestId('quick-sync-preview-read-cap').waitFor({ timeout: 10_000 });

      await expectMeasuredReadable(
        page,
        theme,
        byTestId('quick-sync-preview-read-cap'),
        byTestId('quick-sync-preview-read-cut-Contact'),
      );
    });

    test('Sync simulation saying the bound of each read, an object it cut, and what a lock adds to the requests', async ({
      page,
    }) => {
      await openModule(bridge, page, 'sync', { state: { syncDraft: SYNC_READY_DRAFT } });
      // A run both ways: its whole read of the target sent again past a passing failure.
      const cut = simulationCutAtReadCap(10_000);
      const writeCheck = cut.writeCheck as Record<string, unknown>;
      await simulateSyncDraft(bridge, page, {
        ...cut,
        writeCheck: {
          ...writeCheck,
          apiRequests: {
            ...(writeCheck.apiRequests as Record<string, unknown>),
            readsAgain: 3,
          },
        },
      });
      await toMiddle(page, 'sync-write-check-api-lock-resends');
      await expectMeasuredReadable(
        page,
        theme,
        byTestId('sync-simulation-read-cap'),
        byTestId('sync-write-check-api-lock-resends'),
        byTestId('sync-write-check-api-reads-again'),
      );

      await toMiddle(page, 'sync-simulation-read-cut-Invoice__c');
      await expectMeasuredReadable(page, theme, byTestId('sync-simulation-read-cut-Invoice__c'));
    });

    test('Sync simulation naming the target’s rules, one of which may refuse the neutralized email the run writes', async ({
      page,
    }) => {
      await openModule(bridge, page, 'sync', { state: { syncDraft: SYNC_READY_DRAFT } });
      await simulateSyncDraft(bridge, page, simulationWithRules());
      await toMiddle(page, 'sync-simulation-rules-Invoice__c');

      await expectMeasuredReadable(
        page,
        theme,
        byTestId('sync-simulation-rules-Invoice__c'),
        byTestId('sync-simulation-rule-unreachable-Corporate_Email'),
      );
    });

    test('Sync results, Quick Sync results and history detail saying an object the bound cut', async ({
      page,
    }) => {
      await openModule(bridge, page, 'sync', { state: { syncDraft: SYNC_READY_DRAFT } });
      await runSyncDraft(bridge, page, syncRunCutAtReadCap(10_000));
      await toMiddle(page, 'sync-result-read-cut-Contact');
      await expectMeasuredReadable(page, theme, byTestId('sync-result-read-cut-Contact'));

      await openModule(bridge, page, 'sync', { state: QUICK_SYNC_ON_PREVIEW });
      await runQuickSync(bridge, page, syncRunCutAtReadCap(50_000));
      await toMiddle(page, 'quick-sync-result-read-cut-Contact');
      await expectMeasuredReadable(page, theme, byTestId('quick-sync-result-read-cut-Contact'));

      await openModule(bridge, page, 'sync', { state: { syncDraft: SYNC_READY_DRAFT } });
      await openSyncHistoryEntry(bridge, page, syncHistoryEntryCutAtReadCap());
      await page.getByTestId('history-read-cut-Contact').waitFor();
      await toMiddle(page, 'history-read-cut-Contact');
      await expectMeasuredReadable(page, theme, byTestId('history-read-cut-Contact'));
    });

    test('Forge verification of an object only the platform wrote, with the run’s', async ({
      page,
    }) => {
      await openModule(bridge, page, 'forge');
      await verifyForgeRun(page, VERIFIED_WITH_THE_PLATFORMS);

      await expectMeasuredReadable(
        page,
        theme,
        byTestId('forge-verification-OpportunityContactRole'),
      );
    });
  });
}
