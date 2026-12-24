import { beforeEach, describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** The display language a test runs in, and its `l10n` bundle; empty is English. */
const display = vi.hoisted(() => ({ language: 'en', bundle: {} as Record<string, string> }));

vi.mock('vscode', () => ({
  env: {
    get language() {
      return display.language;
    },
  },
  l10n: {
    t: (message: string, ...args: string[]) =>
      (display.bundle[message] ?? message).replace(/\{(\d+)\}/g, (_m, i: string) => args[+i]),
  },
}));

import { aiErrorMessage } from './aiErrorMessage.js';
import { AI_ERROR_KINDS } from '../adapters/ai/errorClassifier.js';
import {
  AI_ERROR_MESSAGES,
  AI_NOTICES,
  englishErrorMessage,
  retryTime,
} from '../adapters/ai/errorMessages.js';

/** Every kind of failed call, and every notice of a request answered with no call. */
const KINDS = [...AI_ERROR_KINDS, ...AI_NOTICES];

const L10N_DIR = join(__dirname, '..', '..', 'l10n');
const WEBVIEW_LOCALES = join(__dirname, '../../../webview/src/i18n/locales');

beforeEach(() => {
  display.language = 'en';
  display.bundle = {};
});

describe('aiErrorMessage', () => {
  const retryAt = new Date(2026, 5, 1, 14, 30);

  // The adapter has the English of its own for when no host speaks for it.
  it.each(KINDS)('%s: says in English what the adapter says', (kind) => {
    expect(aiErrorMessage(kind, retryAt)).toBe(englishErrorMessage(kind, retryAt));
  });

  it.each(['fr', 'de', 'es', 'ja', 'pt-br'])(
    'has a sentence of its own in %s for every kind the classifier gives and every notice',
    (language) => {
      display.language = language;
      display.bundle = JSON.parse(
        readFileSync(join(L10N_DIR, `bundle.l10n.${language}.json`), 'utf8'),
      ) as Record<string, string>;

      const messages = KINDS.map((kind) => aiErrorMessage(kind, retryAt));

      expect(messages).toEqual(
        KINDS.map((kind) =>
          display.bundle[AI_ERROR_MESSAGES[kind]]?.replace('{0}', retryTime(retryAt, language)),
        ),
      );
      const english = KINDS.map((kind) => englishErrorMessage(kind, retryAt));
      expect(messages.filter((message) => english.includes(message))).toEqual([]);
      expect(new Set(messages).size).toBe(KINDS.length);
      // Where a sentence sends to, in any language.
      const by = (kind: (typeof KINDS)[number]) => messages[KINDS.indexOf(kind)];
      expect(by('model-not-found')).toContain('sandforge.ai.model');
      expect(by('invalid-request')).toContain('sandforge.ai.model');
      expect(by('no-credit')).toContain('Claude Console');
      // The key's field, by the name the Settings page gives it.
      const locale = language === 'pt-br' ? 'pt-BR' : language;
      const { settings } = JSON.parse(
        readFileSync(join(WEBVIEW_LOCALES, `${locale}.json`), 'utf8'),
      ) as { settings: { title: string; ai: string; aiApiKey: string } };
      for (const kind of ['auth', 'no-key'] as const) {
        expect(by(kind)).toContain(settings.title);
        expect(by(kind)).toContain(`> ${settings.ai} > ${settings.aiApiKey}`);
      }
      // AI is turned back on one level up, in the section that field is in.
      expect(by('off')).toContain(settings.title);
      expect(by('off')).toContain(`> ${settings.ai}`);
      expect(by('off')).not.toContain(settings.aiApiKey);
    },
  );
});
