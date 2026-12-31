import { beforeEach, describe, it, expect, vi } from 'vitest';

/**
 * Hoisted mutable webview state + VS Code API mock. The i18n module reads the
 * persisted language at boot and writes every language change back.
 */
const vscodeApiMock = vi.hoisted(() => {
  const state: { current: Record<string, unknown> } = { current: {} };
  return {
    state,
    postMessage: vi.fn(),
    getState: vi.fn(() => state.current),
    setState: vi.fn((next: unknown) => {
      state.current = next as Record<string, unknown>;
    }),
  };
});

vi.mock('../hooks/useVSCodeApi', () => ({
  getVscodeApi: () => vscodeApiMock,
  useVSCodeApi: () => vscodeApiMock,
}));

import i18next from 'i18next';
import { answerCapturedLocaleRequests } from './testing/mockLocaleBridge';

/**
 * The module as a panel opened on `state` boots it. i18next is one for the
 * file, and keeps what the boot before this one listens with.
 */
async function bootOn(
  state: Record<string, unknown>,
): Promise<(typeof import('./index'))['default']> {
  i18next.off('languageChanged');
  vscodeApiMock.state.current = state;
  vi.resetModules();
  return (await import('./index')).default;
}

describe('i18n language persistence', () => {
  beforeEach(() => {
    vscodeApiMock.postMessage.mockClear();
    vscodeApiMock.setState.mockClear();
  });

  it('boots with the language persisted in the webview state', async () => {
    // The boot restore requests the 'fr' bundle over the bridge at import
    // time; answer the captured request(s) and let the restore land.
    const i18n = await bootOn({ language: 'fr', syncDraft: { keep: 'me' } });
    await answerCapturedLocaleRequests(vscodeApiMock.postMessage);
    expect(i18n.language).toBe('fr');
  });

  it('persists language changes to the webview state, merging existing keys', async () => {
    const i18n = await bootOn({ syncDraft: { keep: 'me' } });
    await i18n.changeLanguage('de');
    expect(vscodeApiMock.setState).toHaveBeenCalledWith(
      expect.objectContaining({ language: 'de', syncDraft: { keep: 'me' } }),
    );
    expect(vscodeApiMock.state.current['language']).toBe('de');
  });

  it('falls back to English when the persisted language is not supported', async () => {
    const i18n = await bootOn({ language: 'xx' });
    expect(i18n.language).toBe('en');
  });
});
