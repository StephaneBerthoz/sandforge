import { expect, test } from '@playwright/test';
import { PREBUILT_SEED_TEMPLATES } from '@sandforge/shared';

import { readingMs } from '../helpers/videoRecorder';
import { CLONE, CLONE_TOTAL, FILL, FILL_TOTAL, GRAPH, WORDS } from './demo-video';

/**
 * What the demo video says is what the product does: the counts it is filmed
 * on are the template's, and its sentences give the same ones.
 */

const STARTER = 'prebuilt-crm-starter';

test('fills the org with what CRM Starter writes, in its order', () => {
  const template = PREBUILT_SEED_TEMPLATES.find(({ id }) => id === STARTER);
  expect(FILL).toEqual(template?.objects.map((each) => [each.objectApiName, each.recordCount]));
});

test('clones what the graph of the account holds records of', () => {
  const held = GRAPH.nodes
    .filter(({ recordCount }) => Number(recordCount) > 0)
    .map(({ objectApiName }) => objectApiName);
  expect([...held].sort()).toEqual(CLONE.map(([name]) => name).sort());
});

for (const [lang, eight] of [
  ['en', /\beight\b/i],
  ['fr', /\bhuit\b/i],
] as const) {
  test(`says the counts it shows, and in sentences short enough to read, in ${lang}`, () => {
    const { say } = WORDS[lang];
    expect(say.template).toContain(String(FILL_TOTAL));
    expect(say.filled).toContain(String(FILL_TOTAL));
    expect(CLONE_TOTAL).toBe(8);
    for (const sentence of [say.cloned, say.confirm, say.removed]) expect(sentence).toMatch(eight);
    for (const sentence of Object.values(say)) {
      expect(sentence.length, sentence).toBeLessThanOrEqual(80);
    }
    // Read one after the other, they leave the two minutes room for what happens.
    const reading = Object.values(say).reduce((sum, sentence) => sum + readingMs(sentence), 0);
    expect(reading).toBeLessThan(105_000);
  });
}
