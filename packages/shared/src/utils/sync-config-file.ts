/**
 * A saved Sync configuration as a file of the project: what the Saved tab's
 * Export writes, what its Import and `sandforge sync --config-file` read.
 *
 * A configuration was kept in the editor's storage alone, on one machine, and
 * the command line asked for a file "as the panel saves one" that the panel
 * never wrote. The file holds the configuration as the run checks it, the two
 * orgs it was saved between written as their roles, `source` and `target`:
 * an org's id is the editor's own, and the command line runs a file between
 * the two orgs it is given, whatever the file names. The keys a configuration
 * holds are kept, and no other: nothing the editor keeps beside it — the
 * dates it was saved, a salt — goes into a file that is handed on.
 */

import { ANONYMIZE_EVERYTHING_FLAG, type RunAnonymizationMode } from './anonymization-mode.js';
import { fileNameOf, sandforgeDryRunLine } from './command-line.js';

/** What a configuration's file is named with: `accounts.sandforge-sync.json`. */
export const SYNC_CONFIG_FILE_SUFFIX = '.sandforge-sync.json';

/**
 * The most characters a configuration's file holds: a configuration of 100
 * objects, each with its mappings and rules, stays well under it.
 */
export const SYNC_CONFIG_FILE_MAX_CHARS = 1_000_000;

/** The roles a file names the two orgs by. */
export const SYNC_CONFIG_FILE_ROLES = { source: 'source', target: 'target' } as const;

/**
 * Where the command line keeps a configuration between its runs, with its
 * watermarks and the files it copied (`--store`): the project's `.sandforge`
 * folder, which Forge's templates already live in.
 */
export const SYNC_CONFIG_STORE_DIR = '.sandforge/sync';

/**
 * The keys a configuration's file holds: its id, which its watermarks are
 * kept under between runs, those the configuration's schema names
 * (`syncConfigSchema`, which the tests hold this list to: the page that
 * exports parses no zod before it paints), and `anonymize`, the
 * configuration's own choice to anonymize or not. Its restore-point flag is
 * left out: always false, as no Sync keeps a restore point, and read as
 * false where the file does not give it.
 */
export const SYNC_CONFIG_FILE_KEYS: readonly string[] = [
  'id',
  'name',
  'description',
  'sourceOrgId',
  'targetOrgId',
  'direction',
  'mode',
  'objects',
  'conflictStrategy',
  'propagateDeletes',
  'files',
  'keepContactPoints',
  'anonymize',
  'acceptUnreadClassification',
  'matched',
];

const FILE_KEYS: ReadonlySet<string> = new Set(SYNC_CONFIG_FILE_KEYS);

/** The name a configuration's file is offered under: its name in lower-case words. */
export function syncConfigFileName(name: string): string {
  return fileNameOf(name, SYNC_CONFIG_FILE_SUFFIX, 'sync');
}

/**
 * What a configuration's file holds: the configuration as it was saved, its
 * orgs as their roles, without any key but those a configuration holds.
 */
export function syncConfigFileOf(
  config: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const kept: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(config)) {
    if (FILE_KEYS.has(key) && value !== undefined) kept[key] = value;
  }
  kept['sourceOrgId'] = SYNC_CONFIG_FILE_ROLES.source;
  kept['targetOrgId'] = SYNC_CONFIG_FILE_ROLES.target;
  return kept;
}

/** The file of a configuration as text: indented JSON, a line feed at its end. */
export function syncConfigFileText(config: Readonly<Record<string, unknown>>): string {
  return `${JSON.stringify(syncConfigFileOf(config), null, 2)}\n`;
}

/** A file read as a configuration to save, or why it is not one. */
export type SyncConfigFileReading =
  | { ok: true; config: Record<string, unknown> }
  | { ok: false; reason: 'too_large' | 'not_json' | 'not_config' };

/**
 * A file's text read as a configuration, before the host checks it with the
 * schema a save and a run check: JSON, an object, with a name and objects.
 * A byte-order mark at its start is read past, as a file saved on Windows
 * holds one.
 */
export function readSyncConfigFile(text: string): SyncConfigFileReading {
  if (text.length > SYNC_CONFIG_FILE_MAX_CHARS) return { ok: false, reason: 'too_large' };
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
    typeof (raw as Record<string, unknown>)['name'] !== 'string' ||
    !Array.isArray((raw as Record<string, unknown>)['objects'])
  ) {
    return { ok: false, reason: 'not_config' };
  }
  return { ok: true, config: raw as Record<string, unknown> };
}

/**
 * The configuration a file holds, to save between the two orgs picked: the
 * orgs it names, roles or ids of another machine, replaced by those; an id
 * of its own when it names none.
 */
export function syncConfigFromFile(
  config: Readonly<Record<string, unknown>>,
  orgs: { sourceOrgId: string; targetOrgId: string },
  newId: () => string,
): Record<string, unknown> {
  const id = config['id'];
  return {
    ...syncConfigFileOf(config),
    id: typeof id === 'string' && id !== '' ? id : newId(),
    sourceOrgId: orgs.sourceOrgId,
    targetOrgId: orgs.targetOrgId,
  };
}

/**
 * The line that runs a configuration's file from a terminal, as a dry run:
 * between the two orgs by their aliases, the file as Export names it, kept
 * between runs in the project's `.sandforge` folder — and, in the mode
 * everything, with `--anonymize-everything`.
 *
 * A configuration that follows the mode keeps no `anonymize`, so that it
 * follows it wherever it runs; and the command line runs `standard` unless
 * told. Copied without the mode from an editor anonymizing everything, the
 * line wrote names, addresses and birthdates as the source held them, and
 * its dry run said nothing of it.
 *
 * @param mode - The editor's mode; absent, `standard`.
 */
export function syncConfigFileLine(
  fileName: string,
  source: string,
  target: string,
  mode?: RunAnonymizationMode,
): string {
  return sandforgeDryRunLine(
    ['sync'],
    [
      '--source',
      source,
      '--target',
      target,
      '--config-file',
      fileName,
      '--store',
      SYNC_CONFIG_STORE_DIR,
      ...(mode === 'everything' ? [ANONYMIZE_EVERYTHING_FLAG] : []),
    ],
  );
}
