import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type * as vscode from 'vscode';

import { createServices, runSecretMigration } from './services.js';
import { TelemetryAdapter, StorageAdapter, FsAdapter } from './adapters/index.js';
import { SeedOrchestrator } from './modules/seed/SeedOrchestrator.js';
import { SyncOrchestrator } from './modules/sync/SyncOrchestrator.js';
import { CompareOrchestrator } from './modules/compare/CompareOrchestrator.js';
import { PipelineOrchestrator } from './modules/automation/PipelineOrchestrator.js';

type GlobalStateStore = Map<string, unknown>;
type SecretStore = Map<string, string>;

function createMockContext(
  seededGlobalState: Record<string, unknown> = {},
  seededSecrets: Record<string, string> = {},
): vscode.ExtensionContext {
  const globalState: GlobalStateStore = new Map(Object.entries(seededGlobalState));
  const secrets: SecretStore = new Map(Object.entries(seededSecrets));

  const globalStateApi = {
    get: vi.fn(<T>(key: string) => globalState.get(key) as T | undefined),
    update: vi.fn(async (key: string, value: unknown) => {
      if (value === undefined) {
        globalState.delete(key);
      } else {
        globalState.set(key, value);
      }
    }),
    keys: () => [...globalState.keys()],
    setKeysForSync: vi.fn(),
  };

  const workspaceStateApi = {
    get: vi.fn(<T>(_key: string) => undefined as T | undefined),
    update: vi.fn(async (_key: string, _value: unknown) => undefined),
    keys: () => [],
  };

  const secretsApi = {
    get: vi.fn(async (key: string) => secrets.get(key)),
    store: vi.fn(async (key: string, value: string) => {
      secrets.set(key, value);
    }),
    delete: vi.fn(async (key: string) => {
      secrets.delete(key);
    }),
    onDidChange: vi.fn(() => ({ dispose: () => undefined })),
  };

  return {
    globalState: globalStateApi,
    workspaceState: workspaceStateApi,
    secrets: secretsApi,
    subscriptions: [],
    extensionUri: { fsPath: '/tmp/ext', scheme: 'file' },
    extensionPath: '/tmp/ext',
    storageUri: undefined,
    globalStorageUri: { fsPath: '/tmp/global', scheme: 'file' },
    logUri: { fsPath: '/tmp/log', scheme: 'file' },
    environmentVariableCollection: {
      replace: vi.fn(),
      append: vi.fn(),
      prepend: vi.fn(),
      get: vi.fn(),
      forEach: vi.fn(),
      delete: vi.fn(),
      clear: vi.fn(),
    },
    asAbsolutePath: vi.fn((p: string) => `/tmp/ext/${p}`),
    extensionMode: 1,
    logPath: '/tmp/log',
    storagePath: undefined,
    globalStoragePath: '/tmp/global',
    extension: { id: 'sandforge', packageJSON: { version: '1.3.0' } },
  } as unknown as vscode.ExtensionContext;
}

// Stub vscode.env.isTelemetryEnabled (default true) via mock — the TelemetryAdapter
// reads it during construction. We don't enable Sentry (no DSN provided), so Pino-only.
/** Settings a test wants the mocked workspace configuration to return. */
const configValues = vi.hoisted(() => ({ map: new Map<string, unknown>() }));

/** The `l10n` bundle of the display language a test runs in; empty is English. */
const displayLanguage = vi.hoisted(() => ({
  code: 'en',
  bundle: {} as Record<string, string>,
}));

/**
 * `window.showInformationMessage`: its thenable settles only when the
 * notification is dismissed, which in these tests is never.
 */
const showInformationMessage = vi.hoisted(() => vi.fn(() => new Promise<undefined>(() => {})));

vi.mock('vscode', () => ({
  env: {
    isTelemetryEnabled: false,
    get language() {
      return displayLanguage.code;
    },
  },
  workspace: {
    getConfiguration: () => ({
      get: (key: string, fallback: unknown) =>
        configValues.map.has(key) ? configValues.map.get(key) : fallback,
    }),
  },
  l10n: {
    t: (message: string, ...args: Array<string | number | boolean>) =>
      (displayLanguage.bundle[message] ?? message).replace(/\{(\d+)\}/g, (_m, index: string) =>
        String(args[Number(index)]),
      ),
  },
  window: { showInformationMessage },
  ExtensionMode: { Production: 1, Development: 2, Test: 3 },
}));

// Stub the Anthropic SDK so AnthropicAdapter constructs without a real network
// dependency when services.aiClient('anthropic') instantiates it.
const sdkHoisted = vi.hoisted(() => {
  const sharedCreate = vi.fn();
  return { sharedCreate };
});
vi.mock('@anthropic-ai/sdk', () => ({
  default: class Anthropic {
    messages = {
      create: sdkHoisted.sharedCreate,
    };
    constructor(_args: { apiKey: string }) {}
  },
  APIUserAbortError: class APIUserAbortError extends Error {},
}));

describe('services', () => {
  describe('createServices', () => {
    let context: vscode.ExtensionContext;

    beforeEach(() => {
      context = createMockContext();
    });

    it("shows a pipeline's notification in the VS Code window, without waiting for it to be read", () => {
      const services = createServices(context);

      const shown = services.showNotification?.('Nightly: Snapshot taken.');

      expect(showInformationMessage).toHaveBeenCalledWith('Nightly: Snapshot taken.');
      // It returns at once: the notification stays up until someone reads it,
      // and a run does not wait for that.
      expect(shown).toBeUndefined();
    });

    it("asks for a pipeline's approval in a notification with Approve and Reject, not a modal", async () => {
      const services = createServices(context);
      showInformationMessage.mockResolvedValueOnce('Reject' as never);

      const choice = await services.askApproval?.({
        pipelineName: 'Nightly',
        stepName: 'Look first',
        message: 'Check the diff.',
        expiresAt: 'not a date',
      });

      expect(showInformationMessage).toHaveBeenLastCalledWith(
        'SandForge: pipeline "Nightly" waits for your approval at step "Look first", until not a date. Check the diff.',
        'Approve',
        'Reject',
      );
      expect(choice).toBe('reject');
    });

    it('reads an approval notification closed without a button as no answer', async () => {
      const services = createServices(context);
      showInformationMessage.mockResolvedValueOnce(undefined);

      await expect(
        services.askApproval?.({ stepName: 'Look first', expiresAt: '2026-10-13T09:00:00.000Z' }),
      ).resolves.toBeUndefined();
    });

    it('returns a Services object with every expected field', () => {
      const services = createServices(context);

      expect(services).toHaveProperty('context', context);
      expect(services).toHaveProperty('storage');
      expect(services).toHaveProperty('telemetry');
      expect(services).toHaveProperty('fs');
      expect(services).toHaveProperty('aiClient');
      expect(services).toHaveProperty('seedOrchestrator');
      expect(services).toHaveProperty('syncOrchestrator');
      expect(services).toHaveProperty('compareOrchestrator');
      expect(services).toHaveProperty('dataopsOrchestrator');
      expect(services).toHaveProperty('automationOrchestrator');
    });

    it('carries no Salesforce describe/concurrency adapter — nothing ever read one', () => {
      const services = createServices(context);

      expect(services).not.toHaveProperty('salesforce');
    });

    it('aiClient is a memoised factory: calling it twice returns the same instance', () => {
      const services = createServices(context);
      const a = services.aiClient('anthropic');
      const b = services.aiClient('anthropic');
      expect(a).toBe(b);
      expect(a.provider).toBe('anthropic');
    });

    it('aiClient does NOT call SecretStorage at activate (lazy)', () => {
      const services = createServices(context);
      const getSecretSpy = vi.spyOn(services.storage, 'getSecret');
      services.aiClient('anthropic');
      expect(getSecretSpy).not.toHaveBeenCalled();
    });

    it('aiClient.invalidate() drops the memoised adapter (next call rebuilds)', () => {
      const services = createServices(context);
      const first = services.aiClient('anthropic');
      services.aiClient.invalidate();
      const second = services.aiClient('anthropic');
      expect(second).not.toBe(first);
    });

    it('isAIEnabled defaults to false when sandforge.ai.enabled is unset', () => {
      const services = createServices(context);
      // The vscode mock returns the fallback for every setting (default: false).
      expect(services.isAIEnabled()).toBe(false);
    });

    it('wires the three core adapters as instanceof of their classes', () => {
      const services = createServices(context);

      expect(services.storage).toBeInstanceOf(StorageAdapter);
      expect(services.telemetry).toBeInstanceOf(TelemetryAdapter);
      expect(services.fs).toBeInstanceOf(FsAdapter);
    });

    it('exposes orchestrator factories that produce the correct instance types', () => {
      const services = createServices(context);

      const seed = services.seedOrchestrator({
        validator: { validate: vi.fn() },
        planBuilder: { build: vi.fn() },
        fieldMapper: { mapFields: vi.fn() },
        referenceLinker: { resolveInsertOrder: vi.fn() },
        insert: vi.fn(),
        generateId: () => 'id-1',
        now: () => '',
      } as unknown as Parameters<typeof services.seedOrchestrator>[0]);
      expect(seed).toBeInstanceOf(SeedOrchestrator);

      type SyncDeps = Parameters<typeof services.syncOrchestrator>[0];
      // Keyed on the orchestrator's own dependencies, so a key it no longer
      // reads fails to compile here instead of riding along behind the cast.
      const syncDeps: Partial<Record<keyof SyncDeps, unknown>> = {
        dataSync: { sync: vi.fn() },
        conflictResolver: { detectConflicts: vi.fn(), resolve: vi.fn() },
        fieldMapping: { apply: vi.fn(), applyAddOns: vi.fn() },
        transformPipeline: { transformRecord: vi.fn() },
        querySource: vi.fn(),
        queryTarget: vi.fn(),
      };
      const sync = services.syncOrchestrator(syncDeps as unknown as SyncDeps);
      expect(sync).toBeInstanceOf(SyncOrchestrator);

      const compare = services.compareOrchestrator({
        metadataCompare: { compare: vi.fn() },
        configCompare: { compare: vi.fn() },
        permissionCompare: { compare: vi.fn() },
        dataCompare: { compare: vi.fn() },
        diffEngine: { computeSummary: vi.fn() },
      } as unknown as Parameters<typeof services.compareOrchestrator>[0]);
      expect(compare).toBeInstanceOf(CompareOrchestrator);

      const automation = services.automationOrchestrator({
        builder: { validate: vi.fn().mockReturnValue([]) },
        triggerEngine: {},
        stepExecutor: { execute: vi.fn() },
        conditionalRouter: { evaluate: vi.fn(), getNextStep: vi.fn() },
        history: { record: vi.fn(), getRun: vi.fn() },
      } as unknown as Parameters<typeof services.automationOrchestrator>[0]);
      expect(automation).toBeInstanceOf(PipelineOrchestrator);

      // DataOps has no orchestrator — it's a collection of independent services.
      expect(services.dataopsOrchestrator).toBeNull();
    });
  });

  describe('runSecretMigration', () => {
    it('migrates the legacy ai.apiKey to sandforge.ai.anthropic.key', async () => {
      const context = createMockContext({ 'ai.apiKey': 'sk-anthropic-legacy' });
      const services = createServices(context);

      const result = await runSecretMigration(services.storage, services.telemetry, context);

      expect(result.count).toBeGreaterThanOrEqual(1);
      expect(result.success).toBe(true);
      expect(context.globalState.get('ai.apiKey')).toBeUndefined();
      expect(await context.secrets.get('sandforge.ai.anthropic.key')).toBe('sk-anthropic-legacy');
    });

    it('migrates legacy SecretStorage AI keys to the unified key and deletes them', async () => {
      const context = createMockContext(
        {},
        {
          'sandforge.ai-api-key': 'sk-from-ai-api-key',
          'sandforge.ai:apiKey': 'sk-from-colon-key',
        },
      );
      const services = createServices(context);

      const result = await runSecretMigration(services.storage, services.telemetry, context);

      expect(result.count).toBeGreaterThanOrEqual(2);
      expect(result.success).toBe(true);
      // First legacy key found wins; every legacy key is deleted.
      expect(await context.secrets.get('sandforge.ai.anthropic.key')).toBe('sk-from-ai-api-key');
      expect(await context.secrets.get('sandforge.ai-api-key')).toBeUndefined();
      expect(await context.secrets.get('sandforge.ai:apiKey')).toBeUndefined();
    });

    it('does not overwrite an existing unified key when migrating legacy secrets', async () => {
      const context = createMockContext(
        {},
        {
          'sandforge.ai.anthropic.key': 'sk-current',
          'sandforge.ai-api-key': 'sk-legacy',
        },
      );
      const services = createServices(context);

      const result = await runSecretMigration(services.storage, services.telemetry, context);

      expect(result.count).toBe(1);
      expect(await context.secrets.get('sandforge.ai.anthropic.key')).toBe('sk-current');
      expect(await context.secrets.get('sandforge.ai-api-key')).toBeUndefined();
    });

    it('is idempotent for legacy SecretStorage keys too', async () => {
      const context = createMockContext({}, { 'sandforge.ai-api-key': 'sk-legacy' });
      const services = createServices(context);

      const first = await runSecretMigration(services.storage, services.telemetry, context);
      const second = await runSecretMigration(services.storage, services.telemetry, context);

      expect(first.count).toBe(1);
      expect(second.count).toBe(0);
      expect(await context.secrets.get('sandforge.ai.anthropic.key')).toBe('sk-legacy');
    });

    it('migrates per-org access and refresh tokens from globalState to SecretStorage', async () => {
      const context = createMockContext({
        'sandforge.orgs': [{ orgId: 'org-1', alias: 'dev' }],
        'sandforge.org-1.accessToken': 'access-legacy',
        'sandforge.org-1.refreshToken': 'refresh-legacy',
      });
      const services = createServices(context);

      const result = await runSecretMigration(services.storage, services.telemetry, context);

      expect(result.count).toBeGreaterThanOrEqual(2);
      expect(context.globalState.get('sandforge.org-1.accessToken')).toBeUndefined();
      expect(context.globalState.get('sandforge.org-1.refreshToken')).toBeUndefined();
      expect(await context.secrets.get('sandforge.org-1.accessToken')).toBe('access-legacy');
      expect(await context.secrets.get('sandforge.org-1.refreshToken')).toBe('refresh-legacy');
    });

    it('is idempotent: running twice produces no additional migrations', async () => {
      const context = createMockContext({ 'ai.apiKey': 'sk-anthropic' });
      const services = createServices(context);

      const first = await runSecretMigration(services.storage, services.telemetry, context);
      const second = await runSecretMigration(services.storage, services.telemetry, context);

      expect(first.count).toBe(1);
      expect(second.count).toBe(0);
      expect(first.success).toBe(true);
      expect(second.success).toBe(true);
    });

    it('emits a telemetry breadcrumb summarising the run', async () => {
      const context = createMockContext({ 'ai.apiKey': 'sk-legacy' });
      const services = createServices(context);
      const spy = vi.spyOn(services.telemetry, 'addBreadcrumb');

      await runSecretMigration(services.storage, services.telemetry, context);

      expect(spy).toHaveBeenCalledWith(
        expect.stringMatching(/^secret_migration count=\d+ success=(true|false)$/),
        'storage',
        expect.stringMatching(/^(info|error)$/),
      );
    });

    it('returns count=0 and success=true when nothing to migrate', async () => {
      const context = createMockContext();
      const services = createServices(context);

      const result = await runSecretMigration(services.storage, services.telemetry, context);

      expect(result.count).toBe(0);
      expect(result.success).toBe(true);
    });
  });

  describe('sessionBudget', () => {
    afterEach(() => {
      configValues.map.clear();
      displayLanguage.bundle = {};
      displayLanguage.code = 'en';
    });

    /** The default the manifest declares for sandforge.ai.tokenBudgetMaxPerSession. */
    function manifestDefault(): unknown {
      const manifest = JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8')) as {
        contributes: { configuration: { properties: Record<string, { default?: unknown }> } };
      };
      return manifest.contributes.configuration.properties['sandforge.ai.tokenBudgetMaxPerSession']
        .default;
    }

    // The mocked vscode config returns the fallback, so this is the ceiling an
    // unconfigured install gets. It must be the one the Settings editor shows.
    it('uses the default the manifest declares when nothing is configured', () => {
      const services = createServices(createMockContext());

      expect(services.sessionBudget.getState().budget).toBe(manifestDefault());
      expect(services.sessionBudget.getState().used.total).toBe(0);
      expect(services.sessionBudget.getState().state).toBe('ok');
    });

    // 50 000 tokens ran out after a dozen chat turns, since each turn resends
    // the conversation so far.
    it('gives an unconfigured install 200 000 tokens', () => {
      const services = createServices(createMockContext());

      expect(manifestDefault()).toBe(200_000);
      expect(services.sessionBudget.getState().budget).toBe(200_000);
    });

    it('reads a configured budget', () => {
      configValues.map.set('tokenBudgetMaxPerSession', 120_000);
      const services = createServices(createMockContext());

      expect(services.sessionBudget.getState().budget).toBe(120_000);
      expect(services.readTokenBudget()).toBe(120_000);
    });

    // Rebuilding the AI stack used to hand every feature a fresh, empty counter,
    // so changing any sandforge.ai.* setting started the budget over.
    it('builds every AI adapter with the same budget, so a rebuilt adapter keeps the count', () => {
      const services = createServices(createMockContext());
      const first = services.aiClient('anthropic');
      services.sessionBudget.increment({
        input: 1_200,
        output: 0,
        cacheRead: 0,
        cacheCreate: 0,
        total: 1_200,
      });

      services.aiClient.invalidate();
      const rebuilt = services.aiClient('anthropic');

      expect(rebuilt).not.toBe(first);
      expect(first.budget).toBe(services.sessionBudget);
      expect(rebuilt.budget).toBe(services.sessionBudget);
      expect(rebuilt.budget?.getState().used.total).toBe(1_200);
    });

    // The refusal reaches the chat banner, Seed personas and NL2SOQL as the error
    // text itself. In English only, it sent a French user to a palette title that
    // French VS Code does not show.
    it.each(['en', 'fr', 'de', 'es', 'ja', 'pt-br'])(
      'refuses a call over the budget in the %s display language, naming the reset command as its palette does',
      async (locale) => {
        const suffix = locale === 'en' ? '' : `.${locale}`;
        const readJson = (file: string): Record<string, string> =>
          JSON.parse(readFileSync(join(__dirname, '..', file), 'utf8')) as Record<string, string>;
        displayLanguage.bundle = readJson(`l10n/bundle.l10n${suffix}.json`);
        displayLanguage.code = locale;
        const paletteTitle = readJson(`package.nls${suffix}.json`)['command.resetTokenBudget'];
        configValues.map.set('tokenBudgetMaxPerSession', 1_000);
        const services = createServices(createMockContext());
        services.sessionBudget.increment({
          input: 1_200,
          output: 0,
          cacheRead: 0,
          cacheCreate: 0,
          total: 1_200,
        });

        const refused = services
          .aiClient('anthropic')
          .chat({ messages: [{ role: 'user', content: 'hello' }] });

        await expect(refused).rejects.toMatchObject({ code: 'AI_BUDGET_EXCEEDED' });
        const message = await refused.catch((err: Error) => err.message);
        expect(paletteTitle).toMatch(/^SandForge/);
        expect(message).toContain(paletteTitle);
        // Spanish alone writes four digits with nothing between them.
        const figures = {
          en: '1,200/1,000',
          fr: '1\u202f200/1\u202f000',
          de: '1.200/1.000',
          es: '1200/1000',
          ja: '1,200/1,000',
          'pt-br': '1.200/1.000',
        }[locale];
        expect(message).toContain(figures);
      },
    );

    // An answer the model declined, cut off or left empty fails the call, and
    // the chat, NL2SOQL, pipeline drafts and Seed personas show its message as
    // it is. Written in English only, a French user read English there.
    it.each(['en', 'fr', 'de', 'es', 'ja', 'pt-br'])(
      'rejects a refused, cut-off or empty answer in the %s display language',
      async (locale) => {
        const suffix = locale === 'en' ? '' : `.${locale}`;
        displayLanguage.bundle = JSON.parse(
          readFileSync(join(__dirname, '..', `l10n/bundle.l10n${suffix}.json`), 'utf8'),
        ) as Record<string, string>;
        const english = [
          'The model declined to answer this request. Rephrase it, or choose another model in sandforge.ai.model.',
          'The model stopped at its length limit before the answer was complete, so SandForge did not use it. Ask for less in one request.',
          'The model returned an empty answer. Try again.',
        ];
        const reply = (stopReason: string, text: string) => ({
          content: [{ type: 'text', text }],
          usage: { input_tokens: 10, output_tokens: 10 },
          model: 'claude-sonnet-5',
          stop_reason: stopReason,
        });
        sdkHoisted.sharedCreate
          .mockResolvedValueOnce(reply('refusal', ''))
          .mockResolvedValueOnce(reply('max_tokens', '{"soql": "SELECT'))
          .mockResolvedValueOnce(reply('end_turn', ''));
        const context = createMockContext({}, { 'sandforge.ai.anthropic.key': 'sk-ant-test' });
        const client = createServices(context).aiClient('anthropic');

        const messages: string[] = [];
        for (let i = 0; i < english.length; i++) {
          messages.push(
            await client
              .chat({ messages: [{ role: 'user', content: 'hello' }] })
              .then(() => 'answered')
              .catch((err: Error) => err.message),
          );
        }

        expect(messages).toEqual(english.map((text) => displayLanguage.bundle[text] ?? text));
        if (locale !== 'en') {
          expect(messages.filter((message) => english.includes(message))).toEqual([]);
        }
      },
    );

    // The handlers word nothing themselves: a request answered with no call to
    // the model reads its sentence here.
    it.each(['fr', 'de', 'es', 'ja', 'pt-br'])(
      'gives the handlers their own sentences in the %s display language',
      (locale) => {
        displayLanguage.bundle = JSON.parse(
          readFileSync(join(__dirname, '..', `l10n/bundle.l10n.${locale}.json`), 'utf8'),
        ) as Record<string, string>;
        const { aiErrorMessage } = createServices(createMockContext());

        const off = 'AI is off. Turn it on in SandForge Settings > AI.';
        expect(displayLanguage.bundle[off]).toEqual(expect.any(String));
        expect(aiErrorMessage?.('off')).toBe(displayLanguage.bundle[off]);
        expect(aiErrorMessage?.('off')).not.toBe(off);
      },
    );

    // `minimum` in the manifest guards the settings editor, not a file edited by
    // hand. SessionBudget refuses a budget that is not a positive number, and
    // this factory runs while the assistant is wired: a throw here used to leave
    // AI silently unavailable, with one line in the output channel as the only
    // trace.
    it.each([0, -1, Number.NaN, 'lots'])(
      'falls back to the default when the setting holds %p',
      (value) => {
        configValues.map.set('tokenBudgetMaxPerSession', value);
        const services = createServices(createMockContext());

        expect(services.sessionBudget.getState().budget).toBe(manifestDefault());
        expect(services.readTokenBudget()).toBe(manifestDefault());
      },
    );
  });

  describe('the model the AI client asks', () => {
    beforeEach(() => {
      sdkHoisted.sharedCreate.mockReset();
    });

    afterEach(() => {
      configValues.map.clear();
    });

    /** The model the one request of a question names, sandforge.ai.model holding `value`. */
    async function modelAskedWith(value: unknown): Promise<unknown> {
      configValues.map.set('model', value);
      sdkHoisted.sharedCreate.mockResolvedValue({
        content: [{ type: 'text', text: 'ok' }],
        usage: { input_tokens: 1, output_tokens: 1 },
        model: 'claude-sonnet-5',
        stop_reason: 'end_turn',
      });
      const context = createMockContext({}, { 'sandforge.ai.anthropic.key': 'sk-ant-test' });

      await createServices(context)
        .aiClient('anthropic')
        .chat({ messages: [{ role: 'user', content: 'hello' }] });

      expect(sdkHoisted.sharedCreate).toHaveBeenCalledTimes(1);
      return (sdkHoisted.sharedCreate.mock.calls[0][0] as { model: unknown }).model;
    }

    it('asks the model sandforge.ai.model names', async () => {
      expect(await modelAskedWith('claude-opus-4-8')).toBe('claude-opus-4-8');
    });

    // Pasted with the spaces around it, the name went out as it was written.
    it('asks the model sandforge.ai.model names without the spaces around it', async () => {
      expect(await modelAskedWith(' claude-opus-4-8 ')).toBe('claude-opus-4-8');
    });

    // Emptied in the Settings editor, the setting holds an empty string rather
    // than its default. That string went out as the model's name, and the 400
    // that came back did not point at the setting.
    it.each([
      ['empty', ''],
      ['whitespace-only', '   '],
      ['a number, from a settings.json edited by hand', 42],
    ])('asks the default model when sandforge.ai.model is %s', async (_label, value) => {
      expect(await modelAskedWith(value)).toBe('claude-sonnet-5');
    });
  });
});
