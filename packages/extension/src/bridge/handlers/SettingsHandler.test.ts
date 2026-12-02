import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SettingsHandler } from './SettingsHandler';
import type { HandlerDeps } from './HandlerTypes';
import type { ConfigStoreBackend, ConfigEntry } from '../../core/storage/ConfigStoreBackend';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import type { InboundRequest } from './HandlerTypes.js';
import { inboundRequest } from '../../test/mockFactories.js';

class InMemoryBackend implements ConfigStoreBackend {
  private data: Record<string, ConfigEntry> = {};
  getData(): Record<string, ConfigEntry> {
    return { ...this.data };
  }
  setData(data: Record<string, ConfigEntry>): void {
    this.data = { ...data };
  }
}

function createMockDeps(store: ConfigStore): HandlerDeps {
  return {
    log: vi.fn(),
    broker: { postToWebview: vi.fn() } as unknown as HandlerDeps['broker'],
    stateSync: {} as HandlerDeps['stateSync'],
    orgManager: {} as HandlerDeps['orgManager'],
    orgRegistry: {} as HandlerDeps['orgRegistry'],
    configStore: store,
    secretVault: {} as HandlerDeps['secretVault'],
    authProvider: {} as HandlerDeps['authProvider'],
    sfdxBridge: {} as HandlerDeps['sfdxBridge'],
    nextId: vi.fn().mockReturnValue('test-id'),
  };
}

function createMsg(
  type: string,
  payload: Record<string, unknown> = {},
): InboundRequest & { payload: Record<string, unknown> } {
  return inboundRequest({ id: 'req-42', type, timestamp: Date.now(), payload });
}

describe('SettingsHandler', () => {
  let handler: SettingsHandler;
  let deps: HandlerDeps;
  let store: ConfigStore;

  beforeEach(() => {
    store = new ConfigStore(new InMemoryBackend());
    store.initialize();
    deps = createMockDeps(store);
    handler = new SettingsHandler(deps);
  });

  it('returns false for unknown message types', async () => {
    expect(await handler.handle(createMsg('unknown:type'))).toBe(false);
  });

  it('handles settings:get with correlationId', async () => {
    store.set('theme', 'dark', 'settings');

    const result = await handler.handle(createMsg('settings:get'));
    expect(result).toBe(true);

    const response = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(response.type).toBe('settings:response');
    expect(response.correlationId).toBe('req-42');
  });

  it('handles settings:update with correlationId', async () => {
    const result = await handler.handle(createMsg('settings:update', { key: 'lang', value: 'fr' }));
    expect(result).toBe(true);

    const response = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(response.type).toBe('settings:response');
    expect(response.correlationId).toBe('req-42');
  });

  describe('the Forge graph view, an editor setting the blob does not hold', () => {
    /** The editor's settings, as `getSandforgeSetting` reads them. */
    function editorHolds(settings: Record<string, unknown>): void {
      deps.services = {
        getSandforgeSetting: (key: string, fallback: unknown) =>
          key in settings ? settings[key] : fallback,
      } as unknown as NonNullable<HandlerDeps['services']>;
    }

    /** The payload of the n-th message posted to the panels. */
    const posted = (n = 0) =>
      (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls[n][0] as {
        type: string;
        correlationId?: string;
        payload: { settings: Record<string, unknown>; forgeGraphView: string };
      };

    it('goes with the answer to settings:get and to settings:update', async () => {
      editorHolds({ 'forge.graphView': 'table' });

      await handler.handle(createMsg('settings:get'));
      await handler.handle(createMsg('settings:update', { key: 'lang', value: 'fr' }));

      expect(posted(0).payload.forgeGraphView).toBe('table');
      expect(posted(1).payload.forgeGraphView).toBe('table');
    });

    it('is auto when settings.json holds a value the setting does not offer', async () => {
      editorHolds({ 'forge.graphView': 'list' });

      await handler.handle(createMsg('settings:get'));

      expect(posted().payload.forgeGraphView).toBe('auto');
    });

    it('is told every panel again, with the blob and no request behind it', () => {
      store.set('settings', { language: 'fr' }, 'settings');
      editorHolds({ 'forge.graphView': 'graph' });

      handler.postSettings();

      expect(posted().type).toBe('settings:response');
      expect(posted().correlationId).toBeUndefined();
      expect(posted().payload).toEqual({
        settings: { settings: { language: 'fr' } },
        forgeGraphView: 'graph',
        anonymizationMode: 'ask',
      });
    });

    it('says nothing of Grappe, whose page is retired and listed nowhere', async () => {
      // Whether Grappe was on told the launcher and Home to list its page.
      // The page is gone; the run screens' panel needs no word of the setting.
      editorHolds({ 'grappe.enabled': true });
      await handler.handle(createMsg('settings:get'));

      expect(posted(0).payload).not.toHaveProperty('grappeEnabled');
    });
  });

  describe('the anonymization mode, and the question a run asks while it is ask', () => {
    /** The editor's settings, the question's answer, and what was written. */
    function editor(held: Record<string, unknown>, answer?: 'everything' | 'standard') {
      const written: Array<[string, unknown]> = [];
      const ask = vi.fn(async () => answer);
      deps.services = {
        getSandforgeSetting: (key: string, fallback: unknown) =>
          key in held ? held[key] : fallback,
        setSandforgeSetting: async (key: string, value: unknown) => {
          written.push([key, value]);
          held[key] = value;
        },
        askAnonymizationMode: ask,
      } as unknown as NonNullable<HandlerDeps['services']>;
      return { written, ask };
    }

    /** Every message posted to the panels. */
    const all = () =>
      (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls.map(
        (c) => c[0] as { type: string; correlationId?: string; payload: Record<string, unknown> },
      );

    it('goes with every settings answer, ask when settings.json holds a value it does not offer', async () => {
      editor({ 'anonymization.mode': 'everything' });
      await handler.handle(createMsg('settings:get'));
      editor({ 'anonymization.mode': 'all' });
      await handler.handle(createMsg('settings:get'));

      expect(all().map((m) => m.payload.anonymizationMode)).toEqual(['everything', 'ask']);
    });

    it('asks once, keeps the answer in the setting, runs in it, and tells the panels', async () => {
      const { written, ask } = editor({}, 'everything');

      await handler.handle(createMsg('anonymization:mode:ask'));

      expect(ask).toHaveBeenCalledTimes(1);
      expect(written).toEqual([['anonymization.mode', 'everything']]);
      const [answer, told] = all();
      expect(answer).toMatchObject({
        type: 'anonymization:mode:ask:response',
        correlationId: 'req-42',
        payload: { mode: 'everything', setting: 'everything', kept: true },
      });
      expect(told).toMatchObject({
        type: 'settings:response',
        payload: { anonymizationMode: 'everything' },
      });
    });

    it('keeps ask and runs standard when the question is closed unanswered', async () => {
      const { written } = editor({}, undefined);

      await handler.handle(createMsg('anonymization:mode:ask'));

      expect(written).toEqual([]);
      expect(all()).toHaveLength(1);
      expect(all()[0].payload).toEqual({ mode: 'standard', setting: 'ask', kept: false });
    });

    it('asks nothing once the setting is answered, and runs as it says', async () => {
      const { ask } = editor({ 'anonymization.mode': 'standard' }, 'everything');

      await handler.handle(createMsg('anonymization:mode:ask'));

      expect(ask).not.toHaveBeenCalled();
      expect(all()[0].payload).toEqual({ mode: 'standard', setting: 'standard', kept: false });
    });
  });

  it('no longer exposes the plugins:* surface', async () => {
    // plugins:load dynamic-imported an arbitrary filesystem path supplied over
    // the bridge, validated only as a 1-1000 char string — an arbitrary module
    // load reachable by any message, for a feature with no UI caller, whose
    // list returned a hardcoded empty array and whose unload did nothing.
    expect(await handler.handle(createMsg('plugins:list'))).toBe(false);
    expect(await handler.handle(createMsg('plugins:load', { pluginPath: '/tmp/evil.js' }))).toBe(
      false,
    );
    expect(await handler.handle(createMsg('plugins:unload', { pluginName: 'x' }))).toBe(false);
    expect(deps.broker.postToWebview).not.toHaveBeenCalled();
  });

  it('handles telemetry:status with correlationId', async () => {
    const result = await handler.handle(createMsg('telemetry:status'));
    expect(result).toBe(true);

    const response = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(response.type).toBe('telemetry:status:response');
    expect(response.correlationId).toBe('req-42');
    expect(response.payload.enabled).toBe(false);
  });

  it('telemetry:status reports the real setting value and emitted event count', async () => {
    deps.services = {
      getSandforgeSetting: (key: string, fallback: unknown) =>
        key === 'telemetry' ? true : fallback,
      telemetry: { getTelemetryEventCount: () => 7 },
    } as unknown as NonNullable<HandlerDeps['services']>;

    await handler.handle(createMsg('telemetry:status'));

    const response = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(response.payload.enabled).toBe(true);
    expect(response.payload.eventCount).toBe(7);
    // The adapter keeps no send buffer; a constant 0 read as a measurement.
    expect(response.payload).not.toHaveProperty('bufferSize');
  });

  it('telemetry:toggle persists the setting and responds with the persisted value', async () => {
    const setSandforgeSetting = vi.fn().mockResolvedValue(undefined);
    let current = false;
    deps.services = {
      setSandforgeSetting,
      getSandforgeSetting: () => current,
    } as unknown as NonNullable<HandlerDeps['services']>;
    setSandforgeSetting.mockImplementation(async () => {
      current = true;
    });

    const result = await handler.handle(createMsg('telemetry:toggle', { enabled: true }));
    expect(result).toBe(true);

    expect(setSandforgeSetting).toHaveBeenCalledWith('telemetry', true);
    const response = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(response.type).toBe('telemetry:toggle:response');
    expect(response.correlationId).toBe('req-42');
    expect(response.payload.success).toBe(true);
    expect(response.payload.enabled).toBe(true);
  });

  it('telemetry:toggle answers honestly when the settings backend is unavailable', async () => {
    const result = await handler.handle(createMsg('telemetry:toggle', { enabled: true }));
    expect(result).toBe(true);

    const response = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(response.type).toBe('telemetry:toggle:response');
    expect(response.correlationId).toBe('req-42');
    expect(response.payload.success).toBe(false);
    expect(response.payload.enabled).toBe(false);
    expect(response.payload.error).toContain('not persisted');
  });

  it.each(['connectivity:status', 'onboarding:complete', 'onboarding:reset', 'hint:dismiss'])(
    'leaves %s to no handler at all',
    async (type) => {
      expect(await handler.handle(createMsg(type))).toBe(false);
      expect(deps.broker.postToWebview).not.toHaveBeenCalled();
    },
  );

  describe('payload validation', () => {
    it('rejects settings:update without key (INVALID_PAYLOAD)', async () => {
      const result = await handler.handle(createMsg('settings:update', { value: 'fr' }));
      expect(result).toBe(true);

      const response = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls[0][0];
      expect(response.type).toBe('settings:error');
      expect(response.payload.code).toBe('INVALID_PAYLOAD');
    });

    it('rejects telemetry:toggle with a non-boolean enabled (INVALID_PAYLOAD)', async () => {
      const result = await handler.handle(createMsg('telemetry:toggle', { enabled: 'yes' }));
      expect(result).toBe(true);

      const response = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls[0][0];
      expect(response.type).toBe('settings:error');
      expect(response.payload.code).toBe('INVALID_PAYLOAD');
    });
  });
});
