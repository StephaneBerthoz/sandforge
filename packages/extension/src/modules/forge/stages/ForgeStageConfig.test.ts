import { describe, it, expect } from 'vitest';
import { ForgeRunStore, memoryRunFile } from '../ForgeRunStore.js';
import { resolveStageConfig, WrittenBefore } from './ForgeStageConfig.js';

describe('resolveStageConfig', () => {
  it('applies legacy defaults when no options are given', () => {
    const config = resolveStageConfig(undefined);

    expect(config.isScoped).toBe(false);
    expect(config.dryRun).toBe(false);
    // Legacy (full-table) mode defaults to 'keep' — back-compat.
    expect(config.referenceFallback).toBe('keep');
    expect(config.referenceDataObjects).toEqual(new Set(['BusinessHours', 'OperatingHours']));
    expect(config.expandOrphanParents).toBe(false);
    expect(config.maxOrphanParentExpansions).toBe(20);
    expect(config.upsertMode).toBe('off');
    // By REST calls, as every run always wrote, unless a run asks for jobs.
    expect(config.writeApi).toBe('rest');
    expect(config.fieldExclusions).toEqual({});
    expect(config.excludedObjects).toEqual(new Set());
    expect(config.ownerMappings).toEqual({});
    expect(config.fieldMappings).toEqual({});
    expect(config.recordTypeMappings).toBeUndefined();
    expect(config.maxRecordsPerObject).toBeUndefined();
    expect(config.objectSoqlFilters).toBeUndefined();
    // Every email address and phone number neutralized unless asked otherwise.
    expect(config.keepContactPoints).toBe(false);
  });

  it('reads a run page by page only when asked, its sizes whole numbers of one or more', () => {
    expect(resolveStageConfig(undefined).stream).toBeUndefined();
    const onPage = (): void => {};
    const config = resolveStageConfig({
      stream: {
        pageSize: 7.9,
        ceiling: 0,
        resumeAfter: { Account: { lastId: '001000000000777AAA', read: 10 } },
        onPage,
      },
    });
    expect(config.stream).toEqual({
      pageSize: 7,
      ceiling: undefined,
      resumeAfter: new Map([['Account', { lastId: '001000000000777AAA', read: 10 }]]),
      onPage,
    });
  });

  it('writes in windows of a whole number of rows only when asked', () => {
    expect(resolveStageConfig({ stream: { writeWindow: 10_000.5 } }).stream?.writeWindow).toBe(
      10_000,
    );
    expect(resolveStageConfig({ stream: { writeWindow: 0 } }).stream).not.toHaveProperty(
      'writeWindow',
    );
    expect(resolveStageConfig({ stream: {} }).stream).not.toHaveProperty('writeWindow');
  });

  it('copies the whole org only when the stream says so, and says nothing of it otherwise', () => {
    expect(resolveStageConfig({ stream: { everything: true } }).stream?.everything).toBe(true);
    expect(resolveStageConfig({ stream: {} }).stream).not.toHaveProperty('everything');
    expect(resolveStageConfig(undefined).stream).toBeUndefined();
  });

  it('keeps the bound of the whole reads of a clone of the whole org as a whole count, none for anything else', () => {
    expect(
      resolveStageConfig({ stream: { wholeReadBound: 50_000.9 } }).stream?.wholeReadBound,
    ).toBe(50_000);
    expect(resolveStageConfig({ stream: { wholeReadBound: 0 } }).stream).not.toHaveProperty(
      'wholeReadBound',
    );
    expect(resolveStageConfig({ stream: {} }).stream).not.toHaveProperty('wholeReadBound');
  });

  it('keeps the contact points as read only when the options say so', () => {
    expect(resolveStageConfig({ keepContactPoints: true }).keepContactPoints).toBe(true);
    expect(resolveStageConfig({ keepContactPoints: false }).keepContactPoints).toBe(false);
  });

  it('enters scoped mode and defaults fallback to nullify when root is provided', () => {
    const config = resolveStageConfig({
      rootRecordId: '500XX00000000001AAA',
      rootObjectApiName: 'Case',
    });

    expect(config.isScoped).toBe(true);
    expect(config.referenceFallback).toBe('nullify');
    expect(config.rootRecordId).toBe('500XX00000000001AAA');
    expect(config.rootObjectApiName).toBe('Case');
  });

  it('stays non-scoped when only one of rootRecordId / rootObjectApiName is set', () => {
    expect(resolveStageConfig({ rootRecordId: '500XX00000000001AAA' }).isScoped).toBe(false);
    expect(resolveStageConfig({ rootObjectApiName: 'Case' }).isScoped).toBe(false);
  });

  it('enters scoped mode from the roots a query chose, their cap held and their read bounded', () => {
    const config = resolveStageConfig({
      roots: { objectApiName: 'Account', query: { where: "Industry = 'Energy'" }, cap: 9_000 },
    });
    expect(config.isScoped).toBe(true);
    expect(config.referenceFallback).toBe('nullify');
    expect(config.rootObjectApiName).toBe('Account');
    expect(config.rootRecordId).toBeUndefined();
    expect(config.roots).toEqual({
      objectApiName: 'Account',
      query: { where: "Industry = 'Energy'" },
      cap: 2_000,
      readTotal: 50_000,
    });
    expect(
      resolveStageConfig({ roots: { objectApiName: 'Case', ids: [], cap: 5, readTotal: 300 } })
        .roots,
    ).toMatchObject({ cap: 5, readTotal: 300 });
  });

  it('respects an explicit referenceFallback override', () => {
    const config = resolveStageConfig({
      rootRecordId: '500XX00000000001AAA',
      rootObjectApiName: 'Case',
      referenceFallback: 'keep',
    });
    expect(config.referenceFallback).toBe('keep');
  });

  it('gives the records of a run that does not carry ids as read to the user it writes as, and keeps the owners of one that does, unless asked', () => {
    const scoped = { rootRecordId: '500XX00000000001AAA', rootObjectApiName: 'Case' };
    expect(resolveStageConfig(scoped).owners).toBe('me');
    expect(resolveStageConfig({}).owners).toBe('same');
    expect(resolveStageConfig({ ...scoped, owners: 'same' }).owners).toBe('same');
    expect(resolveStageConfig({ owners: 'me' }).owners).toBe('me');
    // The default follows what the run carries, not how it was started.
    expect(resolveStageConfig({ referenceFallback: 'nullify' }).owners).toBe('me');
  });

  it('passes through opt-in knobs', () => {
    const config = resolveStageConfig({
      dryRun: true,
      maxRecordsPerObject: 50,
      upsertMode: 'auto',
      writeApi: 'auto',
      expandOrphanParents: true,
      maxOrphanParentExpansions: 5,
      referenceDataObjects: ['BusinessHours'],
      fieldExclusions: { Account: ['Description'] },
      excludedObjects: ['PricebookEntry', 'OrderItem'],
      ownerMappings: { '005OLD': '005NEW' },
      objectSoqlFilters: { Case: "Status = 'Open'" },
      fieldMappings: { Account: { Region__c: 'Region__pc' } },
    });

    expect(config.dryRun).toBe(true);
    expect(config.maxRecordsPerObject).toBe(50);
    expect(config.upsertMode).toBe('auto');
    expect(config.writeApi).toBe('auto');
    expect(config.expandOrphanParents).toBe(true);
    expect(config.maxOrphanParentExpansions).toBe(5);
    expect(config.referenceDataObjects).toEqual(new Set(['BusinessHours']));
    expect(config.fieldExclusions).toEqual({ Account: ['Description'] });
    expect(config.excludedObjects).toEqual(new Set(['PricebookEntry', 'OrderItem']));
    expect(config.ownerMappings).toEqual({ '005OLD': '005NEW' });
    expect(config.objectSoqlFilters).toEqual({ Case: "Status = 'Open'" });
    expect(config.fieldMappings).toEqual({ Account: { Region__c: 'Region__pc' } });
  });

  it('reads an owner and a record named by 15 characters as the ids the org answers', () => {
    const config = resolveStageConfig({
      ownerMappings: {
        '0055g00000Ab1Cd': '0058d000001XyZaAAK',
        '005000000000002AAA': '0058d000001XyZb',
      },
      roots: { objectApiName: 'Account', ids: ['001000000000001', '001000000000002AAA'], cap: 200 },
    });

    // The rows read name their owner by 18 characters: a mapping kept by 15
    // matched none, and the records went to the user running the clone.
    expect(config.ownerMappings).toEqual({
      '0055g00000Ab1CdAAJ': '0058d000001XyZaAAK',
      '005000000000002AAA': '0058d000001XyZb',
    });
    expect(config.roots?.ids).toEqual(['001000000000001AAA', '001000000000002AAA']);
  });

  it('knows what the run it retries wrote, and nothing for a run that retries none', () => {
    expect(resolveStageConfig(undefined).writtenBefore.size).toBe(0);
    const config = resolveStageConfig({
      writtenBefore: { '001000000000001SRC': '001000000000001TGT' },
    });
    expect([...config.writtenBefore]).toEqual([['001000000000001SRC', '001000000000001TGT']]);
  });

  it('gives by object the ids handed over, to this run or to the retry whose journal it goes on in', () => {
    const file = memoryRunFile();
    const store = ForgeRunStore.open(file);
    store.setMapping('existing', '001000000000001AAA', '001000000000091AAA');
    store.setMapping('existing', '003000000000001AAA', '003000000000091AAA');
    // Written by the retry itself, under the name of its object: counted there.
    store.setMapping('created', '001000000000002AAA', '001000000000092AAA', 'Account');
    store.flush();

    const takenUp = new WrittenBefore(new Map(), ForgeRunStore.open(file));
    expect(takenUp.handedOver('001')).toEqual(['001000000000001AAA']);
    expect(takenUp.handedOver('003')).toEqual(['003000000000001AAA']);
    expect(takenUp.handedOver('500')).toEqual([]);

    const given = new WrittenBefore(new Map([['001000000000003AAA', '001000000000093AAA']]));
    expect(given.handedOver('001')).toEqual(['001000000000003AAA']);
  });

  it('knows whether a run retried wrote some of it, and whether one of its line is gone', () => {
    const none = new WrittenBefore(new Map());
    expect([none.ofARunRetried, none.someOfARunGone]).toEqual([false, false]);
    expect(new WrittenBefore(new Map([['001S', '001T']])).ofARunRetried).toBe(true);
    // Of a retry taken up, what its line left, or its journal alone.
    const left = new WrittenBefore(new Map(), undefined, { lineCut: true });
    expect([left.ofARunRetried, left.someOfARunGone]).toEqual([true, true]);
    const file = memoryRunFile();
    const store = ForgeRunStore.open(file);
    store.beginPart(new Date('2026-10-14T08:00:00.000Z'));
    store.setMapping('existing', '001S', '001T');
    store.flush();
    expect(new WrittenBefore(new Map(), ForgeRunStore.open(file)).ofARunRetried).toBe(true);
  });

  it('copies no file unless asked', () => {
    expect(resolveStageConfig(undefined).files).toBeUndefined();
    expect(resolveStageConfig({ dryRun: true }).files).toBeUndefined();
  });

  it('holds the size of a file copied to what one call carries', () => {
    const MB = 1_048_576;

    expect(
      resolveStageConfig({ files: { maxFileBytes: 500 * MB, acceptedAsIs: true } }).files,
    ).toEqual({ maxFileBytes: 35 * MB, acceptedAsIs: true });
    expect(resolveStageConfig({ files: { maxFileBytes: 0 } }).files).toEqual({
      maxFileBytes: 10 * MB,
      acceptedAsIs: false,
    });
    expect(resolveStageConfig({ files: { maxFileBytes: 2 * MB } }).files?.maxFileBytes).toBe(
      2 * MB,
    );
  });

  it("holds the user's decisions, and none until the orgs' record types resolve them", () => {
    const config = resolveStageConfig({
      dryRun: true,
      decisions: { ignoredGaps: ['value_too_long|Case|Subject||'] },
    });

    expect(config.dryRun).toBe(true);
    expect(config.decisions.ignoredGaps).toEqual(new Set(['value_too_long|Case|Subject||']));
    expect(config.recordTypeDecisions.size).toBe(0);
    expect(resolveStageConfig(undefined).decisions.ignoredGaps.size).toBe(0);
  });
});
