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
  ask: (id: string, type: string) => void;
}

let broker: MessageBroker;
let handler: ReportHandler;
let store: Map<string, string>;
let sfRuns: number;
let sfAnswer: string | undefined;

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
  fake.ask = (id, type) =>
    deliver({
      protocolVersion: PROTOCOL_VERSION,
      payload: { id, type, timestamp: Date.now() },
    });
  return fake;
}

/** The handler of a host on `platform`, whose global state is `store`. */
function build(facts: Partial<ReportHostFacts> = {}): ReportHandler {
  let ids = 0;
  const deps = {
    broker,
    log: vi.fn(),
    nextId: () => `ext-${++ids}`,
  } as unknown as HandlerDeps;
  return new ReportHandler(deps, {
    platform: 'linux',
    editorVersion: () => Promise.resolve('1.106.0'),
    extensionVersion: () => '1.89.0',
    sfVersionOutput: () => {
      sfRuns += 1;
      return Promise.resolve(sfAnswer);
    },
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

beforeEach(() => {
  broker = new MessageBroker();
  store = new Map();
  sfRuns = 0;
  sfAnswer = '@salesforce/cli/2.159.7 linux-x64 node-v24.22.3\n';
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
      (BaseMessage & { payload: Record<string, unknown> }) | undefined
  )?.payload;
}

describe('ReportHandler', () => {
  it('says the editor version, the system and the CLI version, to the panel that asked', async () => {
    const asking = webview();
    const other = webview();
    asking.ask('req-1', 'report:context');
    await settled();

    expect(answerOf(asking, 'report:context:response')).toEqual({
      vscode: '1.106.0',
      os: 'Linux',
      sfcli: '@salesforce/cli/2.159.7 linux-x64 node-v24.22.3',
    });
    expect(asking.posted[0]?.correlationId).toBe('req-1');
    expect(other.posted).toEqual([]);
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

  it('runs sf --version once for the window, however many reports ask', async () => {
    const panel = webview();
    panel.ask('req-1', 'report:context');
    panel.ask('req-2', 'report:context');
    await settled();
    panel.ask('req-3', 'report:context');
    await settled();
    expect(sfRuns).toBe(1);
    expect(panel.posted.filter((m) => m.type === 'report:context:response')).toHaveLength(3);
  });

  it('leaves the CLI out when sf does not answer, or answers with something else', async () => {
    for (const answer of [undefined, '', 'command not found: sf', 'Warning: jane@example.com']) {
      sfAnswer = answer;
      handler = build();
      const panel = webview();
      panel.ask('req', 'report:context');
      await settled();
      expect(answerOf(panel, 'report:context:response')).toEqual({
        vscode: '1.106.0',
        os: 'Linux',
      });
    }
  });

  it('reads the line of the CLI among the lines sf prints before it', async () => {
    sfAnswer =
      '\n › Warning: an update is available\n@salesforce/cli/2.160.0 darwin-arm64 node-v24.22.3\n';
    handler = build();
    const panel = webview();
    panel.ask('req', 'report:context');
    await settled();
    expect(answerOf(panel, 'report:context:response')?.sfcli).toBe(
      '@salesforce/cli/2.160.0 darwin-arm64 node-v24.22.3',
    );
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
    expect(sfRuns).toBe(0);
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
