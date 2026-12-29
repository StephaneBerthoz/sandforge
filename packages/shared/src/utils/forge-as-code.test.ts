import { describe, expect, it } from 'vitest';
import { envFileSchema, envForgeResourceSchema } from '../schemas/env.schema';
import { forgeAnonymizationChoicesSchema } from '../schemas/forge.schema';
import type { ForgeConfig } from '../types/forge.types';
import { FORGE_RESOURCE_MAX_TOTAL } from './forge-run-gate';
import {
  FORGE_ANONYMIZATION_CHOICES_KEY,
  FORGE_CHOICES_FILE_KEYS,
  FORGE_DEFAULT_ANONYMIZATION_RULES,
  FORGE_FILE_CHECKPOINT_KEY,
  FORGE_WHOLE_ORG_CHOICES_FILE,
  forgeAsCode,
  type ForgeRunToCode,
} from './forge-as-code';

/** A run of the panel: one record and what hangs from it. */
function config(overrides: Partial<ForgeConfig> = {}): ForgeConfig {
  return {
    inputMode: 'record',
    recordId: '001000000000001AAA',
    depth: 'custom',
    customDepth: 3,
    sourceOrgId: 'org-src',
    targetOrgId: 'org-tgt',
    anonymizePII: true,
    skipEmpty: true,
    batchSize: 'auto',
    ...overrides,
  };
}

function run(overrides: Partial<ForgeConfig> = {}): ForgeRunToCode {
  return {
    config: config(overrides),
    template: { fileName: 'forge-template-account.json', id: 'tpl-1' },
    source: 'uat',
    target: 'dev-1',
    name: 'Account',
  };
}

/** The file a person writes around the copied resource, as the file's schema reads it. */
function asFile(keys: Record<string, unknown>, name = 'account'): unknown {
  return {
    version: 1,
    name: 'case-flow',
    orgs: { source: { alias: { env: 'SANDFORGE_SOURCE_ALIAS' } } },
    resources: { [name]: keys },
  };
}

describe('forgeAsCode', () => {
  it('clones one record again from its template, as a dry run between the two aliases', () => {
    const code = forgeAsCode(run());
    expect(code?.line).toBe(
      'npx sandforge clone --dry-run --source uat --target dev-1 ' +
        '--record 001000000000001AAA --template forge-template-account.json',
    );
    expect(code?.readsTemplate).toBe(true);
    expect(code?.resource?.keys).toEqual({
      kind: 'forge',
      source: 'source',
      record: { id: '001000000000001AAA' },
      template: { file: 'forge-template-account.json', id: 'tpl-1' },
    });
    expect(code?.yaml).toContain(
      'orgs:\n  source:\n    alias:\n      env: "SANDFORGE_SOURCE_ALIAS"',
    );
  });

  it('clones the records a query chose, held to the most it takes', () => {
    const code = forgeAsCode(
      run({
        inputMode: 'soql',
        recordId: undefined,
        soqlQuery: "SELECT Id FROM Account WHERE Industry = 'Energy' ORDER BY Name LIMIT 20",
        queryScope: 'records',
        maxRoots: 20,
      }),
    );
    expect(code?.line).toBe(
      'npx sandforge clone --dry-run --source uat --target dev-1 ' +
        '--query "SELECT Id FROM Account WHERE Industry = \'Energy\' ORDER BY Name LIMIT 20" ' +
        '--max-roots 20 --template forge-template-account.json',
    );
    expect(code?.resource?.keys['records']).toEqual({
      object: 'Account',
      where: "Industry = 'Energy'",
      orderBy: 'Name',
      limit: 20,
    });
  });

  it('clones a table whole under its condition', () => {
    const code = forgeAsCode(
      run({
        inputMode: 'soql',
        recordId: undefined,
        soqlQuery: "SELECT Id FROM Account WHERE Type = 'Customer'",
        queryScope: 'tables',
      }),
    );
    expect(code?.line).toContain('--object Account --where "Type = \'Customer\'"');
    expect(code?.resource?.keys['tables']).toEqual([
      { object: 'Account', where: "Type = 'Customer'" },
    ]);
  });

  it('clones the whole org with no template, saying whether it anonymizes and keeps contact points', () => {
    const kept = forgeAsCode(
      run({ inputMode: 'org', depth: 'all', anonymizePII: false, keepContactPoints: true }),
    );
    expect(kept?.line).toBe(
      'npx sandforge clone --dry-run --source uat --target dev-1 --depth all --no-anonymize ' +
        '--keep-contact-points',
    );
    expect(kept?.readsTemplate).toBe(false);
    expect(kept?.resource?.keys).toEqual({
      kind: 'forge',
      source: 'source',
      depth: 'all',
      keepContactPoints: true,
    });
    const everything = forgeAsCode(
      run({ inputMode: 'org', depth: 'all', anonymizationMode: 'everything' }),
    );
    expect(everything?.line).toContain('--depth all --anonymize-everything');
  });

  it('asks the whole org anonymized in the standard mode, which the line of a sandbox source would copy as read', () => {
    const code = forgeAsCode(run({ inputMode: 'org', depth: 'all', anonymizePII: true }));
    expect(code?.line).toBe(
      'npx sandforge clone --dry-run --source uat --target dev-1 --depth all --anonymize',
    );
    expect(code?.resource?.keys['anonymize']).toEqual({ rules: {} });
  });

  it('gives a clone of the whole org in the mode everything as a resource that asks it too, which the file’s schema reads', () => {
    const code = forgeAsCode(
      run({ inputMode: 'org', depth: 'all', anonymizationMode: 'everything' }),
    );
    expect(code?.line).toContain('--anonymize-everything');
    expect(code?.resource?.keys).toEqual({
      kind: 'forge',
      source: 'source',
      depth: 'all',
      anonymize: { everything: true },
    });
    expect(code?.yaml).toContain('anonymize:\n      everything: true');
    expect(envForgeResourceSchema.safeParse(code?.resource?.keys).success).toBe(true);
    // The switch turned off in the mode: the run anonymized nothing, and the resource says so.
    const off = forgeAsCode(
      run({ inputMode: 'org', depth: 'all', anonymizePII: false, anonymizationMode: 'everything' }),
    );
    expect(off?.resource?.keys).not.toHaveProperty('anonymize');
  });

  it('says the mode everything of a run from a template, as the template holds it', () => {
    const code = forgeAsCode(run({ anonymizationMode: 'everything' }));
    expect(code?.line).toBe(
      'npx sandforge clone --dry-run --source uat --target dev-1 ' +
        '--record 001000000000001AAA --template forge-template-account.json ' +
        '--anonymize-everything',
    );
    // The switch turned off in the mode: the run anonymized nothing.
    const off = forgeAsCode(run({ anonymizePII: false, anonymizationMode: 'everything' }));
    expect(off?.line).not.toContain('--anonymize-everything');
  });

  it('gives the whole org its sample and its owners, on the line and in the resource', () => {
    const code = forgeAsCode(
      run({
        inputMode: 'org',
        depth: 'all',
        owners: 'me',
        sample: {
          withinMB: 250,
          seed: 7,
          draw: 'recent',
          window: { field: 'CreatedDate', from: '2025-01-01T00:00:00Z' },
          rootWhere: { Case: "Status = 'Open'" },
          strata: ['RecordTypeId'],
        },
      }),
    );
    expect(code?.line).toBe(
      'npx sandforge clone --dry-run --source uat --target dev-1 --depth all --anonymize ' +
        '--owners me --fit share --fit-within 250 --fit-seed 7 --fit-draw recent ' +
        '--fit-window created:2025-01-01T00:00:00Z.. --fit-where "Case=Status = \'Open\'" ' +
        '--fit-strata RecordTypeId',
    );
    expect(code?.resource?.keys).toEqual({
      kind: 'forge',
      source: 'source',
      depth: 'all',
      anonymize: { rules: {} },
      owners: 'me',
      fit: {
        withinMB: 250,
        seed: 7,
        draw: 'recent',
        window: { field: 'created', from: '2025-01-01T00:00:00Z' },
        where: { Case: "Status = 'Open'" },
        strata: ['RecordTypeId'],
      },
    });
    const share = forgeAsCode(run({ inputMode: 'org', depth: 'all', sample: {} }));
    expect(share?.line).toContain('--fit share');
    expect(share?.resource?.keys['fit']).toBe('share');
  });

  it('gives the line alone for a sample whose parents, children, whole objects or floor a resource cannot say', () => {
    const code = forgeAsCode(
      run({
        inputMode: 'org',
        depth: 'all',
        sample: {
          parents: 'required',
          children: 'all',
          whole: ['Product2', 'Pricebook2'],
          floor: 0,
          window: { field: 'LastModifiedDate', lastDays: 30 },
        },
      }),
    );
    expect(code?.line).toContain(
      '--fit share --fit-window modified:30d --fit-parents required --fit-children all ' +
        '--fit-whole Product2 --fit-whole Pricebook2 --fit-floor 0',
    );
    expect(code?.resource).toBeUndefined();
    // Those left at their default say nothing a resource does not.
    const defaults = forgeAsCode(
      run({ inputMode: 'org', depth: 'all', sample: { parents: 'all', children: 100, floor: 1 } }),
    );
    expect(defaults?.resource?.keys['fit']).toBe('share');
  });

  it('lets the line and the resource of a whole org past 10 000 records write as many, sampled or not', () => {
    // Left at its default, --max-total refused the copied line of a full
    // copy, and drew a sample of 10 000 records for one of 41 000.
    for (const sample of [undefined, {}]) {
      const code = forgeAsCode({
        ...run({ inputMode: 'org', depth: 'all', sample }),
        recordCount: 41_250,
      });
      expect(code?.line).toBe(
        'npx sandforge clone --dry-run --source uat --target dev-1 --depth all --anonymize ' +
          `${sample ? '--fit share ' : ''}--max-total 42000`,
      );
      expect(code?.resource?.keys['maxTotal']).toBe(42_000);
      expect(envForgeResourceSchema.safeParse(code?.resource?.keys).error).toBeUndefined();
    }
  });

  it('leaves the bound to its default for a run it holds, or whose count is not known', () => {
    for (const recordCount of [undefined, 0, 9_999, 10_000]) {
      const code = forgeAsCode({ ...run({ inputMode: 'org', depth: 'all' }), recordCount });
      expect(code?.line).not.toContain('--max-total');
      expect(code?.resource?.keys).not.toHaveProperty('maxTotal');
    }
    const past = forgeAsCode({
      ...run({ inputMode: 'org', depth: 'all' }),
      recordCount: 10_001,
    });
    expect(past?.line).toContain('--max-total 11000');
  });

  it('lets a clone of a table past 10 000 records write as many too', () => {
    const code = forgeAsCode({
      ...run({
        inputMode: 'soql',
        recordId: undefined,
        soqlQuery: 'SELECT Id FROM Case',
        queryScope: 'tables',
      }),
      recordCount: 12_000,
    });
    expect(code?.line).toBe(
      'npx sandforge clone --dry-run --source uat --target dev-1 --object Case ' +
        '--template forge-template-account.json --max-total 13000',
    );
    expect(code?.resource?.keys['maxTotal']).toBe(13_000);
    expect(envForgeResourceSchema.safeParse(code?.resource?.keys).error).toBeUndefined();
  });

  it('asks on the line for the files, the mute and the checkpoint the run had, which no resource has a key for', () => {
    const settings = {
      files: { maxFileSizeMB: 25, acceptedAsIs: true },
      muteAutomation: true,
      checkpointFirst: true,
    };
    const org = forgeAsCode({ ...run({ inputMode: 'org', depth: 'all' }), ...settings });
    expect(org?.line).toBe(
      'npx sandforge clone --dry-run --source uat --target dev-1 --depth all --anonymize ' +
        '--files --max-file-size 25 --files-as-is --mute-automation --checkpoint-first',
    );
    expect(org?.lineOnly).toEqual([
      '--files',
      '--max-file-size',
      '--files-as-is',
      '--mute-automation',
      '--checkpoint-first',
    ]);
    const record = forgeAsCode({ ...run(), ...settings });
    expect(record?.line).toBe(
      'npx sandforge clone --dry-run --source uat --target dev-1 ' +
        '--record 001000000000001AAA --template forge-template-account.json ' +
        '--files --max-file-size 25 --files-as-is --mute-automation --checkpoint-first',
    );
    for (const code of [org, record]) {
      expect(envForgeResourceSchema.safeParse(code?.resource?.keys).error).toBeUndefined();
    }
  });

  it('asks for nothing the run did not have, and accepts no file as it is where nothing is anonymized', () => {
    const none = forgeAsCode({ ...run(), muteAutomation: false, checkpointFirst: false });
    expect(none?.line).toMatch(/--template forge-template-account\.json$/);
    expect(none?.lineOnly).toEqual([]);
    const files = forgeAsCode({
      ...run({ anonymizePII: false }),
      files: { maxFileSizeMB: 10, acceptedAsIs: false },
    });
    expect(files?.line).toMatch(/--files$/);
  });

  it('never puts the files beside a sample, which copies none', () => {
    const code = forgeAsCode({
      ...run({ inputMode: 'org', depth: 'all', sample: {} }),
      files: { maxFileSizeMB: 10, acceptedAsIs: true },
      muteAutomation: true,
    });
    expect(code?.line).toMatch(/--fit share --mute-automation$/);
    expect(code?.lineOnly).toEqual(['--mute-automation']);
  });

  it('gives the line alone for a run past the most records a resource takes, and says it is why', () => {
    const table = {
      inputMode: 'soql',
      recordId: undefined,
      soqlQuery: 'SELECT Id FROM Case',
      queryScope: 'tables',
    } as const;
    const org = { inputMode: 'org', depth: 'all' } as const;
    for (const config of [run(org), run(table), run({ ...org, excludedObjects: ['Task'] })]) {
      const code = forgeAsCode({ ...config, recordCount: FORGE_RESOURCE_MAX_TOTAL + 1 });
      expect(code?.line).toContain('--max-total 1001000');
      expect(code?.resource).toBeUndefined();
      expect(code?.yaml).toBeUndefined();
      expect(code?.noResource).toBe('records');
    }
    // The most a resource takes is still one it takes.
    for (const config of [run(org), run(table)]) {
      const code = forgeAsCode({ ...config, recordCount: FORGE_RESOURCE_MAX_TOTAL });
      expect(code?.noResource).toBeUndefined();
      expect(code?.resource?.keys['maxTotal']).toBe(FORGE_RESOURCE_MAX_TOTAL);
      expect(envForgeResourceSchema.safeParse(code?.resource?.keys).error).toBeUndefined();
    }
  });

  it('says a whole org is given no resource for what the run did, and nothing where it is given one', () => {
    const org = { inputMode: 'org', depth: 'all' } as const;
    for (const did of [
      { excludedObjects: ['Task'] },
      { applyAssignmentRules: true },
      { sample: { floor: 0 } },
    ]) {
      expect(forgeAsCode(run({ ...org, ...did }))?.noResource).toBe('settings');
    }
    for (const config of [run(org), run()]) {
      expect(forgeAsCode(config)).not.toHaveProperty('noResource');
    }
  });

  it('gives the choices Review made on the whole org in the file --config reads, and no resource', () => {
    const code = forgeAsCode(
      run({
        inputMode: 'org',
        depth: 'all',
        owners: 'same',
        excludedObjects: ['Task', 'Event', 'Task'],
        ownerMappings: { '005000000000001AAA': '005000000000101AAA' },
        objectSoqlFilters: { Case: "Status = 'Open'" },
        fieldExclusions: { Account: ['Description'], Contact: [] },
        fieldMappings: {},
        picklistValueMappings: [{ object: 'Case', field: 'Origin', from: 'Fax', to: 'Phone' }],
        ignoredGaps: ['validation_rule|Contact|||Phone_Format'],
      }),
    );
    expect(code?.choices?.fileName).toBe(FORGE_WHOLE_ORG_CHOICES_FILE);
    expect(code?.line).toBe(
      'npx sandforge clone --dry-run --source uat --target dev-1 --depth all ' +
        `--config ${FORGE_WHOLE_ORG_CHOICES_FILE} --anonymize --owners same`,
    );
    expect(JSON.parse(code?.choices?.content ?? '')).toEqual({
      fieldExclusions: { Account: ['Description'] },
      excludedObjects: ['Task', 'Event'],
      ownerMappings: { '005000000000001AAA': '005000000000101AAA' },
      objectSoqlFilters: { Case: "Status = 'Open'" },
      picklistValueMappings: [{ object: 'Case', field: 'Origin', from: 'Fax', to: 'Phone' }],
      ignoredGaps: ['validation_rule|Contact|||Phone_Format'],
    });
    expect(code?.resource).toBeUndefined();
    // The assignment rules applied are a flag of the line, which no resource takes.
    const rules = forgeAsCode(run({ inputMode: 'org', depth: 'all', applyAssignmentRules: true }));
    expect(rules?.line).toContain('--apply-assignment-rules');
    expect(rules?.choices).toBeUndefined();
    expect(rules?.resource).toBeUndefined();
  });

  it('gives the methods chosen on the whole org and the fields copied as they are in that file, and no resource', () => {
    const org = { inputMode: 'org', depth: 'all' } as const;
    const rules = { ...FORGE_DEFAULT_ANONYMIZATION_RULES, email: 'hash', name: 'nullify' } as const;
    const chosen = forgeAsCode({
      ...run(org),
      anonymization: { rules, fieldsAsRead: { Contact: ['Title'], Lead: [] } },
    });
    expect(chosen?.line).toBe(
      'npx sandforge clone --dry-run --source uat --target dev-1 --depth all ' +
        `--config ${FORGE_WHOLE_ORG_CHOICES_FILE} --anonymize`,
    );
    const content = JSON.parse(chosen?.choices?.content ?? '') as Record<string, unknown>;
    expect(content).toEqual({ anonymization: { rules, fieldsAsRead: { Contact: ['Title'] } } });
    expect(forgeAnonymizationChoicesSchema.parse(content[FORGE_ANONYMIZATION_CHOICES_KEY])).toEqual(
      content[FORGE_ANONYMIZATION_CHOICES_KEY],
    );
    expect(chosen?.noResource).toBe('settings');
    // The fields alone, each method the default: the methods are not said.
    const fields = forgeAsCode({
      ...run({ ...org, anonymizationMode: 'everything' }),
      anonymization: {
        rules: { ...FORGE_DEFAULT_ANONYMIZATION_RULES },
        fieldsAsRead: { Contact: ['Title'] },
      },
    });
    expect(JSON.parse(fields?.choices?.content ?? '')).toEqual({
      anonymization: { fieldsAsRead: { Contact: ['Title'] } },
    });
    expect(fields?.line).toContain('--anonymize-everything');
  });

  it('writes no anonymization for a whole org anonymized by default, or not at all', () => {
    const org = { inputMode: 'org', depth: 'all' } as const;
    const byDefault = forgeAsCode({
      ...run(org),
      anonymization: { rules: { ...FORGE_DEFAULT_ANONYMIZATION_RULES }, fieldsAsRead: {} },
    });
    expect(byDefault?.choices).toBeUndefined();
    expect(byDefault?.resource?.keys).toMatchObject({ anonymize: { rules: {} } });
    const none = forgeAsCode({
      ...run({ ...org, anonymizePII: false }),
      anonymization: { rules: { email: 'hash' }, fieldsAsRead: { Contact: ['Email'] } },
    });
    expect(none?.choices).toBeUndefined();
    expect(none?.line).toContain('--no-anonymize');
  });

  it('tells the line of a run that anonymized nothing not to, whatever its source: a production one is anonymized unasked', () => {
    expect(forgeAsCode(run({ anonymizePII: false }))?.line).toMatch(
      /--template forge-template-account\.json --no-anonymize$/,
    );
    expect(forgeAsCode(run())?.line).not.toContain('--no-anonymize');
  });

  it('names in the choices file the keys --config reads, and no other', () => {
    expect([...FORGE_CHOICES_FILE_KEYS].sort()).toEqual(
      [
        'fieldExclusions',
        'excludedObjects',
        'ownerMappings',
        'owners',
        'objectSoqlFilters',
        'fieldMappings',
        'picklistValueMappings',
        'recordTypeMappings',
        'defaultValues',
        'truncateFields',
        'skippedRows',
        'ignoredGaps',
      ].sort(),
    );
  });

  it('gives nothing for a run that names nothing it cloned from', () => {
    expect(forgeAsCode(run({ recordId: undefined }))).toBeUndefined();
  });

  it('gives a resource, and a file around it, that the schema of sandforge.yaml takes', () => {
    const runs = [
      run(),
      run({
        inputMode: 'soql',
        recordId: undefined,
        soqlQuery: 'SELECT Id FROM Case',
        queryScope: 'records',
      }),
      run({
        inputMode: 'soql',
        recordId: undefined,
        soqlQuery: 'SELECT Id FROM Case',
        queryScope: 'tables',
      }),
      run({ inputMode: 'org', depth: 'all' }),
      run({
        inputMode: 'org',
        depth: 'all',
        owners: 'me',
        keepContactPoints: true,
        sample: {
          withinMB: 0.5,
          seed: 0,
          draw: 'oldest',
          window: {
            field: 'LastModifiedDate',
            from: '2025-01-01T00:00:00Z',
            to: '2025-07-01T00:00:00Z',
          },
          rootWhere: { Account: "Industry = 'Energy'" },
          strata: ['Account.Type'],
        },
      }),
    ];
    for (const each of runs) {
      const code = forgeAsCode(each);
      if (code?.resource === undefined) throw new Error('no resource');
      expect(envForgeResourceSchema.safeParse(code.resource.keys).error).toBeUndefined();
      expect(
        envFileSchema.safeParse(asFile(code.resource.keys, code.resource.name)).error,
      ).toBeUndefined();
    }
  });

  it('names the checkpoint of a file by the key its schema reads', () => {
    const code = forgeAsCode(run({ inputMode: 'org', depth: 'all' }));
    if (code?.resource === undefined) throw new Error('no resource');
    const file = asFile(code.resource.keys, code.resource.name) as Record<string, unknown>;
    const [section, key, ...rest] = FORGE_FILE_CHECKPOINT_KEY.split('.');
    expect(rest).toEqual([]);

    expect(envFileSchema.safeParse({ ...file, [section]: { [key]: true } }).error).toBeUndefined();
    expect(envFileSchema.safeParse({ ...file, [section]: { [`${key}s`]: true } }).success).toBe(
      false,
    );
  });
});
