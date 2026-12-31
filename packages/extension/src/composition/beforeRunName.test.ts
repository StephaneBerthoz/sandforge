import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CheckpointBeforeRunModule } from '@sandforge/shared';
import { beforeRunNameOf } from '../modules/checkpoint/beforeRunCheckpoint';
import { beforeRunName } from './beforeRunName';

const bundle = vi.hoisted((): { words: Record<string, string> } => ({ words: {} }));

vi.mock('vscode', () => ({
  l10n: { t: (message: string): string => bundle.words[message] ?? message },
}));

const MODULES = [
  'forge',
  'sync',
  'seed',
  'autopilot',
  'frozen',
  'empty',
  'replay',
] as const satisfies readonly CheckpointBeforeRunModule[];

function wordsOf(language: string): Record<string, string> {
  const file = path.join(__dirname, `../../l10n/bundle.l10n.${language}.json`);
  return JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>;
}

describe('the name of a checkpoint before a run', () => {
  afterEach(() => {
    bundle.words = {};
  });

  it.each(MODULES)('is in English the one a terminal gives it: %s', (module) => {
    expect(beforeRunName(module)).toBe(beforeRunNameOf(module));
  });

  it.each(['fr', 'de', 'es', 'pt-br', 'ja'])(
    'is said in %s, its moment still to come',
    (language) => {
      bundle.words = wordsOf(language);
      for (const module of MODULES) {
        expect(beforeRunName(module)).toContain('{date}');
        expect(beforeRunName(module)).not.toContain('Before');
      }
    },
  );

  it('reads "Avant l\'exécution Forge" in French', () => {
    bundle.words = wordsOf('fr');
    expect(beforeRunName('forge')).toBe("Avant l'exécution Forge {date}");
  });
});
