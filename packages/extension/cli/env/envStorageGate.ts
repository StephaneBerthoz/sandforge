/**
 * The data storage the resources of a plan take together, against what the
 * org has left, counted as every gate counts it: what its `/limits` say, less
 * the half MB their rounding may hide and what runs from this machine wrote
 * to it that they have not counted yet (`storageRoomMB`). Held to the whole
 * MB the org says, a plan said an apply would go whose first script then
 * refused it, its own gate having taken them off; and an apply started
 * minutes after another was said the room the first had taken.
 */

import { BYTES_PER_MB, type EnvPlanGates } from '@sandforge/shared';
import {
  STORAGE_ROUNDING_MARGIN_MB,
  formatMB,
  storageCheckOf,
  storageCountedOf,
  storageCountedWords,
  storageRoomMB,
  type DataStorage,
} from '../../src/modules/forge/ForgeRunGate.js';

/** What the org says of its data storage, and what this machine wrote that it has not counted. */
export type EnvStorageLeft = Pick<DataStorage, 'remainingMB' | 'maxMB' | 'uncountedWrites'>;

/** The gate of a plan's `bytes` against `storage`, read or not; not read at all with `--quick`. */
export function storageGateOf(
  bytes: number,
  storage: EnvStorageLeft | { unread: string } | undefined,
): EnvPlanGates['storage'] {
  if (storage === undefined) return { bytes, unread: 'not read: --quick' };
  if ('unread' in storage) return { bytes, unread: storage.unread };
  const { remainingMB, maxMB } = storage;
  return {
    bytes,
    left: Math.floor(storageRoomMB(storage) * BYTES_PER_MB),
    said: {
      remainingMB,
      maxMB,
      ...storageCountedOf(storageCheckOf({ storageBytes: bytes }, storage)),
    },
  };
}

/**
 * What `target` has left, as a line of the plan says it: what the org says,
 * and in brackets what the gate took off it, when it refuses the plan or when
 * what this machine wrote is no less than what the org's own rounding hides:
 * an environment planned again minutes after its apply named the few KB of it
 * on every line. Of a plan kept before it said so, what it held the sum to.
 * Undefined when not read.
 */
export function storageLeftWords(
  gate: EnvPlanGates['storage'],
  target: string,
): string | undefined {
  const { said, bytes, left } = gate;
  if (said !== undefined) {
    const decides = left !== undefined && bytes > left;
    const wrote = said.uncountedWrites;
    const worthSaying = wrote !== undefined && wrote.mb >= STORAGE_ROUNDING_MARGIN_MB;
    const counted = decides ? said : worthSaying ? { uncountedWrites: wrote } : {};
    return `${formatMB(said.remainingMB)} MB left${storageCountedWords(counted, target)}`;
  }
  return left !== undefined ? `${formatMB(left / BYTES_PER_MB)} MB left` : undefined;
}
