import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { SasPathGuard, findRepoRoot } from './SasPathGuard.js';
import { writeCountingContract, type CountingContract } from './CountingContract.js';
import { buildFrozenManifest, parseManifest, serializeManifest } from './manifest.js';
import { PostLoadVerifier, type PostLoadVerifyOptions } from './PostLoadVerifier.js';
import type { FrozenDataset } from './types.js';
import { MOST_WIRE_CHARS, wireLength } from '../../test/sampleSourceOrg.js';

const repoRoot = findRepoRoot(process.cwd());
const guard = new SasPathGuard(repoRoot);
const tmpDirs: string[] = [];

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-verifier-test-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop() as string, { recursive: true, force: true });
  }
});

function writeContract(sasDir: string, objects: CountingContract['objects']): string {
  return writeCountingContract(guard, sasDir, {
    version: 1,
    orgId: '00D-target',
    datasetVersion: '1.0.0',
    writtenAt: '2026-02-01T10:00:00.000Z',
    objects,
  });
}

const ACCOUNT_CONTRACT = {
  Account: { fromFiles: 2, exclusionReasons: {}, excluded: 0, added: 0, expected: 2 },
  Contact: {
    fromFiles: 3,
    exclusionReasons: { 'duplicate-skipped': 1 },
    excluded: 1,
    added: 0,
    expected: 2,
  },
};

/** Refuse, as the platform does, an alias given to a plain field: only a grouped query takes one. */
function refuseAFieldAlias(soql: string): void {
  const select = /^SELECT (.+?) FROM /.exec(soql)?.[1] ?? '';
  const aliased = select.split(',').some((column) => /^\s*[\w.]+\s+\w+\s*$/.test(column));
  if (aliased && !soql.includes('GROUP BY')) {
    throw new Error('MALFORMED_QUERY: only aggregate expressions use field aliasing');
  }
}

/** Query mock routing on the SOQL text, with per-SOQL response sequences. */
function makeQuery(
  routes: Array<{ match: string; responses: Array<Array<Record<string, unknown>>> }>,
): (orgId: string, soql: string) => Promise<Array<Record<string, unknown>>> {
  return vi.fn(async (_org: string, soql: string) => {
    refuseAFieldAlias(soql);
    for (const route of routes) {
      if (soql.includes(route.match)) {
        return route.responses.length > 1
          ? (route.responses.shift() as Array<Record<string, unknown>>)
          : route.responses[0];
      }
    }
    return [];
  });
}

function makeOptions(
  contractPath: string,
  query: (orgId: string, soql: string) => Promise<Array<Record<string, unknown>>>,
  overrides?: Partial<PostLoadVerifyOptions>,
): {
  deps: {
    orgAccess: {
      query: typeof query;
      count: (orgId: string, soql: string) => Promise<number>;
    };
    sasGuard: SasPathGuard;
  };
  options: PostLoadVerifyOptions;
} {
  // A count answers with a size; the routes give it as a `cnt` row.
  const count = vi.fn(async (orgId: string, soql: string) =>
    Number((await query(orgId, soql))[0]?.cnt ?? 0),
  );
  return {
    deps: { orgAccess: { query, count }, sasGuard: guard },
    options: {
      orgId: '00D-target',
      contractPath,
      measurementIntervalMs: 0,
      sleep: vi.fn(async () => {}),
      now: () => new Date('2026-02-01T12:00:00.000Z'),
      ...overrides,
    },
  };
}

describe('PostLoadVerifier — counts vs contract', () => {
  it('passes when every object count matches the contract (files minus exclusions)', async () => {
    const sasDir = makeTmpDir();
    const contractPath = writeContract(sasDir, ACCOUNT_CONTRACT);
    const query = makeQuery([
      { match: 'FROM Account', responses: [[{ cnt: 2 }]] },
      { match: 'FROM Contact', responses: [[{ cnt: 2 }]] },
    ]);
    const { deps, options } = makeOptions(contractPath, query);

    const verdict = await new PostLoadVerifier(deps).verify(options);

    expect(verdict.status).toBe('passed');
    expect(verdict.attempts).toBe(2); // two identical measurements then stop
    expect(verdict.checks.find((c) => c.name === 'counts')?.passed).toBe(true);
    expect(verdict.checks.find((c) => c.name === 'stability')?.passed).toBe(true);
    expect(options.sleep).toHaveBeenCalledTimes(1);
  });

  it('counts with COUNT(), which every object takes', async () => {
    // `COUNT(Id)` comes back as a row, but FeedItem refuses it: "field Id
    // does not support aggregate operator COUNT". Run for real, that one
    // object took the whole verification down.
    const sasDir = makeTmpDir();
    const contractPath = writeContract(sasDir, {
      FeedItem: { fromFiles: 1, exclusionReasons: {}, excluded: 0, added: 0, expected: 1 },
    });
    const query = makeQuery([{ match: 'FROM FeedItem', responses: [[{ cnt: 1 }]] }]);
    const { deps, options } = makeOptions(contractPath, query);

    const verdict = await new PostLoadVerifier(deps).verify(options);

    expect(deps.orgAccess.count).toHaveBeenCalledWith('00D-target', 'SELECT COUNT() FROM FeedItem');
    expect(verdict.checks.find((c) => c.name === 'counts')?.passed).toBe(true);
  });

  it('counts the records the load wrote, not everything the org holds', async () => {
    // Run for real against a sandbox that already had data: 202 accounts in
    // the org, one written by the load, and a count over the whole object
    // reported a mismatch that no load could ever have avoided.
    const sasDir = makeTmpDir();
    const contractPath = writeContract(sasDir, {
      Account: { fromFiles: 1, exclusionReasons: {}, excluded: 0, added: 0, expected: 1 },
      Contact: { fromFiles: 1, exclusionReasons: {}, excluded: 0, added: 1, expected: 2 },
    });
    const query = makeQuery([]);
    const { deps, options } = makeOptions(contractPath, query, {
      mapping: new Map([
        ['Account-000001', '001000000000001AAA'],
        ['Contact-000001', '003000000000001AAA'],
        ['placeholder:Contact:Case.ContactId', '003000000000002AAA'],
      ]),
    });
    deps.orgAccess.count = vi.fn(async (_org: string, soql: string) => {
      if (!soql.includes('WHERE Id IN')) return 202;
      return (soql.match(/'[0-9A-Za-z]{18}'/g) ?? []).length;
    });

    const verdict = await new PostLoadVerifier(deps).verify(options);

    expect(verdict.checks.find((c) => c.name === 'counts')?.passed).toBe(true);
    expect(deps.orgAccess.count).toHaveBeenCalledWith(
      '00D-target',
      "SELECT COUNT() FROM Contact WHERE Id IN ('003000000000001AAA', '003000000000002AAA')",
    );
  });

  it('fails and lists the mismatch when a count diverges', async () => {
    const sasDir = makeTmpDir();
    const contractPath = writeContract(sasDir, ACCOUNT_CONTRACT);
    const query = makeQuery([
      { match: 'FROM Account', responses: [[{ cnt: 2 }]] },
      { match: 'FROM Contact', responses: [[{ cnt: 1 }]] }, // expected 2
    ]);
    const { deps, options } = makeOptions(contractPath, query);

    const verdict = await new PostLoadVerifier(deps).verify(options);

    expect(verdict.status).toBe('failed');
    const counts = verdict.checks.find((c) => c.name === 'counts');
    expect(counts?.passed).toBe(false);
    expect(counts?.detail).toContain('Contact: expected 2, got 1');
  });
});

describe('PostLoadVerifier — link integrity', () => {
  it('detects orphans of the mandatory lookups of the graph', async () => {
    const sasDir = makeTmpDir();
    const contractPath = writeContract(sasDir, ACCOUNT_CONTRACT);
    const query = makeQuery([
      { match: 'COUNT()', responses: [[{ cnt: 2 }]] },
      { match: 'FROM Contact WHERE AccountId = null', responses: [[{ Id: '003ORPHAN1' }]] },
    ]);
    const { deps, options } = makeOptions(contractPath, query, {
      mandatoryLookups: { Contact: ['AccountId'] },
    });

    const verdict = await new PostLoadVerifier(deps).verify(options);

    expect(verdict.status).toBe('failed');
    const orphans = verdict.checks.find((c) => c.name === 'orphans');
    expect(orphans?.passed).toBe(false);
    expect(orphans?.detail).toContain('Contact.AccountId');
    expect(orphans?.detail).toContain('003ORPHAN1');
  });

  it('takes for no orphan a record the load wrote without the lookup the target refused it on', async () => {
    // The target refused the contact on its account, a rule of its own, and
    // took it once written again without it: loaded, the lookup empty on
    // purpose, and said so by the load report.
    const sasDir = makeTmpDir();
    const contractPath = writeContract(sasDir, {
      Contact: {
        fromFiles: 2,
        exclusionReasons: {},
        excluded: 0,
        added: 0,
        expected: 2,
        writtenWithout: { AccountId: ['Contact-000002'] },
      },
    });
    const query = vi.fn(async (_org: string, soql: string) =>
      soql.includes('AccountId = null') && soql.includes("'003000000000002AAA'")
        ? [{ Id: '003000000000002AAA' }]
        : [],
    );
    const { deps, options } = makeOptions(contractPath, query, {
      mandatoryLookups: { Contact: ['AccountId'] },
      mapping: new Map([
        ['Contact-000001', '003000000000001AAA'],
        ['Contact-000002', '003000000000002AAA'],
      ]),
    });
    deps.orgAccess.count = vi.fn(async () => 2);

    const verdict = await new PostLoadVerifier(deps).verify(options);

    expect(verdict.checks.find((c) => c.name === 'orphans')).toEqual({
      name: 'orphans',
      passed: true,
      detail: 'No orphans on the mandatory lookups of the graph',
    });
    // The others it wrote are still judged.
    expect(query).toHaveBeenCalledWith(
      '00D-target',
      "SELECT Id FROM Contact WHERE AccountId = null AND Id IN ('003000000000001AAA') ORDER BY Id LIMIT 10",
    );
    expect(verdict.status).toBe('passed');
  });

  it('looks for no orphan on a mandatory lookup the project leaves out of its dataset, and says so', async () => {
    const contractPath = writeContract(makeTmpDir(), ACCOUNT_CONTRACT);
    const orphans = async (overrides: Partial<PostLoadVerifyOptions>) => {
      const query = makeQuery([
        { match: 'AccountId = null', responses: [[{ Id: '003ORPHAN1' }]] },
        { match: '', responses: [[{ cnt: 2 }]] },
      ]);
      const { deps, options } = makeOptions(contractPath, query, {
        mandatoryLookups: { Contact: ['AccountId'] },
        excludedFields: { Contact: ['AccountId'] },
        ...overrides,
      });
      const verdict = await new PostLoadVerifier(deps).verify(options);
      return verdict.checks.find((c) => c.name === 'orphans');
    };

    expect(await orphans({})).toEqual({
      name: 'orphans',
      passed: true,
      detail:
        'No orphans on the mandatory lookups of the graph; not looked for, excludedFields ' +
        'leaving it out of the dataset: Contact.AccountId',
    });
    // A dataset extracted before the field was left out holds it: judged.
    const dataset = {
      objects: [
        {
          objectApiName: 'Contact',
          records: [{ referenceId: 'Contact-000001', fields: { AccountId: 'Account-000001' } }],
        },
      ],
    } as unknown as NonNullable<PostLoadVerifyOptions['dataset']>;
    expect(await orphans({ dataset })).toMatchObject({ passed: false });
  });

  it('passes orphans when no mandatory lookup is null', async () => {
    const sasDir = makeTmpDir();
    const contractPath = writeContract(sasDir, ACCOUNT_CONTRACT);
    const query = makeQuery([{ match: 'COUNT()', responses: [[{ cnt: 2 }]] }]);
    const { deps, options } = makeOptions(contractPath, query, {
      mandatoryLookups: { Contact: ['AccountId'] },
    });

    const verdict = await new PostLoadVerifier(deps).verify(options);
    expect(verdict.checks.find((c) => c.name === 'orphans')?.passed).toBe(true);
  });

  it('passes each person account that holds the contact the load linked, as sidecar and mapping name them', async () => {
    const sasDir = makeTmpDir();
    const contractPath = writeContract(sasDir, ACCOUNT_CONTRACT);
    const dataset: FrozenDataset = {
      datasetVersion: '1.0.0',
      objects: [],
      recordTypes: {},
      personContactSidecar: [
        { accountReferenceId: 'Account-000001', contactReferenceId: 'Contact-000001' },
      ],
    };
    const mapping = new Map([
      ['Account-000001', '001REAL-ACC'],
      ['Contact-000001', '003REAL-CON'],
    ]);
    const query = makeQuery([
      { match: 'COUNT()', responses: [[{ cnt: 2 }]] },
      {
        match: 'PersonContactId FROM Account',
        responses: [[{ Id: '001REAL-ACC', PersonContactId: '003REAL-CON' }]],
      },
    ]);
    const { deps, options } = makeOptions(contractPath, query, { dataset, mapping });

    const verdict = await new PostLoadVerifier(deps).verify(options);

    expect(verdict.status).toBe('passed');
    expect(verdict.checks.find((c) => c.name === 'personcontact')?.detail).toBe(
      'All 1 person account(s) hold the contact the load linked',
    );
  });

  it('fails a person account that does not hold the contact the mapping names', async () => {
    const sasDir = makeTmpDir();
    const contractPath = writeContract(sasDir, ACCOUNT_CONTRACT);
    const dataset: FrozenDataset = {
      datasetVersion: '1.0.0',
      objects: [],
      recordTypes: {},
      personContactSidecar: [
        { accountReferenceId: 'Account-000001', contactReferenceId: 'Contact-000001' },
      ],
    };
    const mapping = new Map([
      ['Account-000001', '001REAL-ACC'],
      ['Contact-000001', '003REAL-CON'],
    ]);
    const query = makeQuery([
      { match: 'COUNT()', responses: [[{ cnt: 2 }]] },
      {
        match: 'PersonContactId FROM Account',
        // The platform's contact, beside the copy the mapping names: what a
        // load that sent the contact on its own left.
        responses: [[{ Id: '001REAL-ACC', PersonContactId: '003REAL-PLATFORM' }]],
      },
    ]);
    const { deps, options } = makeOptions(contractPath, query, { dataset, mapping });

    const verdict = await new PostLoadVerifier(deps).verify(options);

    expect(verdict.status).toBe('failed');
    const check = verdict.checks.find((c) => c.name === 'personcontact');
    expect(check?.passed).toBe(false);
    expect(check?.detail).toContain('Account-000001');
  });

  it('judges only the accounts the target holds as person accounts: a business account took the contact as one of its own', async () => {
    // The load sent the second account's contact as a contact of that
    // account, which the counts check; the third account was not loaded, and
    // its link is none of the target's.
    const sasDir = makeTmpDir();
    const contractPath = writeContract(sasDir, ACCOUNT_CONTRACT);
    const dataset: FrozenDataset = {
      datasetVersion: '1.0.0',
      objects: [],
      recordTypes: {},
      personContactSidecar: [
        { accountReferenceId: 'Account-000001', contactReferenceId: 'Contact-000001' },
        { accountReferenceId: 'Account-000002', contactReferenceId: 'Contact-000002' },
        { accountReferenceId: 'Account-000003', contactReferenceId: 'Contact-000003' },
      ],
    };
    const mapping = new Map([
      ['Account-000001', '001REAL-ACC'],
      ['Contact-000001', '003REAL-CON'],
      ['Account-000002', '001REAL-BIZ'],
      ['Contact-000002', '003REAL-OWN'],
    ]);
    const query = makeQuery([
      { match: 'COUNT()', responses: [[{ cnt: 2 }]] },
      {
        match: 'PersonContactId FROM Account',
        responses: [
          [
            { Id: '001REAL-ACC', PersonContactId: '003REAL-CON' },
            { Id: '001REAL-BIZ', PersonContactId: null },
          ],
        ],
      },
    ]);
    const { deps, options } = makeOptions(contractPath, query, { dataset, mapping });

    const verdict = await new PostLoadVerifier(deps).verify(options);

    expect(verdict.checks.find((c) => c.name === 'personcontact')).toEqual({
      name: 'personcontact',
      passed: true,
      detail: 'All 1 person account(s) hold the contact the load linked',
    });
  });

  it('asks a target whose describe has no person accounts nothing of their contacts', async () => {
    // The query names a field such a target does not have: asked, it refuses
    // the whole verification.
    const sasDir = makeTmpDir();
    const contractPath = writeContract(sasDir, ACCOUNT_CONTRACT);
    const dataset: FrozenDataset = {
      datasetVersion: '1.0.0',
      objects: [],
      recordTypes: {},
      personContactSidecar: [
        { accountReferenceId: 'Account-000001', contactReferenceId: 'Contact-000001' },
      ],
    };
    const mapping = new Map([
      ['Account-000001', '001REAL-BIZ'],
      ['Contact-000001', '003REAL-OWN'],
    ]);
    const asked: string[] = [];
    const query = vi.fn(async (_org: string, soql: string) => {
      asked.push(soql);
      if (soql.includes('PersonContactId')) {
        throw new Error("INVALID_FIELD: No such column 'PersonContactId' on entity 'Account'");
      }
      return soql.includes('COUNT()') ? [{ cnt: 2 }] : [];
    });
    const { deps, options } = makeOptions(contractPath, query, { dataset, mapping });
    const describe = vi.fn(async () => ({
      name: 'Account',
      fields: [
        {
          name: 'Name',
          type: 'string',
          createable: true,
          nillable: false,
          defaultedOnCreate: false,
        },
      ],
    }));

    const verdict = await new PostLoadVerifier({
      ...deps,
      orgAccess: { ...deps.orgAccess, describe },
    }).verify(options);

    expect(asked.filter((soql) => soql.includes('PersonContactId'))).toEqual([]);
    expect(verdict.checks.find((c) => c.name === 'personcontact')).toEqual({
      name: 'personcontact',
      passed: true,
      detail: 'All 0 person account(s) hold the contact the load linked',
    });
    // Asked once for the whole verification, whatever its measurements.
    expect(describe).toHaveBeenCalledTimes(1);
  });
});

describe('PostLoadVerifier — presence by key', () => {
  it('lists ExternalId keys of the shared referential missing from the org', async () => {
    const sasDir = makeTmpDir();
    const contractPath = writeContract(sasDir, ACCOUNT_CONTRACT);
    const dataset: FrozenDataset = {
      datasetVersion: '1.0.0',
      objects: [
        {
          objectApiName: 'Account',
          records: [
            { referenceId: 'Account-000001', fields: { ExternalId__c: 'ACC-1' } },
            { referenceId: 'Account-000002', fields: { ExternalId__c: 'ACC-2' } },
          ],
        },
      ],
      recordTypes: {},
      personContactSidecar: [],
    };
    const query = makeQuery([
      { match: 'COUNT()', responses: [[{ cnt: 2 }]] },
      { match: 'ExternalId__c FROM Account', responses: [[{ ExternalId__c: 'ACC-1' }]] }, // ACC-2 missing
    ]);
    const { deps, options } = makeOptions(contractPath, query, {
      dataset,
      presenceKeys: { Account: 'ExternalId__c' },
    });

    const verdict = await new PostLoadVerifier(deps).verify(options);

    expect(verdict.status).toBe('failed');
    const presence = verdict.checks.find((c) => c.name === 'presence');
    expect(presence?.passed).toBe(false);
    expect(presence?.detail).toContain('ACC-2');
  });

  it('asks for a key held as a number, and lists the one the org lacks', async () => {
    const sasDir = makeTmpDir();
    const contractPath = writeContract(sasDir, ACCOUNT_CONTRACT);
    const dataset: FrozenDataset = {
      datasetVersion: '1.0.0',
      objects: [
        {
          objectApiName: 'Account',
          records: [
            { referenceId: 'Account-000001', fields: { CustomerNumber__c: 1001 } },
            // Past what a statement takes bare: written with its decimal.
            { referenceId: 'Account-000002', fields: { CustomerNumber__c: 900_000_000_001 } },
          ],
        },
      ],
      recordTypes: {},
      personContactSidecar: [],
    };
    const query = makeQuery([
      { match: 'COUNT()', responses: [[{ cnt: 2 }]] },
      { match: 'CustomerNumber__c FROM Account', responses: [[{ CustomerNumber__c: 1001 }]] },
    ]);
    const { deps, options } = makeOptions(contractPath, query, {
      dataset,
      presenceKeys: { Account: 'CustomerNumber__c' },
    });

    const verdict = await new PostLoadVerifier(deps).verify(options);

    expect(query).toHaveBeenCalledWith(
      '00D-target',
      'SELECT CustomerNumber__c FROM Account WHERE CustomerNumber__c IN (1001, 900000000001.0)',
    );
    expect(verdict.checks.find((c) => c.name === 'presence')).toEqual({
      name: 'presence',
      passed: false,
      detail: 'Missing keys — Account: 900000000001',
    });
    expect(verdict.objects.find((o) => o.objectApiName === 'Account')?.missingKeys).toBe(1);
  });

  it('does not miss the key of a record the load wrote without it, the target having refused it there', async () => {
    const sasDir = makeTmpDir();
    const contractPath = writeContract(sasDir, {
      Account: {
        fromFiles: 2,
        exclusionReasons: {},
        excluded: 0,
        added: 0,
        expected: 2,
        writtenWithout: { ExternalId__c: ['Account-000002'] },
      },
    });
    const dataset: FrozenDataset = {
      datasetVersion: '1.0.0',
      objects: [
        {
          objectApiName: 'Account',
          records: [
            { referenceId: 'Account-000001', fields: { ExternalId__c: 'ACC-1' } },
            { referenceId: 'Account-000002', fields: { ExternalId__c: 'ACC-2' } },
          ],
        },
      ],
      recordTypes: {},
      personContactSidecar: [],
    };
    const query = makeQuery([
      { match: 'COUNT()', responses: [[{ cnt: 2 }]] },
      { match: 'ExternalId__c FROM Account', responses: [[{ ExternalId__c: 'ACC-1' }]] },
    ]);
    const { deps, options } = makeOptions(contractPath, query, {
      dataset,
      presenceKeys: { Account: 'ExternalId__c' },
    });

    const verdict = await new PostLoadVerifier(deps).verify(options);

    expect(verdict.checks.find((c) => c.name === 'presence')).toEqual({
      name: 'presence',
      passed: true,
      detail: 'All referential keys present in the org',
    });
    expect(query).toHaveBeenCalledWith(
      '00D-target',
      "SELECT ExternalId__c FROM Account WHERE ExternalId__c IN ('ACC-1')",
    );
  });
});

describe('PostLoadVerifier — without the dataset it loaded', () => {
  it('says in the verdict, as its presence check, what it could not check and why', async () => {
    // Said on a progress line alone, which the command line drops, a
    // verification of a dataset extracted again since read "passed" with its
    // presence keys silently unchecked.
    const sasDir = makeTmpDir();
    const contractPath = writeContract(sasDir, ACCOUNT_CONTRACT);
    const query = makeQuery([{ match: 'COUNT()', responses: [[{ cnt: 2 }]] }]);
    const said: string[] = [];
    const { deps, options } = makeOptions(contractPath, query, {
      presenceKeys: { Account: 'ExternalId__c' },
      datasetNotChecked: {
        presence: 'Not checked: the dataset was extracted again since this load.',
      },
      onProgress: ({ message }) => said.push(message),
    });

    const verdict = await new PostLoadVerifier(deps).verify(options);

    // The status, and the exit code it gives, are of the checks made; the one
    // that was not is neither passed nor failed, and says so beside its
    // `passed`, which a reader that does not know it reads as before.
    expect(verdict.status).toBe('passed');
    expect(verdict.checks.find((c) => c.name === 'presence')).toEqual({
      name: 'presence',
      passed: true,
      notChecked: true,
      detail: 'Not checked: the dataset was extracted again since this load.',
    });
    expect(verdict.checks.filter((c) => c.notChecked).map((c) => c.name)).toEqual(['presence']);
    expect(said.at(-1)).toBe('Post-load verification: not fully checked (2 measurement(s))');
    expect(vi.mocked(query).mock.calls.some(([, soql]) => soql.includes('ExternalId__c'))).toBe(
      false,
    );
  });

  it.each([
    ['none, of a load with neither presence keys nor person accounts', {}, false, []],
    ['the person accounts of a load that linked some', {}, true, ['personcontact']],
    [
      'both of a load that has both',
      { Account: 'ExternalId__c' },
      true,
      ['personcontact', 'presence'],
    ],
  ])(
    'says not made only the checks the dataset would have made: %s',
    async (_what, presenceKeys, linked, names) => {
      const contractPath = writeContract(makeTmpDir(), ACCOUNT_CONTRACT);
      const query = makeQuery([{ match: 'COUNT()', responses: [[{ cnt: 2 }]] }]);
      const said: string[] = [];
      const { deps, options } = makeOptions(contractPath, query, {
        presenceKeys,
        datasetNotChecked: {
          presence: 'Not checked: no presence key.',
          ...(linked ? { personAccounts: 'Not checked: no person account.' } : {}),
        },
        onProgress: ({ message }) => said.push(message),
      });

      const { checks, status } = await new PostLoadVerifier(deps).verify(options);

      expect(status).toBe('passed');
      expect(checks.filter((c) => c.notChecked).map((c) => c.name)).toEqual(names);
      expect(checks.find((c) => c.name === 'personcontact')?.detail).toBe(
        linked ? 'Not checked: no person account.' : undefined,
      );
      expect(said.at(-1)?.includes('not fully checked')).toBe(names.length > 0);
    },
  );
});

describe('PostLoadVerifier — presence by key of part of the dataset', () => {
  it('asks a pilot for the keys of the records it loaded, not for those of the whole dataset', async () => {
    const contractPath = writeContract(makeTmpDir(), {
      Account: { fromFiles: 1, exclusionReasons: {}, excluded: 0, added: 0, expected: 1 },
    });
    const query = makeQuery([
      { match: 'COUNT()', responses: [[{ cnt: 1 }]] },
      { match: 'ExternalId__c FROM Account', responses: [[{ ExternalId__c: 'ACC-1' }]] },
    ]);
    const { deps, options } = makeOptions(contractPath, query, {
      dataset: {
        datasetVersion: '1.0.0',
        objects: [
          {
            objectApiName: 'Account',
            records: [
              { referenceId: 'Account-000001', fields: { ExternalId__c: 'ACC-1' } },
              { referenceId: 'Account-000002', fields: { ExternalId__c: 'ACC-2' } },
            ],
          },
        ],
        recordTypes: {},
        personContactSidecar: [],
      },
      mapping: new Map([['Account-000001', '001000000000001AAA']]),
      presenceKeys: { Account: 'ExternalId__c' },
    });

    const verdict = await new PostLoadVerifier(deps).verify(options);

    expect(verdict.status).toBe('passed');
    expect(query).toHaveBeenCalledWith(
      '00D-target',
      "SELECT ExternalId__c FROM Account WHERE ExternalId__c IN ('ACC-1')",
    );
  });
});

describe('PostLoadVerifier — a load of thousands of records', () => {
  it('reads the person accounts and the keys of 1 500 records in statements the target takes', async () => {
    // A statement naming every one of them made a URL past what an org holds,
    // refused with a 431, and the verification of a replay of a whole org
    // failed for want of a read.
    const size = 1_500;
    const sasDir = makeTmpDir();
    const contractPath = writeContract(sasDir, {
      Account: { fromFiles: size, exclusionReasons: {}, excluded: 0, added: 0, expected: size },
    });
    const ref = (object: string, n: number): string => `${object}-${String(n).padStart(6, '0')}`;
    const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
    const numbers = Array.from({ length: size }, (_, n) => n + 1);
    const dataset: FrozenDataset = {
      datasetVersion: '1.0.0',
      objects: [
        {
          objectApiName: 'Account',
          records: numbers.map((n) => ({
            referenceId: ref('Account', n),
            fields: { ExternalId__c: `ACCOUNT-KEY-${String(n).padStart(6, '0')}` },
          })),
        },
      ],
      recordTypes: {},
      personContactSidecar: numbers.map((n) => ({
        accountReferenceId: ref('Account', n),
        contactReferenceId: ref('Contact', n),
      })),
    };
    const mapping = new Map(
      numbers.flatMap((n) => [
        [ref('Account', n), id('001', n)],
        [ref('Contact', n), id('003', n)],
      ]),
    );
    const asked: string[] = [];
    const query = vi.fn(async (_org: string, soql: string) => {
      asked.push(soql);
      refuseAFieldAlias(soql);
      if (wireLength(soql) > MOST_WIRE_CHARS) {
        throw Object.assign(new Error('Request Header Fields Too Large'), {
          name: 'ERROR_HTTP_431',
          errorCode: 'ERROR_HTTP_431',
        });
      }
      const named = [...soql.matchAll(/'([^']+)'/g)].map(([, value]) => value);
      // A count is bounded to the records the load wrote, the ids it names.
      if (soql.includes('COUNT()')) return [{ cnt: named.length }];
      if (soql.includes('PersonContactId FROM Account')) {
        return named.map((account) => ({
          Id: account,
          PersonContactId: `003${account.slice(3)}`,
        }));
      }
      if (soql.includes('ExternalId__c FROM Account')) {
        return named.map((key) => ({ ExternalId__c: key }));
      }
      return [];
    });
    const { deps, options } = makeOptions(contractPath, query, {
      dataset,
      mapping,
      presenceKeys: { Account: 'ExternalId__c' },
    });

    const verdict = await new PostLoadVerifier(deps).verify(options);

    expect(verdict.status).toBe('passed');
    expect(verdict.checks.find((c) => c.name === 'personcontact')?.detail).toBe(
      `All ${size} person account(s) hold the contact the load linked`,
    );
    expect(verdict.checks.find((c) => c.name === 'presence')?.passed).toBe(true);
    expect(asked.filter((soql) => wireLength(soql) > MOST_WIRE_CHARS)).toEqual([]);
  });
});

describe('PostLoadVerifier — robustness (transient inconsistent reads)', () => {
  it('returns the explicit unstable verdict when no two measurements match', async () => {
    const sasDir = makeTmpDir();
    const contractPath = writeContract(sasDir, {
      Account: { fromFiles: 1, exclusionReasons: {}, excluded: 0, added: 0, expected: 1 },
    });
    // Each measurement reads a DIFFERENT count: 1, then 2, then 3.
    const query = makeQuery([
      { match: 'COUNT()', responses: [[{ cnt: 1 }], [{ cnt: 2 }], [{ cnt: 3 }]] },
    ]);
    const sleep = vi.fn(async () => {});
    const { deps, options } = makeOptions(contractPath, query, { sleep });

    const verdict = await new PostLoadVerifier(deps).verify(options);

    expect(verdict.status).toBe('unstable');
    expect(verdict.attempts).toBe(3); // max attempts reached
    expect(sleep).toHaveBeenCalledTimes(2);
    const stability = verdict.checks.find((c) => c.name === 'stability');
    expect(stability?.passed).toBe(false);
    expect(stability?.detail).toContain('transiently inconsistent');
  });

  it('accepts the third measurement when it repeats the second', async () => {
    const sasDir = makeTmpDir();
    const contractPath = writeContract(sasDir, {
      Account: { fromFiles: 1, exclusionReasons: {}, excluded: 0, added: 0, expected: 1 },
    });
    // 1 (transient), then 1… wait: 1st reads stale 0, 2nd and 3rd read 1.
    const query = makeQuery([{ match: 'COUNT()', responses: [[{ cnt: 0 }], [{ cnt: 1 }]] }]);
    const { deps, options } = makeOptions(contractPath, query);

    const verdict = await new PostLoadVerifier(deps).verify(options);

    expect(verdict.status).toBe('passed');
    expect(verdict.attempts).toBe(3);
  });
});

describe('PostLoadVerifier — manifest consignation', () => {
  function writeManifest(sasDir: string): string {
    const manifest = buildFrozenManifest({
      version: '1.0.0',
      source: { orgId: '00D-source', decisionDate: '2026-01-15T00:00:00.000Z' },
      saltFingerprint: 'abcdef012345',
      rulesVersion: '1.0.0',
      volumetry: {
        budgetMax: 2500,
        measured: { Account: 2 },
        measuredAt: '2026-01-15T00:00:00.000Z',
      },
      nonReidentification: {
        passed: true,
        checks: [],
        author: 'tester',
        checkedAt: '2026-01-15T00:00:00.000Z',
      },
      author: 'tester',
    });
    expect(manifest.controls.dryRunLoad).toBeNull(); // engine extension point starts null
    const manifestPath = path.join(sasDir, 'manifest.json');
    fs.writeFileSync(manifestPath, serializeManifest(manifest), 'utf8');
    return manifestPath;
  }

  it('consigns a passed verdict into controls.dryRunLoad with author and date', async () => {
    const sasDir = makeTmpDir();
    const contractPath = writeContract(sasDir, {
      Account: { fromFiles: 1, exclusionReasons: {}, excluded: 0, added: 0, expected: 1 },
    });
    const manifestPath = writeManifest(sasDir);
    const query = makeQuery([{ match: 'COUNT()', responses: [[{ cnt: 1 }]] }]);
    const { deps, options } = makeOptions(contractPath, query, {
      manifestPath,
      author: 'load-bot',
    });

    const verdict = await new PostLoadVerifier(deps).verify(options);

    expect(verdict.status).toBe('passed');
    const consigned = parseManifest(JSON.parse(fs.readFileSync(manifestPath, 'utf8')));
    expect(consigned.controls.dryRunLoad).toEqual({
      status: 'passed',
      at: '2026-02-01T12:00:00.000Z',
      detail: expect.stringContaining('post-load check by load-bot: verdict=passed'),
    });
  });

  it('consigns an unstable verdict as failed with the explicit unstable marker', async () => {
    const sasDir = makeTmpDir();
    const contractPath = writeContract(sasDir, {
      Account: { fromFiles: 1, exclusionReasons: {}, excluded: 0, added: 0, expected: 1 },
    });
    const manifestPath = writeManifest(sasDir);
    const query = makeQuery([
      { match: 'COUNT()', responses: [[{ cnt: 1 }], [{ cnt: 2 }], [{ cnt: 3 }]] },
    ]);
    const { deps, options } = makeOptions(contractPath, query, {
      manifestPath,
      author: 'load-bot',
    });

    const verdict = await new PostLoadVerifier(deps).verify(options);

    expect(verdict.status).toBe('unstable');
    const consigned = parseManifest(JSON.parse(fs.readFileSync(manifestPath, 'utf8')));
    // DryRunLoadControl.status is engine-owned ('pending'|'passed'|'failed'):
    // 'unstable' is explicit in the detail.
    expect(consigned.controls.dryRunLoad?.status).toBe('failed');
    expect(consigned.controls.dryRunLoad?.detail).toContain('verdict=unstable');
  });
});

describe('PostLoadVerifier — what the load did not write', () => {
  /**
   * A load that wrote 372 records and failed 334, as one did for real: no
   * account went in, nor any contract for want of its account; the contacts
   * were held back behind their account, and those of another went in.
   */
  const FAILED_LOAD: CountingContract['objects'] = {
    Account: {
      fromFiles: 3,
      exclusionReasons: { 'dml-failed': 3 },
      excluded: 3,
      added: 0,
      expected: 0,
    },
    Contract: {
      fromFiles: 125,
      exclusionReasons: { 'dml-failed': 125 },
      excluded: 125,
      added: 0,
      expected: 0,
    },
    Contact: {
      fromFiles: 140,
      exclusionReasons: { 'parent-refused': 130 },
      excluded: 130,
      added: 0,
      expected: 10,
    },
  };

  /** Every count matching what the contract expects of the records the load wrote. */
  const matchingCounts = makeQuery([
    { match: 'FROM Account', responses: [[{ cnt: 0 }]] },
    { match: 'FROM Contract', responses: [[{ cnt: 0 }]] },
    { match: 'FROM Contact', responses: [[{ cnt: 10 }]] },
  ]);

  it('fails a load that wrote none of an object, naming it and what held its children back', async () => {
    // Run for real, such a load was verified PASSED: its counts matched the
    // counting contract, which counts only what the load wrote.
    const contractPath = writeContract(makeTmpDir(), FAILED_LOAD);
    const { deps, options } = makeOptions(contractPath, matchingCounts);

    const verdict = await new PostLoadVerifier(deps).verify(options);

    expect(verdict.status).toBe('failed');
    expect(verdict.checks.find((c) => c.name === 'counts')?.passed).toBe(true);
    const load = verdict.checks.find((c) => c.name === 'load');
    expect(load?.passed).toBe(false);
    expect(load?.detail).toBe(
      '258 record(s) not loaded: 128 refused by the target org, 130 held back for a parent ' +
        'the target org refused. Objects the load wrote none of — Account (3 not loaded), ' +
        'Contract (125 not loaded); Objects it wrote part of — Contact (130 of 140 not loaded)',
    );
  });

  it('calls a load partial when it wrote part of an object and none of it is refused whole', async () => {
    const contractPath = writeContract(makeTmpDir(), {
      Account: {
        fromFiles: 3,
        exclusionReasons: { 'dml-failed': 1 },
        excluded: 1,
        added: 0,
        expected: 2,
      },
    });
    const query = makeQuery([{ match: 'FROM Account', responses: [[{ cnt: 2 }]] }]);
    const { deps, options } = makeOptions(contractPath, query);

    const verdict = await new PostLoadVerifier(deps).verify(options);

    expect(verdict.status).toBe('partial');
    expect(verdict.checks.find((c) => c.name === 'load')?.detail).toContain(
      'Account (1 of 3 not loaded)',
    );
  });

  it('counts the lookups left empty for a parent not loaded beside the orphans, and not as orphans', async () => {
    // 130 contacts went in without the account the target refused, and the
    // verification said "No orphans on the mandatory lookups of the graph".
    const contractPath = writeContract(makeTmpDir(), {
      Account: {
        fromFiles: 1,
        exclusionReasons: {},
        excluded: 0,
        added: 0,
        expected: 1,
      },
      Contact: {
        fromFiles: 2,
        exclusionReasons: {},
        excluded: 0,
        added: 0,
        expected: 2,
        parentNotLoaded: { AccountId: ['Contact-000002'] },
      },
    });
    const sent: string[] = [];
    const query = vi.fn(async (_org: string, soql: string) => {
      sent.push(soql);
      return soql.startsWith('SELECT COUNT()')
        ? [{ cnt: soql.includes('FROM Contact') ? 2 : 1 }]
        : [];
    });
    const { deps, options } = makeOptions(contractPath, query, {
      mapping: new Map([
        ['Account-000001', '001XX0000000001AAA'],
        ['Contact-000001', '003XX0000000001AAA'],
        ['Contact-000002', '003XX0000000002AAA'],
      ]),
      mandatoryLookups: { Contact: ['AccountId'] },
    });

    const verdict = await new PostLoadVerifier(deps).verify(options);

    expect(verdict.status).toBe('partial');
    expect(verdict.checks.find((c) => c.name === 'orphans')).toEqual({
      name: 'orphans',
      passed: false,
      detail:
        'Lookups the load left empty because the record they name was not loaded — ' +
        'Contact.AccountId (1)',
    });
    // The contact counted apart is not asked about again as an orphan.
    const orphanReads = sent.filter((soql) => soql.includes('AccountId = null'));
    expect(orphanReads.length).toBeGreaterThan(0);
    for (const soql of orphanReads) expect(soql).not.toContain('003XX0000000002AAA');
  });

  it('passes a load whose only records not written are of objects its preview called not loadable, and says them apart', async () => {
    // Run for real, a load said FAILED for the history rows and the
    // entitlement process the target takes no insert of, which its preview
    // had already announced as not loaded.
    const contractPath = writeContract(makeTmpDir(), {
      Account: { fromFiles: 3, exclusionReasons: {}, excluded: 0, added: 0, expected: 3 },
      CaseHistory2: {
        fromFiles: 2,
        exclusionReasons: { 'object-not-loaded': 2 },
        excluded: 2,
        added: 0,
        expected: 0,
      },
      SlaProcess: {
        fromFiles: 1,
        exclusionReasons: { 'object-not-loaded': 1 },
        excluded: 1,
        added: 0,
        expected: 0,
      },
    });
    const query = makeQuery([
      { match: 'FROM Account', responses: [[{ cnt: 3 }]] },
      { match: 'FROM CaseHistory2', responses: [[{ cnt: 0 }]] },
      { match: 'FROM SlaProcess', responses: [[{ cnt: 0 }]] },
    ]);
    const { deps, options } = makeOptions(contractPath, query);

    const verdict = await new PostLoadVerifier(deps).verify(options);

    expect(verdict.status).toBe('passed');
    expect(verdict.checks.find((c) => c.name === 'load')).toEqual({
      name: 'load',
      passed: true,
      detail:
        'Every record the load had to write went in; 3 record(s) not loadable, as the ' +
        'simulation said — CaseHistory2 (2), SlaProcess (1)',
    });
  });

  it('still fails a load that wrote none of an object it could send, the objects it could not said apart', async () => {
    const contractPath = writeContract(makeTmpDir(), {
      Entitlement: {
        fromFiles: 1,
        exclusionReasons: { 'parent-refused': 1 },
        excluded: 1,
        added: 0,
        expected: 0,
      },
      SlaProcess: {
        fromFiles: 1,
        exclusionReasons: { 'object-not-loaded': 1 },
        excluded: 1,
        added: 0,
        expected: 0,
      },
    });
    const query = makeQuery([
      { match: 'FROM Entitlement', responses: [[{ cnt: 0 }]] },
      { match: 'FROM SlaProcess', responses: [[{ cnt: 0 }]] },
    ]);
    const { deps, options } = makeOptions(contractPath, query);

    const verdict = await new PostLoadVerifier(deps).verify(options);

    expect(verdict.status).toBe('failed');
    expect(verdict.checks.find((c) => c.name === 'load')?.detail).toBe(
      '1 record(s) not loaded: 1 held back for a parent the target org refused. Objects the ' +
        'load wrote none of — Entitlement (1 not loaded); 1 record(s) not loadable, as the ' +
        'simulation said — SlaProcess (1)',
    );
  });

  it('passes a load that wrote every record it had to, its duplicates skipped aside', async () => {
    const contractPath = writeContract(makeTmpDir(), ACCOUNT_CONTRACT);
    const query = makeQuery([
      { match: 'FROM Account', responses: [[{ cnt: 2 }]] },
      { match: 'FROM Contact', responses: [[{ cnt: 2 }]] },
    ]);
    const { deps, options } = makeOptions(contractPath, query);

    const verdict = await new PostLoadVerifier(deps).verify(options);

    expect(verdict.status).toBe('passed');
    expect(verdict.checks.find((c) => c.name === 'load')).toEqual({
      name: 'load',
      passed: true,
      detail: 'Every record the load had to write went in',
    });
  });

  it('fails a load whose records are gone from the target since it wrote them, and says which', async () => {
    // Run for real, the platform deleted an opportunity's two products as the
    // load synced its quote: the counts failed, "expected 2, got 0", and the
    // check beside them said "ok — Every record the load had to write went in".
    const contractPath = writeContract(makeTmpDir(), {
      Opportunity: { fromFiles: 1, exclusionReasons: {}, excluded: 0, added: 0, expected: 1 },
      OpportunityLineItem: {
        fromFiles: 2,
        exclusionReasons: {},
        excluded: 0,
        added: 0,
        expected: 2,
      },
    });
    const query = makeQuery([
      { match: 'FROM OpportunityLineItem', responses: [[{ cnt: 0 }]] },
      { match: 'FROM Opportunity', responses: [[{ cnt: 1 }]] },
    ]);
    const { deps, options } = makeOptions(contractPath, query);

    const verdict = await new PostLoadVerifier(deps).verify(options);

    expect(verdict.status).toBe('failed');
    expect(verdict.checks.find((c) => c.name === 'counts')?.detail).toBe(
      'Count mismatches — OpportunityLineItem: expected 2, got 0',
    );
    expect(verdict.checks.find((c) => c.name === 'load')).toEqual({
      name: 'load',
      passed: false,
      detail:
        'The load wrote every record it had to, and 2 record(s) it wrote or linked are no longer ' +
        'in the target — OpportunityLineItem (2 of 2)',
    });
  });
});

describe('PostLoadVerifier — the verdict per object', () => {
  it('passes each object whose records the org holds as the contract expects, and fails the one it does not', async () => {
    // An environment reads which objects a verification failed: the checks
    // name them in a sentence alone.
    const contractPath = writeContract(makeTmpDir(), ACCOUNT_CONTRACT);
    const query = makeQuery([
      { match: 'FROM Account', responses: [[{ cnt: 2 }]] },
      { match: 'FROM Contact', responses: [[{ cnt: 1 }]] },
    ]);
    const { deps, options } = makeOptions(contractPath, query);

    const verdict = await new PostLoadVerifier(deps).verify(options);

    expect(verdict.objects).toEqual([
      {
        objectApiName: 'Account',
        status: 'passed',
        expected: 2,
        found: 2,
        notLoaded: 0,
        orphans: 0,
        missingKeys: 0,
      },
      {
        objectApiName: 'Contact',
        status: 'failed',
        expected: 2,
        found: 1,
        notLoaded: 0,
        orphans: 0,
        missingKeys: 0,
      },
    ]);
  });

  it('fails an object of which the load did not write every record it had to, its orphans, or its keys', async () => {
    const contractPath = writeContract(makeTmpDir(), {
      Account: {
        fromFiles: 3,
        exclusionReasons: { 'dml-failed': 1 },
        excluded: 1,
        added: 0,
        expected: 2,
      },
      Contact: { fromFiles: 1, exclusionReasons: {}, excluded: 0, added: 0, expected: 1 },
      Product2: { fromFiles: 1, exclusionReasons: {}, excluded: 0, added: 0, expected: 1 },
    });
    const query = makeQuery([
      { match: 'FROM Account', responses: [[{ cnt: 2 }]] },
      { match: 'COUNT() FROM Contact', responses: [[{ cnt: 1 }]] },
      { match: 'COUNT() FROM Product2', responses: [[{ cnt: 1 }]] },
      { match: 'FROM Contact WHERE AccountId = null', responses: [[{ Id: '003ORPHAN1' }]] },
      { match: 'FROM Product2 WHERE', responses: [[]] },
    ]);
    const { deps, options } = makeOptions(contractPath, query, {
      mandatoryLookups: { Contact: ['AccountId'] },
      presenceKeys: { Product2: 'ExternalId__c' },
      dataset: {
        datasetVersion: '1.0.0',
        objects: [
          {
            objectApiName: 'Product2',
            records: [{ referenceId: 'Product2-1', fields: { ExternalId__c: 'P-1' } }],
          },
        ],
        recordTypes: {},
        personContactSidecar: [],
      } as unknown as FrozenDataset,
    });

    const verdict = await new PostLoadVerifier(deps).verify(options);

    expect(
      verdict.objects.map(({ objectApiName, status, notLoaded, orphans, missingKeys }) => ({
        objectApiName,
        status,
        notLoaded,
        orphans,
        missingKeys,
      })),
    ).toEqual([
      { objectApiName: 'Account', status: 'failed', notLoaded: 1, orphans: 0, missingKeys: 0 },
      { objectApiName: 'Contact', status: 'failed', notLoaded: 0, orphans: 1, missingKeys: 0 },
      { objectApiName: 'Product2', status: 'failed', notLoaded: 0, orphans: 0, missingKeys: 1 },
    ]);
  });

  it('passes an object whose only records not written are ones the load could not send', async () => {
    const contractPath = writeContract(makeTmpDir(), {
      EntitlementProcess: {
        fromFiles: 2,
        exclusionReasons: { 'object-not-loaded': 2 },
        excluded: 2,
        added: 0,
        expected: 0,
      },
    });
    const { deps, options } = makeOptions(contractPath, makeQuery([]));

    const verdict = await new PostLoadVerifier(deps).verify(options);

    expect(verdict.objects).toEqual([
      expect.objectContaining({ objectApiName: 'EntitlementProcess', status: 'passed' }),
    ]);
  });
});
