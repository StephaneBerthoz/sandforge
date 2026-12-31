import { describe, expect, it } from 'vitest';

import { DeterministicPseudonymizer } from './DeterministicPseudonymizer.js';
import { FrozenDatasetAnonymizer } from './FrozenDatasetAnonymizer.js';
import { frozenAndControlled } from './frozenAndControlled.js';
import { NonReidentificationControl } from './NonReidentificationControl.js';
import { parsePseudonymRules } from './rulesFile.js';
import type { ExtractedDataset } from './types.js';

const pseudonymizer = new DeterministicPseudonymizer('frozen-and-controlled-salt');
const rules = parsePseudonymRules({
  rulesVersion: '1.0.0',
  rules: {
    'Contact.LastName': { generator: 'lastName' },
    'Contact.Description': { generator: 'redact' },
  },
});

/** A dataset of as many contacts, each with a note that names them. */
const extractedOf = (contacts: number): ExtractedDataset => ({
  asOf: '2026-08-01T00:00:00Z',
  unboundedObjects: [],
  fileFields: {},
  recordTypeMap: [],
  objects: [
    {
      objectApiName: 'Contact',
      records: Array.from({ length: contacts }, (_, at) => ({
        referenceId: `Contact-${at + 1}`,
        sourceId: `003${String(at + 1).padStart(12, '0')}AAA`,
        fields: { LastName: 'Quorvath', Description: `Rappeler Quorvath, visite ${at + 1}.` },
      })),
    },
  ],
});

describe('frozenAndControlled', () => {
  it('gives what the pseudonymization writes, and what the control says of it', async () => {
    const options = {
      extracted: extractedOf(3),
      rules,
      pseudonymizer,
      datasetVersion: '1.0.0',
    };
    const { frozen, report } = await frozenAndControlled({
      ...options,
      author: 'a.reader@example.com',
      signal: new AbortController().signal,
    });

    expect(frozen).toEqual(new FrozenDatasetAnonymizer().anonymize(options));
    const alone = new NonReidentificationControl().run(options.extracted, frozen, rules, {
      author: 'a.reader@example.com',
      pseudonymizer,
    });
    expect(report.checks).toEqual(alone.checks);
    expect(JSON.stringify(report)).toContain('a.reader@example.com');
    expect(JSON.stringify(frozen.objects)).not.toContain('Quorvath');
  });

  it('ends with the reason it was stopped for, between two records', async () => {
    const stop = new AbortController();
    setImmediate(() => stop.abort(new Error('The extraction ran out of its time.')));

    await expect(
      frozenAndControlled({
        extracted: extractedOf(20_000),
        rules,
        pseudonymizer,
        datasetVersion: '1.0.0',
        author: 'a.reader@example.com',
        signal: stop.signal,
      }),
    ).rejects.toThrow('The extraction ran out of its time.');
  });
});
