import type { ForgeSampleOptions } from '../types/forge.types.js';

/**
 * What an option of a sample left out comes to: the roots drawn by seed 1,
 * spread over each object; the records an optional lookup names copied; a
 * hundred children of a record per relation; one root of each object kept
 * whatever the share, as Autopilot keeps one.
 */
export const FORGE_SAMPLE_DEFAULTS = {
  seed: 1,
  draw: 'uniform',
  parents: 'all',
  children: 100,
  floor: 1,
} as const satisfies Required<
  Pick<ForgeSampleOptions, 'seed' | 'draw' | 'parents' | 'children' | 'floor'>
>;
