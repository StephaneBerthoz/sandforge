import type { SandforgePipelineFile } from '@sandforge/shared';
import { describe, expect, it } from 'vitest';
import {
  actLines,
  asksBeforeRun,
  notConfirmedRefusal,
  runQuestion,
} from './pipelineConfirmation.js';

const ORGS = [{ key: 'reg-uat', alias: 'UAT' }];
const REWIND = { id: 'r', name: 'Back', type: 'rewind', config: { orgId: 'reg-uat' } };
const COPY = { id: 'c', name: 'Copy', type: 'sync', config: { configId: 'cfg' } };
const CLEAN = { id: 'd', name: 'Clean', type: 'sync', config: { configId: 'byId' } };
const BOTH = { id: 'e', name: 'Reset', type: 'sync', config: { configId: 'both' } };
const MASK = {
  id: 'm',
  name: 'Mask',
  type: 'anonymize',
  config: {
    orgId: 'reg-uat',
    templateId: 'tpl',
    object: 'Lead',
    where: "LastName = 'Quorvath'",
    purgeHistory: true,
  },
};

const fileOf = (...steps: unknown[]): SandforgePipelineFile =>
  ({
    pipeline: { id: 'p', name: 'Nightly', steps },
    syncConfigs: {
      cfg: { name: 'Accounts', targetOrgId: 'reg-uat', mode: 'delta', propagateDeletes: true },
      byId: {
        name: 'Cleanup',
        targetOrgId: 'reg-uat',
        mode: 'full',
        objects: [
          { objectApiName: 'Account', operation: 'delete' },
          { objectApiName: 'Contact', operation: 'delete' },
        ],
      },
      both: {
        name: 'All',
        targetOrgId: 'reg-uat',
        mode: 'delta',
        propagateDeletes: true,
        objects: [{ objectApiName: 'Lead', operation: 'delete' }],
      },
    },
    maskingTemplates: { tpl: { name: 'Leads by hand' } },
  }) as unknown as SandforgePipelineFile;

describe('what a run of a pipeline asks before its first step', () => {
  it('says what each step writes over or deletes, in the order they run, no value of a filter in it', () => {
    expect(actLines(fileOf(REWIND, COPY, MASK), ORGS)).toEqual([
      'Rewind step "Back" puts UAT back to its checkpoint: it writes over what changed since, ' +
        'and deletes what was created since.',
      'Sync step "Copy" runs "Accounts" into UAT and deletes there what was deleted in its source.',
      'Anonymize step "Mask" masks Lead in UAT with "Leads by hand", those where ' +
        "LastName = '…': a snapshot of their values is taken, then they are written over. " +
        'The field history of what it masks is deleted.',
    ]);
    expect(runQuestion(fileOf(MASK), ORGS)).toMatch(
      /^Before its first step, what "Nightly" writes over or deletes:\n {2}Anonymize step .*\nRun it\?$/,
    );
  });

  it('says a Sync that deletes the records holding the ids of its source, beside what it carries over', () => {
    expect(actLines(fileOf(CLEAN, BOTH), ORGS)).toEqual([
      'Sync step "Clean" runs "Cleanup" into UAT and deletes there the records of Account, ' +
        'Contact that hold the ids it reads in its source.',
      'Sync step "Reset" runs "All" into UAT and deletes there what was deleted in its source. ' +
        'It also deletes there the records of Lead that hold the ids it reads in its source.',
    ]);
    expect(asksBeforeRun(fileOf(CLEAN))).toBe(false);
  });

  it('names a template SandForge ships by its id, and every record when the step names no object', () => {
    const [line] = actLines(
      fileOf({ ...MASK, config: { orgId: 'reg-uat', templateId: 'tpl-gdpr-standard' } }),
      ORGS,
    );
    expect(line).toBe(
      'Anonymize step "Mask" masks the records in UAT with "tpl-gdpr-standard": a snapshot of ' +
        'their values is taken, then they are written over.',
    );
  });

  it('is asked for a masking; a rewind and a sync that deletes keep the word of their own commands', () => {
    expect(asksBeforeRun(fileOf(MASK))).toBe(true);
    expect(asksBeforeRun(fileOf(REWIND, COPY))).toBe(false);
  });

  it('is a refusal, with what lifts it, where nobody can answer', () => {
    const refusal = notConfirmedRefusal(fileOf(MASK), ORGS, { yes: false, isTTY: false });
    expect(refusal).toMatchObject({
      code: 'RUN_NOT_CONFIRMED',
      wayOut: 'run it in a terminal, or add --yes.',
    });
    expect(refusal?.message).toContain('Anonymize step "Mask" masks Lead in UAT');
    expect(notConfirmedRefusal(fileOf(MASK), ORGS, { yes: true, isTTY: false })).toBeUndefined();
    expect(notConfirmedRefusal(fileOf(MASK), ORGS, { yes: false, isTTY: true })).toBeUndefined();
    expect(notConfirmedRefusal(fileOf(COPY), ORGS, { yes: false, isTTY: false })).toBeUndefined();
  });
});
