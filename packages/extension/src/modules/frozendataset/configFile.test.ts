import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { FrozenProjectConfig } from '@sandforge/shared';

import {
  frozenAsCodeOf,
  frozenConfigFileOf,
  frozenConfigFromFile,
  placesNotByDefault,
} from './configFile.js';

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-frozen-config-file-'));
  made.push(dir);
  return dir;
}

function config(overrides: Partial<FrozenProjectConfig> = {}): FrozenProjectConfig {
  return { rootObject: 'Case', axes: [], edgeCases: [], ...overrides };
}

describe('placesNotByDefault', () => {
  const home = path.resolve(os.tmpdir(), 'home-of-someone');

  it('names no folder the panel and the command line both take by default', () => {
    expect(placesNotByDefault(config(), home)).toEqual({});
    expect(
      placesNotByDefault(
        config({
          sasDir: path.join(home, '.sandforge-sas'),
          datasetDir: path.join(home, '.sandforge-sas', 'dataset'),
        }),
        home,
      ),
    ).toEqual({});
  });

  it('names the sas when it is another, and the dataset only when it is not the sas’s own', () => {
    const sas = path.resolve(os.tmpdir(), 'work', 'sas');
    expect(placesNotByDefault(config({ sasDir: sas }), home)).toEqual({ sasDir: sas });
    expect(
      placesNotByDefault(config({ sasDir: sas, datasetDir: path.join(sas, 'dataset') }), home),
    ).toEqual({ sasDir: sas });
    const elsewhere = path.resolve(os.tmpdir(), 'datasets', 'case');
    expect(placesNotByDefault(config({ datasetDir: elsewhere }), home)).toEqual({
      datasetDir: elsewhere,
    });
  });
});

describe('frozenConfigFileOf', () => {
  it('names a rules file of a folder whose name starts with two dots from the root, inside', () => {
    const workspace = tempDir();
    const exported = frozenConfigFileOf(
      config({ rulesFilePath: path.join(workspace, '..rules', 'rules.json') }),
      [workspace],
    );
    expect(exported).toMatchObject({ rulesFile: { kind: 'relative', path: '..rules/rules.json' } });
  });

  it('leaves out a rules file with no folder open', () => {
    expect(
      frozenConfigFileOf(config({ rulesFilePath: path.join(tempDir(), 'rules.json') }), []),
    ).toMatchObject({ rulesFile: { kind: 'leftOut' } });
  });

  it('says where a saved configuration the schema no longer takes is wrong, and writes no file', () => {
    const exported = frozenConfigFileOf(config({ maxNodes: 5 }), []);
    expect(exported).not.toHaveProperty('text');
    expect(exported).toMatchObject({ refusals: [{ path: 'maxNodes' }] });
  });
});

describe('frozenConfigFromFile', () => {
  it('keeps a rules file given from the root of the disk as it is', () => {
    const rules = path.join(tempDir(), 'rules.json');
    const read = frozenConfigFromFile(config({ rulesFilePath: rules }) as never, null, []);
    expect(read).toEqual({ config: config({ rulesFilePath: rules }), kept: [] });
  });
});

describe('frozenAsCodeOf', () => {
  it('refuses a dataset whose manifest stamps no version', async () => {
    const dataset = tempDir();
    fs.writeFileSync(path.join(dataset, 'manifest.json'), '{"rootObject":"Case"}');
    await expect(frozenAsCodeOf(config(), dataset, undefined)).rejects.toThrow('stamps no version');
  });
});
