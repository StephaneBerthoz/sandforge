import type { ExtensionToWebViewType, PayloadOf } from '@sandforge/shared';

/**
 * A message of the extension as it reaches a page: its `type` names the
 * payload it carries, as the extension is held to send it (`PayloadOf`).
 *
 * Narrowed on `type`, a store reads each key under the name and the type the
 * extension writes it with. Read as a bare record, with a cast per key, a key
 * renamed on one side compiled on the other, and left an empty page.
 */
export type ExtensionMessage = {
  [T in ExtensionToWebViewType]: { type: T; correlationId?: string; payload?: PayloadOf<T> };
}[ExtensionToWebViewType];

/**
 * Whether what a page received is a message of the extension: an object that
 * names its type. Its payload is taken on the extension's word, not checked.
 */
export function isExtensionMessage(message: unknown): message is ExtensionMessage {
  return (
    typeof message === 'object' &&
    message !== null &&
    'type' in message &&
    typeof message.type === 'string'
  );
}
