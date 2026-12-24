import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as vscode from 'vscode';
import { PROTOCOL_VERSION } from '@sandforge/shared';
import type { BaseMessage } from '@sandforge/shared';
import { MessageBroker } from '../MessageBroker.js';
import { ReportHandler, type ReportHostFacts } from './ReportHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { inboundRequest } from '../../test/mockFactories.js';

/** A webview registered on the broker: what it was sent, and how it asks. */
interface FakeWebview {
  posted: BaseMessage[];
  ask: (id: string, type: string, payload?: Record<string, unknown>) => void;
}

/**
 * The connection's check of the CLI, as `SfdxBridge` runs it: `sf --version`
 * once per check, its first line kept for whoever reads it after.
 */
interface FakeBridge {
  checks: number;
  /** What the next check keeps; a rejection when the check fails. */
  answer: () => Promise<string>;
  kept: string | undefined;
  isCliAvailable: () => Promise<boolean>;
  cliVersionLine: () => string | undefined;
}

/** The line `sf --version` printed on a machine of the project, in WSL 2. */
const WSL_CLI_LINE = '@salesforce/cli/2.159.7 wsl-x64 node-v24.23.0';

let broker: MessageBroker;
let handler: ReportHandler;
let store: Map<string, string>;
let bridge: FakeBridge;

function fakeBridge(answer: () => Promise<string>): FakeBridge {
  const fake: FakeBridge = {
    checks: 0,
    answer,
    kept: undefined,
    isCliAvailable: async () => {
      fake.checks += 1;
      try {
        fake.kept = (await fake.answer()).split('\n')[0]?.trim() ?? '';
        return true;
      } catch {
        return false;
      }
    },
    cliVersionLine: () => fake.kept,
  };
  return fake;
}

function webview(): FakeWebview {
  const fake: FakeWebview = { posted: [], ask: () => undefined };
  let deliver: (raw: unknown) => void = () => undefined;
  broker.registerPanel({
    webview: {
      postMessage: (message: BaseMessage) => {
        fake.posted.push(message);
        return Promise.resolve(true);
      },
      onDidReceiveMessage: (listener: (raw: unknown) => void) => {
        deliver = listener;
        return { dispose: () => undefined };
      },
    },
  } as unknown as vscode.WebviewPanel);
  fake.ask = (id, type, payload) =>
    deliver({
      protocolVersion: PROTOCOL_VERSION,
      payload: { id, type, timestamp: Date.now(), ...(payload ? { payload } : {}) },
    });
  return fake;
}

/**
 * The handler of a Linux host whose global state is `store`, and whose
 * connection is `bridge`: what the CLI says is read through the connection's
 * own check, as the extension reads it.
 */
function build(facts: Partial<ReportHostFacts> = {}): ReportHandler {
  let ids = 0;
  const deps = {
    broker,
    log: vi.fn(),
    nextId: () => `ext-${++ids}`,
    sfdxBridge: bridge,
  } as unknown as HandlerDeps;
  return new ReportHandler(deps, {
    platform: 'linux',
    editorVersion: () => Promise.resolve('1.106.0'),
    extensionVersion: () => '1.89.0',
    globalState: () => ({
      get: (key: string) => store.get(key),
      update: (key: string, value: string | undefined) => {
        if (value === undefined) store.delete(key);
        else store.set(key, value);
        return Promise.resolve();
      },
    }),
    ...facts,
  });
}

/** Let the handler's awaited reads settle. */
const settled = (): Promise<void> => new Promise((done) => setTimeout(done, 0));

/** The answer that waits for the CLI's line. */
const WITH_CLI = { cli: true };

beforeEach(() => {
  broker = new MessageBroker();
  store = new Map();
  bridge = fakeBridge(() => Promise.resolve(`${WSL_CLI_LINE}\n`));
  handler = build();
  for (const type of ['report:context', 'report:review:claim']) {
    broker.on(type, async (message) => {
      await handler.handle(inboundRequest(message));
    });
  }
});

afterEach(() => {
  broker.dispose();
});

/** The payload of the answer `panel` was sent for `type`. */
function answerOf(panel: FakeWebview, type: string): Record<string, unknown> | undefined {
  return (
    panel.posted.find((message) => message.type === type) as
      | (BaseMessage & { payload: Record<string, unknown> })
      | undefined
  )?.payload;
}

describe('ReportHandler', () => {
  it('says the editor version, the system and the CLI version, to the panel that asked', async () => {
    const asking = webview();
    const other = webview();
    asking.ask('req-1', 'report:context', WITH_CLI);
    await settled();

    expect(answerOf(asking, 'report:context:response')).toEqual({
      vscode: '1.106.0',
      os: 'Linux',
      sfcli: WSL_CLI_LINE,
    });
    expect(asking.posted[0]?.correlationId).toBe('req-1');
    expect(other.posted).toEqual([]);
  });

  it('says the editor version and the system at once, while the CLI has not answered', async () => {
    bridge = fakeBridge(() => new Promise<string>(() => undefined));
    handler = build();
    const panel = webview();
    panel.ask('req-at-once', 'report:context');
    panel.ask('req-with-cli', 'report:context', WITH_CLI);
    await settled();

    expect(panel.posted.map((message) => message.correlationId)).toEqual(['req-at-once']);
    expect(answerOf(panel, 'report:context:response')).toEqual({ vscode: '1.106.0', os: 'Linux' });
    // The plain ask starts no CLI; the one that waits for it does.
    expect(bridge.checks).toBe(1);
  });

  it('says at once the CLI line the connection already read, and starts no CLI for it', async () => {
    bridge.kept = WSL_CLI_LINE;
    const panel = webview();
    panel.ask('req-plain', 'report:context');
    panel.ask('req-cli', 'report:context', WITH_CLI);
    await settled();

    expect(panel.posted).toHaveLength(2);
    for (const message of panel.posted) {
      expect((message as BaseMessage & { payload: unknown }).payload).toEqual({
        vscode: '1.106.0',
        os: 'Linux',
        sfcli: WSL_CLI_LINE,
      });
    }
    expect(bridge.checks).toBe(0);
  });

  it('names the systems as the bug form lists them, and none it does not', async () => {
    const said = async (platform: string): Promise<unknown> => {
      handler = build({ platform });
      const panel = webview();
      panel.ask(`req-${platform}`, 'report:context');
      await settled();
      return answerOf(panel, 'report:context:response')?.os;
    };
    expect(await said('win32')).toBe('Windows');
    expect(await said('darwin')).toBe('macOS');
    expect(await said('linux')).toBe('Linux');
    expect(await said('freebsd')).toBeUndefined();
  });

  it('runs the check of the CLI once for the window, however many reports ask', async () => {
    // A check that kept no CLI line is not run again for the next report.
    bridge = fakeBridge(() => Promise.resolve(''));
    handler = build();
    const panel = webview();
    panel.ask('req-1', 'report:context', WITH_CLI);
    panel.ask('req-2', 'report:context', WITH_CLI);
    await settled();
    panel.ask('req-3', 'report:context', WITH_CLI);
    await settled();
    expect(bridge.checks).toBe(1);
    expect(panel.posted.filter((m) => m.type === 'report:context:response')).toHaveLength(3);
  });

  it('leaves the CLI out when sf does not answer, or answers with something else', async () => {
    for (const answer of [
      () => Promise.reject(new Error('spawn sf ENOENT')),
      () => Promise.resolve(''),
      () => Promise.resolve('command not found: sf'),
      () => Promise.resolve('Warning: <username>\n@salesforce/cli/2.159.7 linux-x64'),
    ]) {
      bridge = fakeBridge(answer);
      handler = build();
      const panel = webview();
      panel.ask('req', 'report:context', WITH_CLI);
      await settled();
      expect(answerOf(panel, 'report:context:response')).toEqual({
        vscode: '1.106.0',
        os: 'Linux',
      });
    }
  });

  it('says for a connection how many sf were found and whether a proxy is set, and only then', async () => {
    const sfInstalls = vi.fn().mockResolvedValue(2);
    handler = build({ sfInstalls, proxySet: () => true });
    const panel = webview();
    panel.ask('req-run', 'report:context');
    await settled();
    expect(sfInstalls).not.toHaveBeenCalled();

    panel.ask('req-connection', 'report:context', { cli: true, connection: true });
    await settled();
    const said = panel.posted.at(-1) as BaseMessage & { payload: unknown };
    expect(said.payload).toEqual({
      vscode: '1.106.0',
      os: 'Linux',
      sfcli: WSL_CLI_LINE,
      sfInstalls: 2,
      proxy: true,
    });
  });

  it('leaves the count out when the search for sf cannot run', async () => {
    handler = build({
      sfInstalls: () => Promise.reject(new Error('where is not found')),
      proxySet: () => false,
    });
    const panel = webview();
    panel.ask('req', 'report:context', { connection: true });
    await settled();
    expect(answerOf(panel, 'report:context:response')).toEqual({
      vscode: '1.106.0',
      os: 'Linux',
      proxy: false,
    });
  });

  it('answers without the CLI when the connection cannot be asked', async () => {
    handler = build({
      keptCliLine: () => {
        throw new Error('no connection');
      },
      checkCli: () => {
        throw new Error('no connection');
      },
    });
    const panel = webview();
    panel.ask('req', 'report:context', WITH_CLI);
    await settled();
    expect(answerOf(panel, 'report:context:response')).toEqual({ vscode: '1.106.0', os: 'Linux' });
  });

  it('answers the review yes once on the machine, recorded in the global state, and no after', async () => {
    const first = webview();
    first.ask('claim-1', 'report:review:claim');
    await settled();
    expect(answerOf(first, 'report:review:claim:response')).toEqual({ offer: true });
    expect(store.get('sandforge.reviewAsked')).toBe('1.89.0');

    // Another window of the same machine: its own handler, the same global state.
    handler = build();
    const second = webview();
    second.ask('claim-2', 'report:review:claim');
    await settled();
    expect(answerOf(second, 'report:review:claim:response')).toEqual({ offer: false });
  });

  it('answers the review no where nothing can record that it was asked', async () => {
    handler = build({ globalState: () => undefined });
    const panel = webview();
    panel.ask('claim', 'report:review:claim');
    await settled();
    expect(answerOf(panel, 'report:review:claim:response')).toEqual({ offer: false });
  });

  it('runs no sf and records nothing to answer the review', async () => {
    const panel = webview();
    panel.ask('claim', 'report:review:claim');
    await settled();
    expect(bridge.checks).toBe(0);
    expect([...store.keys()]).toEqual(['sandforge.reviewAsked']);
  });

  it('leaves other messages to other handlers', async () => {
    expect(
      await handler.handle(
        inboundRequest({ id: 'x', type: 'settings:get', timestamp: Date.now() } as BaseMessage),
      ),
    ).toBe(false);
  });
});
