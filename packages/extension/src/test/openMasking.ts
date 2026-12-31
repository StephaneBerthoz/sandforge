import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { ANONYMIZATION_TEMPLATES } from '../bridge/templates/anonymizationTemplates.js';
import type { ConfigStore } from '../core/storage/ConfigStore.js';
import { BackupRecordStore, nodeBackupFiles } from '../modules/dataops/BackupRecordStore.js';
import {
  MaskingCheckpointStore,
  maskingFingerprint,
} from '../modules/dataops/MaskingCheckpointStore.js';
import { askedOfMasking } from '../modules/dataops/maskingLine.js';
import { BackupSetStore, type BackupSet } from '../modules/dataops/slices/backupSet.js';
import { RefusedRows } from '../modules/dataops/slices/refusedRows.js';

/** The masking in slices {@link openMasking} leaves, as a test says it. */
export interface OpenMasking {
  /** The org, as the store names it: an alias, or a registry's id. */
  orgId: string;
  organizationId?: string;
  setId?: string;
  objectApiName: string;
  /** The field it masks. */
  field: string;
  /** The last Id of its one slice, whose records it masked every one. */
  lastId: string;
  /** Whether it was done with the object, its last slice read. */
  done?: boolean;
  /** When it last did anything. */
  lastActivityAt: string;
}

/**
 * Keep a masking in slices left open: one slice of nine records, each masked.
 * What a resume masks again of it is what its slice's list names (`listed`).
 *
 * @param config - Where its manifest is kept.
 * @param folder - The backups' folder, its slices' lists beside them.
 */
export function openMasking(
  config: ConfigStore,
  folder: string,
  of: OpenMasking,
): { set: () => BackupSet; listed: () => Promise<string[]> } {
  const setId = of.setId ?? 'set-1';
  // A masking in slices makes it with its first slice's snapshot.
  mkdirSync(join(folder, 'backups'), { recursive: true });
  const sets = new BackupSetStore(config);
  sets.save({
    setId,
    kind: 'masking',
    orgId: of.orgId,
    ...(of.organizationId !== undefined ? { organizationId: of.organizationId } : {}),
    templateId: 'tpl-1',
    size: 100,
    state: 'open',
    startedAt: of.lastActivityAt,
    lastActivityAt: of.lastActivityAt,
    requestsSpent: 1,
    objects: [
      {
        objectApiName: of.objectApiName,
        select: `Id, ${of.field}`,
        done: of.done ?? false,
        slices: [
          {
            index: 1,
            lastId: of.lastId,
            rows: 9,
            snapshotId: `${setId}-s0001`,
            state: 'masked',
            masked: 9,
            refused: 0,
            deletedSince: 0,
            nothingToMask: 0,
            sizeUsed: 100,
          },
        ],
      },
    ],
  });
  const set = (): BackupSet => {
    const kept = sets.get(setId);
    if (!kept) throw new Error(`The set ${setId} is no longer kept.`);
    return kept;
  };
  return {
    set,
    listed: () =>
      new RefusedRows(new BackupRecordStore(nodeBackupFiles(folder)), of.objectApiName).idsOf(
        set().objects[0].slices[0],
      ),
  };
}

/**
 * Keep a masking of whole objects stopped before its end, its contacts not all
 * masked, and the listing of the snapshot it took first, which its resume reads.
 *
 * @param of.id - Its run; its snapshot is `<id>-snapshot`.
 * @param of.takenAt - When it took the snapshot, and stopped.
 * @returns The id of the snapshot.
 */
export function stoppedMasking(
  config: ConfigStore,
  of: { orgId: string; id: string; takenAt: string },
): string {
  const template = ANONYMIZATION_TEMPLATES.find(({ id }) => id === 'tpl-gdpr-standard');
  if (!template) throw new Error('The template is no longer shipped.');
  const { orgId, id, takenAt } = of;
  const objects = ['Contact'];
  new MaskingCheckpointStore(config).save({
    id,
    orgId,
    templateId: template.id,
    fingerprint: maskingFingerprint(template.rules, objects, undefined, undefined),
    savedAt: takenAt,
    snapshot: true,
    objects: [
      { objectApiName: 'Contact', done: false, refused: [], afterId: '003000000000009AAA' },
    ],
    asked: askedOfMasking({ objects }, objects),
    left: 12,
  });
  const snapshot = `${id}-snapshot`;
  config.set(
    `backup:${snapshot}`,
    {
      operationId: snapshot,
      orgId,
      objects: [{ objectApiName: 'Contact', recordCount: 21, truncated: false }],
      totalRecords: 21,
      timestamp: takenAt,
    },
    'backups',
  );
  return snapshot;
}
