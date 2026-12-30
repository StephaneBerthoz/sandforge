import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SasPathGuard } from './SasPathGuard.js';
import { SasReferenceIdMappingStore } from './SasReferenceIdMappingStore.js';
import { organizationIdOfSasKey, orgsOfSasKeys, sasOrgKeyOf } from './sasOrgKey.js';

const guard = new SasPathGuard(path.join(os.tmpdir(), 'no-repository-here'));
/** The Id a sandbox was registered with, and the one it answers with since its refresh. */
const REGISTERED = '00D000000000001AAA';
const NOW = '00D000000000002AAA';
const OTHER = '00D000000000003AAA';

describe('sasOrgKeyOf — the files that hold the loads into an org', () => {
  let sas: string;
  beforeEach(() => {
    sas = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-sas-key-'));
  });
  afterEach(() => fs.rmSync(sas, { recursive: true, force: true }));

  /** A load kept under `key`, into the org that answered as `organizationId`, `at` a second. */
  async function loaded(key: string, organizationId: string | undefined, at = 1): Promise<void> {
    const store = new SasReferenceIdMappingStore(sas, { guard, orgId: key, organizationId });
    await store.persist(new Map([['Account-1', '001000000000001AAA']]), {
      created: [{ objectApiName: 'Account', referenceIds: ['Account-1'] }],
      startedAt: new Date('2026-11-12T09:00:00.000Z'),
      earlier: { settled: [] },
    });
    fs.utimesSync(store.filePath, at, at);
  }

  it('are its own while no other names it', async () => {
    expect(sasOrgKeyOf(sas, REGISTERED, NOW, guard)).toBe(REGISTERED);
    expect(sasOrgKeyOf(path.join(sas, 'absent'), REGISTERED, NOW, guard)).toBe(REGISTERED);
    await loaded(OTHER, OTHER);
    expect(sasOrgKeyOf(sas, REGISTERED, NOW, guard)).toBe(REGISTERED);
  });

  it('are those of the page for a command line, and those of a command line for the page', async () => {
    await loaded(REGISTERED, NOW);
    expect(sasOrgKeyOf(sas, NOW, NOW, guard)).toBe(REGISTERED);
    // The 15 characters of an Id name the same org.
    expect(sasOrgKeyOf(sas, NOW, NOW.slice(0, 15), guard)).toBe(REGISTERED);

    fs.rmSync(path.join(sas, `referenceid-mapping.${REGISTERED}.json`));
    await loaded(NOW, NOW);
    expect(sasOrgKeyOf(sas, REGISTERED, NOW, guard)).toBe(NOW);
  });

  it('are its own whenever they are of the org it is now, or do not say of which', async () => {
    await loaded(NOW, NOW, 9);
    await loaded(REGISTERED, NOW, 1);
    expect(sasOrgKeyOf(sas, REGISTERED, NOW, guard)).toBe(REGISTERED);
    await loaded(REGISTERED, undefined, 1);
    expect(sasOrgKeyOf(sas, REGISTERED, NOW, guard)).toBe(REGISTERED);
    expect(sasOrgKeyOf(sas, REGISTERED, undefined, guard)).toBe(REGISTERED);
  });

  it('are not its own once these are of the org a refresh replaced, and others of the one it is', async () => {
    await loaded(REGISTERED, REGISTERED, 9);
    expect(sasOrgKeyOf(sas, REGISTERED, NOW, guard)).toBe(REGISTERED);
    await loaded(NOW, NOW, 1);
    expect(sasOrgKeyOf(sas, REGISTERED, NOW, guard)).toBe(NOW);
  });

  it('are found by the journal of a load killed before its mapping was written', () => {
    const line = {
      journal: { startedAt: '2026-11-12T09:00:00.000Z', pid: 1, organizationId: NOW },
    };
    fs.writeFileSync(
      path.join(sas, `referenceid-mapping.${REGISTERED}.load-1763000000000.ndjson`),
      `${JSON.stringify(line)}\n`,
    );
    expect(sasOrgKeyOf(sas, NOW, NOW, guard)).toBe(REGISTERED);
    expect(organizationIdOfSasKey(sas, REGISTERED, guard)).toBe(NOW);
    expect(organizationIdOfSasKey(sas, NOW, guard)).toBeUndefined();
  });

  it('are the one file of before, for the org it names', () => {
    fs.writeFileSync(
      path.join(sas, 'referenceid-mapping.json'),
      JSON.stringify({ version: 1, orgId: REGISTERED, organizationId: NOW, mapping: {} }),
    );
    expect(sasOrgKeyOf(sas, NOW, NOW, guard)).toBe(REGISTERED);
  });

  it('give the reader their loads under the id it knows the org by', async () => {
    await loaded(REGISTERED, NOW);
    const store = new SasReferenceIdMappingStore(sas, {
      guard,
      orgId: sasOrgKeyOf(sas, NOW, NOW, guard),
      toldAs: NOW,
      organizationId: NOW,
    });
    expect(await store.recorded()).toMatchObject({ orgId: NOW });
    expect(await store.isStale()).toBe(false);
  });

  it('are told of each registered org they hold the loads of, and of none once left behind', async () => {
    await loaded(REGISTERED, REGISTERED);
    await loaded(NOW, NOW);
    await loaded(OTHER, OTHER);
    const orgsOf = orgsOfSasKeys(sas, [{ id: REGISTERED, organizationId: NOW }], guard);
    expect(orgsOf(NOW)).toEqual([REGISTERED]);
    // What it held before its refresh went with it.
    expect(orgsOf(REGISTERED)).toEqual([]);
    // Of an org not registered here, the key says as much as there is.
    expect(orgsOf(OTHER)).toEqual([OTHER]);

    // One sandbox registered twice, before its refresh and since, is two entries.
    const twice = orgsOfSasKeys(
      sas,
      [
        { id: REGISTERED, organizationId: NOW },
        { id: NOW, organizationId: NOW },
      ],
      guard,
    );
    expect(twice(NOW)).toEqual([REGISTERED, NOW]);
  });
});
