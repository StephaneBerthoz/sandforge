import { EventEmitter } from 'node:events';
import type { ClientRequest } from 'node:http';
import type { Socket } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { ORG_HOST } from '../../test/companyProxy.js';
import { holdsBehindAnInspectingProxy } from '../../test/inspectedConnections.js';
import { holdsNoEarlierAnswer, onceItLeaves } from './freshConnection.js';
import { proxiedConnection } from './proxiedConnection.js';

describe('a connection of the panel', () => {
  holdsBehindAnInspectingProxy((proxyUrl) =>
    proxiedConnection(
      { instanceUrl: `https://${ORG_HOST}`, accessToken: 'token', version: '66.0' },
      { HTTPS_PROXY: proxyUrl },
    ),
  );
});

describe('what Node is told of the bytes that wait on a connection', () => {
  /** A connection with bytes waiting on it, as Node keeps one. */
  class Waiting extends EventEmitter {
    readonly _handle = {
      waiting: true,
      hasPendingRead(): boolean {
        return this.waiting;
      },
    };
  }

  it('is that none is an earlier answer until one came, then what the connection says', () => {
    const socket = new Waiting();
    let answered = false;
    holdsNoEarlierAnswer(socket as unknown as Socket, () => answered);
    socket.emit('connect');
    expect(socket._handle.hasPendingRead()).toBe(false);
    // Kept for another call from here on: what waits on it would be read as that one's answer.
    answered = true;
    expect(socket._handle.hasPendingRead()).toBe(true);
    socket._handle.waiting = false;
    expect(socket._handle.hasPendingRead()).toBe(false);
  });

  it('is nothing where Node does not ask', () => {
    const socket = Object.assign(new EventEmitter(), { _handle: {} });
    holdsNoEarlierAnswer(socket as unknown as Socket, () => false);
    expect(() => socket.emit('connect')).not.toThrow();
    expect(socket._handle).toEqual({});
  });
});

describe('when a call leaves', () => {
  /** Whether a call of `protocol` left once `socket` was given to it, and after each of `events`. */
  function leftAfter(protocol: string, socket: object, ...events: string[]): boolean[] {
    const request = Object.assign(new EventEmitter(), { protocol });
    const given = Object.assign(new EventEmitter(), socket);
    const leaves = vi.fn();
    onceItLeaves(request as unknown as ClientRequest, leaves);
    request.emit('socket', given);
    return [undefined, ...events].map((event) => {
      if (event !== undefined) given.emit(event);
      return leaves.mock.calls.length > 0;
    });
  }

  it('is once the certificate of a connection over TLS is taken', () => {
    const making = { encrypted: true, connecting: true, secureConnecting: true };
    expect(leftAfter('https:', making, 'connect', 'secureConnect')).toEqual([false, false, true]);
  });

  it('is at once over a connection made before', () => {
    expect(leftAfter('https:', { encrypted: true, secureConnecting: false })).toEqual([true]);
    expect(leftAfter('http:', { connecting: false })).toEqual([true]);
  });

  it('is never over the connection that plays the refusal of a proxy', () => {
    expect(leftAfter('https:', { connecting: false }, 'connect')).toEqual([false, false]);
  });

  it('is once connected, in the clear', () => {
    expect(leftAfter('http:', { connecting: true }, 'connect')).toEqual([false, true]);
  });
});
