import { describe, expect, it } from 'vitest';
import { isExtensionMessage, type ExtensionMessage } from './extensionMessage';

describe('isExtensionMessage', () => {
  it.each([null, undefined, 'sync:schedule:list:response', {}, { type: 4 }])(
    'takes %j for none',
    (message) => {
      expect(isExtensionMessage(message)).toBe(false);
    },
  );

  it('takes an object that names its type for one', () => {
    expect(isExtensionMessage({ type: 'sync:schedule:list:response' })).toBe(true);
  });

  it('gives a key only under the type that declares it, as the extension writes it', () => {
    // Held by tsc: each directive is used only while a key the payload does
    // not declare fails to compile, and goes unused if it reads as a record.
    const deletedId = (message: ExtensionMessage): string | undefined => {
      if (message.type !== 'sync:schedule:delete:response') {
        // @ts-expect-error -- not every message carries a schedule's id.
        void message.payload?.scheduleId;
        return undefined;
      }
      // @ts-expect-error -- the extension names it `scheduleId`.
      void message.payload?.id;
      return message.payload?.scheduleId;
    };

    expect(
      deletedId({
        type: 'sync:schedule:delete:response',
        payload: { success: true, scheduleId: 'schedule-1' },
      }),
    ).toBe('schedule-1');
    expect(deletedId({ type: 'sync:schedule:list:response', payload: { schedules: [] } })).toBe(
      undefined,
    );
  });
});
