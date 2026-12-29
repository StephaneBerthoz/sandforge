import type * as vscode from 'vscode';
import { PROTOCOL_VERSION } from '@sandforge/shared';
import { describe, expect, it, vi } from 'vitest';
import { BackgroundOperationRegistry } from '../core/engine/BackgroundOperationRegistry.js';
import { stoppedFromNow } from '../core/engine/runStop.js';
import { MessageBroker } from './MessageBroker.js';

describe('a run a page starts and cancels', () => {
  it('has the calls it is making told of the stop, and no other run', async () => {
    const broker = new MessageBroker();
    const registry = new BackgroundOperationRegistry();
    let post: (message: unknown) => void = () => undefined;
    broker.registerPanel({
      webview: {
        onDidReceiveMessage: (heard: (message: unknown) => void) => {
          post = heard;
          return { dispose: vi.fn() };
        },
        postMessage: vi.fn(),
      },
    } as unknown as vscode.WebviewPanel);

    const calls = new Map<string, () => boolean>();
    broker.on('dataops:anonymize', async ({ id }) => {
      registry.register(id, 'dataops', 'A run', new Promise(() => {}), new AbortController());
      await Promise.resolve();
      calls.set(id, stoppedFromNow());
    });
    for (const id of ['one', 'two']) {
      const payload = { id, type: 'dataops:anonymize', timestamp: Date.now(), payload: {} };
      post({ protocolVersion: PROTOCOL_VERSION, payload });
    }
    await vi.waitFor(() => expect(calls.size).toBe(2));

    registry.abort('one');

    expect(['one', 'two'].map((id) => calls.get(id)?.())).toEqual([true, false]);
  });
});
