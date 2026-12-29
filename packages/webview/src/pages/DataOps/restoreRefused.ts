import type { RewindErasedSince } from '@sandforge/shared';
import type { DataOpsAutomationAccord } from './DataOpsAutomation';
import type { RestoreOptions } from './BackupPanel';

/** A restore as its question sent it: what is put back, how, and what was let through. */
export interface RestoreAsked {
  /** The backup, or the set of slices. */
  id: string;
  ofSet: boolean;
  /** Of a set, the slices named: every one not restored yet when none. */
  slices?: number[];
  options: RestoreOptions;
  accord?: DataOpsAutomationAccord;
}

/** A restore refused for a person erased since its copy was kept, to ask about again. */
export interface RestoreRefused {
  asked: RestoreAsked;
  /** What the refusal says was erased: newer than the list its question showed. */
  erasedSince: RewindErasedSince;
}

/**
 * The refusal of a restore whose question can answer it: a person erased
 * since the copy was kept, whom the list it showed did not name. Null of any
 * other refusal, and of a restore this page did not ask for.
 */
export function restoreRefusedOf(
  asked: RestoreAsked | null,
  code: string | null,
  payload: Record<string, unknown> | null | undefined,
): RestoreRefused | null {
  if (asked === null || code !== 'RESTORE_PREDATES_ERASURE') return null;
  const { objects, at } = (payload?.erasedSince ?? {}) as { objects?: unknown; at?: unknown };
  if (!Array.isArray(objects) || typeof at !== 'string') return null;
  return { asked, erasedSince: { objects: objects.map(String), at } };
}

/**
 * What was erased since a copy was kept, as its question lists it: the
 * listing's, or what the refusal just said while the listing is not read
 * again yet. The newer of the two, which is what the restore is held to.
 */
export function latestErased(
  listed: RewindErasedSince | undefined,
  refused: RewindErasedSince | undefined,
): RewindErasedSince | undefined {
  if (!listed || !refused) return listed ?? refused;
  return Date.parse(refused.at) > Date.parse(listed.at) ? refused : listed;
}
