import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect } from 'vitest';
import { MODULE_HOW_TO, hasHowTo, howToKeys, type HowToModule } from './howToKeys';
import en from '../../i18n/locales/en.json';
import fr from '../../i18n/locales/fr.json';
import de from '../../i18n/locales/de.json';
import es from '../../i18n/locales/es.json';
import ptBR from '../../i18n/locales/pt-BR.json';
import ja from '../../i18n/locales/ja.json';

const CATALOGUES = { en, fr, de, es, 'pt-BR': ptBR, ja } as const;
const MODULES = Object.keys(MODULE_HOW_TO) as HowToModule[];

/**
 * The name the extension lists DataOps' automatic template under, read from
 * its source: the picker shows a template's name as the extension gives it,
 * in English whatever the panel's language.
 */
const AUTOMATIC_TEMPLATE_NAME = ((): string => {
  const source = readFileSync(
    resolve(__dirname, '../../../../extension/src/modules/dataops/automaticTemplate.ts'),
    'utf8',
  );
  const name = /\bname: '([^']+)'/.exec(source)?.[1];
  if (name === undefined) throw new Error('automaticTemplate.ts no longer names its template');
  return name;
})();

/** The value at a dotted key of a catalogue, or undefined. */
function at(catalogue: unknown, key: string): unknown {
  return key
    .split('.')
    .reduce<unknown>(
      (node, part) =>
        node !== null && typeof node === 'object'
          ? (node as Record<string, unknown>)[part]
          : undefined,
      catalogue,
    );
}

describe('MODULE_HOW_TO', () => {
  it.each(Object.entries(CATALOGUES))(
    'names in %s exactly the steps and the tip its howTo section holds',
    (_, catalogue) => {
      const section = (catalogue as unknown as { howTo: Record<string, unknown> }).howTo;
      const modules = Object.keys(section).filter((key) => typeof section[key] === 'object');
      expect(modules.sort()).toEqual([...MODULES].sort());
      for (const module of MODULES) {
        const keys = Object.keys(section[module] as object).map((key) => `howTo.${module}.${key}`);
        expect(keys.sort()).toEqual([...howToKeys(module)].sort());
        for (const key of howToKeys(module)) {
          expect(typeof at(catalogue, key), key).toBe('string');
          expect((at(catalogue, key) as string).trim(), key).not.toBe('');
        }
      }
      expect(typeof section.title).toBe('string');
      expect(typeof section.tipLabel).toBe('string');
    },
  );

  it('keeps each module to three to five short steps and a short tip', () => {
    for (const module of MODULES) {
      const { steps, tip } = MODULE_HOW_TO[module];
      expect(steps.length, module).toBeGreaterThanOrEqual(3);
      expect(steps.length, module).toBeLessThanOrEqual(5);
      for (const key of steps) expect((at(en, key) as string).length, key).toBeLessThanOrEqual(100);
      expect((at(en, tip) as string).length, tip).toBeLessThanOrEqual(140);
    }
  });

  /* A step sends the reader to a button or a row by its label, so it names the
     label as the page shows it in that language. Masking gained Verify the
     masking and From this org…, DataOps a template that reads its rules from
     the org, Forge and Autopilot a way to anonymize every personal field: the
     steps that say them, said with other words, would send the reader to
     buttons no page shows. */
  it.each(Object.entries(CATALOGUES))(
    'names in %s the anonymization gestures by the labels their pages show',
    (_, catalogue) => {
      const said = (key: string): string => {
        const value = at(catalogue, key);
        expect(typeof value, key).toBe('string');
        return value as string;
      };
      // Forge's Review line opens with the mode's name, then a colon.
      const everything = said('forgeRun.review.everything').split(/[:：]/)[0].trim();
      const named: Array<[step: string, label: string]> = [
        [said('howTo.dataops.step1'), said('dataops.verify.button')],
        [said('howTo.dataops.tip'), said('dataops.templateLibrary.fromOrg.open')],
        [said('howTo.dataops.tip'), AUTOMATIC_TEMPLATE_NAME],
        [said('howTo.forge.step3'), said('forgeRun.reviewAndExecute')],
        [said('howTo.forge.step3'), said('forgeRun.review.anonymizationTab')],
        [said('howTo.forge.step3'), everything],
        [said('howTo.autopilot.step3'), said('autopilot.step4.title')],
        [said('howTo.autopilot.step3'), said('autopilot.step3.everyPersonalField')],
      ];
      for (const [step, label] of named) expect(step).toContain(label);
    },
  );

  /* A first seed's steps send the reader to its confirmation's controls: its
     counts went behind Change the counts, and a step that said to check them
     under Record Count sent the reader to inputs that were closed. */
  it.each(Object.entries(CATALOGUES))(
    'names in %s the steps of a first seed by the labels its confirmation shows',
    (_, catalogue) => {
      const said = (key: string): string => at(catalogue, key) as string;
      expect(said('howTo.seed.step2')).toContain(said('seed.quickSeed.selectOrg'));
      expect(said('howTo.seed.step2')).toContain(said('seed.quickSeed.changeCounts'));
      expect(said('howTo.seed.step3')).toContain(said('seed.quickSeed.startSeeding'));
    },
  );

  it('tells a module that has a how-to from an id that has none', () => {
    expect(hasHowTo('seed')).toBe(true);
    expect(hasHowTo('settings')).toBe(false);
    expect(hasHowTo('toString')).toBe(false);
  });
});
