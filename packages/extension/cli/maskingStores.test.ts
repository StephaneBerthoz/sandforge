import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { openMasking } from '../src/test/openMasking.js';
import { fileConfigStore } from './fileConfigStore.js';
import {
  MASKING_OF_A_RESTORE,
  maskingHelp,
  maskingStoreArgsOf,
  MaskingStores,
} from './maskingStores.js';
import { RELAYED_BY_VARIABLE } from './scriptRunner.js';

const ORG = { alias: 'DEV', organizationId: '00D000000000001AAA' };
const HELD = '003000000000003AAA';

let dir: string;
let stderr: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-masking-stores-'));
  stderr = '';
  vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
    stderr += chunk;
    return true;
  }) as never);
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Error(`exit ${code}`);
  }) as never);
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** A folder of `sandforge dataops --store`, a masking of the org's contacts left open in it. */
function store(name: string, setId: string) {
  const folder = join(dir, name);
  mkdirSync(folder, { recursive: true });
  const { listed } = openMasking(fileConfigStore(join(folder, 'snapshots.json')), folder, {
    orgId: ORG.alias,
    setId,
    objectApiName: 'Contact',
    field: 'Email',
    lastId: '003000000000009AAA',
    lastActivityAt: '2026-01-01T00:00:00.000Z',
  });
  return { folder, listed };
}

describe('the other folders of maskings a line names', () => {
  it('has each masking left stopped told of what is put back, in the folder read without the flag and in every one named', async () => {
    const own = store('own', 'set-own');
    const first = store('first', 'set-first');
    const second = store('second', 'set-second');
    const unnamed = store('unnamed', 'set-unnamed');
    const args = maskingStoreArgsOf([
      '--masking-store',
      first.folder,
      '--yes',
      '--masking-store',
      second.folder,
      '--masking-store',
      first.folder,
    ]);
    const stores = new MaskingStores(args, own.folder);
    const said: string[] = [];

    const maskings = stores.on(ORG, (line) => said.push(line));
    await maskings?.before('Contact', [{ id: HELD, fields: ['Email'] }]);

    expect(await own.listed()).toEqual([HELD]);
    expect(await first.listed()).toEqual([HELD]);
    expect(await second.listed()).toEqual([HELD]);
    expect(await unnamed.listed()).toEqual([]);
    expect(said).toEqual([]);
    // The three sets are said, each with how it is taken up again.
    const lines = maskings?.lines(undefined, true).join('\n') ?? '';
    for (const id of ['set-own', 'set-first', 'set-second']) expect(lines).toContain(id);
    // Every folder read is given to a script; a person who named one is told nothing more.
    expect(stores.json()).toEqual({ maskingStores: [own.folder, first.folder, second.folder] });
    expect(stores.lines()).toEqual([]);
  });

  it('are told beside a restore, which reads those of its own store itself', async () => {
    const own = store('own', 'set-own');
    const other = store('other', 'set-other');
    const stores = new MaskingStores({ maskingStores: [other.folder] }, own.folder);

    await stores.beside(ORG, () => undefined)?.before('Contact', [{ id: HELD, fields: ['Email'] }]);

    expect(await own.listed()).toEqual([]);
    expect(await other.listed()).toEqual([HELD]);
    expect(new MaskingStores({}, own.folder).beside(ORG, () => undefined)).toBeUndefined();
  });

  it('are named in one line when none was, with the folder read, and only by an act that gives values back', () => {
    const stores = new MaskingStores({}, 'kept');

    const [line, ...more] = stores.lines(true);
    expect(more).toEqual([]);
    expect(line).toContain(`looked for in ${resolve('kept')} alone`);
    expect(line).toContain('--masking-store <folder>');
    expect(stores.lines(false)).toEqual([]);
    expect(stores.json(false)).toEqual({});
    // The same folder named is not another one.
    expect(new MaskingStores({ maskingStores: [resolve('kept')] }, 'kept').lines()).toHaveLength(1);
  });

  it('are not a flag the reader of an environment can give: the line says whose it is', () => {
    vi.stubEnv(RELAYED_BY_VARIABLE, 'sandforge env');
    expect(new MaskingStores({}, 'kept').lines()[0]).toContain(
      "this script's own --masking-store <folder>",
    );
    vi.stubEnv(RELAYED_BY_VARIABLE, 'sandforge mcp');
    expect(new MaskingStores({}, 'kept').lines()[0]).toContain('with --masking-store <folder>');
  });

  it('stop the line, exit 2, on a folder dataops keeps nothing in, or on none', () => {
    const empty = join(dir, 'empty');
    mkdirSync(empty);

    expect(() => maskingStoreArgsOf(['--masking-store', empty])).toThrow('exit 2');
    expect(stderr).toContain('is no folder sandforge dataops keeps its maskings in');
    expect(stderr).toContain('Nothing was run.');
    stderr = '';
    expect(() => maskingStoreArgsOf(['--masking-store', '--yes'])).toThrow('exit 2');
    expect(stderr).toContain('--masking-store wants a value.');
    expect(maskingStoreArgsOf(['--yes'])).toEqual({});
  });

  it('are read as they are: one that does not parse is said, and the others are told', async () => {
    const own = store('own', 'set-own');
    const torn = join(dir, 'torn');
    mkdirSync(torn);
    writeFileSync(join(torn, 'snapshots.json'), '{"backupSet:x": ');
    const said: string[] = [];

    const maskings = new MaskingStores(
      maskingStoreArgsOf(['--masking-store', torn]),
      own.folder,
    ).on(ORG, (line) => said.push(line));
    await maskings?.before('Contact', [{ id: HELD, fields: ['Email'] }]);

    expect(await own.listed()).toEqual([HELD]);
    expect(said).toEqual([
      expect.stringContaining(`The maskings kept in ${torn} could not be read`),
    ]);
  });

  it('are told of in the help of a removal and of a restore, on lines a terminal shows whole', () => {
    for (const help of [
      maskingHelp('the removal'),
      maskingHelp('the restore', MASKING_OF_A_RESTORE),
    ]) {
      expect(help).toMatch(/^ {2}--masking-store <dir>\n {25}a folder sandforge dataops keeps/);
      expect(help.endsWith('\n')).toBe(true);
      for (const line of help.split('\n')) expect(line.length).toBeLessThanOrEqual(82);
    }
  });
});
