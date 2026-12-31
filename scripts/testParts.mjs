/**
 * Splits a package's test files between the parts of a run (`vitest run
 * --shard=2/4`) by the time they take.
 *
 * Vitest deals the files out by a hash of their path, the same number to each
 * part. The extension has 1 200 files, 20 of which take half of its time: a
 * hash puts four of them on one runner and none on the next, and the run lasts
 * as long as the slowest part. Here the longest files are dealt first, each to
 * the part with the least to do so far.
 *
 * A file this table does not name counts as an ordinary one. A figure out of
 * date makes a part slower than another; it cannot make a file run twice or
 * not at all, which `scripts/testParts.test.mjs` holds.
 */
import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BaseSequencer } from 'vitest/node';

/**
 * The files over ten seconds on one of the runners, by their path from the
 * repository. Read from the CI log of 2026-12-21, where each line of a test
 * file ends with the time it took: seconds on Linux, macOS and Windows.
 *
 * @type {Readonly<Record<string, readonly [linux: number, darwin: number, win32: number]>>}
 */
export const SLOW_FILES = {
  'packages/extension/src/modules/forge/ForgeExecutor.memory.test.ts': [60, 90, 80],
  'packages/extension/src/modules/forge/ForgeExecutor.wholeOrg.memory.test.ts': [75, 110, 100],
  'packages/extension/src/modules/forge/ForgeExecutor.wholeOrgResume.memory.test.ts': [50, 85, 80],
  'packages/extension/src/modules/checkpoint/rewindOrg.test.ts': [84, 52, 462],
  'packages/extension/src/modules/checkpoint/rewindOrg.property.test.ts': [211, 118, 352],
  'packages/extension/src/modules/checkpoint/rewindOrg.scenarios.test.ts': [35, 19, 231],
  'packages/extension/src/modules/checkpoint/rewindDiff.test.ts': [41, 31, 203],
  'packages/extension/src/bridge/handlers/CheckpointHandler.test.ts': [29, 18, 190],
  'packages/extension/cli/sandforge-checkpoint.host.test.ts': [20, 16, 147],
  'packages/extension/cli/jsonFailure.scripts.test.ts': [100, 107, 122],
  'packages/extension/cli/scriptsEnd.scripts.test.ts': [115, 115, 1],
  'packages/extension/src/modules/checkpoint/undoRewind.test.ts': [21, 14, 120],
  'packages/extension/src/modules/forge/journalRecords.memory.test.ts': [79, 108, 106],
  'packages/extension/cli/env/envApply.property.test.ts': [103, 68, 31],
  'packages/extension/src/bridge/handlerErrorChannels.part1.test.ts': [25, 60, 30],
  'packages/extension/src/bridge/handlerErrorChannels.part2.test.ts': [25, 60, 30],
  'packages/extension/src/bridge/handlerErrorChannels.part3.test.ts': [25, 60, 30],
  'packages/extension/src/modules/checkpoint/replay/replayLoad.memory.test.ts': [62, 40, 38],
  'packages/extension/cli/checkpointReplay.test.ts': [42, 37, 48],
  'packages/extension/src/modules/checkpoint/rewindOrg.selection.property.test.ts': [38, 17, 9],
  'packages/extension/src/bridge/handlers/FrozenDatasetHandler.replay.test.ts': [35, 33, 35],
  'packages/extension/src/modules/checkpoint/rewindEstimate.requests.test.ts': [34, 15, 29],
  'packages/extension/src/modules/checkpoint/rewindPlan.test.ts': [6, 4, 31],
  'packages/extension/src/modules/checkpoint/takeCheckpoint.test.ts': [10, 9, 31],
  'packages/extension/src/modules/checkpoint/undoCheckpoint.test.ts': [6, 5, 24],
  'packages/extension/src/bridge/handlers/DataOpsHandler.sliceRestore.test.ts': [19, 23, 15],
  'packages/extension/cli/sandforge-mcp.test.ts': [14, 16, 22],
  'packages/extension/cli/sandforge-clone.untypedTarget.test.ts': [19, 22, 1],
  'packages/extension/src/bridge/handlers/FrozenDatasetHandler.writePath.test.ts': [21, 21, 21],
  'packages/extension/cli/env/envRecover.property.test.ts': [17, 10, 3],
  'packages/extension/cli/wholeOutput.test.ts': [16, 16, 16],
  'packages/extension/src/modules/checkpoint/undoRewind.memory.test.ts': [14, 16, 10],
  'packages/webview/src/styles/design-system.test.ts': [63, 53, 45],
  'packages/webview/src/components/ui/Icon.test.tsx': [16, 5, 5],
  'packages/shared/src/types/messages/emittedChannels.test.ts': [18, 8, 11],
};

/** What any other file counts for: most of it is loading what it imports. */
const ORDINARY = 1.5;

const COLUMN = { linux: 0, darwin: 1, win32: 2 };

/**
 * The seconds a file counts for on a system, by its path from the repository.
 *
 * @param {string} path
 * @param {string} [platform]
 * @returns {number}
 */
export function secondsOf(path, platform = process.platform) {
  return SLOW_FILES[path]?.[COLUMN[platform] ?? 0] ?? ORDINARY;
}

/**
 * The files of part `index` (from 1) of `count`: every file goes to one part,
 * the same one whatever order they are given in and whichever part asks.
 *
 * @param {readonly string[]} paths
 * @param {number} index
 * @param {number} count
 * @param {string} [platform]
 * @returns {string[]}
 */
export function partOf(paths, index, count, platform = process.platform) {
  const load = Array.from({ length: count }, () => 0);
  const mine = [];
  const longestFirst = [...paths].sort(
    (a, b) => secondsOf(b, platform) - secondsOf(a, platform) || (a < b ? -1 : a > b ? 1 : 0),
  );
  for (const path of longestFirst) {
    const part = load.indexOf(Math.min(...load));
    load[part] += secondsOf(path, platform);
    if (part === index - 1) mine.push(path);
  }
  return mine;
}

const REPOSITORY = fileURLToPath(new URL('..', import.meta.url));

/** Deals the files to the parts by time, and starts a part with its longest. */
export class TimedSequencer extends BaseSequencer {
  async shard(files) {
    const { index, count } = this.ctx.config.shard ?? { index: 1, count: 1 };
    const byPath = new Map(files.map((file) => [pathOf(file), file]));
    return partOf([...byPath.keys()], index, count).map((path) => byPath.get(path));
  }

  async sort(files) {
    const ordinary = await super.sort(files);
    return ordinary.sort((a, b) => secondsOf(pathOf(b)) - secondsOf(pathOf(a)));
  }
}

const pathOf = (file) => relative(REPOSITORY, file.moduleId).replaceAll('\\', '/');
