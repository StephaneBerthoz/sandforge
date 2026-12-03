/**
 * The Frozen configuration as a file of the project, and back: what the
 * Extract tab's Export writes and its Import reads, and what `sandforge
 * frozen --config` and a frozen resource of `sandforge.yaml` read. With it,
 * the dataset frozen on this machine as the line and the resource that load
 * it again.
 *
 * The configuration was kept in the editor's storage alone, and both the
 * command line and the environment asked for a file "as the panel saves it"
 * that the panel never wrote. Its file holds the keys of Frozen's own schema,
 * the one the environment holds it to, strict, and nothing of this machine:
 * the folders of the sas and of the dataset are left out — the command line
 * takes its defaults, or `--sas-dir` and `--dataset`, and the environment sets
 * its own —, and a rules file is named from the workspace's root when it is in
 * the workspace, the folder the command is run from, and left out otherwise.
 * Only the extraction reads it; a load never does. The Organization Ids of
 * the protected orgs stay: the environment carries them already.
 */

import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  FROZEN_MACHINE_KEYS,
  frozenAsCode,
  frozenConfigFileName,
  type FrozenAsCodeResult,
  type FrozenConfigExportResult,
  type FrozenConfigImportResult,
  type FrozenMachineKey,
  type FrozenProjectConfig,
  type FrozenRulesFileInFile,
} from '@sandforge/shared';

import { frozenProjectConfigPayloadSchema } from '../../bridge/validatePayload.js';
import { frozenDatasetDigest } from './datasetDigest.js';

/** The most refusals an import names: past ten, the file is not the one meant. */
const REFUSALS_SAID = 10;

/** The rules file a configuration names, as its file names it. */
function rulesFileInFile(
  rulesFilePath: string | undefined,
  workspaceFolders: readonly string[],
): FrozenRulesFileInFile {
  if (rulesFilePath === undefined) return { kind: 'none' };
  // Resolved as the extraction resolves it.
  const absolute = path.resolve(rulesFilePath);
  for (const folder of workspaceFolders) {
    const relative = path.relative(path.resolve(folder), absolute);
    const steps = relative.split(path.sep);
    if (relative !== '' && steps[0] !== '..' && !path.isAbsolute(relative)) {
      return { kind: 'relative', path: steps.join('/') };
    }
  }
  return { kind: 'leftOut' };
}

/**
 * The file of a saved configuration: its keys as Frozen's schema reads them —
 * a key no version of the schema names any more is dropped —, the folders of
 * this machine left out, the rules file as {@link rulesFileInFile} names it.
 * A configuration the schema refuses is said, where.
 */
export function frozenConfigFileOf(
  saved: FrozenProjectConfig,
  workspaceFolders: readonly string[],
): FrozenConfigExportResult {
  const checked = frozenProjectConfigPayloadSchema.safeParse(saved);
  if (!checked.success) return { refusals: refusalsOf(checked.error.issues) };
  const file: Record<string, unknown> = { ...checked.data };
  const leftOut = FROZEN_MACHINE_KEYS.filter((key) => file[key] !== undefined);
  for (const key of leftOut) delete file[key];
  const rulesFile = rulesFileInFile(checked.data.rulesFilePath, workspaceFolders);
  if (rulesFile.kind === 'relative') file['rulesFilePath'] = rulesFile.path;
  else delete file['rulesFilePath'];
  return {
    fileName: frozenConfigFileName(checked.data.rootObject),
    text: `${JSON.stringify(file, null, 2)}\n`,
    leftOut,
    rulesFile,
  };
}

/** Where a file is refused, and why, the first ten: `''` for the file as a whole. */
function refusalsOf(
  issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>,
): Array<{ path: string; message: string }> {
  return issues
    .slice(0, REFUSALS_SAID)
    .map((issue) => ({ path: issue.path.map(String).join('.'), message: issue.message }));
}

/**
 * A configuration's file as the configuration to save in place of the one
 * saved: held whole to Frozen's schema, strict, as the environment holds it —
 * a key it does not name is refused, never dropped. The file wins: what it
 * gives replaces the configuration, and what it leaves out is gone, but for
 * the folders of this machine, which its file never holds and which stay as
 * they were. A rules file named from the workspace's root is read from there.
 */
export function frozenConfigFromFile(
  raw: Record<string, unknown>,
  current: FrozenProjectConfig | null,
  workspaceFolders: readonly string[],
):
  | {
      config: FrozenProjectConfig;
      kept: Extract<FrozenConfigImportResult, { saved: true }>['kept'];
      rulesFilePath?: string;
    }
  | { refusals: Array<{ path: string; message: string }> } {
  const checked = frozenProjectConfigPayloadSchema.strict().safeParse(raw);
  if (!checked.success) return { refusals: refusalsOf(checked.error.issues) };
  const config = { ...checked.data } as FrozenProjectConfig;
  let rulesFilePath: string | undefined;
  if (config.rulesFilePath !== undefined && !path.isAbsolute(config.rulesFilePath)) {
    const root = workspaceFolders[0];
    if (root === undefined) {
      return {
        refusals: [
          {
            path: 'rulesFilePath',
            message:
              `${config.rulesFilePath} is named from the workspace's root, and no folder is ` +
              "open: open the project's folder, or give the rules file from the root of the disk",
          },
        ],
      };
    }
    rulesFilePath = path.resolve(root, config.rulesFilePath);
    config.rulesFilePath = rulesFilePath;
  }
  const kept: Array<FrozenMachineKey | 'rulesFilePath'> = [];
  for (const key of [...FROZEN_MACHINE_KEYS, 'rulesFilePath'] as const) {
    const mine = current?.[key];
    if (config[key] === undefined && mine !== undefined) {
      config[key] = mine;
      kept.push(key);
    }
  }
  return { config, kept, ...(rulesFilePath !== undefined ? { rulesFilePath } : {}) };
}

/**
 * The folders of a configuration that are not the defaults, as the panel
 * and the command line take them — the sas `~/.sandforge-sas`, the dataset
 * the sas's `dataset` —, from the root of the disk: the line names them,
 * which a file without them would not find.
 */
export function placesNotByDefault(
  config: Pick<FrozenProjectConfig, 'sasDir' | 'datasetDir'>,
  home: string = os.homedir(),
): Partial<Record<FrozenMachineKey, string>> {
  const places: Partial<Record<FrozenMachineKey, string>> = {};
  const sasDir = path.resolve(config.sasDir ?? path.join(home, '.sandforge-sas'));
  if (config.sasDir !== undefined && sasDir !== path.resolve(home, '.sandforge-sas')) {
    places.sasDir = sasDir;
  }
  if (config.datasetDir !== undefined) {
    const datasetDir = path.resolve(config.datasetDir);
    if (datasetDir !== path.join(sasDir, 'dataset')) places.datasetDir = datasetDir;
  }
  return places;
}

/**
 * The dataset frozen in `datasetDir` as the line that loads it into `target`
 * as a dry run and the frozen resource that pins it: the version its
 * manifest stamps and the digest of the files a load reads, as the
 * environment pins and checks them. No manifest, no dataset.
 *
 * @throws When the manifest does not read, or stamps no version.
 */
export async function frozenAsCodeOf(
  config: FrozenProjectConfig,
  datasetDir: string,
  target: string | undefined,
): Promise<FrozenAsCodeResult> {
  let manifest: string;
  try {
    manifest = await fs.readFile(path.join(datasetDir, 'manifest.json'), 'utf8');
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { missing: 'dataset' };
    throw err;
  }
  const version = (JSON.parse(manifest) as { version?: unknown }).version;
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error(`The manifest of the dataset at ${datasetDir} stamps no version.`);
  }
  const dataset = { version, digest: await frozenDatasetDigest(datasetDir) };
  const configFile = frozenConfigFileName(config.rootObject);
  const places = placesNotByDefault(config);
  const code = frozenAsCode({
    configFile,
    rootObject: config.rootObject,
    dataset,
    ...(target !== undefined ? { target } : {}),
    places,
  });
  return {
    configFile,
    ...(code.line !== undefined ? { line: code.line } : {}),
    yaml: code.yaml,
    dataset,
    datasetDir: path.resolve(datasetDir),
    places: FROZEN_MACHINE_KEYS.filter((key) => places[key] !== undefined),
  };
}
