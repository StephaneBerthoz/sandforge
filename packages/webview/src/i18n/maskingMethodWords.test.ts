import { describe, expect, it } from 'vitest';
import de from './locales/de.json';
import en from './locales/en.json';
import es from './locales/es.json';
import fr from './locales/fr.json';
import ja from './locales/ja.json';
import ptBR from './locales/pt-BR.json';

const CATALOGUES = { en, fr, de, es, 'pt-BR': ptBR, ja };

/*
 * DataOps, the clone and Autopilot name the same masking methods: each wore two names,
 * and the one that writes a made-up value the name of a dry run, which writes
 * none.
 */
describe.each(Object.entries(CATALOGUES))('the masking methods in %s', (_language, words) => {
  const inDataOps: Record<string, string> = words.dataops.ruleTypes;
  const inClone: Record<string, string> = words.forgeRun.anonMethod;

  it('bear one name each, in DataOps as in the clone', () => {
    const both = Object.keys(inDataOps).filter((method) => method in inClone);
    expect(both).toContain('fake');
    expect(both).toContain('nullify');
    expect(both.map((method) => [method, inDataOps[method]])).toEqual(
      both.map((method) => [method, inClone[method]]),
    );
  });

  it('bear in Autopilot the name the clone gives them', () => {
    expect(words.autopilot.anonMethod).toMatchObject(inClone);
  });

  it('never call a made-up value a simulation', () => {
    expect(inDataOps.fake).not.toMatch(/simul|シミュ/i);
  });
});
