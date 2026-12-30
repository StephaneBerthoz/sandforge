/**
 * A connection a call opened for itself, through a proxy or not.
 *
 * Node 24.24.0, 22.24.0 and 26.15.0 look, as a connection is given to a call,
 * for bytes that wait on it, and fail the call with "socket hang up" when
 * there are some: on a connection kept from an earlier call, they would be
 * read as the answer to this one. They look at every connection
 * (nodejs/node#68144). Over the tunnel of a proxy TLS has begun by then, and
 * behind a proxy that opens TLS itself on this machine, what waits is its
 * answer to the first bytes of it: up to a third of the calls failed, with
 * nothing of them sent, whichever agent opened the tunnel, jsforce's, VS
 * Code's, or a later version of either.
 *
 * To wait for the end of the handshake is no cure: what a server sends right
 * after it is found waiting as well. So Node is told what is true of a
 * connection no answer came on yet: nothing on it can be an earlier one's.
 */

import type { Socket } from 'node:net';

/** What Node asks a connection, by a name of its own: nothing is said of one that lacks it. */
interface AskedOfWhatWaits {
  hasPendingRead?: () => boolean;
}

/**
 * Have `socket`, that a call is opening, say that no earlier answer waits on
 * it, until `answered` says that one came; it is asked itself from then on.
 */
export function holdsNoEarlierAnswer(socket: Socket, answered: () => boolean): void {
  // Its handle is the one it keeps only once it is connected.
  socket.once('connect', () => {
    const { _handle: handle } = socket as unknown as { _handle?: AskedOfWhatWaits | null };
    const ask = handle?.hasPendingRead;
    if (!handle || typeof ask !== 'function') return;
    handle.hasPendingRead = () => answered() && ask.call(handle);
  });
}

/** What a connection over TLS says of itself. */
interface OverTls {
  encrypted?: boolean;
  /** Whether its handshake goes on: nothing of the call is sent until it ends, and its certificate is taken. */
  secureConnecting?: boolean;
}

/** What is read of a call, as Node makes it. */
export interface CallMade {
  readonly protocol: string;
  once(event: 'socket', listener: (socket: Socket) => void): unknown;
}

/**
 * Call `leaves` once `request` has a connection it can be sent over: until
 * then, whatever fails, nothing of it was sent. The page a proxy refuses it
 * with is played to it on a connection of its own, in the clear: an `https:`
 * call never leaves over that one.
 */
export function onceItLeaves(request: CallMade, leaves: () => void): void {
  request.once('socket', (socket: Socket & OverTls) => {
    if (request.protocol !== 'https:') {
      if (socket.connecting) socket.once('connect', leaves);
      else leaves();
    } else if (socket.encrypted === true) {
      if (socket.secureConnecting === true) socket.once('secureConnect', leaves);
      else leaves();
    }
  });
}
