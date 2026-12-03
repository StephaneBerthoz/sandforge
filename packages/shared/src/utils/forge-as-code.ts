/**
 * A Forge run of the panel as the line that runs it again from a terminal,
 * and as a forge resource of `sandforge.yaml`.
 *
 * What a run decided beyond its input — the decisions taken on its gaps, the
 * objects and fields it left out, its filters and mappings, its depth and
 * caps, its anonymization down to the fields — is what a template holds: the
 * line and the resource name the run's template, as the results' Export
 * writes it, and say beside it what the run cloned from. A clone of the whole
 * org takes no template; its line and resource say whether it anonymizes, each
 * category by its default method, and its contact points themselves.
 */

import type { ForgeConfig } from '../types/forge.types.js';
import { FORGE_ROOTS_MAX } from './forge-run-gate.js';
import { envResourceNameOf, sandforgeDryRunLine } from './command-line.js';
import { soqlRootQuery } from './soqlRoot.js';
import { yamlOf } from './yaml-text.js';

/** The role a resource names the org it clones from by. */
export const FORGE_SOURCE_ROLE = 'source';

/** The variable a file reads the source org's alias from, as its `orgs` example names it. */
export const FORGE_SOURCE_ALIAS_ENV = 'SANDFORGE_SOURCE_ALIAS';

/** What a Forge run is given back as. */
export interface ForgeAsCode {
  /** `npx sandforge clone --dry-run --source <alias> --target <alias> …`. */
  line: string;
  /** The resource's name and its keys, as the file's schema reads them. */
  resource: { name: string; keys: Record<string, unknown> };
  /** The org role and the resource, under `orgs:` and `resources:`, as YAML. */
  yaml: string;
  /** Whether the line and the resource read the run's template, which is to be exported first. */
  readsTemplate: boolean;
}

/** What a Forge run is turned into code from. */
export interface ForgeRunToCode {
  /** The run's configuration, as the results hold it. */
  config: ForgeConfig;
  /** The run's template: its file, as Export names it, and its id in the file. */
  template: { fileName: string; id: string };
  /** The orgs, by their aliases. */
  source: string;
  target: string;
  /** What the resource is named after, as the run's root object. */
  name: string;
}

/** Whether a configuration clones the whole org, which takes no template. */
function wholeOrg(config: ForgeConfig): boolean {
  return config.inputMode === 'org' || config.depth === 'all';
}

/**
 * What the run cloned from, in the flags of the line and the keys of a
 * resource: one record by its id, the records a query chose, a table under
 * its condition. Undefined for a configuration that names none of them.
 */
function inputOf(
  config: ForgeConfig,
): { words: string[]; keys: Record<string, unknown> } | undefined {
  if (config.inputMode === 'record' || (config.recordId && !config.soqlQuery)) {
    if (!config.recordId) return undefined;
    return { words: ['--record', config.recordId], keys: { record: { id: config.recordId } } };
  }
  if (!config.soqlQuery) return undefined;
  const query = soqlRootQuery(config.soqlQuery);
  if (query === null || query.unresolvedAlias === true) return undefined;
  if (config.queryScope === 'tables') {
    return {
      words: [
        '--object',
        query.objectApiName,
        ...(query.where !== null ? ['--where', query.where] : []),
      ],
      keys: {
        tables: [
          { object: query.objectApiName, ...(query.where !== null ? { where: query.where } : {}) },
        ],
      },
    };
  }
  const limit = Math.min(
    config.maxRoots ?? (Number.isInteger(query.limit) ? (query.limit as number) : FORGE_ROOTS_MAX),
    FORGE_ROOTS_MAX,
  );
  return {
    words: [
      '--query',
      config.soqlQuery,
      ...(config.maxRoots !== undefined ? ['--max-roots', String(config.maxRoots)] : []),
    ],
    keys: {
      records: {
        object: query.objectApiName,
        ...(query.where !== null ? { where: query.where } : {}),
        ...(query.orderBy !== null ? { orderBy: query.orderBy } : {}),
        limit,
      },
    },
  };
}

/** The org role the resource clones from, its alias read from the environment. */
const ORGS = { [FORGE_SOURCE_ROLE]: { alias: { env: FORGE_SOURCE_ALIAS_ENV } } };

/**
 * A Forge run as the line and the resource that clone it again, or undefined
 * when its configuration names nothing a line can say it cloned from.
 */
export function forgeAsCode(run: ForgeRunToCode): ForgeAsCode | undefined {
  const { config } = run;
  const name = envResourceNameOf(run.name, 'clone');
  const orgWords = ['--source', run.source, '--target', run.target];
  if (wholeOrg(config)) {
    const everything = config.anonymizationMode === 'everything';
    const keys: Record<string, unknown> = {
      kind: 'forge',
      source: FORGE_SOURCE_ROLE,
      depth: 'all',
      // A clone of the whole org anonymizes each category by its default
      // method, as `--depth all` does: its resource takes no rules.
      ...(config.anonymizePII ? { anonymize: { rules: {} } } : {}),
      ...(config.keepContactPoints === true ? { keepContactPoints: true } : {}),
    };
    return {
      line: sandforgeDryRunLine(
        ['clone'],
        [
          ...orgWords,
          '--depth',
          'all',
          ...(!config.anonymizePII
            ? ['--no-anonymize']
            : everything
              ? ['--anonymize-everything']
              : []),
          ...(config.keepContactPoints === true ? ['--keep-contact-points'] : []),
        ],
      ),
      resource: { name, keys },
      yaml: yamlOf({ orgs: ORGS, resources: { [name]: keys } }),
      readsTemplate: false,
    };
  }
  const input = inputOf(config);
  if (input === undefined) return undefined;
  const keys: Record<string, unknown> = {
    kind: 'forge',
    source: FORGE_SOURCE_ROLE,
    ...input.keys,
    template: { file: run.template.fileName, id: run.template.id },
  };
  return {
    line: sandforgeDryRunLine(
      ['clone'],
      [...orgWords, ...input.words, '--template', run.template.fileName],
    ),
    resource: { name, keys },
    yaml: yamlOf({ orgs: ORGS, resources: { [name]: keys } }),
    readsTemplate: true,
  };
}
