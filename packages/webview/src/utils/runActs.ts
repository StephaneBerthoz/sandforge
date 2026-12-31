import type { TFunction } from 'i18next';

/**
 * The runs whose module does not say what they did: DataOps masks, backs up,
 * restores and deletes, and the removal of what a run created files under the
 * module of that run. A clone, a load or a seed is named by its module.
 */
const ACTS = [
  'anonymize_execute',
  'backup_create',
  'backup_restore',
  'cleanup_delete',
  'delete_execute',
  'subject_erase',
  'empty_undo',
  'checkpoint_take',
  'checkpoint_rewind',
  'checkpoint_undo',
  'checkpoint_replay',
  'seed_clone',
  'seed_csv_import',
  'metadata_deploy',
  'realtime_sync',
  'users_apply',
] as const;

/** What a run did, in a word or two; undefined when its module says it, or its entry does not. */
export function runAct(t: TFunction, action: string | undefined): string | undefined {
  const act = ACTS.find((name) => name === action);
  return act && t(`home.acts.${act}`);
}
