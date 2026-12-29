import { describe, expect, it } from 'vitest';
import { FORGE_SAMPLE_DEFAULTS } from './forge-sample.js';
import { forgeSampleOptionsSchema } from '../schemas/forge.schema.js';

describe('what an option of a sample left out comes to', () => {
  it('is a sample the options of a run take as it stands', () => {
    expect(forgeSampleOptionsSchema.parse({ ...FORGE_SAMPLE_DEFAULTS })).toEqual(
      FORGE_SAMPLE_DEFAULTS,
    );
  });
});
