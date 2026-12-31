import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ForgeVerificationObject } from '@sandforge/shared';

import { nodeRunJournal, type ForgeRunJournal } from '../../src/modules/forge/ForgeRunJournal.js';
import { copyOf1951 } from '../../src/test/writtenBy.js';
import { fieldChoicesJson, leftOutOf, perhapsLeftOutLines } from './leftOutByChoice.js';

const CHOICES = {
  fieldExclusions: { Contact: ['AccountId'] },
  fieldMappings: { Contact: { ReportsToId: 'Manager__c' } },
};

describe('what a clone was told to leave out, told to its verification', () => {
  let dir: string;
  let journals: ForgeRunJournal;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-left-out-'));
    journals = nodeRunJournal(dir);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  /** The journal of a run begun with these choices. */
  async function begun(): Promise<string> {
    await journals.begin('run-1', 'tgt-org', new Date('2026-10-01T10:00:00.000Z'), {
      sourceOrgId: 'src-org',
      fingerprint: 'a'.repeat(64),
      startedWith: {
        graph: {
          nodes: [],
          edges: [],
          totalRecords: 0,
          estimatedSizeMB: 0,
          estimatedDurationSeconds: 0,
        },
        config: {
          inputMode: 'soql',
          soqlQuery: 'SELECT Id FROM Account',
          depth: 'direct',
          sourceOrgId: 'src-org',
          targetOrgId: 'tgt-org',
          anonymizePII: false,
          skipEmpty: true,
          batchSize: 'auto',
          ...CHOICES,
        },
      },
    });
    return journals.pathOf('run-1');
  }

  it('reads them from the summary, which says them when there are none too', async () => {
    const none = fieldChoicesJson({ fieldExclusions: {}, fieldMappings: {} });

    expect(await leftOutOf({ result: fieldChoicesJson(CHOICES) }, {}, journals)).toEqual({
      ...CHOICES,
      leftEmptyByTheRun: {},
    });
    expect(await leftOutOf({ result: none }, {}, journals)).toEqual({
      ...none,
      leftEmptyByTheRun: {},
    });
  });

  it('reads them from the journal of the run, for a summary of an earlier version that names it', async () => {
    const journal = await begun();

    expect(await leftOutOf({ result: {} }, { journal }, journals)).toEqual({
      ...CHOICES,
      leftEmptyByTheRun: {},
    });
  });

  it('reads them from a journal given in its place, which says none of the lookups the target refused', async () => {
    const journal = await begun();

    expect(await leftOutOf(undefined, { journal }, journals)).toEqual({
      ...CHOICES,
      leftOutUnknown: true,
      leftEmptyByTheRun: {},
    });
  });

  it('says they are not known of a clone from records an earlier version began, whose journal kept none', async () => {
    const journal = copyOf1951('stoppedClone', dir);

    expect(await leftOutOf({ result: {} }, { journal }, journals)).toEqual({
      leftOutUnknown: true,
      leftEmptyByTheRun: {},
    });
  });

  it('says they are not known when neither is there, with the mappings an earlier summary named', async () => {
    const { fieldMappings } = CHOICES;

    expect(
      await leftOutOf({ fieldMappings, result: {} }, { journal: join(dir, 'gone') }, journals),
    ).toEqual({ fieldMappings, leftOutUnknown: true, leftEmptyByTheRun: {} });
  });

  it('counts the rows written without a field, and apart those no lookup filter refused, whose records it does not name', async () => {
    const fields = [
      { field: 'AccountId', refusedBy: 'validation-rule', rows: 1 },
      { field: 'AccountId', refusedBy: 'lookup-filter', rows: 2 },
    ];
    const result = { writtenWithoutFields: [{ objectApiName: 'Contact', rows: 3, fields }] };

    expect(await leftOutOf({ result }, {}, journals)).toMatchObject({
      writtenWithout: { Contact: { AccountId: 3 } },
      writtenWithoutUnnamed: { Contact: { AccountId: 1 } },
    });
  });

  it('names the lookups found empty that it may have left out, and nothing when none is', () => {
    const contact: ForgeVerificationObject = {
      objectApiName: 'Contact',
      expected: 1,
      present: 1,
      deleted: 0,
      notVisible: 0,
      changed: 0,
      changedRecords: [],
      deletedIds: [],
      notVisibleIds: [],
      linksChecked: 1,
      linksBroken: 1,
      brokenLinks: [],
    };

    expect(perhapsLeftOutLines({ objects: [contact] })).toEqual([]);
    const [line] = perhapsLeftOutLines({
      objects: [{ ...contact, emptyPerhapsByTheRun: ['AccountId', 'ReportsToId'] }],
    });
    expect(line).toMatch(/^found empty: Contact\.AccountId, Contact\.ReportsToId\. /);
  });
});
