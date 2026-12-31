import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// backgroundComposition imports vscode for ProductionGuard confirmations and
// for l10n. `l10n.t` is stubbed with the host's semantics — look the source
// string up in a bundle, fall back to it, then interpolate `{0}`. The bundle
// carries a single entry so the action label of the production modal is
// genuinely translated while the rest stays English and readable.
const l10nBundle = vi.hoisted(() => ({
  current: {} as Record<string, string>,
  /** What `vscode.env.language` says, which figures and dates are written in. */
  language: undefined as string | undefined,
}));

/** The folders open in the window, which a test sets: none by default. */
const openFolders = vi.hoisted(() => ({
  workspaceFolders: undefined as Array<{ uri: { scheme: string; fsPath: string } }> | undefined,
}));

vi.mock('vscode', () => ({
  workspace: openFolders,
  window: {
    showInformationMessage: vi.fn(),
    showWarningMessage: vi.fn(),
    showSaveDialog: vi.fn(),
    showOpenDialog: vi.fn(),
  },
  // A file URI as VS Code makes one, its path as the disk names it.
  Uri: {
    file: (fsPath: string) => ({ scheme: 'file', fsPath, path: fsPath }),
    joinPath: (base: { scheme: string; fsPath: string }, ...parts: string[]) => {
      const fsPath = [base.fsPath, ...parts].join('/');
      return { scheme: base.scheme, fsPath, path: fsPath };
    },
  },
  env: {
    clipboard: { writeText: vi.fn() },
    get language() {
      return l10nBundle.language;
    },
  },
  l10n: {
    t: (message: string, ...args: unknown[]): string =>
      (l10nBundle.current[message] ?? message).replace(/\{(\d+)\}/g, (_m, i: string) =>
        String(args[Number(i)] ?? ''),
      ),
  },
}));

import * as vscode from 'vscode';
import { DATA_STORAGE_NOT_TOLD, type ForgeRunBeside } from '@sandforge/shared';
import {
  checkpointFileDialogs,
  confirmRemovalLeavingUndeletable,
  confirmRestoreIntoReplacedOrg,
  createBackgroundComposition,
  migrationExportPicker,
  L10N_QUESTION_WORDS,
  runQuestionDetail,
  wireBackgroundNotifications,
  wireOfflineNotifications,
  wireOfflineReplay,
} from './backgroundComposition';
import type {
  AutomationConfirmation,
  ReadConfirmation,
  RehearsalConfirmation,
  SafetyCheckResult,
  WriteConfirmation,
} from '../core/precheck/ProductionGuard';
import { RELATED_RECORDS_ALSO_WRITTEN } from '../core/precheck/ProductionGuard';
import { OfflineManager } from '../core/connection/OfflineManager';
import { BackgroundOperationRegistry } from '../core/engine/BackgroundOperationRegistry';
import { stagingRequest } from '../modules/checkpoint/stagingQuestion';
import { noteRunBegun } from '../modules/audit/auditTrail';
import { uncountedWritesOf } from '../modules/forge/storageWritten';
import type { ConfigStore } from '../core/storage/ConfigStore';
import type { ExtensionHandlers } from '../bridge/ExtensionHandlers';
import type { WebviewStateSync } from '../bridge/WebviewStateSync';
import type { WebviewPanelManager } from '../providers/WebviewPanelManager';

function createMockConfigStore(): ConfigStore {
  const data = new Map<string, unknown>();
  return {
    get: vi.fn(<T>(key: string): T | undefined => data.get(key) as T | undefined),
    set: vi.fn((key: string, value: unknown): void => {
      data.set(key, value);
    }),
  } as unknown as ConfigStore;
}

describe('wireOfflineReplay', () => {
  it('replays queued operations through the handlers when connectivity returns', async () => {
    const manager = new OfflineManager(createMockConfigStore());
    const replay = vi.fn().mockResolvedValue(undefined);
    const handlers = { replayQueuedOperation: replay } as unknown as ExtensionHandlers;

    wireOfflineReplay(manager, handlers);

    manager.enqueue({ id: 'q-1', type: 'sync', orgId: 'tgt-org', payload: { config: {} } });
    manager.setStatus('offline');
    // Coming back online drains the queue through the wired executor.
    manager.setStatus('online');

    // Wait for the full drain (the queue shift happens after the executor
    // promise resolves).
    await vi.waitFor(() => expect(manager.getQueueSize()).toBe(0));
    expect(replay).toHaveBeenCalledTimes(1);
    expect(replay.mock.calls[0][0].id).toBe('q-1');
    manager.dispose();
  });

  it('keeps the queue parked while no executor outcome is possible (offline)', () => {
    const manager = new OfflineManager(createMockConfigStore());
    const replay = vi.fn().mockResolvedValue(undefined);
    const handlers = { replayQueuedOperation: replay } as unknown as ExtensionHandlers;

    wireOfflineReplay(manager, handlers);

    manager.enqueue({ id: 'q-2', type: 'seed', orgId: 'org-1', payload: {} });
    manager.setStatus('offline');

    expect(replay).not.toHaveBeenCalled();
    expect(manager.getQueueSize()).toBe(1);
    manager.dispose();
  });

  it('drains an operation enqueued while already online (failed replay re-enqueue)', async () => {
    const manager = new OfflineManager(createMockConfigStore());
    const replay = vi.fn().mockResolvedValue(undefined);
    const handlers = { replayQueuedOperation: replay } as unknown as ExtensionHandlers;

    wireOfflineReplay(manager, handlers);

    // Status is 'online' by default: the enqueue must schedule a drain on its
    // own, without waiting for an offline→online transition.
    manager.enqueue({ id: 'q-3', type: 'sync', orgId: 'org-1', payload: { config: {} } });

    await vi.waitFor(() => expect(replay).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(manager.getQueueSize()).toBe(0));
    manager.dispose();
  });
});

describe('wireOfflineNotifications', () => {
  beforeEach(() => {
    vi.mocked(vscode.window.showInformationMessage).mockClear();
    vi.mocked(vscode.window.showWarningMessage).mockClear();
  });

  it('notifies when an operation is queued', () => {
    const manager = new OfflineManager(createMockConfigStore());
    wireOfflineNotifications(manager);

    manager.enqueue({ id: 'q-1', type: 'sync', orgId: 'org-1', payload: {} });

    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      expect.stringContaining('queued'),
    );
    manager.dispose();
  });

  it('notifies when a queued operation is restarted', async () => {
    const manager = new OfflineManager(createMockConfigStore());
    wireOfflineNotifications(manager);
    manager.setOperationExecutor(vi.fn().mockResolvedValue(undefined));

    manager.setStatus('offline');
    manager.enqueue({ id: 'q-2', type: 'sync', orgId: 'org-1', payload: {} });
    await manager.drainQueue();

    // The drain cannot know whether the replay succeeded (startExecution
    // returns right after registry registration), so the wording stays honest:
    // the operation was restarted, not "replayed".
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      expect.stringContaining('restarted'),
    );
    manager.dispose();
  });

  it('warns when a queued operation fails to replay', async () => {
    const manager = new OfflineManager(createMockConfigStore());
    wireOfflineNotifications(manager);
    manager.setOperationExecutor(vi.fn().mockRejectedValue(new Error('replay boom')));

    manager.setStatus('offline');
    manager.enqueue({ id: 'q-3', type: 'sync', orgId: 'org-1', payload: {} });
    await manager.drainQueue();

    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      expect.stringContaining('dropped'),
    );
    manager.dispose();
  });
});

describe('production confirmation modal (localized)', () => {
  /** A check result that actually reaches the confirmation UI. */
  const needsConfirmation: SafetyCheckResult = {
    allowed: true,
    requiresConfirmation: true,
    impactSummary: '1 200 records on Account',
    warnings: [],
  };

  beforeEach(() => {
    vi.mocked(vscode.window.showWarningMessage).mockReset();
    l10nBundle.current = {};
    l10nBundle.language = undefined;
  });

  it('ends, once its operation settles, a run noted as begun whose end its path never noted', async () => {
    // Its process the window's, such a run stayed "still writing" for a day,
    // taken off every storage gate of its org.
    const org = '00D000000000006AAA';
    const { backgroundRegistry } = createBackgroundComposition({
      configStore: createMockConfigStore(),
    });
    noteRunBegun({ action: 'seed_execute', orgId: org, operationId: 'op-unended' }, 2);
    const writing = () => uncountedWritesOf(org, 50, (_object, rows) => rows * 2 * 1024);
    expect(writing()).toMatchObject({ writing: 1 });

    backgroundRegistry.register(
      'op-unended',
      'seed',
      'Seed',
      Promise.resolve(),
      new AbortController(),
    );

    await vi.waitFor(() => expect(writing()).toEqual({ mb: 2, runs: 1, minutes: 1 }));
  });

  it('accepts the confirmation when the action label is translated', async () => {
    l10nBundle.current = { Execute: 'Exécuter' };
    // The host hands back the label of the button the user pressed.
    vi.mocked(vscode.window.showWarningMessage).mockImplementation(
      (...args: unknown[]) => Promise.resolve(args[args.length - 1]) as never,
    );

    const { productionGuard } = createBackgroundComposition({
      configStore: createMockConfigStore(),
    });
    const confirmed = await productionGuard.confirmIfNeeded(needsConfirmation, 'production');

    // Comparing the choice against a hardcoded English 'Execute' would deny
    // every production write for a translated UI.
    expect(confirmed).toBe(true);
    const call = vi.mocked(vscode.window.showWarningMessage).mock.calls[0];
    expect(call[call.length - 1]).toBe('Exécuter');
  });

  it('asks before every write to a production org, whatever sandforge.safety.requireProdConfirmation says', async () => {
    // Off, the setting let Seed, Sync, Autopilot and DataOps write into
    // production without a word. A settings source that says false is handed
    // over as the composition once read it, and the question is put anyway.
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue(undefined as never);
    const { productionGuard } = createBackgroundComposition({
      configStore: createMockConfigStore(),
      services: {
        getSandforgeSetting: <T>(key: string, fallback: T): T =>
          (key === 'safety.requireProdConfirmation' ? false : fallback) as T,
      },
    } as Parameters<typeof createBackgroundComposition>[0]);

    for (const operation of ['insert', 'update', 'upsert'] as const) {
      const check = productionGuard.check({
        orgId: '00D000000000001AAA',
        orgTier: 'production',
        operation,
        objectName: 'Account',
        recordCount: 3,
        module: 'seed',
      });
      expect(check.allowed).toBe(true);
      expect(check.requiresConfirmation).toBe(true);
      await expect(productionGuard.confirmIfNeeded(check, 'production')).resolves.toBe(false);
    }
    expect(vscode.window.showWarningMessage).toHaveBeenCalledTimes(3);
  });

  it('still declines when the user dismisses the modal', async () => {
    l10nBundle.current = { Execute: 'Exécuter' };
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue(undefined as never);

    const { productionGuard } = createBackgroundComposition({
      configStore: createMockConfigStore(),
    });

    await expect(productionGuard.confirmIfNeeded(needsConfirmation, 'production')).resolves.toBe(
      false,
    );
  });

  it('routes the modal body through l10n with the impact summary interpolated', async () => {
    l10nBundle.current = {
      '{0}\n\nThis operation writes data to a PRODUCTION org.':
        '{0}\n\nCette opération écrit des données dans une org de PRODUCTION.',
    };
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue(undefined as never);

    const { productionGuard } = createBackgroundComposition({
      configStore: createMockConfigStore(),
    });
    await productionGuard.confirmIfNeeded(needsConfirmation, 'production');

    const options = vi.mocked(vscode.window.showWarningMessage).mock.calls[0][1] as {
      modal: boolean;
      detail: string;
    };
    expect(options.modal).toBe(true);
    expect(options.detail).toBe(
      '1 200 records on Account\n\nCette opération écrit des données dans une org de PRODUCTION.',
    );
  });

  it('asks in plain words, the org named by its alias, without the module tag or the org id', async () => {
    // "INSERT 500 SeedData record(s) on production org 00D… [module: seed]"
    // was the whole question: an internal object name, a raw id, a tag.
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue(undefined as never);
    const { productionGuard } = createBackgroundComposition({
      configStore: createMockConfigStore(),
      orgNameOf: (orgId) => (orgId === 'org-prod-1' ? 'Acme Prod' : undefined),
    });
    const check = productionGuard.check({
      orgId: 'org-prod-1',
      orgTier: 'production',
      operation: 'insert',
      objectName: 'SeedData',
      recordCount: 500,
      module: 'seed',
    });

    await productionGuard.confirmIfNeeded(check, 'production');

    const options = vi.mocked(vscode.window.showWarningMessage).mock.calls[0][1] as {
      detail: string;
    };
    expect(options.detail).toBe(
      'Insert 500 records into the production org "Acme Prod".\n\n' +
        'This operation writes data to a PRODUCTION org.',
    );
    expect(options.detail).not.toMatch(/SeedData|\[module:|org-prod-1/);
  });

  it('asks the question itself in the UI language, from the shipped bundle, not only the modal around it', async () => {
    // The modal's title and its last line were translated; the question in
    // it was English in every language.
    l10nBundle.current = JSON.parse(
      readFileSync(join(__dirname, '..', '..', 'l10n', 'bundle.l10n.fr.json'), 'utf8'),
    ) as Record<string, string>;
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue(undefined as never);
    const { productionGuard } = createBackgroundComposition({
      configStore: createMockConfigStore(),
      orgNameOf: () => 'Acme Prod',
    });
    const check = productionGuard.check({
      orgId: 'org-prod-1',
      orgTier: 'production',
      operation: 'upsert',
      objectName: 'Account, Case',
      recordCount: { atMost: 60 },
      alsoWrites: RELATED_RECORDS_ALSO_WRITTEN,
      module: 'forge',
    });

    expect(check.question).toBe(
      'Insérer ou mettre à jour au plus 60 enregistrements (Account, Case), ainsi que les ' +
        "enregistrements liés que l'exécution ajoute, dans l'org de production « Acme Prod ».",
    );
  });

  it('says in the UI language what a rewind of a sandbox marked Staging writes besides what it deletes', () => {
    l10nBundle.current = JSON.parse(
      readFileSync(join(__dirname, '..', '..', 'l10n', 'bundle.l10n.fr.json'), 'utf8'),
    ) as Record<string, string>;
    const { productionGuard } = createBackgroundComposition({
      configStore: createMockConfigStore(),
      orgNameOf: () => 'UAT',
    });

    const { question } = productionGuard.check(
      stagingRequest('org-uat-1', {
        deletes: 3,
        others: 1,
        adds: false,
        deletedObjects: ['Account', 'Case'],
        objects: ['Account', 'Case'],
      }),
    );

    expect(question).toContain('Supprimer au plus 3 enregistrements (Account, Case)');
    expect(question).toContain('ainsi que les enregistrements ');
    expect(question).not.toMatch(/records|brings back/);
  });

  it.each([
    [
      'fr',
      'delete',
      "La suppression d'enregistrements n'est pas autorisée dans l'org de production « Acme Prod ».",
    ],
    [
      'de',
      'hardDelete',
      'Das endgültige Löschen von Datensätzen ist in der Produktions-Org „Acme Prod“ nicht erlaubt.',
    ],
  ] as const)(
    'refuses, in %s, a %s in production in words, naming the org by its alias',
    (locale, operation, said) => {
      // "hardDelete is not allowed on production org 00D…": the operation's
      // code and the org's id, in English, inside each module's translated
      // sentence.
      l10nBundle.current = JSON.parse(
        readFileSync(join(__dirname, '..', '..', 'l10n', `bundle.l10n.${locale}.json`), 'utf8'),
      ) as Record<string, string>;
      const { productionGuard } = createBackgroundComposition({
        configStore: createMockConfigStore(),
        orgNameOf: () => 'Acme Prod',
      });

      const check = productionGuard.check({
        orgId: 'org-prod-1',
        orgTier: 'production',
        operation,
        objectName: 'Contact',
        recordCount: 4,
        module: 'seed',
      });

      expect(check.allowed).toBe(false);
      expect(check.blockedReason).toBe(said);
    },
  );

  it('refuses a deployment to production in the UI language, naming the orgs it deploys to', () => {
    // The refusal was English in every language, and said "to sandboxes
    // only" after a scratch org and a Developer Edition became development orgs.
    l10nBundle.current = JSON.parse(
      readFileSync(join(__dirname, '..', '..', 'l10n', 'bundle.l10n.fr.json'), 'utf8'),
    ) as Record<string, string>;
    const { productionGuard } = createBackgroundComposition({
      configStore: createMockConfigStore(),
      orgNameOf: () => 'Acme Prod',
    });

    const check = productionGuard.check({
      orgId: 'org-prod-1',
      orgTier: 'production',
      operation: 'deploy',
      objectName: 'ApexClass',
      recordCount: 1,
      module: 'compare',
    });

    expect(check.allowed).toBe(false);
    expect(check.blockedReason).toBe(
      'SandForge ne déploie des métadonnées que vers une sandbox, une scratch org ou une org ' +
        "Developer Edition, pas vers l'org de production « Acme Prod » : faites-y passer la " +
        'modification par votre processus de mise en production, un ensemble de modifications (change ' +
        'set) ou un déploiement depuis le contrôle de version.',
    );
  });

  it('does not tell a confirmation another tier asks for that it writes to production', async () => {
    // Staging asks before a delete, a deployment or a large volume, and the
    // modal said "SandForge: production operation … writes data to a
    // PRODUCTION org" over it all the same.
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue(undefined as never);

    const { productionGuard } = createBackgroundComposition({
      configStore: createMockConfigStore(),
    });
    await productionGuard.confirmIfNeeded(needsConfirmation, 'staging');

    const [title, options] = vi.mocked(vscode.window.showWarningMessage).mock.calls[0] as [
      string,
      { modal: boolean; detail: string },
    ];
    expect(title).toBe('SandForge: operation to confirm');
    expect(options.detail).toBe(
      '1 200 records on Account\n\nThis operation needs your confirmation before it runs.',
    );
    expect(`${title} ${options.detail}`).not.toMatch(/production/i);
  });
});

describe("a run's questions, in the production confirmation's modal (localized)", () => {
  const automation: AutomationConfirmation = {
    stage: 'automation',
    org: 'DEV',
    orgTier: 'development',
    fired: [
      { objectApiName: 'Contact', kind: 'trigger', name: 'ContactTrigger' },
      { objectApiName: 'Contact', kind: 'flow', name: 'Contact welcome' },
    ],
    firedOnUpdate: [],
    updateSteps: [],
    unread: [],
    bypass: ['Load_Data'],
    assign: [],
  };

  const write: WriteConfirmation = {
    stage: 'write',
    org: 'DEV',
    orgTier: 'development',
    objects: [
      { objectApiName: 'Contact', rows: 2_400 },
      { objectApiName: 'Account', rows: 1 },
    ],
    total: 2_401,
    aboveRecords: 2_000,
    storage: { estimateMB: 4.69, maxMB: 200, remainingMB: 150, near: false },
  };

  beforeEach(() => {
    vi.mocked(vscode.window.showWarningMessage).mockReset();
    l10nBundle.current = {};
    l10nBundle.language = undefined;
  });

  it('names each flow and trigger that fires as the clone inserts, and what keeps flows quiet', () => {
    expect(runQuestionDetail(automation).split('\n')).toEqual([
      'DEV runs automation on the records this clone inserts:',
      '• Contact: Apex trigger ContactTrigger',
      '• Contact: Flow "Contact welcome"',
      'They run on every record the clone inserts, and what they send goes out as it would for a record created by hand.',
      'A user who holds Load_Data does not start some of these Flows: assign it to the user the clone writes as to keep them quiet.',
      'Nothing has been read or written yet.',
    ]);
  });

  it('says what it knows of the rows when it is asked once they are read, or counted', () => {
    expect(
      runQuestionDetail({ ...automation, rows: 'read' })
        .split('\n')
        .at(-1),
    ).toBe('The records have been read, and nothing has been written yet.');
    expect(
      runQuestionDetail({ ...automation, rows: 'counted' })
        .split('\n')
        .at(-1),
    ).toBe('The records have been counted, and nothing has been read or written yet.');
  });

  it('says, before the run, what may refuse a removal of the records it creates', () => {
    const lines = runQuestionDetail({
      ...automation,
      removal: [
        { objectApiName: 'Account', kind: 'flow', name: 'Account guard' },
        { objectApiName: 'Contact', kind: 'trigger', name: 'ContactDelete' },
        { objectApiName: 'Contact', kind: 'packageTrigger', name: 'pkg.ContactAudit' },
        { objectApiName: 'Order', kind: 'lock' },
      ],
    }).split('\n');

    expect(lines.slice(-6)).toEqual([
      'A removal of the records this clone creates may be refused:',
      '• Account: Flow "Account guard" runs before a record is deleted, and can refuse the delete',
      '• Contact: Apex trigger ContactDelete runs on a delete, and can refuse it',
      '• Contact: Apex trigger pkg.ContactAudit, installed by a managed package, runs on a delete and can refuse it; no one in the org can change it',
      '• Order: once activated, a record locks the records under it, which a removal then deletes only with it, or once it is back in Draft',
      'Nothing has been read or written yet.',
    ]);
    // Nothing found, nothing said.
    expect(runQuestionDetail({ ...automation, removal: [] })).not.toContain('A removal');
  });

  it('asked for the removal alone, says nothing fires before it says what may refuse one', () => {
    // A run started with Clone directly, which never showed Review's
    // Automation tab: nothing fires as it writes, and these lines are why it asks.
    expect(
      runQuestionDetail({
        ...automation,
        fired: [],
        bypass: [],
        removal: [{ objectApiName: 'Account', kind: 'flow', name: 'Account guard' }],
      }).split('\n'),
    ).toEqual([
      'DEV runs no automation as this clone inserts and updates its records.',
      'A removal of the records this clone creates may be refused:',
      '• Account: Flow "Account guard" runs before a record is deleted, and can refuse the delete',
      'Nothing has been read or written yet.',
    ]);
    // Something fires: that is said instead.
    expect(runQuestionDetail(automation)).not.toContain('runs no automation');
  });

  it('says what could not be read, and that what fires is then not known', () => {
    expect(
      runQuestionDetail({
        ...automation,
        fired: [],
        bypass: [],
        unread: [
          { part: 'triggers', reason: 'INSUFFICIENT_ACCESS' },
          { part: 'automation', reason: 'session expired' },
        ],
      }).split('\n'),
    ).toEqual([
      'The Apex triggers of DEV could not be read (INSUFFICIENT_ACCESS).',
      'The automation of DEV could not be read (session expired).',
      'What fires as the clone inserts its records is not known.',
      'Nothing has been read or written yet.',
    ]);
  });

  it('names a process and a workflow rule for what they are, and says when they could not be read', () => {
    expect(
      runQuestionDetail({
        ...automation,
        fired: [
          { objectApiName: 'Lead', kind: 'workflowRule', name: 'Lead alert' },
          { objectApiName: 'Lead', kind: 'process', name: 'Lead routing' },
        ],
        bypass: [],
        unread: [
          { part: 'processes', reason: 'P' },
          { part: 'workflowRules', reason: 'W' },
        ],
      }).split('\n'),
    ).toEqual([
      'DEV runs automation on the records this clone inserts:',
      '• Lead: workflow rule "Lead alert"',
      '• Lead: process "Lead routing"',
      'They run on every record the clone inserts, and what they send goes out as it would for a record created by hand.',
      'The Process Builder processes of DEV could not be read (P).',
      'The workflow rules of DEV could not be read (W).',
      'What fires as the clone inserts its records is not known.',
      'Nothing has been read or written yet.',
    ]);
  });

  it('names what fires as the clone updates the records it inserted, and why it updates them', () => {
    expect(
      runQuestionDetail({
        ...automation,
        fired: [],
        bypass: [],
        firedOnUpdate: [{ objectApiName: 'Order', kind: 'flow', name: 'Order sync' }],
        updateSteps: ['lookups', 'statuses'],
      }).split('\n'),
    ).toEqual([
      'DEV runs automation as this clone updates records it inserted (a lookup filled in once its record exists; an order or a contract given back its status after it went in as a draft):',
      '• Order: Flow "Order sync"',
      'Nothing has been read or written yet.',
    ]);
  });

  it('names what fires as the clone gives the relations the platform makes their fields', () => {
    expect(
      runQuestionDetail({
        ...automation,
        fired: [],
        bypass: [],
        firedOnUpdate: [
          { objectApiName: 'AccountContactRelation', kind: 'flow', name: 'Tell owner' },
        ],
        updateSteps: ['relations'],
      }).split('\n')[0],
    ).toBe(
      'DEV runs automation as this clone updates records it inserted (the relation of a contact with its own account given the role and the fields it lacks):',
    );
  });

  it('names what fires as the clone publishes the Knowledge articles it wrote', () => {
    expect(
      runQuestionDetail({
        ...automation,
        fired: [],
        bypass: [],
        firedOnUpdate: [{ objectApiName: 'Knowledge__kav', kind: 'flow', name: 'Tell readers' }],
        updateSteps: ['publications'],
      }).split('\n')[0],
    ).toBe(
      'DEV runs automation as this clone updates records it inserted (a Knowledge article the source holds published, published once it went in as a draft):',
    );
  });

  it('gives the command that assigns the smallest permission set holding a bypass, and says when none holds one', () => {
    const lines = runQuestionDetail({
      ...automation,
      bypass: ['Load_Data', 'Skip_Rules'],
      assign: [
        {
          permission: 'Load_Data',
          permissionSet: 'Data_Load',
          others: ['Integration'],
          command:
            'sf org assign permset --name Data_Load --target-org DEV --on-behalf-of user@example.com',
        },
        { permission: 'Skip_Rules', others: [], noneHolds: true },
      ],
    }).split('\n');
    expect(lines).toContain(
      'Data_Load is the smallest permission set of DEV that holds Load_Data (Integration hold it too). Assigned to the user the clone writes as, it keeps quiet what Load_Data excludes:',
    );
    expect(lines).toContain(
      'sf org assign permset --name Data_Load --target-org DEV --on-behalf-of user@example.com',
    );
    expect(lines).toContain(
      'No permission set of DEV holds Skip_Rules: an admin creates one that includes it, and assigns it to the user the clone writes as.',
    );
    expect(lines).toContain(
      'Copy the command copies it and cancels the clone: SandForge never runs it. Run it, then execute the clone again.',
    );
  });

  it('copies the command from a button of its own, which cancels the clone and runs nothing', async () => {
    vi.mocked(vscode.window.showWarningMessage).mockImplementation(
      (...args: unknown[]) => Promise.resolve(args[args.length - 1]) as never,
    );
    const command =
      'sf org assign permset --name Data_Load --target-org DEV --on-behalf-of user@example.com';
    const { productionGuard } = createBackgroundComposition({
      configStore: createMockConfigStore(),
    });

    await expect(
      productionGuard.confirmRun({
        ...automation,
        assign: [{ permission: 'Load_Data', permissionSet: 'Data_Load', others: [], command }],
      }),
    ).resolves.toBe('declined');
    const call = vi.mocked(vscode.window.showWarningMessage).mock.calls[0] as unknown[];
    expect(call.slice(2)).toEqual(['Execute', 'Copy the command']);
    expect(vscode.env.clipboard.writeText).toHaveBeenCalledWith(command);
  });

  it('before the read, lists the tables read with no cap past the ceiling, and why that many is a risk', async () => {
    const read: ReadConfirmation = {
      stage: 'read',
      org: 'DEV',
      orgTier: 'development',
      source: 'UAT',
      objects: [
        { objectApiName: 'Task', rows: 2_400_000 },
        { objectApiName: 'EmailMessage', rows: 80_000 },
      ],
      ceiling: 50_000,
    };
    expect(runQuestionDetail(read).split('\n')).toEqual([
      'This clone reads these tables of UAT with no cap per object, and each holds more than 50,000 records:',
      '• Task: 2,400,000',
      '• EmailMessage: 80,000',
      'A clone of whole tables reads and writes them page by page, holding one page at a time, and reads 50,000 records of one object at most, saying the rest was not read; a clone of one record holds every record it reads, and reads only what its record reaches of each table. To read fewer, set Records per object on the Forge page; to read more, raise sandforge.forge.maxRecordsPerObject.',
      'Nothing has been read or written yet.',
    ]);

    // Execute goes on; there is no command to copy.
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue('Execute' as never);
    const { productionGuard } = createBackgroundComposition({
      configStore: createMockConfigStore(),
    });
    await expect(productionGuard.confirmRun(read)).resolves.toBe('confirmed');
    const call = vi.mocked(vscode.window.showWarningMessage).mock.calls[0] as unknown[];
    expect(call[0]).toBe('SandForge: confirm this clone');
    expect(call.slice(2)).toEqual(['Execute']);
  });

  it('lists the records per object, the setting the total is past, and the storage they take', () => {
    expect(runQuestionDetail(write).split('\n')).toEqual([
      'This clone is about to write 2,401 records to DEV:',
      '• Contact: 2,400',
      '• Account: 1',
      'That is more than 2,000 records, past which the sandforge.safety.confirmAboveRecords setting asks.',
      'They take about 4.69 MB of data storage; DEV has 150 MB left of 200 MB.',
      'The records have been read, and nothing has been written yet.',
    ]);
  });

  it('opens the question of a clone from records on its roots, the source, and where the roots came from', () => {
    // Read today at 14:02: the question gives the time of day alone.
    const readAt = new Date();
    readAt.setHours(14, 2, 0, 0);
    const at = readAt.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
    const roots = {
      objectApiName: 'Account',
      count: 37,
      from: 'simulation' as const,
      readAt: readAt.toISOString(),
      source: 'SRC',
    };
    expect(
      runQuestionDetail({ ...write, roots })
        .split('\n')
        .slice(0, 3),
    ).toEqual([
      `Clone Account records (37) and what they reach, from SRC to DEV: 2,401 records, 2 objects (roots of the simulation of ${at}).`,
      '• Contact: 2,400',
      '• Account: 1',
    ]);
    expect(runQuestionDetail({ ...write, roots: { ...roots, from: 'retried' } })).toContain(
      `(roots of the run retried, read at ${at}).`,
    );
    expect(runQuestionDetail({ ...write, roots: { ...roots, from: 'query' } })).toContain(
      `(roots the query chose at ${at}).`,
    );
    // Read another day, the date is said too.
    const yesterday = new Date(readAt.getTime() - 24 * 60 * 60_000);
    expect(
      runQuestionDetail({ ...write, roots: { ...roots, readAt: yesterday.toISOString() } }),
    ).toContain(
      `(roots of the simulation of ${yesterday.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}).`,
    );
  });

  it('writes the figures of a question as its language does, a colon after each object too', () => {
    l10nBundle.language = 'fr';
    l10nBundle.current = JSON.parse(
      readFileSync(join(__dirname, '..', '..', 'l10n', 'bundle.l10n.fr.json'), 'utf8'),
    ) as Record<string, string>;
    const lines = runQuestionDetail({
      ...write,
      storage: { estimateMB: 0.05, maxMB: 10_240, remainingMB: 4_321, near: false },
    })
      .replace(/[\u00a0\u202f]/gu, ' ')
      .split('\n');
    expect(lines).toContain('• Contact : 2 400');
    expect(lines).toContain(
      'Ils occupent environ 0,05 Mo de stockage de données ; il reste à DEV 4 321 Mo sur 10 240 Mo.',
    );
  });

  it('says the roots in the language of the question, from the shipped bundle', () => {
    l10nBundle.language = 'fr';
    l10nBundle.current = JSON.parse(
      readFileSync(join(__dirname, '..', '..', 'l10n', 'bundle.l10n.fr.json'), 'utf8'),
    ) as Record<string, string>;
    const lines = runQuestionDetail({
      ...write,
      roots: {
        objectApiName: 'Account',
        count: 37,
        from: 'records',
        readAt: new Date().toISOString(),
        source: 'SRC',
      },
    }).split('\n');
    expect(lines[0]).toBe(
      'Cloner des enregistrements Account (37) et ce qu’ils atteignent, de SRC vers DEV : 2\u202f401 enregistrements, 2 objets (enregistrements nommés un à un).',
    );
  });

  it('says one record as one, in English and in French', () => {
    const one: WriteConfirmation = {
      ...write,
      total: 1,
      objects: [{ objectApiName: 'Account', rows: 1 }],
      aboveRecords: 0,
      leftOut: { writtenBefore: 1, heldBack: [] },
    };
    const said = (): string[] =>
      runQuestionDetail(one)
        .split('\n')
        .filter((line) => /record|enregistrement/.test(line))
        .slice(0, 2);

    expect(said()).toEqual([
      'This clone is about to write 1 record to DEV:',
      'Not counted: 1 record written by the run it retries or resumes, which it links to and does not write again.',
    ]);
    l10nBundle.current = JSON.parse(
      readFileSync(join(__dirname, '..', '..', 'l10n', 'bundle.l10n.fr.json'), 'utf8'),
    ) as Record<string, string>;
    expect(said()).toEqual([
      'Ce clonage va écrire 1 enregistrement dans DEV :',
      "Non comptés : 1 enregistrement du clonage relancé ou repris : celui-ci se relie à ce qui est déjà écrit, sans l'écrire une seconde fois.",
    ]);
  });

  it("asks an Autopilot run's question as its own, of records counted and not yet read", async () => {
    const autopilot: WriteConfirmation = { ...write, module: 'autopilot', counted: true };
    expect(runQuestionDetail(autopilot).split('\n')).toEqual([
      'This Autopilot run is about to write 2,401 records to DEV:',
      '• Contact: 2,400',
      '• Account: 1',
      'That is more than 2,000 records, past which the sandforge.safety.confirmAboveRecords setting asks.',
      'They take about 4.69 MB of data storage; DEV has 150 MB left of 200 MB.',
      'The records have been counted, and nothing has been read or written yet.',
    ]);

    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue('Execute' as never);
    const { productionGuard } = createBackgroundComposition({
      configStore: createMockConfigStore(),
    });
    await expect(productionGuard.confirmRun(autopilot)).resolves.toBe('confirmed');
    const call = vi.mocked(vscode.window.showWarningMessage).mock.calls[0] as unknown[];
    expect(call[0]).toBe('SandForge: confirm this Autopilot run');
  });

  it('says of the records an earlier run linked to the copy of another run that they are, with the date of that run', () => {
    const runAt = '2026-10-14T08:00:00.000Z';
    const when = new Date(runAt).toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short' });
    const linkedLines = (alreadyLinked: number): string[] =>
      runQuestionDetail({
        ...write,
        module: 'sync',
        counted: true,
        alreadyLinked,
        alreadyLinkedToCopies: [{ records: 2, runAt }],
      })
        .split('\n')
        .filter((line) => line.includes(' linked by '));

    const toCopy = `Not counted: 2 records linked by an earlier run of this configuration to a copy the run of ${when} made, which the sync leaves as is.`;
    expect(linkedLines(2)).toEqual([toCopy]);
    expect(linkedLines(3)).toEqual([
      'Not counted: 1 record linked by an earlier run of this configuration to what the target held, which the sync leaves as is.',
      toCopy,
    ]);
  });

  it("asks a Sync run's question as its own, naming what an earlier run copied and it leaves as it is", async () => {
    const sync: WriteConfirmation = {
      ...write,
      module: 'sync',
      counted: true,
      alreadyCopied: 40,
      alreadyLinked: 2,
      rolesLinked: 3,
      relationsLinked: 5,
      pricesLinked: 6,
      personContactsLinked: 70,
      owedLookups: 4,
    };
    expect(runQuestionDetail(sync).split('\n')).toEqual([
      'This sync is about to write 2,401 records to DEV:',
      '• Contact: 2,400',
      '• Account: 1',
      'Not counted: 40 records copied by an earlier run of this configuration, still in the target, which the sync leaves as is.',
      'Not counted: 2 records linked by an earlier run of this configuration to what the target held, which the sync leaves as is.',
      // Counted among the records to write, on a scratch org the role was
      // linked by the run that the question said it wrote.
      'Not counted, the contact roles the platform writes itself with the opportunities the sync creates, for their contact, which the sync links to and does not send: 3.',
      'Not counted, the relations the platform makes itself with the contacts the sync creates, for their account, which the sync links to and does not send: 5.',
      'Not counted, the prices of products the target org already prices in the same price book, which the sync links to the ones it holds and does not write: 6.',
      'Not counted, the contacts the platform writes itself with their person account, which the sync links to and does not send: 70.',
      'Of them, lookups left by earlier runs, on records they created without one, which the sync updates to set it: up to 4.',
      'That is more than 2,000 records, past which the sandforge.safety.confirmAboveRecords setting asks.',
      'They take about 4.69 MB of data storage; DEV has 150 MB left of 200 MB.',
      'The records have been counted, and nothing has been read or written yet.',
    ]);

    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue('Execute' as never);
    const { productionGuard } = createBackgroundComposition({
      configStore: createMockConfigStore(),
    });
    await expect(productionGuard.confirmRun(sync)).resolves.toBe('confirmed');
    const call = vi.mocked(vscode.window.showWarningMessage).mock.calls[0] as unknown[];
    expect(call[0]).toBe('SandForge: confirm this sync');
  });

  it('says of a sync how many records it deletes, and how many of them no removal brings back', () => {
    const deletions = {
      records: 12,
      notComingBack: [
        { objectApiName: 'Case', rows: 2 },
        { objectApiName: 'Opportunity', rows: 1 },
      ],
    };
    const LINE =
      'It also deletes records of DEV that the source deleted, up to 12. Removing the run brings ' +
      'them back from the recycle bin, but up to 3 of them (Case 2, Opportunity 1): Salesforce ' +
      'restores none that is deleted before a record it hangs from or names, deleted too. Export ' +
      'those first to keep them.';
    const sync: WriteConfirmation = { ...write, module: 'sync', counted: true, deletions };
    expect(runQuestionDetail(sync).split('\n')).toContain(LINE);
    expect(runQuestionDetail({ ...sync, deletions: undefined })).not.toContain('It also deletes');

    const RELATIONS =
      'Relations of contacts to other accounts go for good with them, up to 2: Salesforce ' +
      'restores none of them from the recycle bin. Removing the run makes each again, with its ' +
      'role and its dates, under a new Id.';
    expect(
      runQuestionDetail({ ...sync, deletions: { ...deletions, relationsMadeAgain: 2 } }),
    ).toContain(`${LINE}\n${RELATIONS}`);
    // Of a delta all of whose records come back but the relations that went with them.
    expect(
      runQuestionDetail({
        ...sync,
        deletions: { records: 3, notComingBack: [], relationsMadeAgain: 2 },
      }),
    ).toContain(
      'It also deletes records of DEV that the source deleted, up to 3. Removing the run brings ' +
        `them back from the recycle bin.\n${RELATIONS}`,
    );
    // How many go could not be read: said, some read or none, as nothing makes those again.
    const UNREAD =
      'The relations of contacts to other accounts deleted with them could not be read (timed ' +
      'out): how many go for good is not known, and unless the run can read them, removing it ' +
      'cannot make them again. To keep what they hold, cancel and start the sync again later.';
    const unread = { records: 3, notComingBack: [], relationsUnread: 'timed out' };
    expect(runQuestionDetail({ ...sync, deletions: unread })).toContain(
      'It also deletes records of DEV that the source deleted, up to 3. Removing the run brings ' +
        `them back from the recycle bin.\n${UNREAD}`,
    );
    expect(
      runQuestionDetail({ ...sync, deletions: { ...unread, relationsMadeAgain: 2 } }),
    ).toContain(`${RELATIONS}\n${UNREAD}`);

    // What the target deletes along with them, someone else's or not, and what of it was not read.
    const goneAlong = [
      { objectApiName: 'Task', records: 2 },
      { objectApiName: 'AccountContactRelation', records: 1 },
    ];
    const along = { records: 3, notComingBack: [], goneAlong };
    const WITH_THEM =
      'DEV also deletes what hangs from them there, whoever made it: Task: 2, ' +
      'AccountContactRelation: 1.';
    expect(runQuestionDetail({ ...sync, deletions: along })).toContain(WITH_THEM);
    expect(
      runQuestionDetail({ ...sync, deletions: { ...along, goneAlongUnread: 'timed out' } }),
    ).toContain(
      `${WITH_THEM}\nWhat hangs from them there could not all be read (timed out): more may go ` +
        'with them than is said.',
    );
    expect(runQuestionDetail({ ...sync, deletions })).not.toContain('DEV also deletes');

    // A delta that only deletes writes nothing, and takes no storage.
    expect(
      runQuestionDetail({
        ...sync,
        aboveRecords: undefined,
        objects: [],
        total: 0,
        storage: { estimateMB: 0, maxMB: 0, remainingMB: 0, near: false },
      }).split('\n'),
    ).toEqual([
      'This sync writes no record to DEV, and deletes there what the source deleted.',
      LINE,
      'The records have been counted, and nothing has been read or written yet.',
    ]);
  });

  // A copy of a whole org, often a production's, into a sandbox: what it
  // takes of both orgs and how long, what goes as it is — the automation of
  // its packages, the phone numbers past the fiction, the personal fields —
  // said before anything is written, whatever the volume.
  it('says what a clone of the whole org takes of both orgs, and what it copies as it is', async () => {
    const wholeOrg: WriteConfirmation = {
      ...write,
      counted: true,
      aboveRecords: undefined,
      objects: [
        { objectApiName: 'Big__c', rows: 12_000 },
        { objectApiName: 'Contact', rows: 300 },
        { objectApiName: 'ns__Widget__c', rows: 30 },
      ],
      total: 12_330,
      // The target's requests are said in its own lines, near or not.
      wholeOrg: {
        source: 'PROD',
        leftOut: 2,
        targetApi: { estimate: 40, remaining: 9_000, max: 100_000, near: true },
        sourceApi: { estimate: 12, unread: 'INSUFFICIENT_ACCESS' },
        bulk: {
          jobs: 2,
          jobRows: 12_000,
          restRows: 330,
          batches: { estimate: 2, remaining: 14_000, max: 15_000 },
        },
        durationSeconds: 9_000,
        restObjects: ['Contact', 'ns__Widget__c'],
        fileStorage: {
          files: 40,
          estimateMB: 300,
          overCeiling: 2,
          remainingMB: 1_900,
          maxMB: 2_000,
        },
        managedPackages: ['ns__Widget__c'],
        contactPointsBlanked: 4,
        personalAsIs: [{ objectApiName: 'Contact', fields: ['Email', 'Phone', 'Birthdate'] }],
        neutralizesContactPoints: true,
      },
    };

    expect(runQuestionDetail(wholeOrg).split('\n')).toEqual([
      'This clone copies all the data of PROD into DEV: 3 objects, 12,330 records.',
      '• Big__c: 12,000',
      '• Contact: 300',
      '• ns__Widget__c: 30',
      'They take about 4.69 MB of data storage; DEV has 150 MB left of 200 MB.',
      'Left out: 2 objects, empty or unreadable in PROD, missing from DEV, or that the API cannot create or a removal cannot delete there, setup, history, sharing and system objects among them. Review names them.',
      'API requests of DEV, to write: about 40; it has 9,000 of its 100,000 daily requests left.',
      'That would leave DEV with less than a tenth of its daily requests.',
      'What PROD has left of its daily API requests could not be read (INSUFFICIENT_ACCESS), so whether the reads fit is not known.',
      'The records go in 2 Bulk API 2.0 jobs carrying 12,000 of them, one at a time, parents first; 330 go by REST calls of 200.',
      'Bulk API batches of DEV: about 2; it has 14,000 of its 15,000 daily batches left.',
      'Duration: about 2.5 hours.',
      'Written by REST rather than in Bulk API jobs, for their size or what a job cannot do: Contact, ns__Widget__c.',
      'Files: 40, taking about 300 MB; DEV has 1,900 MB of file storage left of 2,000 MB.',
      'Files not copied, larger than the largest file the clone copies: 2.',
      'Objects of managed packages, copied as any other, whose package runs its own triggers and flows as they go in, muted or not: ns__Widget__c.',
      'Up to 4 phone numbers are written empty: past the 10,000 fictional numbers the clone gives, none is left to replace them.',
      'Personal fields copied as they are, not anonymized, 3 in all, per object: Contact (3).',
      'Email addresses and phone numbers among them are neutralized all the same: they reach no one.',
      'Records whose owner is inactive in DEV are written with you as their owner, unless you hold Update Records with Inactive Owners; owners mapped under Review → Controls come first.',
      'Removing the run from Results deletes every record it created.',
      'The records have been counted, and nothing has been read or written yet.',
    ]);

    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue('Execute' as never);
    const { productionGuard } = createBackgroundComposition({
      configStore: createMockConfigStore(),
    });
    await expect(productionGuard.confirmRun(wholeOrg)).resolves.toBe('confirmed');
    const call = vi.mocked(vscode.window.showWarningMessage).mock.calls[0] as unknown[];
    expect(call[0]).toBe('SandForge: confirm this clone of the whole org');
  });

  // "Copy a sample of SRC into TGT: 1 812 records of 37 objects (of
  // 1 284 330), 3.5 MB of the 3.6 MB budget; seed 1, 0.41 % of the roots;
  // drawn at 14:02 by the simulation." Then the lines of any clone of the
  // whole org, and a button that says what it does.
  it('says of a sample of the whole org what it keeps, how it was drawn and how old its plan is, and asks to copy the sample', async () => {
    const sampled: WriteConfirmation = {
      ...write,
      counted: true,
      aboveRecords: undefined,
      objects: [
        { objectApiName: 'Case', rows: 1_100 },
        { objectApiName: 'Account', rows: 712 },
      ],
      total: 1_812,
      storage: { estimateMB: 3.5, maxMB: 5, remainingMB: 5, near: false },
      wholeOrg: {
        source: 'PROD',
        leftOut: 0,
        carried: {
          filters: [],
          excluded: [],
          heldBack: [],
          fieldsLeftOut: [],
          sample: {
            seed: 1,
            draw: 'uniform',
            parents: 'all',
            children: 100,
            floor: 1,
            whole: ['Region__c'],
          },
        },
        sample: {
          rows: 1_812,
          objects: 2,
          sourceRows: 1_284_330,
          storageMB: 3.5,
          budgetMB: 3.6,
          seed: 1,
          draw: 'uniform',
          share: 0.0041,
          limitedBy: 'storage',
          parents: 'all',
          children: 100,
          drawnAt: '2026-11-14T14:02:00.000Z',
          drawnBy: 'dryRun',
          minutesBefore: 8,
          leftEmpty: 3,
          heavyRoots: 1,
          noRecordDrawn: 1,
        },
        targetApi: { estimate: 40, remaining: 9_000, max: 100_000 },
        sourceApi: { estimate: 12, remaining: 9_000, max: 100_000 },
        durationSeconds: 60,
        restObjects: ['Case', 'Account'],
      },
    };

    expect(runQuestionDetail(sampled).split('\n')).toEqual([
      'This clone copies a sample of PROD into DEV: 2 objects, 1,812 records.',
      '• Case: 1,100',
      '• Account: 712',
      'They take about 3.5 MB of data storage; DEV has 5 MB left of 5 MB.',
      'The sample keeps 1,812 out of 1,284,330 records PROD holds of these objects: about 3.5 MB of the 3.6 MB it may take.',
      'Drawn with seed 1, spread over the org: 0.41 % of the roots of each object, with the records they reach; held by the data storage DEV has left.',
      'Drawn by the simulation 8 minutes before; the run takes up its plan.',
      'A record outside the sample that an optional lookup names is copied, without its children.',
      'A record brings at most 100 children per relation, the newest; a master record brings every detail.',
      'Lookups written empty, their record outside the sample: 3.',
      'Records set aside, each of which would have brought in more than a tenth of the room DEV has: 1. The simulation names them.',
      'Objects of PROD none of whose records the sample keeps: 1.',
      'Copied whole as asked: Region__c.',
      'API requests of DEV, to write: about 40; it has 9,000 of its 100,000 daily requests left.',
      'API requests of PROD, to read: about 12; it has 9,000 of its 100,000 daily requests left.',
      'Duration: a minute or less.',
      'Written by REST rather than in Bulk API jobs, for their size or what a job cannot do: Case, Account.',
      'Records whose owner is inactive in DEV are written with you as their owner, unless you hold Update Records with Inactive Owners; owners mapped under Review → Controls come first.',
      'Removing the run from Results deletes every record it created.',
      'The records have been counted, and nothing has been read or written yet.',
    ]);

    // What the target's automation creates under its records, said after
    // what the sample takes: run for real, 1.65 MB of tasks a flow opens
    // under the contacts, which only the total said.
    const wholeOrg = sampled.wholeOrg;
    if (!wholeOrg?.sample) throw new Error('no sample');
    const flowing = runQuestionDetail({
      ...sampled,
      wholeOrg: { ...wholeOrg, sample: { ...wholeOrg.sample, automationMB: 1.65 } },
    }).split('\n');
    const keeps = flowing.findIndex((line) => line.startsWith('The sample keeps'));
    expect(flowing[keeps + 1]).toBe(
      'Of it, about 1.65 MB for what the automation of the target creates under its records.',
    );

    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue('Copy the sample' as never);
    const { productionGuard } = createBackgroundComposition({
      configStore: createMockConfigStore(),
    });
    await expect(productionGuard.confirmRun(sampled)).resolves.toBe('confirmed');
    const call = vi.mocked(vscode.window.showWarningMessage).mock.calls[0] as unknown[];
    expect(call[0]).toBe('SandForge: confirm this sample of the whole org');
    expect(call.slice(2)).toEqual(['Copy the sample']);
  });

  it('says of a sample drawn by its run why it did not take up the simulation, what holds it, and its draw by recency', () => {
    const base = {
      rows: 10,
      objects: 1,
      sourceRows: 100,
      storageMB: 0.02,
      budgetMB: 1,
      seed: 4,
      share: 0.1,
      parents: 'required' as const,
      children: 'all' as const,
      drawnAt: '2026-11-14T14:02:00.000Z',
      drawnBy: 'run' as const,
    };
    const linesOf = (sample: NonNullable<WriteConfirmation['wholeOrg']>['sample']) =>
      runQuestionDetail({
        ...write,
        counted: true,
        wholeOrg: {
          source: 'PROD',
          leftOut: 0,
          ...(sample ? { sample } : {}),
          targetApi: { estimate: 4, remaining: 9_000, max: 100_000 },
          sourceApi: { estimate: 4, remaining: 9_000, max: 100_000 },
          durationSeconds: 6,
          restObjects: [],
        },
      }).split('\n');

    const recent = linesOf({
      ...base,
      draw: 'recent',
      limitedBy: 'maxTotal',
      drawnAgain: 'tooOld',
      newestByIds: ['Region__c', 'Widget__c'],
    });
    expect(recent).toContain(
      'Drawn with seed 4, the newest first: 10 % of the roots of each object, with the records they reach; held by the records asked.',
    );
    expect(recent).toContain(
      'Newest by the order of their ids, having no creation date the org sorts by, which ids follow within a load only: Region__c, Widget__c.',
    );
    expect(recent).toContain('Drawn by this run.');
    expect(recent).toContain(
      'The plan of the simulation was more than a day old: the run drew its own.',
    );
    expect(recent).toContain('An optional lookup to a record outside the sample is written empty.');
    expect(recent).toContain('A record brings every child it has.');
    expect(
      linesOf({ ...base, draw: 'uniform', limitedBy: 'within', drawnAgain: 'setUpOtherwise' }),
    ).toContain('The plan of the simulation was drawn for another setup: the run drew its own.');
    expect(
      linesOf({ ...base, draw: 'uniform', limitedBy: 'sourceRequests', drawnAgain: 'planGone' }),
    ).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/held by the daily API requests of PROD\.$/),
        'The plan of the run this one retries was gone: the run drew its own with the same options.',
      ]),
    );
    expect(
      linesOf({ ...base, draw: 'uniform', limitedBy: 'within', drawnAgain: 'objectsNotReached' }),
    ).toContain(
      'The plan of the simulation holds records of an object this run no longer reaches: the run drew its own.',
    );
    // The simulation's plan taken up by a run before, which no retry is.
    const taken = linesOf({
      ...base,
      draw: 'uniform',
      limitedBy: 'within',
      drawnAgain: 'planTaken',
    });
    expect(taken).toContain(
      'The plan of the simulation was taken up by an earlier run: the run drew its own.',
    );
    expect(taken.join(' ')).not.toMatch(/retries/);
    // A retry that takes up the plan of the run it retries does not say it drew it.
    const retried = linesOf({
      ...base,
      draw: 'uniform',
      limitedBy: 'within',
      ofTheRunRetried: true,
    });
    expect(retried).toContain('Drawn by the run this one retries; the run takes up its plan.');
    expect(retried).not.toContain('Drawn by this run.');
    // Every root fits but those set aside: held by them, never by nothing.
    const aside = linesOf({
      ...base,
      share: 1,
      draw: 'uniform',
      limitedBy: 'heavyRoots',
      heavyRoots: 2,
    });
    expect(aside).toContain(
      'Drawn with seed 4, spread over the org: 100 % of the roots of each object, with the records they reach; held by the records set aside, each past a tenth of the room DEV has: every other root fits.',
    );
    expect(aside.join('\n')).not.toContain('every record fits');
    // A clone of every record says none of it.
    expect(linesOf(undefined).join('\n')).not.toMatch(/sample/);
  });

  // The question said "spread over the org" of a draw of the oldest, and
  // nothing of the window, the filters or the strata the roots were chosen by.
  it('says of a sample whose roots were chosen how it drew them, its window, filters and strata, and that the draw held it', () => {
    const linesOf = (sample: NonNullable<NonNullable<WriteConfirmation['wholeOrg']>['sample']>) =>
      runQuestionDetail({
        ...write,
        counted: true,
        wholeOrg: {
          source: 'PROD',
          leftOut: 0,
          sample,
          targetApi: { estimate: 4, remaining: 9_000, max: 100_000 },
          sourceApi: { estimate: 4, remaining: 9_000, max: 100_000 },
          durationSeconds: 6,
          restObjects: [],
        },
      }).split('\n');
    const chosen = {
      rows: 10,
      objects: 1,
      sourceRows: 100,
      storageMB: 0.02,
      budgetMB: 1,
      seed: 4,
      share: 1,
      parents: 'all' as const,
      children: 100,
      drawnAt: '2026-11-14T14:02:00.000Z',
      drawnBy: 'run' as const,
      draw: 'oldest' as const,
      limitedBy: 'draw' as const,
      oldestByIds: ['Widget__c'],
      roots: {
        window: {
          field: 'CreatedDate' as const,
          from: '2025-01-01T00:00:00Z',
          to: '2025-07-01T00:00:00Z',
        },
        where: [{ objectApiName: 'Account', where: "BillingCountry = 'France'" }],
        strata: [{ objectApiName: 'Account', field: 'RecordTypeId', values: 2 }],
        notWindowed: ['Widget__c'],
      },
    };

    expect(linesOf(chosen)).toEqual(
      expect.arrayContaining([
        'Drawn with seed 4, the oldest first: 100 % of the roots in the draw of each object, with the records they reach; held by all the roots its window and the filters of its roots let it draw: widen them to take more.',
        "Roots: created from 2025-01-01T00:00:00Z to before 2025-07-01T00:00:00Z (UTC); Account where BillingCountry = 'France'; stratified: Account by RecordTypeId (values: 2).",
        'No root of these objects is in the draw, the window finding no such date on them: Widget__c.',
        'Oldest by the order of their ids, having no creation date the org sorts by, which ids follow within a load only: Widget__c.',
      ]),
    );
    expect(linesOf(chosen).join('\n')).not.toMatch(/whole org|every record fits|Newest by/);
    // The last days, of the last change; strata alone choose no root of the
    // source out, and say the share of every root.
    const lastDays = linesOf({
      ...chosen,
      draw: 'uniform',
      limitedBy: 'storage',
      share: 0.1,
      roots: { window: { field: 'LastModifiedDate', from: '2026-08-16T10:00:00Z', lastDays: 90 } },
    });
    expect(lastDays).toContain(
      'Roots: last modified in the last 90 days, from 2026-08-16T10:00:00Z (UTC).',
    );
    const stratified = linesOf({
      ...chosen,
      draw: 'recent',
      limitedBy: 'storage',
      share: 0.1,
      oldestByIds: undefined,
      roots: { strata: [{ objectApiName: 'Lead', field: 'Status', values: 5 }] },
    });
    expect(stratified).toEqual(
      expect.arrayContaining([
        'Drawn with seed 4, the newest first: 10 % of the roots of each object, with the records they reach; held by the data storage DEV has left.',
        'Roots: stratified: Lead by Status (values: 5).',
      ]),
    );
  });

  it("names in a Sync run's question what it may write over, and that removing it puts that back", () => {
    expect(
      runQuestionDetail({ ...write, module: 'sync', counted: true, overwrites: 2400 }).split('\n'),
    ).toEqual([
      'This sync is about to write 2,401 records to DEV:',
      '• Contact: 2,400',
      '• Account: 1',
      'Of them, written by an update or an upsert over records DEV holds: up to 2,400. The values those hold are read and kept on this machine first, and removing the run puts them back.',
      'That is more than 2,000 records, past which the sandforge.safety.confirmAboveRecords setting asks.',
      'They take about 4.69 MB of data storage; DEV has 150 MB left of 200 MB.',
      'The records have been counted, and nothing has been read or written yet.',
    ]);
  });

  it("names in a Sync run's question each object the target takes none of, which confirming leaves out", () => {
    expect(
      runQuestionDetail({
        ...write,
        module: 'sync',
        counted: true,
        unwritable: [
          { objectApiName: 'Case', rows: 120, why: 'notCreateable' },
          { objectApiName: 'Invoice__c', rows: 8, why: 'notInTarget' },
          { objectApiName: 'Asset', rows: 3, why: 'notUpdateable' },
          { objectApiName: 'Order', rows: 2, why: 'unread' },
          { objectApiName: 'Lead', rows: 4, why: 'notAKey', key: 'Company' },
        ],
      }).split('\n'),
    ).toEqual([
      'This sync is about to write 2,401 records to DEV:',
      '• Contact: 2,400',
      '• Account: 1',
      'Left out: Case, 120 records: the user the sync writes as may not create its records in DEV.',
      'Left out: Invoice__c, 8 records: DEV has no such object, or the user the sync writes as cannot see it.',
      'Left out: Asset, 3 records: the user the sync writes as may not edit its records in DEV.',
      'Left out: Order, 2 records: DEV did not describe it, so what it takes could not be told.',
      'Left out: Lead, 4 records: its upsert matches on Company, neither an External ID nor an idLookup field in DEV.',
      'That is more than 2,000 records, past which the sandforge.safety.confirmAboveRecords setting asks.',
      'They take about 4.69 MB of data storage; DEV has 150 MB left of 200 MB.',
      'The records have been counted, and nothing has been read or written yet.',
    ]);
  });

  it("names in a Sync run's question the rows an object left out holds back, which it writes none of", () => {
    // The question listed the opportunities and the account left out, and
    // not the contacts under it, which the result then counted failed.
    expect(
      runQuestionDetail({
        ...write,
        module: 'sync',
        counted: true,
        objects: [{ objectApiName: 'Opportunity', rows: 10 }],
        total: 10,
        aboveRecords: undefined,
        unwritable: [{ objectApiName: 'Account', rows: 2, why: 'notAKey', key: 'Name' }],
        heldBack: [
          { objectApiName: 'Contact', rows: 4, parent: 'Account', field: 'AccountId' },
          { objectApiName: 'Case', rows: 3, parent: 'Contact', field: 'ContactId' },
        ],
      }).split('\n'),
    ).toEqual([
      'This sync is about to write 10 records to DEV:',
      '• Opportunity: 10',
      'Left out: Account, 2 records: its upsert matches on Name, neither an External ID nor an idLookup field in DEV.',
      'Held back: Contact, 4 records: AccountId names Account records left out, so nothing is written there and each record counts as failed.',
      'Held back: Case, 3 records: ContactId names Contact records held back, so nothing is written there and each record counts as failed.',
      'They take about 4.69 MB of data storage; DEV has 150 MB left of 200 MB.',
      'The records have been counted, and nothing has been read or written yet.',
    ]);
  });

  it('says each lookup that holds back rows of an object, with its rows', () => {
    const lines = runQuestionDetail({
      ...write,
      module: 'sync',
      objects: [],
      total: 0,
      aboveRecords: undefined,
      unwritable: [
        { objectApiName: 'Product2', rows: 3, why: 'notAKey', key: 'Description' },
        { objectApiName: 'Pricebook2', rows: 1, why: 'notAKey', key: 'Description' },
      ],
      heldBack: [
        {
          objectApiName: 'PricebookEntry',
          rows: 13,
          parent: 'Pricebook2',
          field: 'Pricebook2Id',
          parents: [
            { parent: 'Pricebook2', field: 'Pricebook2Id', rows: 4 },
            { parent: 'Product2', field: 'Product2Id', rows: 9 },
          ],
        },
      ],
    }).split('\n');

    expect(lines.filter((line) => line.startsWith('Held back:'))).toEqual([
      'Held back: PricebookEntry, 4 records: Pricebook2Id names Pricebook2 records left out, so nothing is written there and each record counts as failed.',
      'Held back: PricebookEntry, 9 records: Product2Id names Product2 records left out, so nothing is written there and each record counts as failed.',
    ]);
  });

  it('says what it does not count, and that rows only counted have not been read yet', () => {
    expect(
      runQuestionDetail({
        ...write,
        leftOut: {
          writtenBefore: 900,
          heldBack: [{ objectApiName: 'Opportunity', rows: 75 }],
          recordTypeNotInTarget: [{ objectApiName: 'Opportunity', rows: 2 }],
          withoutParent: [{ objectApiName: 'OpportunityLineItem', rows: 4 }],
          noParentInSource: [{ objectApiName: 'PricebookEntry', rows: 34 }],
          outsideFilter: [{ objectApiName: 'Contact', rows: 6 }],
          linkedToTarget: [{ objectApiName: 'Pricebook2', rows: 1 }],
          currencyReplaced: [{ objectApiName: 'PricebookEntry', rows: 3 }],
          eventCopies: [
            { objectApiName: 'Event', rows: 2 },
            { objectApiName: 'Event', rows: 5, invitesNobody: 'relations' },
          ],
          series: [{ objectApiName: 'Task', rows: 1 }],
          leftToThePlatform: [
            { objectApiName: 'FeedItem', rows: 7 },
            { objectApiName: 'FeedComment', rows: 2, through: 'FeedItemId' },
            { objectApiName: 'EmailMessageRelation', rows: 2, untied: 'address' },
            { objectApiName: 'EmailMessageRelation', rows: 1, untied: 'target' },
          ],
        },
        counted: true,
      }).split('\n'),
    ).toEqual([
      'This clone is about to write 2,401 records to DEV:',
      '• Contact: 2,400',
      '• Account: 1',
      'Not counted: 900 records written by the run it retries or resumes, which it links to and does not write again.',
      'Not counted: Opportunity, 75 records, held back for a record type closed to the user the run writes as.',
      'Not counted: Opportunity, 2 records, held back for a record type the target has none of, which it would refuse.',
      'Not counted: OpportunityLineItem, 4 records, held back: the record that has to be written before is held back itself.',
      'Not counted: PricebookEntry, 34 records left aside: a lookup that may not stay empty names a record the source does not hold, which no copy can write.',
      'Not counted: Contact, 6 records left aside: a lookup that may not stay empty names a record outside the filter of its object, which the run does not copy.',
      'Not counted: Pricebook2, 1 record, the standard price book: linked to the standard price book of the target, never written.',
      'Not counted: PricebookEntry, 3 records in a currency the target lacks, replaced by the price the source holds in the currency written, for the same product and price book.',
      'Not counted: Event, 2 records, copies of an event in the calendars of the users it invites: Salesforce makes one for each user invited in the target.',
      'Not counted: Event, 5 records, copies of an event in the calendars of the users it invites. The run invites no user in the target: to invite them, clone EventRelation with the events, and keep the same owners.',
      'Not counted: Task, 1 record of a series, whose occurrences the run writes on their own: Salesforce would make them a second time.',
      'Not counted: FeedItem, 7 records the platform writes itself: the run does not send them.',
      'Not counted: FeedComment, 2 records whose FeedItemId names a record the platform writes itself: the run does not send them.',
      'Not counted: EmailMessageRelation, 2 records whose email goes in without their address: the run does not send them.',
      'Not counted: EmailMessageRelation, 1 record tied to a contact, a lead or a user with no match in the target: the run does not send them.',
      'That is more than 2,000 records, past which the sandforge.safety.confirmAboveRecords setting asks.',
      'They take about 4.69 MB of data storage; DEV has 150 MB left of 200 MB.',
      'The records have been counted, and nothing has been read or written yet.',
    ]);
  });

  it('names the personal fields the records already written hold as the source does, and how to put them right', () => {
    const many = Array.from({ length: 10 }, (_, i) => `Field${i}__c`);
    const lines = runQuestionDetail({
      ...write,
      copiedAsReadBefore: {
        objects: [
          { objectApiName: 'Account', fields: ['Phone', 'Website'] },
          { objectApiName: 'Contact', fields: many },
          { objectApiName: 'Case', fields: [...many, 'SuppliedName'] },
          { objectApiName: 'Lead', fields: [] },
        ],
        notRead: ['Account', 'Lead'],
      },
    }).split('\n');
    const at = lines.indexOf(
      'The records already written hold these personal fields as the source does:',
    );
    expect(lines.slice(at, at + 6)).toEqual([
      'The records already written hold these personal fields as the source does:',
      '• Account: Phone, Website; its other fields could not be read',
      `• Contact: ${many.slice(0, 8).join(', ')} and 2 more`,
      // A name is never among those only counted.
      `• Case: SuppliedName, ${many.slice(0, 7).join(', ')} and 3 more`,
      '• Lead: its fields could not be read',
      'This run anonymizes them in what it still has to write. To put those records right, delete them from the history of Forge once it ends and clone again, or mask them in DataOps.',
    ]);

    const unsure = runQuestionDetail({
      ...write,
      copiedAsReadBefore: {
        objects: many
          .map((objectApiName) => ({ objectApiName, fields: ['Name'] }))
          .concat(
            ['A__c', 'B__c', 'C__c'].map((objectApiName) => ({ objectApiName, fields: ['Name'] })),
          ),
        unsure: true,
        mayBeUnticked: true,
      },
    });
    expect(unsure).toContain('The records already written may hold these personal fields');
    expect(unsure).toContain('• and 1 more');
    expect(unsure).toContain('it did not keep who left them.');
    expect(runQuestionDetail(write)).not.toContain('personal fields');
  });

  it('names first, of the fields it cuts at eight, the names, the emails and the phone numbers, then those that hold something', () => {
    const fields = [
      ...['AnnualRevenue', 'BillingCity', 'BillingCountry', 'BillingPostalCode', 'BillingState'],
      ...['BillingStreet', 'Description', 'DunsNumber', 'Fax', 'Name', 'Phone', 'Site', 'Website'],
    ];
    const lineOf = (empty?: string[]): string | undefined =>
      runQuestionDetail({
        ...write,
        copiedAsReadBefore: {
          objects: [{ objectApiName: 'Account', fields, ...(empty ? { empty } : {}) }],
        },
      })
        .split('\n')
        .find((line) => line.startsWith('• Account: Name'));
    expect(lineOf()).toBe(
      '• Account: Name, Fax, Phone, AnnualRevenue, BillingCity, BillingCountry, ' +
        'BillingPostalCode, BillingState and 5 more',
    );
    expect(
      lineOf(['BillingCountry', 'BillingPostalCode', 'BillingState', 'DunsNumber', 'Fax', 'Site']),
    ).toBe(
      '• Account: Name, Phone, AnnualRevenue, BillingCity, BillingStreet, Description, Website, ' +
        'Fax and 5 more',
    );
  });

  it('names the objects whose classification by the source org a run taken up could not read, by what the org answered', () => {
    const refused = (objectApiName: string, message: string): Record<string, string> => ({
      objectApiName,
      message,
    });
    const lines = runQuestionDetail({
      ...write,
      classificationNotRead: [
        refused('Account', 'INVALID_SESSION_ID: Session expired'),
        refused('Contact', 'INVALID_SESSION_ID: Session expired'),
        refused('Case', 'The org did not answer for this object.'),
      ],
    } as WriteConfirmation).split('\n');
    expect(lines).toEqual(
      expect.arrayContaining([
        'How the source org classifies the fields of these objects could not be read. This run anonymizes there only what SandForge recognizes by itself: confirmed, it writes a field the source alone classifies as personal as the source holds it. To have it anonymized, give the user SandForge connects to the source as the View Setup and Configuration permission, then start again:',
        '• Account, Contact: INVALID_SESSION_ID: Session expired',
        '• Case: The org did not answer for this object.',
      ]),
    );
    expect(runQuestionDetail(write)).not.toContain('classifies the fields');
  });

  it('says apart what the platform writes itself, which the records to write leave out', () => {
    const lines = runQuestionDetail({
      ...write,
      leftOut: {
        writtenBefore: 0,
        heldBack: [],
        byThePlatform: [
          { objectApiName: 'OpportunityTeamMember', rows: 1 },
          { objectApiName: 'Contact', rows: 2 },
          { objectApiName: 'OpportunityContactRole', rows: 3 },
          { objectApiName: 'AccountContactRelation', rows: 4 },
        ],
      },
    }).split('\n');

    expect(lines).toEqual(
      expect.arrayContaining([
        'Not counted: OpportunityTeamMember, 1 record written by the platform with the opportunity, for its owner, which the run links to and does not send.',
        'Not counted: Contact, 2 records written by the platform with the person account, which the run links to and does not send.',
        'Not counted: OpportunityContactRole, 3 records written by the platform with the opportunity, for its contact, which the run links to and does not send.',
        'Not counted: AccountContactRelation, 4 records written by the platform with the contact, which the run links to and does not send.',
      ]),
    );
  });

  it('says apart the relations held back for a contact that goes in without its account', () => {
    const lines = runQuestionDetail({
      ...write,
      leftOut: {
        writtenBefore: 0,
        heldBack: [],
        withoutAccount: [{ objectApiName: 'AccountContactRelation', rows: 2 }],
      },
    }).split('\n');

    expect(lines).toContain(
      'Not counted: AccountContactRelation, 2 records held back: the contact goes in without its account, outside the clone, and the target refuses the relation of a contact without an account.',
    );
  });

  it('says apart the records the target holds by a unique value, which the run links to', () => {
    const lines = runQuestionDetail({
      ...write,
      leftOut: {
        writtenBefore: 0,
        heldBack: [],
        linkedByValue: [{ objectApiName: 'Account', rows: 1, fields: ['Ext_Id__c'] }],
      },
    }).split('\n');

    expect(lines).toContain(
      'Not counted: Account, 1 record the target holds under the same Ext_Id__c, which the run links to and does not create.',
    );
  });

  it('says the daily email limits the records take the target past, first of what follows the records', () => {
    const lines = runQuestionDetail({
      ...write,
      emails: [
        {
          limit: 'SingleEmail',
          emails: 72,
          remaining: 15,
          max: 15,
          objects: [{ objectApiName: 'Contact', perRecord: 2 }],
        },
      ],
    }).split('\n');

    // What leaves the org comes before the storage and the API requests.
    expect(lines.slice(-3)).toEqual([
      'These records make the flows of DEV send single emails: about 72, more than the 15 of 15 it has left today (emails per record: Contact 2). Past them, a record whose flow fails in the save is refused.',
      'They take about 4.69 MB of data storage; DEV has 150 MB left of 200 MB.',
      'The records have been read, and nothing has been written yet.',
    ]);
  });

  it('sets beside each object what the last simulation of the clone counted, and says when the run is far past it', () => {
    // Run for real, a clone whose dry run said 37 records wrote 34 216: a
    // parent added to its graph had widened what was read of its children.
    expect(
      runQuestionDetail({
        ...write,
        simulated: {
          minutesBefore: 12,
          total: 37,
          objects: [
            { objectApiName: 'Contact', rows: 36 },
            { objectApiName: 'Account', rows: 1 },
          ],
          farAbove: true,
        },
      }).split('\n'),
    ).toEqual([
      'This clone is about to write 2,401 records to DEV:',
      '• Contact: 2,400 (simulated: 36)',
      '• Account: 1 (simulated: 1)',
      'The last simulation of this clone, 12 minutes ago, counted 37 records to write.',
      'This clone writes far more than that: what it reads may have widened since, by a deeper discovery, a parent added to its graph, a cap raised or a filter taken off. Simulate it again to see where the records come from.',
      'That is more than 2,000 records, past which the sandforge.safety.confirmAboveRecords setting asks.',
      'They take about 4.69 MB of data storage; DEV has 150 MB left of 200 MB.',
      'The records have been read, and nothing has been written yet.',
    ]);
    // An object the simulation wrote none of reads 0; near what it counted, nothing more is said.
    const near = runQuestionDetail({
      ...write,
      simulated: {
        minutesBefore: 3,
        total: 2400,
        objects: [{ objectApiName: 'Contact', rows: 2400 }],
      },
    }).split('\n');
    expect(near).toContain('• Account: 1 (simulated: 0)');
    expect(near).toContain(
      'The last simulation of this clone, 3 minutes ago, counted 2,400 records to write.',
    );
    expect(near.join('\n')).not.toContain('far more');
    expect(runQuestionDetail(write)).not.toContain('simulat');
  });

  it('says the daily email limits it could not read, and that the limits need View Setup', () => {
    const lines = runQuestionDetail({
      ...write,
      emailsUnread: [
        { limit: 'SingleEmail', emails: 10, unread: "the org's limits list no SingleEmail" },
      ],
    }).split('\n');

    expect(lines).toContain(
      "These records make the flows of DEV send single emails: about 10. What it has left today could not be read (the org's limits list no SingleEmail), so whether they fit is not known.",
    );
    expect(lines).toContain(
      'DEV gives its limits only to a user with View Setup and Configuration: the user SandForge connects as may not have it.',
    );
  });

  it("says the target's automation could not be read, so no email of its flows was counted", () => {
    const lines = runQuestionDetail({
      ...write,
      module: 'sync',
      emailsUncounted: "the target's automation: timed out",
    }).split('\n');

    expect(lines).toContain(
      "What DEV runs on these objects could not be read (the target's automation: timed out), so the emails its flows send as the records go in were not counted against its daily limits.",
    );
    expect(runQuestionDetail(write)).not.toContain('were not counted against');
  });

  it('says the contact roles it counts in that the platform may write, where the gate could not tell them', () => {
    // Said on the command line alone, the question of a run of whole tables
    // counted the role among the records to write and said nothing of it.
    expect(
      runQuestionDetail({ ...write, rolesMayBeByThePlatform: { rows: 2 } }).split('\n'),
    ).toContain(
      'Of them, the contact roles the platform may write itself with their opportunity, for its contact, which the clone links to and does not send: up to 2.',
    );
    expect(
      runQuestionDetail({ ...write, rolesMayBeByThePlatform: { rows: 1, before: true } }).split(
        '\n',
      ),
    ).toContain(
      'Of them, the contact roles the platform may have written with their opportunity, for its contact, in the run this one takes up, which the clone links to and does not send: up to 1.',
    );
    expect(runQuestionDetail(write)).not.toContain('contact roles');
  });

  it('says the relations of emails it counts in that the clone may send none of', () => {
    expect(runQuestionDetail({ ...write, relationsMayBeUntied: 3 }).split('\n')).toContain(
      'Of the email relations, up to 3 are tied to a contact, a lead or a user the run does not copy: one with no match in the target is not sent.',
    );
    expect(runQuestionDetail(write)).not.toContain('email relations');
  });

  it('says the prices it counts in that the clone may read as it writes them', () => {
    const lines = runQuestionDetail({ ...write, pricesForLines: 4 }).split('\n');

    expect(lines).toContain(
      'Of the price book entries, up to 4 are counted that the clone may read as it writes them: a price in the currency of the record its lines belong to, which the source holds beside the one read.',
    );
    expect(runQuestionDetail(write)).not.toContain('price book entries');
  });

  it('names, by object, the parents it brings along from outside the run', () => {
    // A contact brought along for a relation, a person's name and email in it,
    // was in no count of the question.
    const missingParents = [
      { objectApiName: 'Contact', rows: 2 },
      { objectApiName: 'Account', rows: 1 },
    ];

    expect(runQuestionDetail({ ...write, missingParents }).split('\n')).toContain(
      'Of them, up to 3 from outside the run, each brought along for a record that cannot be written without it: Contact (2), Account (1).',
    );
    expect(runQuestionDetail(write)).not.toContain('brought along');
  });

  it("says the email alerts are among a Developer Edition's single emails when they are counted there", () => {
    const lines = runQuestionDetail({
      ...write,
      emails: [
        {
          limit: 'SingleEmail',
          emails: 36,
          remaining: -75,
          max: 15,
          objects: [{ objectApiName: 'Contact', perRecord: 1 }],
          alertsCounted: true,
        },
      ],
    }).split('\n');

    expect(lines.slice(-4)).toEqual([
      'These records make the flows of DEV send single emails: about 36, more than the -75 of 15 it has left today (emails per record: Contact 1). Past them, a record whose flow fails in the save is refused.',
      'DEV counts its email alerts against its single emails too, as a Developer Edition does: they are among them.',
      'They take about 4.69 MB of data storage; DEV has 150 MB left of 200 MB.',
      'The records have been read, and nothing has been written yet.',
    ]);
  });

  it('says the rows of a call under way when the run it resumes stopped that the target may hold, and that each may be there twice', () => {
    const lines = runQuestionDetail({
      ...write,
      mayBeInTarget: [{ objectApiName: 'Contact', rows: 200 }],
    }).split('\n');

    expect(lines.slice(-2)).toEqual([
      'Contact records (200) may already be in DEV: the call that sent them was never answered, and nothing in DEV says for certain whether it took them. Execute writes them all the same, and each may then be there twice.',
      'The records have been read, and nothing has been written yet.',
    ]);
  });

  it('names the key file to put back for the records of those rows to be recognized, when it is missing', () => {
    const lines = runQuestionDetail({
      ...write,
      mayBeInTarget: [{ objectApiName: 'Contact', rows: 200 }],
      keyMissing: '/storage/forge-runs/forge-run-1.key.json',
    }).split('\n');

    expect(lines.at(-2)).toBe(
      'The key file that lets SandForge recognize those records in DEV is missing or cannot be read, so none of them could be matched. Cancel, put /storage/forge-runs/forge-run-1.key.json back where the run kept it, then start the run again.',
    );
  });

  it('says when another run of this machine may have written records with the values of those rows', () => {
    const until = '2026-10-20T10:04:00.000Z';
    const time = new Date(until).toLocaleString(vscode.env.language, {
      dateStyle: 'medium',
      timeStyle: 'short',
    });
    const detail = (runs: ForgeRunBeside[]) =>
      runQuestionDetail({
        ...write,
        mayBeInTarget: [{ objectApiName: 'Contact', rows: 30, runs }],
      }).split('\n');
    const said = detail([{ action: 'forge_execute', from: '2026-10-20T10:02:00.000Z', to: until }]);

    expect(said.at(-3)).toContain('Contact records (30) may already be in DEV');
    expect(said.at(-2)).toBe(
      `Another run of SandForge on this machine was writing in DEV while that call was out (until ${time}), and may have written the Contact records that hold the same values. If it did, the call wrote none of its own: Execute writes them.`,
    );
    expect(detail([]).join('\n')).not.toContain('Another run of SandForge');
  });

  it('names the Bulk API job a resumed run left open, what it processed and when to resume again, and says the other rows as before', () => {
    // Run for real: the resume found the job the run had opened `Open`,
    // nothing processed, and was told the target held records it could not
    // tell from the rows. It held none.
    const lines = runQuestionDetail({
      ...write,
      mayBeInTarget: [
        { objectApiName: 'Case', rows: 2522 },
        { objectApiName: 'Contact', rows: 1 },
      ],
      jobsUnderway: [
        {
          objectApiName: 'Case',
          jobId: '750000000000001AAA',
          rows: 2522,
          state: 'Open',
          processed: 0,
          minutesLeft: 47,
        },
      ],
    }).split('\n');

    expect(lines.slice(-3)).toEqual([
      'Case records (2,522) went in Bulk API job 750000000000001AAA, which DEV holds open with 0 of its rows processed: the run stopped before it closed it, and closed, it would still write them. Resume again in about 47 minutes: the job is then aborted if it is still open, and the records written. Execute writes them now all the same, and each may then be there twice.',
      'Contact records (1) may already be in DEV: the call that sent them was never answered, and nothing in DEV says for certain whether it took them. Execute writes them all the same, and each may then be there twice.',
      'The records have been read, and nothing has been written yet.',
    ]);
    expect(lines.join('\n')).not.toContain('Case records may already be in DEV');
  });

  it('says a job the org is still writing, and to resume again once it has ended', () => {
    const lines = runQuestionDetail({
      ...write,
      mayBeInTarget: [{ objectApiName: 'Case', rows: 2520 }],
      jobsUnderway: [
        {
          objectApiName: 'Case',
          jobId: '750000000000001AAA',
          rows: 2520,
          state: 'InProgress',
          processed: 800,
        },
      ],
    }).split('\n');

    expect(lines.slice(-2)).toEqual([
      'Case records (2,520) went in Bulk API job 750000000000001AAA, which DEV is still writing (800 of its rows processed). Resume again once it has ended, in a minute or two: the resume then reads what the job wrote. Execute writes them now all the same, and each may then be there twice.',
      'The records have been read, and nothing has been written yet.',
    ]);
  });

  it('says which objects stop at Records per object with more left in the source, and how to clone the rest', () => {
    const lines = runQuestionDetail({
      ...write,
      capped: { perObject: 100, objects: ['Case', 'OpportunityLineItem'] },
    }).split('\n');

    expect(lines.slice(-2)).toEqual([
      'Stopped at the cap of Records per object (100) for Case, OpportunityLineItem: the source holds more, which are not cloned. Raise it to clone them.',
      'The records have been read, and nothing has been written yet.',
    ]);
    expect(runQuestionDetail(write)).not.toContain('records per object');
  });

  it("warns near what is left, of a large volume, and when the target's storage could not be read", () => {
    const near = runQuestionDetail({
      ...write,
      largeVolume: 50_000,
      storage: { estimateMB: 9, maxMB: 200, remainingMB: 10, near: true },
    });
    expect(near).toContain('More than 50,000 records is a large volume for this org.');
    expect(near).toContain(
      'That is more than 80% of what is left. Salesforce counts storage a while after a load, so less may be left than it says.',
    );
    expect(
      runQuestionDetail({ ...write, storage: { estimateMB: 4.69, unread: 'INSUFFICIENT_ACCESS' } }),
    ).toContain(
      'They take about 4.69 MB of data storage. What DEV has left could not be read (INSUFFICIENT_ACCESS), so whether they fit is not known.',
    );
  });

  it('says, near what is left, what runs from this machine wrote that the org has not counted yet, which the share is of what is left without', () => {
    // 3 MB of rows against 5 MB said left read as 60 %: the gate had taken
    // off the 1.2 MB a run had just written, and asked near what was left.
    const question = {
      ...write,
      storage: {
        estimateMB: 3,
        maxMB: 5,
        remainingMB: 5,
        near: true,
        uncountedWrites: { mb: 1.2, runs: 2, minutes: 4, writing: 1 },
      },
    };
    const lines = runQuestionDetail(question).split('\n');

    const said = lines.indexOf('They take about 3 MB of data storage; DEV has 5 MB left of 5 MB.');
    expect(lines.slice(said, said + 3)).toEqual([
      'They take about 3 MB of data storage; DEV has 5 MB left of 5 MB.',
      'Of what DEV says it has left, about 1.2 MB is taken by what runs from this machine wrote to it in the last 10 minutes, or are still writing, which Salesforce has not counted yet: it is taken off what is left.',
      'That is more than 80% of what is left. Salesforce counts storage a while after a load, so less may be left than it says.',
    ]);
    expect(
      runQuestionDetail({ ...write, storage: { ...question.storage, uncountedWrites: undefined } }),
    ).not.toContain('from this machine');
    l10nBundle.current = JSON.parse(
      readFileSync(join(__dirname, '..', '..', 'l10n', 'bundle.l10n.fr.json'), 'utf8'),
    ) as Record<string, string>;
    expect(runQuestionDetail(question)).toContain(
      "Sur ce que DEV dit lui rester, environ 1.2 Mo sont pris par ce que des exécutions lancées depuis cette machine y ont écrit ces 10 dernières minutes, ou y écrivent encore, et que Salesforce n'a pas encore compté : c'est retiré de ce qui reste.",
    );
  });

  it('says, near what is left, the half MB of the rounding when it alone made the rows near it', () => {
    // 3.7 MB against 5 MB said left is 74 %: asked as more than 80 % of what
    // is left, with nothing of the half MB the gate kept off for the rounding.
    const question = {
      ...write,
      storage: { estimateMB: 3.7, maxMB: 5, remainingMB: 5, near: true, roundingMB: 0.5 },
    };
    const lines = runQuestionDetail(question).split('\n');

    const said = lines.indexOf(
      'They take about 3.7 MB of data storage; DEV has 5 MB left of 5 MB.',
    );
    expect(lines.slice(said, said + 3)).toEqual([
      'They take about 3.7 MB of data storage; DEV has 5 MB left of 5 MB.',
      'DEV says what it has left rounded to the MB: up to 0.5 MB of it may be taken already, and it is taken off what is left.',
      'That is more than 80% of what is left. Salesforce counts storage a while after a load, so less may be left than it says.',
    ]);
    expect(
      runQuestionDetail({ ...write, storage: { ...question.storage, roundingMB: undefined } }),
    ).not.toContain('rounded to the MB');
    l10nBundle.current = JSON.parse(
      readFileSync(join(__dirname, '..', '..', 'l10n', 'bundle.l10n.fr.json'), 'utf8'),
    ) as Record<string, string>;
    expect(runQuestionDetail(question)).toContain(
      "DEV donne ce qui lui reste arrondi au Mo : jusqu'à 0.5 Mo peuvent déjà en être pris, et c'est retiré de ce qui reste.",
    );
  });

  it("says in the question's language that the target does not tell a Standard User its storage", () => {
    // Its `/limits` leave the storage out: the question quoted the reason the
    // command line prints, English in every language.
    const notTold = { ...write, storage: { estimateMB: 4.69, unread: DATA_STORAGE_NOT_TOLD } };

    expect(runQuestionDetail(notTold)).toContain(
      'They take about 4.69 MB of data storage. DEV does not tell the user the run writes as what it has left, so whether they fit is not known.',
    );
    expect(runQuestionDetail(notTold)).not.toContain(DATA_STORAGE_NOT_TOLD);
    l10nBundle.current = JSON.parse(
      readFileSync(join(__dirname, '..', '..', 'l10n', 'bundle.l10n.fr.json'), 'utf8'),
    ) as Record<string, string>;
    expect(runQuestionDetail(notTold)).toContain(
      "Ils occupent environ 4.69 Mo de stockage de données. DEV ne dit pas à l'utilisateur avec lequel l'exécution écrit ce qu'il lui reste : on ne sait pas s'ils tiennent.",
    );
  });

  it("asks a seed's question as its own: the limits it could not read, with why, and the API requests it would leave", () => {
    // Said only in the Output log: nothing reached the panel.
    expect(
      runQuestionDetail({
        ...write,
        module: 'seed',
        aboveRecords: undefined,
        counted: true,
        storage: { estimateMB: 4.69, unread: 'INSUFFICIENT_ACCESS' },
        emailsUnread: [{ limit: 'SingleEmail', emails: 40, unread: 'INSUFFICIENT_ACCESS' }],
        apiRequests: { estimate: 20, remaining: 900, max: 15_000 },
      }).split('\n'),
    ).toEqual([
      'This seed is about to write 2,401 records to DEV:',
      '• Contact: 2,400',
      '• Account: 1',
      'These records make the flows of DEV send single emails: about 40. What it has left today could not be read (INSUFFICIENT_ACCESS), so whether they fit is not known.',
      'They take about 4.69 MB of data storage. What DEV has left could not be read (INSUFFICIENT_ACCESS), so whether they fit is not known.',
      'DEV gives its limits only to a user with View Setup and Configuration: the user SandForge connects as may not have it.',
      'The run takes about 20 API requests, and DEV has 900 of its 15,000 daily requests left: it would leave the org with less than a tenth of them.',
      'The records have been counted, and nothing has been read or written yet.',
    ]);
  });

  it("asks an Autopilot run whose reads would leave the source short of its day's API requests, in the source's figures", () => {
    // Only a source past what it had left refused the run: one the reads
    // would leave with seven requests was never asked about.
    const lines = runQuestionDetail({
      ...write,
      module: 'autopilot',
      aboveRecords: undefined,
      counted: true,
      sourceApiRequests: { org: 'PROD', estimate: 13, remaining: 20, max: 15_000 },
    }).split('\n');

    expect(lines).toContain(
      'The run reads the source records in about 13 API requests, and PROD has 20 of its 15,000 daily requests left: it would leave that org with less than a tenth of them.',
    );
  });

  it('says, beside the reads of the source, what the scan and the fit read of it to make the plan', () => {
    // The command line said it; the question said the run's reads alone.
    const said = (readBefore: { scan?: number; fit?: number }) =>
      runQuestionDetail({
        ...write,
        module: 'autopilot',
        aboveRecords: undefined,
        counted: true,
        sourceApiRequests: { org: 'PROD', estimate: 13, remaining: 20, max: 15_000, readBefore },
      }).split('\n');
    const sourceLine =
      'The run reads the source records in about 13 API requests, and PROD has 20 of its 15,000 daily requests left: it would leave that org with less than a tenth of them.';

    for (const [readBefore, line] of [
      [{ scan: 13 }, 'Beside them, requests of PROD the scan took to make the plan: 13.'],
      [
        { scan: 13, fit: 19 },
        'Beside them, requests of PROD the scan and the fit took to make the plan: 32.',
      ],
      [{ fit: 19 }, 'Beside them, requests of PROD the fit took to make the plan: 19.'],
    ] as const) {
      const lines = said(readBefore);
      expect(lines[lines.indexOf(sourceLine) + 1]).toBe(line);
    }
    expect(said({}).join('\n')).not.toContain('Beside them');
  });

  describe('the checkpoint the run takes first', () => {
    /** What the checkpoint of a clone of contacts would hold and cost. */
    const checkpoint: NonNullable<WriteConfirmation['checkpoint']> = {
      state: 'planned',
      estimate: {
        records: 38,
        apiRequests: 68,
        apiRequestsLeft: 14_000,
        seconds: 43.2,
        bytes: 2.2 * 1024 * 1024,
      },
      objects: ['Contact', 'Account', 'Task'],
      added: [
        {
          objectApiName: 'Task',
          reason:
            "The target's flow 'Contact welcome' creates Task records as Contact records go in.",
        },
      ],
      notHeld: [
        {
          objectApiName: 'FeedItem',
          reason: 'Chatter posts are not held. A rewind leaves its records as they are.',
        },
      ],
      keepDays: 7,
    };
    const asked: WriteConfirmation = {
      ...write,
      emails: [
        {
          limit: 'SingleEmail',
          emails: 72,
          remaining: 15,
          max: 15,
          objects: [{ objectApiName: 'Contact', perRecord: 2 }],
        },
      ],
      apiRequests: {
        estimate: 1_400,
        remaining: 1_500,
        max: 15_000,
        parts: { run: 1_330, checkpoint: 68, readBack: 2 },
      },
      checkpoint,
    };

    it('says its cost, what it adds and leaves out, between what leaves the org and the limits', () => {
      const lines = runQuestionDetail(asked).split('\n');

      expect(lines.slice(3)).toEqual([
        'That is more than 2,000 records, past which the sandforge.safety.confirmAboveRecords setting asks.',
        'These records make the flows of DEV send single emails: about 72, more than the 15 of 15 it has left today (emails per record: Contact 2). Past them, a record whose flow fails in the save is refused.',
        'Checkpoint first: about 38 records, 3 objects, API requests: 68, 44 s, 2.2 MB on this machine, unencrypted, and no storage in the org, kept 7 days.',
        "Added: Task — The target's flow 'Contact welcome' creates Task records as Contact records go in.",
        'Not in the checkpoint: FeedItem — Chatter posts are not held. A rewind leaves its records as they are.',
        'What an Apex trigger, or automation that could not be read, creates as the run writes is not known: a rewind leaves those records as they are.',
        'They take about 4.69 MB of data storage; DEV has 150 MB left of 200 MB.',
        'The run takes about 1,400 API requests, and DEV has 1,500 of its 15,000 daily requests left: it would leave the org with less than a tenth of them.',
        '68 of them are for the checkpoint taken first.',
        '2 of them read back the record type the target gave the records created without one.',
        'The records have been read, and nothing has been written yet.',
      ]);
    });

    it('says a checkpoint kept until it is deleted, and nothing of it when none is asked', () => {
      expect(runQuestionDetail({ ...asked, checkpoint: { ...checkpoint, keepDays: 0 } })).toContain(
        'Checkpoint first: about 38 records, 3 objects, API requests: 68, 44 s, 2.2 MB on this machine, unencrypted, and no storage in the org, kept until you delete it.',
      );
      const without = runQuestionDetail({ ...write, apiRequests: asked.apiRequests });
      expect(without).not.toContain('Checkpoint first');
      expect(without).not.toContain('Not in the checkpoint');
    });

    it('says the requests the lease of the mute takes, beside the checkpoint’s and before the read-backs', () => {
      const muted = runQuestionDetail({
        ...asked,
        apiRequests: {
          ...asked.apiRequests!,
          parts: { run: 1_321, checkpoint: 68, mute: 9, readBack: 2 },
        },
      }).split('\n');

      expect(muted.slice(muted.indexOf('68 of them are for the checkpoint taken first.'))).toEqual([
        '68 of them are for the checkpoint taken first.',
        '9 of them assign and take back the permission sets that mute the automation of the target.',
        '2 of them read back the record type the target gave the records created without one.',
        'The records have been read, and nothing has been written yet.',
      ]);
    });

    it("says it in the question's language, the engine's reasons as they are", () => {
      l10nBundle.current = JSON.parse(
        readFileSync(join(__dirname, '..', '..', 'l10n', 'bundle.l10n.fr.json'), 'utf8'),
      ) as Record<string, string>;
      const lines = runQuestionDetail(asked).split('\n');

      expect(lines).toContain(
        "Point de contrôle d'abord : environ 38 enregistrements, 3 objets, requêtes d'API : 68, 44 s, 2.2 Mo sur cette machine, non chiffrés, et aucun stockage dans l'org, conservé 7 jours.",
      );
      expect(lines).toContain(
        "Ajouté : Task — The target's flow 'Contact welcome' creates Task records as Contact records go in.",
      );
      expect(lines).toContain('68 d’entre elles sont pour le point de contrôle pris d’abord.');
      expect(lines.join('\n')).not.toContain('Checkpoint first');
    });
  });

  it('lists no more than a dozen entries, and says how many more there are', () => {
    const objects = Array.from({ length: 15 }, (_, i) => ({ objectApiName: `O${i}__c`, rows: 10 }));
    const lines = runQuestionDetail({ ...write, objects, total: 150 }).split('\n');
    expect(lines.filter((line) => line.startsWith('• O'))).toHaveLength(12);
    expect(lines).toContain('• and more: 3 objects, 30 records');
  });

  it('asks in a modal and lets the run go only when its translated button is pressed', async () => {
    l10nBundle.current = {
      Execute: 'Exécuter',
      'SandForge: confirm this clone': 'SandForge : confirmer ce clonage',
      '{0} runs automation on the records this clone inserts:':
        "{0} exécute de l'automatisation sur les enregistrements que ce clonage insère :",
    };
    vi.mocked(vscode.window.showWarningMessage).mockImplementation(
      (...args: unknown[]) => Promise.resolve(args[args.length - 1]) as never,
    );
    const { productionGuard } = createBackgroundComposition({
      configStore: createMockConfigStore(),
    });

    await expect(productionGuard.confirmRun(automation)).resolves.toBe('confirmed');
    const [title, options, button] = vi.mocked(vscode.window.showWarningMessage).mock
      .calls[0] as unknown as [string, { modal: boolean; detail: string }, string];
    expect(title).toBe('SandForge : confirmer ce clonage');
    expect(options.modal).toBe(true);
    expect(options.detail.split('\n')[0]).toBe(
      "DEV exécute de l'automatisation sur les enregistrements que ce clonage insère :",
    );
    expect(button).toBe('Exécuter');
  });

  it('declines when the user dismisses it', async () => {
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue(undefined as never);
    const { productionGuard } = createBackgroundComposition({
      configStore: createMockConfigStore(),
    });

    await expect(productionGuard.confirmRun(write)).resolves.toBe('declined');
    expect(vscode.window.showWarningMessage).toHaveBeenCalledTimes(1);
  });

  const rehearsal: RehearsalConfirmation = {
    stage: 'rehearsal',
    org: 'DEV',
    orgTier: 'development',
    rows: 340,
    sampled: 12,
    updates: 0,
    calls: 2,
    maxCalls: 10,
    fired: [{ objectApiName: 'Contact', kind: 'flow', name: 'Contact welcome' }],
    firedOnUpdate: [],
    unread: [],
  };

  it('says what a rehearsal creates, what it costs, what fires, and what its rollback does not take back', () => {
    expect(runQuestionDetail(rehearsal).split('\n')).toEqual([
      'This rehearsal creates 12 out of 340 records this clone would create in DEV, and rolls each call back whole.',
      'It costs 2 composite API calls, 10 at most if a call stops at a refused record.',
      'DEV runs automation on the records this rehearsal creates:',
      '• Contact: Flow "Contact welcome"',
      'Rolled back with each call, and never sent: emails, @future and Queueable jobs, platform events published after commit, and the asynchronous paths of Flows.',
      'Not rolled back: platform events published immediately, and callouts already made.',
      'The records have been read, and nothing has been sent to DEV yet.',
    ]);
  });

  it('says the updates a rehearsal makes of the records it creates, and what fires as it does', () => {
    const lines = runQuestionDetail({
      ...rehearsal,
      updates: 3,
      firedOnUpdate: [{ objectApiName: 'Order', kind: 'flow', name: 'Order sync' }],
    }).split('\n');

    expect(lines.slice(1, 3)).toEqual([
      'It also makes 3 of the updates the clone makes after its inserts, each in the call that creates its record.',
      'It costs 2 composite API calls, 10 at most if a call stops at a refused record.',
    ]);
    const updating = lines.indexOf(
      'DEV runs automation as this rehearsal updates the records it creates:',
    );
    expect(updating).toBeGreaterThan(-1);
    expect(lines[updating + 1]).toBe('• Order: Flow "Order sync"');
  });

  it('says when what fires as a rehearsal creates its records could not be read', () => {
    const lines = runQuestionDetail({
      ...rehearsal,
      fired: [],
      unread: [{ part: 'flows', reason: 'INSUFFICIENT_ACCESS' }],
    }).split('\n');
    expect(lines).toContain('The Flows of DEV could not be read (INSUFFICIENT_ACCESS).');
    expect(lines).toContain('What fires as the rehearsal creates its records is not known.');
    expect(lines.some((line) => line.includes('runs automation'))).toBe(false);
  });

  it('asks a rehearsal under its own title, and lets it go only on its own translated button', async () => {
    l10nBundle.current = {
      Rehearse: 'Répéter',
      'SandForge: confirm this rehearsal': 'SandForge : confirmer cette répétition',
    };
    vi.mocked(vscode.window.showWarningMessage).mockImplementation(
      (...args: unknown[]) => Promise.resolve(args[args.length - 1]) as never,
    );
    const { productionGuard } = createBackgroundComposition({
      configStore: createMockConfigStore(),
    });

    await expect(productionGuard.confirmRun(rehearsal)).resolves.toBe('confirmed');
    const [title, , button] = vi.mocked(vscode.window.showWarningMessage).mock
      .calls[0] as unknown as [string, { modal: boolean; detail: string }, string];
    expect(title).toBe('SandForge : confirmer cette répétition');
    expect(button).toBe('Répéter');

    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue('Exécuter' as never);
    await expect(productionGuard.confirmRun(rehearsal)).resolves.toBe('declined');
  });
});

describe('restore confirmation for an org a refresh replaced (localized)', () => {
  const question = {
    alias: 'uat',
    backedUpFrom: '00DXX00000AbCdE2A1',
    now: '00Dxx00000FgHiJ3B2',
  };

  beforeEach(() => {
    vi.mocked(vscode.window.showWarningMessage).mockReset();
    l10nBundle.current = {};
    l10nBundle.language = undefined;
  });

  it('asks in a modal naming the org and both org ids, and restores on the translated label', async () => {
    l10nBundle.current = { 'Restore anyway': 'Restaurer quand même' };
    vi.mocked(vscode.window.showWarningMessage).mockImplementation(
      (...args: unknown[]) => Promise.resolve(args[args.length - 1]) as never,
    );

    await expect(confirmRestoreIntoReplacedOrg(question)).resolves.toBe(true);

    const call = vi.mocked(vscode.window.showWarningMessage).mock.calls[0];
    const options = call[1] as { modal: boolean; detail: string };
    expect(options.modal).toBe(true);
    expect(options.detail).toContain('uat answered as org 00DXX00000AbCdE2A1');
    expect(options.detail).toContain('answers as org 00Dxx00000FgHiJ3B2 now');
    expect(call[call.length - 1]).toBe('Restaurer quand même');
  });

  it('restores nothing when the user dismisses the modal', async () => {
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue(undefined as never);

    await expect(confirmRestoreIntoReplacedOrg(question)).resolves.toBe(false);
  });

  it('asks before a removal whether to remove the rest, naming each object its user may not delete', async () => {
    // Asked nothing, a removal deleted the children, then had every parent refused.
    vi.mocked(vscode.window.showWarningMessage).mockImplementation(
      (...args: unknown[]) => Promise.resolve(args[args.length - 1]) as never,
    );
    const asked = {
      org: 'DEV',
      objects: [
        { objectApiName: 'Account', records: 12 },
        { objectApiName: 'Opportunity', records: 3 },
      ],
      rest: [
        { objectApiName: 'Task', records: 1 },
        { objectApiName: 'Contact', records: 24 },
      ],
    };

    await expect(confirmRemovalLeavingUndeletable(asked)).resolves.toBe(true);

    const call = vi.mocked(vscode.window.showWarningMessage).mock.calls[0];
    expect(call[0]).toBe('SandForge: some records of the run cannot be deleted');
    expect((call[1] as { detail: string }).detail.split('\n')).toEqual([
      'Delete the rest deletes from DEV, into its recycle bin, at most:',
      '• Task: 1 record',
      '• Contact: 24 records',
      'These stay in DEV whatever you choose, with the records they hang from, as the user SandForge connects as may not delete them:',
      '• Account: 12 records',
      '• Opportunity: 3 records',
      'Cancel deletes nothing.',
    ]);
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue(undefined as never);
    await expect(confirmRemovalLeavingUndeletable(asked)).resolves.toBe(false);
  });

  it('names no more objects than a question lists, and nothing to delete when no other record is left', async () => {
    const many = Array.from({ length: 14 }, (_, at) => ({
      objectApiName: `Thing${at}__c`,
      records: 2,
    }));
    await confirmRemovalLeavingUndeletable({ org: 'DEV', objects: many, rest: [] });

    const call = vi.mocked(vscode.window.showWarningMessage).mock.calls[0];
    const lines = (call[1] as { detail: string }).detail.split('\n');
    expect(lines[0]).toContain('These stay in DEV whatever you choose');
    expect(lines).toHaveLength(15);
    expect(lines[13]).toBe('• and 2 more');
  });
});

describe('the dialogs a checkpoint’s Export… and Import… pick their file in (localized)', () => {
  const HOME = '/home/tester';

  beforeEach(() => {
    vi.mocked(vscode.window.showSaveDialog).mockReset();
    vi.mocked(vscode.window.showOpenDialog).mockReset();
    l10nBundle.current = {};
    l10nBundle.language = undefined;
  });

  it('asks where to save in the home folder, the name suggested, offering checkpoint files, and gives the path picked', async () => {
    l10nBundle.current = { Export: 'Exporter' };
    vi.mocked(vscode.window.showSaveDialog).mockResolvedValue(
      vscode.Uri.file('/home/tester/shared/before-uat.sfcheckpoint'),
    );
    const dialogs = checkpointFileDialogs('1.71.0', HOME);

    await expect(dialogs.pickExportFile('ck-20261020-140512-a1b2.sfcheckpoint')).resolves.toBe(
      '/home/tester/shared/before-uat.sfcheckpoint',
    );

    expect(dialogs.sandforgeVersion).toBe('1.71.0');
    expect(vi.mocked(vscode.window.showSaveDialog).mock.calls[0][0]).toMatchObject({
      saveLabel: 'Exporter',
      title: 'Export the checkpoint, encrypted',
      defaultUri: { fsPath: '/home/tester/ck-20261020-140512-a1b2.sfcheckpoint' },
      filters: { 'SandForge checkpoint': ['sfcheckpoint'] },
    });
  });

  it('asks which one file to import, checkpoint files first and every file offered, and gives its path', async () => {
    vi.mocked(vscode.window.showOpenDialog).mockResolvedValue([
      vscode.Uri.file('/home/tester/Downloads/before-uat.sfcheckpoint'),
    ]);

    await expect(checkpointFileDialogs('1.71.0', HOME).pickImportFile()).resolves.toBe(
      '/home/tester/Downloads/before-uat.sfcheckpoint',
    );

    const options = vi.mocked(vscode.window.showOpenDialog).mock.calls[0][0];
    expect(options).toMatchObject({
      canSelectFiles: true,
      canSelectFolders: false,
      canSelectMany: false,
      openLabel: 'Import',
    });
    expect(Object.values(options?.filters ?? {})).toEqual([['sfcheckpoint'], ['*']]);
  });

  it('gives nothing for a dialog closed', async () => {
    vi.mocked(vscode.window.showSaveDialog).mockResolvedValue(undefined);
    vi.mocked(vscode.window.showOpenDialog).mockResolvedValue(undefined);
    const dialogs = checkpointFileDialogs('1.71.0', HOME);

    await expect(dialogs.pickExportFile('a.sfcheckpoint')).resolves.toBeUndefined();
    await expect(dialogs.pickImportFile()).resolves.toBeUndefined();
  });

  it('refuses, in words, a place off this machine’s disk that the dialog offered', async () => {
    const remote = { scheme: 'vscode-userdata', fsPath: '/elsewhere/a.sfcheckpoint' };
    vi.mocked(vscode.window.showSaveDialog).mockResolvedValue(remote as never);
    vi.mocked(vscode.window.showOpenDialog).mockResolvedValue([remote] as never);
    const dialogs = checkpointFileDialogs('1.71.0', HOME);

    await expect(dialogs.pickExportFile('a.sfcheckpoint')).rejects.toThrow(
      'on the disk of the machine it runs on: pick a folder there',
    );
    await expect(dialogs.pickImportFile()).rejects.toThrow('pick a folder there');
  });
});

describe('the dialog Browse… on the Migration page picks an export.json in (localized)', () => {
  const HOME = '/home/tester';

  beforeEach(() => {
    vi.mocked(vscode.window.showOpenDialog).mockReset();
    openFolders.workspaceFolders = undefined;
    l10nBundle.current = {};
    l10nBundle.language = undefined;
  });

  it('asks for one file, export.json files first and every file offered, and gives its path', async () => {
    l10nBundle.current = { Import: 'Importer' };
    vi.mocked(vscode.window.showOpenDialog).mockResolvedValue([
      vscode.Uri.file('/home/tester/sfdmu/export.json'),
    ]);

    await expect(migrationExportPicker(HOME)()).resolves.toBe('/home/tester/sfdmu/export.json');

    const options = vi.mocked(vscode.window.showOpenDialog).mock.calls[0][0];
    expect(options).toMatchObject({
      title: 'Import an SFDMU export.json',
      openLabel: 'Importer',
      canSelectFiles: true,
      canSelectFolders: false,
      canSelectMany: false,
      // No folder open: where the import takes a file from, the home folder.
      defaultUri: { fsPath: HOME },
    });
    expect(options?.filters).toEqual({ 'SFDMU export.json': ['json'], 'All files': ['*'] });
  });

  it('opens in the first folder of the window when one is open', async () => {
    openFolders.workspaceFolders = [{ uri: vscode.Uri.file('/work/repo') }];
    vi.mocked(vscode.window.showOpenDialog).mockResolvedValue(undefined);

    await migrationExportPicker(HOME)();

    expect(vi.mocked(vscode.window.showOpenDialog).mock.calls[0][0]?.defaultUri).toMatchObject({
      fsPath: '/work/repo',
    });
  });

  it('gives nothing for a dialog closed', async () => {
    vi.mocked(vscode.window.showOpenDialog).mockResolvedValue(undefined);

    await expect(migrationExportPicker(HOME)()).resolves.toBeUndefined();
  });

  it('refuses, in words, a file off this machine’s disk that the dialog offered', async () => {
    const remote = { scheme: 'vscode-userdata', fsPath: '/elsewhere/export.json' };
    vi.mocked(vscode.window.showOpenDialog).mockResolvedValue([remote] as never);

    await expect(migrationExportPicker(HOME)()).rejects.toThrow(
      'from the disk of the machine it runs on: pick a file there',
    );
  });
});

describe('wireBackgroundNotifications', () => {
  /** A registry wired as activation wires it, with no SandForge panel on screen. */
  function wired(): { registry: BackgroundOperationRegistry; stateSync: WebviewStateSync } {
    const registry = new BackgroundOperationRegistry();
    const stateSync = { setActiveOperations: vi.fn() } as unknown as WebviewStateSync;
    const panelManager = {
      isAnyPanelVisible: () => false,
      openPanel: vi.fn(),
    } as unknown as WebviewPanelManager;
    wireBackgroundNotifications({ backgroundRegistry: registry, stateSync, panelManager });
    return { registry, stateSync };
  }

  /** Register an operation of `module` that settles when `ends` does. */
  function run(
    registry: BackgroundOperationRegistry,
    module: string,
    ends: Promise<unknown>,
  ): void {
    registry.register('op-1', module, `${module} run`, ends, new AbortController());
  }

  /** A promise that never settles: an operation still going. */
  const going = (): Promise<never> => new Promise<never>(() => undefined);

  beforeEach(() => {
    vi.mocked(vscode.window.showInformationMessage).mockReset();
    vi.mocked(vscode.window.showInformationMessage).mockResolvedValue(undefined as never);
    l10nBundle.current = {};
    l10nBundle.language = undefined;
  });

  it.each([
    [
      'completed',
      'SandForge: seed completed',
      (r: BackgroundOperationRegistry) => run(r, 'seed', Promise.resolve()),
    ],
    [
      'failed',
      'SandForge: seed failed — refused',
      (r: BackgroundOperationRegistry) => run(r, 'seed', Promise.reject(new Error('refused'))),
    ],
    [
      'was cancelled',
      'SandForge: seed cancelled',
      (r: BackgroundOperationRegistry) => {
        run(r, 'seed', going());
        r.abort('op-1');
      },
    ],
    [
      'stopped before its end, part of its work done',
      'SandForge: seed stopped before its end — the disk is full',
      (r: BackgroundOperationRegistry) => {
        run(r, 'seed', Promise.resolve());
        r.stoppedItself('op-1', 'the disk is full');
      },
    ],
    [
      'stopped before its end, nothing done',
      'SandForge: seed stopped before its end — the disk is full',
      (r: BackgroundOperationRegistry) => {
        run(r, 'seed', Promise.resolve({ status: 'failure' }));
        r.stoppedItself('op-1', 'the disk is full');
      },
    ],
  ])('says an operation %s, and nothing else', async (_ending, sentence, end) => {
    const { registry } = wired();

    end(registry);
    // The registry reads a settled promise on the next turns of the queue.
    await Promise.resolve();
    await Promise.resolve();

    expect(vscode.window.showInformationMessage).toHaveBeenCalledTimes(1);
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(sentence, 'Show Details');
  });

  it('says a cancelled operation was cancelled, translated, with how far it went', () => {
    // A cancel ended with an event nothing listened to: not a word of it, and
    // the operations the panels were sent still listed it as running.
    l10nBundle.current = { 'SandForge: {0} cancelled — {1}': 'SandForge : {0} annulé — {1}' };
    const { registry, stateSync } = wired();
    run(registry, 'dataops', going());
    registry.updateProgress('op-1', 40, '2 of 5 objects read');
    vi.mocked(stateSync.setActiveOperations).mockClear();

    registry.abort('op-1');

    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      'SandForge : dataops annulé — 2 of 5 objects read',
      'Show Details',
    );
    expect(stateSync.setActiveOperations).toHaveBeenCalledWith([
      expect.objectContaining({ operationId: 'op-1', status: 'aborted' }),
    ]);
  });
});

describe("a run's question on the emails the target delivers (localized)", () => {
  /** A sync of contacts into an org on All email, whose flows email them past what it has left. */
  const delivered: WriteConfirmation = {
    stage: 'write',
    module: 'sync',
    org: 'DEV',
    orgTier: 'development',
    objects: [{ objectApiName: 'Contact', rows: 20 }],
    total: 20,
    counted: true,
    storage: { estimateMB: 0.04, maxMB: 200, remainingMB: 150, near: false },
    emails: [
      {
        limit: 'SingleEmail',
        emails: 40,
        remaining: 15,
        max: 15,
        objects: [{ objectApiName: 'Contact', perRecord: 2 }],
      },
    ],
    deliverability: {
      reading: { level: 'all' },
      senders: [
        { objectApiName: 'Contact', kind: 'flow', name: 'Welcome email', why: 'email' },
        { objectApiName: 'Contact', kind: 'workflowRule', name: 'Welcome rule', why: 'email' },
        { objectApiName: 'Contact', kind: 'flow', name: 'Packaged', why: 'notRead' },
        { objectApiName: 'Case', kind: 'assignmentRule', name: 'Support queue', why: 'assignment' },
      ],
    },
  };

  /** The same, of records that keep the addresses they hold. */
  const kept: WriteConfirmation = {
    ...delivered,
    deliverability: { ...delivered.deliverability!, keepsAddresses: true },
  };

  /** An org that would not say, what sends having been refused whole. */
  const unread: NonNullable<WriteConfirmation['deliverability']> = {
    reading: { unread: 'timed out' },
    senders: [],
    sendersUnread: "the target's flows: INSUFFICIENT_ACCESS",
  };

  /** The bundle of a language, as VS Code hands the host its strings. */
  const bundleOf = (locale: string): Record<string, string> =>
    JSON.parse(
      readFileSync(join(__dirname, '..', '..', 'l10n', `bundle.l10n.${locale}.json`), 'utf8'),
    ) as Record<string, string>;

  beforeEach(() => {
    vi.mocked(vscode.window.showWarningMessage).mockReset();
    l10nBundle.current = {};
    l10nBundle.language = undefined;
  });

  it('says first what the org delivers, who sends it and where it goes, before the daily limits', () => {
    const lines = runQuestionDetail(delivered).split('\n');

    expect(lines.slice(2, 10)).toEqual([
      'DEV delivers every email its automation sends (Setup > Deliverability: All email), and what still runs as the records go in may send some:',
      '• Contact: Flow "Welcome email"',
      '• Contact: workflow rule "Welcome rule"',
      '• Contact: Flow "Packaged", whose definition was not read',
      '• Case: assignment rule "Support queue", which can mail the owner it assigns',
      'They go to the addresses the records and the alerts name: those of the records the run writes are under .invalid, but not those of the owners of the records, of the records already in DEV, nor an address an alert names.',
      'Execute and send the emails lets them go out.',
      'These records make the flows of DEV send single emails: about 40, more than the 15 of 15 it has left today (emails per record: Contact 2). Past them, a record whose flow fails in the save is refused.',
    ]);
  });

  it('names the package that hides what a sender does, in each language of the extension', () => {
    const hidden: WriteConfirmation = {
      ...delivered,
      deliverability: {
        reading: { level: 'all' },
        senders: (['flow', 'process', 'workflowRule'] as const).map((kind) => ({
          objectApiName: 'Contact',
          kind,
          name: 'Packaged',
          why: 'notRead',
          hiddenByPackage: 'shelter_kit',
        })),
      },
    };
    expect(runQuestionDetail(hidden).split('\n').slice(3, 6)).toEqual([
      '• Contact: Flow "Packaged", hidden by the package shelter_kit',
      '• Contact: process "Packaged", hidden by the package shelter_kit',
      '• Contact: workflow rule "Packaged", hidden by the package shelter_kit',
    ]);
    for (const locale of ['fr', 'de', 'es', 'pt-br', 'ja']) {
      l10nBundle.current = bundleOf(locale);
      const lines = runQuestionDetail(hidden).split('\n').slice(3, 6);
      expect(new Set(lines).size, locale).toBe(3);
      for (const line of lines) {
        expect(line, locale).toContain('shelter_kit');
        expect(line, locale).not.toContain('hidden by');
      }
    }
  });

  it('says the emails reach the addresses the records keep, when they keep them', () => {
    expect(runQuestionDetail(kept)).toContain(
      'They go to the addresses the records and the alerts name: those of the records the run writes, as they hold them, the owners of the records, the records already in DEV, and an address an alert names.',
    );
  });

  it('says why the org would not say, and where none goes out, when the read failed and listed no sender', () => {
    const lines = runQuestionDetail({
      ...delivered,
      emails: undefined,
      deliverability: unread,
    }).split('\n');

    expect(lines.slice(2, 7)).toEqual([
      'Whether DEV delivers the emails its automation sends could not be read (timed out), and what still runs as the records go in may send some:',
      "• what could not be read of its automation: the target's flows: INSUFFICIENT_ACCESS",
      'They go to the addresses the records and the alerts name: those of the records the run writes are under .invalid, but not those of the owners of the records, of the records already in DEV, nor an address an alert names.',
      'On System email only or No access (Setup > Deliverability), none of them goes out.',
      'Execute and send the emails lets them go out.',
    ]);
  });

  it('says what could not be read beside the senders it lists, when a part of the automation was refused', () => {
    const lines = runQuestionDetail({
      ...delivered,
      deliverability: {
        reading: { level: 'all' },
        senders: [{ objectApiName: 'Contact', kind: 'flow', name: 'Welcome email', why: 'email' }],
        sendersUnread: "the target's processes: INSUFFICIENT_ACCESS",
      },
    }).split('\n');

    expect(lines.slice(3, 5)).toEqual([
      '• Contact: Flow "Welcome email"',
      "• what could not be read of its automation: the target's processes: INSUFFICIENT_ACCESS",
    ]);
  });

  it('says nothing of an org that withholds them', () => {
    const detail = runQuestionDetail({
      ...delivered,
      deliverability: {
        reading: { level: 'withheld' },
        senders: delivered.deliverability!.senders,
      },
    });
    expect(detail).not.toContain('delivers every email');
    expect(detail).not.toContain('Execute and send the emails');
  });

  it('puts it first in the automation question of a clone, before what fires', () => {
    const lines = runQuestionDetail({
      stage: 'automation',
      org: 'DEV',
      orgTier: 'development',
      fired: [{ objectApiName: 'Contact', kind: 'flow', name: 'Welcome email' }],
      firedOnUpdate: [],
      updateSteps: [],
      unread: [],
      bypass: [],
      assign: [],
      deliverability: {
        reading: { level: 'all' },
        senders: [{ objectApiName: 'Contact', kind: 'flow', name: 'Welcome email', why: 'email' }],
      },
    }).split('\n');

    expect(lines[0]).toBe(
      'DEV delivers every email its automation sends (Setup > Deliverability: All email), and what still runs as the records go in may send some:',
    );
    expect(lines.indexOf('Execute and send the emails lets them go out.')).toBeLessThan(
      lines.indexOf('DEV runs automation on the records this clone inserts:'),
    );
  });

  it('is answered by its own button, translated, which alone sends them', async () => {
    l10nBundle.current = bundleOf('fr');
    vi.mocked(vscode.window.showWarningMessage).mockImplementation(
      (...args: unknown[]) => Promise.resolve(args[args.length - 1]) as never,
    );
    const { productionGuard } = createBackgroundComposition({
      configStore: createMockConfigStore(),
    });

    await expect(productionGuard.confirmRun(delivered)).resolves.toBe('confirmed');
    const call = vi.mocked(vscode.window.showWarningMessage).mock.calls[0] as unknown[];
    expect(call.slice(2)).toEqual(['Exécuter et envoyer les e-mails']);

    // A question that sends nothing keeps Execute.
    vi.mocked(vscode.window.showWarningMessage).mockClear();
    await productionGuard.confirmRun({ ...delivered, deliverability: undefined });
    expect(
      (vi.mocked(vscode.window.showWarningMessage).mock.calls[0] as unknown[]).slice(2),
    ).toEqual(['Exécuter']);
    // Execute does not answer a question that sends them.
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue('Exécuter' as never);
    await expect(productionGuard.confirmRun(delivered)).resolves.toBe('declined');
  });

  it.each(['fr', 'de', 'es', 'pt-br', 'ja'])(
    'says the whole of it in %s, none of its sentences left in English',
    (locale) => {
      l10nBundle.current = bundleOf(locale);
      const english = [
        ...runQuestionDetail(delivered).split('\n'),
        ...runQuestionDetail(kept).split('\n'),
        ...runQuestionDetail({ ...delivered, deliverability: unread }).split('\n'),
      ];
      l10nBundle.current = {};
      const said = new Set([
        ...runQuestionDetail(delivered).split('\n'),
        ...runQuestionDetail(kept).split('\n'),
        ...runQuestionDetail({ ...delivered, deliverability: unread }).split('\n'),
      ]);
      // The objects and their counts are names and numbers, the same in every language.
      const sentences = english.filter((line) => !/^• \w+: \d+$/.test(line));
      expect(sentences.filter((line) => said.has(line))).toEqual([]);
    },
  );
});

describe("the count of a run's question, by the plural rule of the displayed language", () => {
  const env = vscode.env as { language?: string };

  beforeEach(() => {
    l10nBundle.current = {};
    delete env.language;
  });

  it('says one record, and none, as English counts them', () => {
    env.language = 'en';
    expect(L10N_QUESTION_WORDS.counted('record', 0)).toBe('0 records');
    expect(L10N_QUESTION_WORDS.counted('record', 1)).toBe('1 record');
    expect(L10N_QUESTION_WORDS.counted('component', 2)).toBe('2 components');
  });

  it('says none in the singular in French, where English says "0 records"', () => {
    env.language = 'fr';
    l10nBundle.current = JSON.parse(
      readFileSync(join(__dirname, '..', '..', 'l10n', 'bundle.l10n.fr.json'), 'utf8'),
    ) as Record<string, string>;
    expect(L10N_QUESTION_WORDS.counted('record', 0)).toBe('0 enregistrement');
    expect(L10N_QUESTION_WORDS.counted('record', 1)).toBe('1 enregistrement');
    expect(L10N_QUESTION_WORDS.counted('record', 2)).toBe('2 enregistrements');
    expect(L10N_QUESTION_WORDS.counted('component', 0)).toBe('0 composant');
  });

  it('takes English’s rule in a language SandForge ships no bundle for', () => {
    env.language = 'ru';
    // Russian says 21 in the singular; the English strings shown do not.
    expect(L10N_QUESTION_WORDS.counted('record', 21)).toBe('21 records');
  });
});
