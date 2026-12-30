import { describe, expect, it, vi } from 'vitest';
import type { ForgeClassificationResult } from '@sandforge/shared';
import type { RunRefusal } from '../runRefused.js';
import { askOfTheMet, type LineOfTheMet } from './objectsMet.js';

const LINE: LineOfTheMet = { anonymize: true, dryRun: false, fieldExclusions: {} };
const SAID: ForgeClassificationResult = {
  objects: [
    {
      objectApiName: 'Product2',
      fields: { Inventor__c: { classification: 'PII', complianceGroups: ['GDPR'] } },
    },
  ],
  requests: 1,
  refused: [],
};
const REFUSED: ForgeClassificationResult = {
  objects: [],
  requests: 1,
  refused: [{ objectApiName: 'Product2', message: 'INSUFFICIENT_ACCESS' }],
};

/** How the line asks, where the org answers `read`: what it said, and what a dry run would be refused for. */
function asking(line: Partial<LineOfTheMet>, read: ForgeClassificationResult | undefined) {
  const said: string[] = [];
  const refusals: RunRefusal[] = [];
  const ask = askOfTheMet(
    { ...LINE, ...line },
    async () => read,
    (text) => said.push(text),
    (refusal) => refusals.push(refusal),
  );
  if (!ask) throw new Error('The line anonymizes.');
  return { ask, said, refusals };
}

describe('askOfTheMet', () => {
  it('asks nothing of a clone that anonymizes nothing', () => {
    const read = vi.fn();
    expect(askOfTheMet({ ...LINE, anonymize: false }, read, vi.fn(), vi.fn())).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
  });

  it('says the objects and the fields the org classifies on them', async () => {
    const { ask, said, refusals } = asking({}, SAID);
    expect((await ask(['Product2']))?.objects).toEqual(SAID.objects);
    expect(said[0]).toBe('met as the records were read, and asked about then: Product2');
    expect(said).toContain('  Product2.Inventor__c: GDPR');
    expect(refusals).toEqual([]);
  });

  it('leaves as read a field its file leaves, whatever its case', async () => {
    const { ask } = asking({ fieldsAsRead: { product2: ['INVENTOR__c', 'Name'] } }, SAID);
    expect((await ask(['Product2']))?.asRead).toEqual({ Product2: ['Inventor__c'] });
  });

  it('refuses the clone for an object the org does not say it of, unless it is accepted by name', async () => {
    const { ask } = asking({}, REFUSED);
    await expect(ask(['Product2'])).rejects.toMatchObject({
      name: 'ForgeRunGateError',
      code: 'CLASSIFICATION_UNREAD',
      message: expect.stringMatching(/Product2 \(INSUFFICIENT_ACCESS\).* Nothing was written\.$/),
    });
    const accepted = asking({ acceptUnreadClassification: ['product2'] }, REFUSED);
    await expect(accepted.ask(['Product2'])).resolves.toMatchObject({ refused: REFUSED.refused });
  });

  it('says in a dry run what a real run would be refused for, and goes on', async () => {
    const { ask, said, refusals } = asking({ dryRun: true }, REFUSED);
    await expect(ask(['Product2'])).resolves.toMatchObject({ refused: REFUSED.refused });
    expect(refusals).toEqual([expect.objectContaining({ code: 'CLASSIFICATION_UNREAD' })]);
    expect(said.at(-1)).toContain('a real run would be refused (CLASSIFICATION_UNREAD): ');
  });

  it('goes on where the session reads no classification', async () => {
    const { ask, said } = asking({}, undefined);
    expect(await ask(['Product2'])).toBeUndefined();
    expect(said).toEqual([]);
  });
});
