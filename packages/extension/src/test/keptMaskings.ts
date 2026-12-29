/**
 * What the store keeps of where the maskings of a template stopped, as a
 * test reads it, and as an earlier version left it.
 *
 * This version keeps one stopping point for each line of a masking
 * (`maskingLine.ts`), under a key a test has no reason to spell. Version
 * 1.95.1 kept one per org and template, under their two names alone, and said
 * nothing of the objects asked for nor of how many records were left.
 */

import type { ConfigStore } from '../core/storage/ConfigStore.js';

type Store = Pick<ConfigStore, 'get' | 'getKeysByPrefix'>;

const CATEGORY = 'anonymizationCheckpoints';

/** The key an earlier version kept the stopping point of a template on an org under. */
export function earlierKeyOf(orgId: string, templateId: string): string {
  return `anonymization:checkpoint:${orgId}:${templateId}`;
}

/** The keys of the stopping points kept of a template on an org, whichever version kept them. */
export function stoppingKeysOf(store: Store, orgId: string, templateId: string): string[] {
  const first = earlierKeyOf(orgId, templateId);
  return store
    .getKeysByPrefix(first)
    .filter((key) => key === first || key.startsWith(`${first}:`))
    .sort();
}

/** The one stopping point kept of a template on an org, as it is in the store; none when none is. */
export function stoppingPointOf<T = Record<string, unknown>>(
  store: Store,
  orgId: string,
  templateId: string,
): T | undefined {
  const [key, ...others] = stoppingKeysOf(store, orgId, templateId);
  if (others.length > 0) throw new Error(`${others.length + 1} maskings of ${templateId} stopped`);
  return key === undefined ? undefined : store.get<T>(key);
}

/** Change the one stopping point kept of a template on an org, where it is. */
export function editStoppingPoint(
  store: Store & Pick<ConfigStore, 'set'>,
  orgId: string,
  templateId: string,
  edit: (kept: Record<string, unknown>) => Record<string, unknown>,
): void {
  const kept = stoppingPointOf(store, orgId, templateId);
  const [key] = stoppingKeysOf(store, orgId, templateId);
  if (!kept || key === undefined) throw new Error(`No masking of ${templateId} stopped`);
  store.set(key, edit(kept), CATEGORY);
}

/** Keep the one stopping point of a template on an org as version 1.95.1 did. */
export function keptByEarlierVersion(
  store: Store & Pick<ConfigStore, 'set' | 'delete'>,
  orgId: string,
  templateId: string,
): void {
  const kept = stoppingPointOf(store, orgId, templateId);
  const [key] = stoppingKeysOf(store, orgId, templateId);
  if (!kept || key === undefined) throw new Error(`No masking of ${templateId} stopped`);
  const before = { ...kept };
  delete before.asked;
  delete before.left;
  store.delete(key);
  store.set(earlierKeyOf(orgId, templateId), before, CATEGORY);
}
