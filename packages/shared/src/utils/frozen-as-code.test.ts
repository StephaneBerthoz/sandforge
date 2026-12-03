import { describe, expect, it } from 'vitest';
import { envFileSchema, envFrozenResourceSchema } from '../schemas/env.schema';
import {
  FROZEN_CONFIG_FILE_MAX_CHARS,
  FROZEN_DATASET_ENV,
  frozenAsCode,
  frozenConfigFileName,
  readFrozenConfigFile,
  type FrozenDatasetToCode,
} from './frozen-as-code';

const DIGEST = `sha256:${'a1'.repeat(32)}`;

function run(overrides: Partial<FrozenDatasetToCode> = {}): FrozenDatasetToCode {
  return {
    configFile: 'case.sandforge-frozen.json',
    rootObject: 'Case',
    dataset: { version: '1.2.0', digest: DIGEST },
    target: 'dev-1',
    ...overrides,
  };
}

describe('frozenConfigFileName', () => {
  it("names the file after the dataset's root object", () => {
    expect(frozenConfigFileName('Claim__c')).toBe('claim-c.sandforge-frozen.json');
    expect(frozenConfigFileName('')).toBe('frozen.sandforge-frozen.json');
  });
});

describe('frozenAsCode', () => {
  it('loads the dataset again as a dry run into the org named, from the configuration file', () => {
    expect(frozenAsCode(run()).line).toBe(
      'npx sandforge frozen load --dry-run --config case.sandforge-frozen.json --target dev-1',
    );
  });

  it('names a folder of this machine on the line only where it is not the default', () => {
    const code = frozenAsCode(
      run({ places: { sasDir: '/work/sas', datasetDir: '/data/My datasets/case' } }),
    );
    expect(code.line).toBe(
      'npx sandforge frozen load --dry-run --config case.sandforge-frozen.json --target dev-1 ' +
        '--sas-dir /work/sas --dataset "/data/My datasets/case"',
    );
    // The resource is a file of the repository: no folder of this machine goes in it.
    expect(code.yaml).not.toContain('/work/sas');
    expect(code.yaml).not.toContain('/data/');
  });

  it('gives no line without an org to load into, and the resource all the same', () => {
    const code = frozenAsCode(run({ target: undefined }));
    expect(code.line).toBeUndefined();
    expect(code.resource.keys).toEqual({
      kind: 'frozen',
      config: 'case.sandforge-frozen.json',
      dataset: { path: { env: FROZEN_DATASET_ENV }, version: '1.2.0', digest: DIGEST },
    });
  });

  it('pins the dataset by its version and digest, its folder read from a variable', () => {
    const code = frozenAsCode(run());
    expect(code.resource.name).toBe('frozen-case');
    expect(code.yaml).toBe(
      [
        'resources:',
        '  frozen-case:',
        '    kind: "frozen"',
        '    config: "case.sandforge-frozen.json"',
        '    dataset:',
        '      path:',
        `        env: "${FROZEN_DATASET_ENV}"`,
        '      version: "1.2.0"',
        `      digest: "${DIGEST}"`,
        '',
      ].join('\n'),
    );
  });

  it('gives a resource, and a file around it, that the schema of sandforge.yaml takes', () => {
    const code = frozenAsCode(run({ places: { sasDir: '/work/sas' } }));
    expect(envFrozenResourceSchema.safeParse(code.resource.keys).error).toBeUndefined();
    const file = {
      version: 1,
      name: 'claims-flow',
      resources: { [code.resource.name]: code.resource.keys },
    };
    expect(envFileSchema.safeParse(file).error).toBeUndefined();
  });
});

describe('readFrozenConfigFile', () => {
  it('reads a configuration, a byte-order mark at its start read past', () => {
    expect(readFrozenConfigFile('\uFEFF{"rootObject":"Case","axes":[],"edgeCases":[]}')).toEqual({
      ok: true,
      config: { rootObject: 'Case', axes: [], edgeCases: [] },
    });
  });

  it('refuses what is no JSON, no configuration, or too large to be one', () => {
    expect(readFrozenConfigFile('{"rootObject":')).toEqual({ ok: false, reason: 'not_json' });
    expect(readFrozenConfigFile('[]')).toEqual({ ok: false, reason: 'not_config' });
    expect(readFrozenConfigFile('{"axes":[]}')).toEqual({ ok: false, reason: 'not_config' });
    expect(readFrozenConfigFile(' '.repeat(FROZEN_CONFIG_FILE_MAX_CHARS + 1))).toEqual({
      ok: false,
      reason: 'too_large',
    });
  });
});
