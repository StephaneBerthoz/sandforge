/**
 * The Frozen Dataset panel's configuration as a file of the project, and its
 * dataset as the line that loads it from a terminal and the frozen resource
 * of `sandforge.yaml` that pins it.
 *
 * The configuration lived in the editor's storage alone, and the command line
 * and the frozen resource both read a file "as the panel saves it" that the
 * panel never wrote. The file holds the keys the configuration's schema names
 * and nothing of this machine: the folders of the sas and of the dataset are
 * left out, and a rules file inside the workspace is named from its root. The
 * dataset itself stays outside the repository: the resource names it by a
 * variable, and pins it by the version its manifest stamps and its digest.
 * A folder of this machine the panel does not keep by default goes on the
 * line alone, which is copied to the clipboard and never into a file.
 */

import { envResourceNameOf, fileNameOf, sandforgeDryRunLine } from './command-line.js';
import { yamlOf } from './yaml-text.js';

/** What a configuration's file is named with: `case.sandforge-frozen.json`. */
export const FROZEN_CONFIG_FILE_SUFFIX = '.sandforge-frozen.json';

/**
 * The most characters a configuration's file holds, as the environment reads
 * one: a configuration holds rules and keys, no record.
 */
export const FROZEN_CONFIG_FILE_MAX_CHARS = 1_000_000;

/** The variable the resource reads the dataset's folder from: it lives outside the repository. */
export const FROZEN_DATASET_ENV = 'SANDFORGE_FROZEN_DATASET';

/** The keys of a configuration that name a folder of this machine, left out of its file. */
export const FROZEN_MACHINE_KEYS = ['sasDir', 'datasetDir'] as const;

/** A key of a configuration that names a folder of this machine. */
export type FrozenMachineKey = (typeof FROZEN_MACHINE_KEYS)[number];

/** The name a configuration's file is offered under: its root object in lower-case words. */
export function frozenConfigFileName(rootObject: string): string {
  return fileNameOf(rootObject, FROZEN_CONFIG_FILE_SUFFIX, 'frozen');
}

/**
 * What became of the rules file a configuration names, in its file: named
 * from the workspace's root, left out — outside the workspace, it is a file of
 * this machine —, or none named.
 */
export type FrozenRulesFileInFile =
  | { kind: 'relative'; path: string }
  | { kind: 'leftOut' }
  | { kind: 'none' };

/** What `frozen:config:export` answers: the file to save, or what is missing to write one. */
export type FrozenConfigExportResult =
  | {
      /** The name the Save dialog offers. */
      fileName: string;
      /** The file: indented JSON, a line feed at its end. */
      text: string;
      /** The folders of this machine the configuration gave, left out. */
      leftOut: FrozenMachineKey[];
      rulesFile: FrozenRulesFileInFile;
    }
  | { missing: 'config' }
  /** A configuration saved that the schema no longer takes, where: no file the environment would refuse. */
  | { refusals: Array<{ path: string; message: string }> };

/** What `frozen:config:import` answers: the configuration saved, or why the file is refused. */
export type FrozenConfigImportResult =
  | {
      saved: true;
      /** The folders of this machine the file did not give, kept as they were. */
      kept: Array<FrozenMachineKey | 'rulesFilePath'>;
      /** The rules file the file names from the workspace's root, now from the root of the disk. */
      rulesFilePath?: string;
    }
  | {
      saved: false;
      /** Where the file is refused, and why, the first ten. */
      refusals: Array<{ path: string; message: string }>;
    };

/** The dataset a resource pins: the version its manifest stamps, and its digest. */
export interface FrozenDatasetPin {
  version: string;
  digest: string;
}

/** What `frozen:asCode` answers: the line and the resource, or what is missing to give them. */
export type FrozenAsCodeResult =
  | {
      /** The configuration's file the line and the resource read, as Export names it. */
      configFile: string;
      /** `npx sandforge frozen load --dry-run …`, when an org to load into is named. */
      line?: string;
      /** The resource, under `resources:`, as YAML. */
      yaml: string;
      dataset: FrozenDatasetPin;
      /** The folder of the dataset on this machine, which the variable is to hold. */
      datasetDir: string;
      /** The folders of this machine the line names, the panel's not being the defaults. */
      places: FrozenMachineKey[];
    }
  | { missing: 'config' | 'dataset' };

/** What a dataset is turned into code from. */
export interface FrozenDatasetToCode {
  /** The configuration's file, as Export names it. */
  configFile: string;
  /** What the resource is named after: the dataset's root object. */
  rootObject: string;
  dataset: FrozenDatasetPin;
  /** sf CLI alias of the org to load into; none, no line. */
  target?: string;
  /** The folders of this machine that are not the defaults, which the line alone names. */
  places?: Partial<Record<FrozenMachineKey, string>>;
}

/** What a dataset is given back as. */
export interface FrozenAsCode {
  /** `npx sandforge frozen load --dry-run --config <file> --target <alias> …`. */
  line?: string;
  /** The resource's name and its keys, as the file's schema reads them. */
  resource: { name: string; keys: Record<string, unknown> };
  /** The resource under `resources:`, as YAML. */
  yaml: string;
}

/** The flag of the command line that names each folder of this machine. */
const PLACE_FLAGS: Readonly<Record<FrozenMachineKey, string>> = {
  sasDir: '--sas-dir',
  datasetDir: '--dataset',
};

/**
 * A dataset as the line that loads it again from a terminal, as a dry run,
 * and the frozen resource of `sandforge.yaml` that pins it. The line names a
 * folder of this machine only where the panel's is not the default, which a
 * file without it would not find; the resource never names one: the
 * environment keeps its own sas, and reads the dataset's folder from
 * {@link FROZEN_DATASET_ENV}.
 */
export function frozenAsCode(run: FrozenDatasetToCode): FrozenAsCode {
  const name = envResourceNameOf(`frozen ${run.rootObject}`, 'frozen');
  const keys: Record<string, unknown> = {
    kind: 'frozen',
    config: run.configFile,
    dataset: {
      path: { env: FROZEN_DATASET_ENV },
      version: run.dataset.version,
      digest: run.dataset.digest,
    },
  };
  const places = FROZEN_MACHINE_KEYS.flatMap((key) => {
    const place = run.places?.[key];
    return place === undefined ? [] : [PLACE_FLAGS[key], place];
  });
  return {
    ...(run.target !== undefined
      ? {
          line: sandforgeDryRunLine(
            ['frozen', 'load'],
            ['--config', run.configFile, '--target', run.target, ...places],
          ),
        }
      : {}),
    resource: { name, keys },
    yaml: yamlOf({ resources: { [name]: keys } }),
  };
}

/** A file read as a configuration to import, or why it is not one. */
export type FrozenConfigFileReading =
  | { ok: true; config: Record<string, unknown> }
  | { ok: false; reason: 'too_large' | 'not_json' | 'not_config' };

/**
 * A file's text read as a configuration, before the host checks it with the
 * schema the environment holds it to: JSON, an object, with a root object. A
 * byte-order mark at its start is read past, as a file saved on Windows holds
 * one.
 */
export function readFrozenConfigFile(text: string): FrozenConfigFileReading {
  if (text.length > FROZEN_CONFIG_FILE_MAX_CHARS) return { ok: false, reason: 'too_large' };
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    return { ok: false, reason: 'not_json' };
  }
  if (
    typeof raw !== 'object' ||
    raw === null ||
    Array.isArray(raw) ||
    typeof (raw as Record<string, unknown>)['rootObject'] !== 'string'
  ) {
    return { ok: false, reason: 'not_config' };
  }
  return { ok: true, config: raw as Record<string, unknown> };
}
