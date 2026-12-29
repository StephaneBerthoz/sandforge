import { describe, expect, it } from 'vitest';
import { syncConfigSchema, syncObjectConfigSchema } from '../schemas/sync-config.schema';
import type { SyncObjectConfig } from '../types/sync.types';
import { syncConfigFileText, readSyncConfigFile, syncConfigFromFile } from './sync-config-file';
import { SYNC_MATCH_KEY_MAX_FIELDS, syncMatchKeyOf, syncMatchKeyRefusal } from './sync-match-key';

function product(extra: Partial<SyncObjectConfig> = {}): SyncObjectConfig {
  return {
    objectApiName: 'Product2',
    operation: 'upsert',
    matchKey: ['ProductCode'],
    fieldMappings: [],
    transformRules: [],
    excludedFields: [],
    addOnFields: [],
    batchSize: 200,
    insertOrder: 0,
    ...extra,
  };
}

describe('syncMatchKeyOf', () => {
  it('gives the fields of an upsert or an update, trimmed', () => {
    expect(syncMatchKeyOf(product({ matchKey: [' ProductCode ', 'Family'] }))).toEqual([
      'ProductCode',
      'Family',
    ]);
    expect(syncMatchKeyOf(product({ operation: 'update' }))).toEqual(['ProductCode']);
  });

  it('gives none without a key, with an empty one, or for an insert or a delete', () => {
    expect(syncMatchKeyOf(product({ matchKey: undefined }))).toBeUndefined();
    expect(syncMatchKeyOf(product({ matchKey: ['', '  '] }))).toBeUndefined();
    expect(syncMatchKeyOf(product({ operation: 'insert' }))).toBeUndefined();
    expect(syncMatchKeyOf(product({ operation: 'delete' }))).toBeUndefined();
  });
});

describe('syncMatchKeyRefusal', () => {
  it('accepts an upsert matched on fields, with no External ID', () => {
    expect(syncMatchKeyRefusal(product(), 'source_to_target')).toBeUndefined();
    expect(
      syncMatchKeyRefusal(product({ matchKey: ['Product2Id', 'Pricebook2Id', 'CurrencyIsoCode'] })),
    ).toBeUndefined();
  });

  it('refuses nothing of an object without a key', () => {
    expect(syncMatchKeyRefusal(product({ matchKey: undefined, operation: 'insert' }))).toBe(
      undefined,
    );
    expect(syncMatchKeyRefusal(product({ matchKey: [] }), 'bidirectional')).toBeUndefined();
  });

  it('refuses a key together with an External ID field, naming both', () => {
    const refusal = syncMatchKeyRefusal(product({ externalIdField: 'Legacy_Key__c' }));
    expect(refusal).toContain('Product2');
    expect(refusal).toContain('Legacy_Key__c');
    expect(refusal).toContain('one key or the other');
  });

  it('refuses a key on an insert or a delete', () => {
    expect(syncMatchKeyRefusal(product({ operation: 'insert' }))).toContain(
      'written by insert, which finds no record by a key',
    );
    expect(syncMatchKeyRefusal(product({ operation: 'delete' }))).toContain('written by delete');
  });

  it('refuses a key that holds Id, in any case', () => {
    expect(syncMatchKeyRefusal(product({ matchKey: ['ProductCode', 'ID'] }))).toContain(
      'cannot be matched on Id',
    );
  });

  it('takes a key of up to five fields, and refuses a longer one', () => {
    const five = ['A__c', 'B__c', 'C__c', 'D__c', 'E__c'];
    expect(SYNC_MATCH_KEY_MAX_FIELDS).toBe(5);
    expect(syncMatchKeyRefusal(product({ matchKey: five }))).toBeUndefined();
    expect(syncMatchKeyRefusal(product({ matchKey: [...five, 'F__c'] }))).toContain(
      'matched on 6 fields: a key holds 5 at most',
    );
  });

  it('refuses a field named twice regardless of case, and a name that is no field', () => {
    expect(syncMatchKeyRefusal(product({ matchKey: ['ProductCode', 'productcode'] }))).toContain(
      'twice',
    );
    expect(syncMatchKeyRefusal(product({ matchKey: ['Product Code'] }))).toContain(
      'is not a field API name',
    );
  });

  it('refuses a key on a bidirectional run', () => {
    expect(syncMatchKeyRefusal(product(), 'bidirectional')).toContain('writes both ways');
  });

  it('refuses a key field an add-on, a constant or a formula writes', () => {
    const byAddOn = syncMatchKeyRefusal(
      product({
        addOnFields: [{ fieldApiName: 'ProductCode', value: 'X', overwriteExisting: true }],
      }),
    );
    expect(byAddOn).toContain('matched on ProductCode, which an add-on, a constant or a formula');
    const byConstant = syncMatchKeyRefusal(
      product({
        fieldMappings: [{ sourceField: 'X', targetField: 'productcode', type: 'constant' }],
      }),
    );
    expect(byConstant).toContain('every record would hold the same key');
    // A rename onto a key field carries the source's value: the key holds.
    expect(
      syncMatchKeyRefusal(
        product({
          fieldMappings: [{ sourceField: 'Code__c', targetField: 'ProductCode', type: 'rename' }],
        }),
      ),
    ).toBeUndefined();
  });

  it('ends every refusal saying the sync was not started', () => {
    for (const object of [
      product({ operation: 'insert' }),
      product({ externalIdField: 'K__c' }),
      product({ matchKey: ['Id'] }),
    ]) {
      expect(syncMatchKeyRefusal(object)).toMatch(/The sync was not started\.$/);
    }
  });
});

describe('a key in a saved configuration', () => {
  it('is kept by the object schema, which drops unknown keys', () => {
    const parsed = syncObjectConfigSchema.parse(product({ matchKey: ['ProductCode', 'Family'] }));
    expect(parsed.matchKey).toEqual(['ProductCode', 'Family']);
  });

  it('travels through the configuration file and back', () => {
    const config = {
      id: 'cfg-1',
      name: 'Catalog',
      description: '',
      sourceOrgId: 'org-a',
      targetOrgId: 'org-b',
      direction: 'source_to_target',
      mode: 'full',
      objects: [product()],
      conflictStrategy: 'source_wins',
      enableRollback: false,
    };
    const read = readSyncConfigFile(syncConfigFileText(config));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const back = syncConfigSchema.parse(
      syncConfigFromFile(
        read.config,
        {
          sourceOrgId: '00000000-0000-4000-8000-000000000001',
          targetOrgId: '00000000-0000-4000-8000-000000000002',
        },
        () => 'x',
      ),
    );
    expect(back.objects[0].matchKey).toEqual(['ProductCode']);
  });
});
