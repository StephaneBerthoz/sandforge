/**
 * The maskings `sandforge dataops` left stopped, for the other command lines
 * that put records back in the org: a rewind, its undo, the removal of a Sync
 * run, the undo of an emptying, a pipeline's Rewind step.
 *
 * They are kept in the DataOps store of the command lines, under the alias the
 * masking was given, while those commands know the org by its Organization Id
 * and run through a host whose own store holds none of them. Told of each
 * record before it is put back (`restoredRuns.ts`), a masking left stopped
 * masks it again once resumed. And for a verification, which says which of the
 * org's still wait.
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { MaskingWaiting } from '@sandforge/shared';
import { ANONYMIZATION_TEMPLATES } from '../src/bridge/templates/anonymizationTemplates.js';
import { extractErrorMessage } from '../src/core/common/extractErrorMessage.js';
import type { ConfigStore } from '../src/core/storage/ConfigStore.js';
import { AnonymizationTemplateStore } from '../src/modules/dataops/AnonymizationTemplateStore.js';
import { AUTO_PERSONAL_TEMPLATE } from '../src/modules/dataops/automaticTemplate.js';
import { BackupRecordStore, nodeBackupFiles } from '../src/modules/dataops/BackupRecordStore.js';
import { MaskingCheckpointStore } from '../src/modules/dataops/MaskingCheckpointStore.js';
import { maskingsElsewhere } from '../src/modules/dataops/maskingElsewhere.js';
import { snapshotsOfRuns } from '../src/modules/dataops/maskingRebuilt.js';
import { runsPutBackOf } from '../src/modules/dataops/maskingsAhead.js';
import { everyMaskingTold, type MaskingsTold } from '../src/modules/dataops/maskingsTold.js';
import { MaskingsWaiting } from '../src/modules/dataops/maskingsWaiting.js';
import { MaskingJournals } from '../src/modules/dataops/maskingWriteAhead.js';
import type { RunsPutBackDeps } from '../src/modules/dataops/restoredRuns.js';
import { BackupSetStore } from '../src/modules/dataops/slices/backupSet.js';
import { defaultBackupStoreOf } from './backupStore.js';
import { fileConfigStore } from './fileConfigStore.js';

/** The org a command puts records back in. */
export interface OrgPutBack {
  /** The alias the command names it by; absent, its Organization Id alone tells its maskings. */
  alias?: string;
  organizationId: string;
}

/** The templates that ship: any other is one the store holds. */
const SHIPPED = [AUTO_PERSONAL_TEMPLATE, ...ANONYMIZATION_TEMPLATES];

/** Whether two Organization Ids, of 15 or 18 characters, are one org's. */
function sameOrg(a: string, b: string): boolean {
  return a.slice(0, 15) === b.slice(0, 15);
}

/**
 * The names the store keeps the maskings of an org under: its alias, its
 * Organization Id, and any other alias a snapshot or a set of it was taken
 * under.
 */
function namesOf(config: ConfigStore, { alias, organizationId }: OrgPutBack): string[] {
  const names = new Set([...(alias !== undefined ? [alias] : []), organizationId]);
  const taken = (kept: { orgId?: unknown; organizationId?: unknown } | undefined): void => {
    if (typeof kept?.orgId !== 'string' || typeof kept.organizationId !== 'string') return;
    if (sameOrg(kept.organizationId, organizationId)) names.add(kept.orgId);
  };
  for (const key of config.getKeysByPrefix('backup:')) {
    // `backup:<id>` is a snapshot; `backup:<id>:<object>` holds its records.
    if (!key.slice('backup:'.length).includes(':')) taken(config.get(key));
  }
  for (const set of new BackupSetStore(config).list()) taken(set);
  return [...names];
}

/**
 * The maskings left stopped on an org in the store of `sandforge dataops`,
 * told as one, and said in the command line's words. Undefined when the store
 * was never made, which is not made here, or does not read, which is said.
 *
 * @param say - Where a store that does not read is said.
 * @param storeDir - The store; the one the commands use when they name none.
 */
export function maskingsOfStore(
  org: OrgPutBack,
  say: (line: string) => void,
  storeDir: string = defaultBackupStoreOf(),
): MaskingsTold | undefined {
  const listed = join(storeDir, 'snapshots.json');
  if (!existsSync(listed)) return undefined;
  try {
    const config = fileConfigStore(listed);
    const files = new BackupRecordStore(nodeBackupFiles(storeDir));
    const checkpoints = new MaskingCheckpointStore(config);
    const templates = new AnonymizationTemplateStore(config);
    const all = new BackupSetStore(config);
    const journals = new MaskingJournals({
      backups: () => files.directory,
      checkpoints: () => checkpoints,
      log: say,
      // Where a run stopped is made again here as its resume makes it, or a
      // resume would take it from the notes left, past what is put back now.
      snapshots: (orgId, templateId) => snapshotsOfRuns(config, orgId, templateId),
      setOpen: (orgId, templateId) => all.openFor(orgId, templateId) !== undefined,
      writtenByOthers: () => maskingsElsewhere(org.organizationId),
    });
    // An alias may name another org than it did, a sandbox refreshed: the set
    // that says which org it masked is of that org alone.
    const setsIn = (store: ConfigStore): RunsPutBackDeps['sets'] => {
      const kept = new BackupSetStore(store);
      return {
        list: (orgId) =>
          kept
            .list(orgId)
            .filter(
              ({ organizationId }) =>
                organizationId === undefined || sameOrg(organizationId, org.organizationId),
            ),
        get: (setId) => kept.get(setId),
        save: (set) => kept.save(set),
      };
    };
    const told = everyMaskingTold(
      namesOf(config, org).map((orgId) =>
        runsPutBackOf({
          orgId,
          config,
          journals,
          templateRules: (id) =>
            (SHIPPED.find((template) => template.id === id) ?? templates.load(id))?.rules,
          setsIn,
          files,
        }),
      ),
    );
    if (!told) return undefined;
    const lines: MaskingsTold['lines'] = () => told.lines(undefined, true);
    return {
      before: (...args) => told.before(...args),
      beforeUndelete: (...args) => told.beforeUndelete(...args),
      beforeCreate: (...args) => told.beforeCreate(...args),
      goneThrough: (heldAt) => told.goneThrough(heldAt),
      madeAgain: (ids) => told.madeAgain(ids),
      rehearsed: (inClear) => told.rehearsed(inClear),
      get touched() {
        return told.touched;
      },
      lines,
      notices: () => told.notices(),
      sentence: () => told.sentence(undefined, true),
    };
  } catch (err: unknown) {
    say(
      `The maskings kept in ${storeDir} could not be read (${extractErrorMessage(err)}): one left ` +
        'stopped there is not told of the records put back, and its resume would leave them ' +
        'unmasked. Give it up, sandforge dataops anonymize --abandon, and run it again.',
    );
    return undefined;
  }
}

/**
 * The maskings of an org a store keeps stopped before their end, the last to
 * stop first. Read alone: nothing of them changes. The place rebuilt from the
 * journal of a run killed is held in memory, its mark left where its resume
 * looks for it.
 *
 * @param org - The org, by the alias the store keeps them under and by its
 *   Organization Id, which those another command line writes now are noted under.
 */
export function maskingsWaitingIn(storeDir: string, org: Required<OrgPutBack>): MaskingWaiting[] {
  const config = fileConfigStore(join(storeDir, 'snapshots.json'), { readOnly: true });
  const templates = new AnonymizationTemplateStore(config);
  const sets = new BackupSetStore(config);
  const writtenByOthers = () => maskingsElsewhere(org.organizationId);
  const journals = new MaskingJournals({
    backups: () => new BackupRecordStore(nodeBackupFiles(storeDir)).directory,
    checkpoints: () => new MaskingCheckpointStore(config),
    log: () => undefined,
    readOnly: () => true,
    snapshots: (alias, templateId) => snapshotsOfRuns(config, alias, templateId),
    setOpen: (alias, templateId) => sets.openFor(alias, templateId) !== undefined,
    filedUnder: () => org.organizationId,
    writtenByOthers,
  });
  return new MaskingsWaiting({
    checkpoints: () => new MaskingCheckpointStore(config),
    journals,
    sets: () => sets,
    templateOf: (id) => SHIPPED.find((template) => template.id === id) ?? templates.load(id),
    writtenByOthers,
    isKept: (backupId) => config.has(`backup:${backupId}`),
  }).saidOn(org.alias);
}
