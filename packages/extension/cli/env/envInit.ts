/**
 * `sandforge env init`: the first `sandforge.yaml` of a folder, so the first
 * `plan` has a file to read — one seed resource, a built-in Seed template,
 * the six lines the README gives. It never writes over a file, and reaches
 * no org unless `--org` names one, typed live by the caller: a production
 * org is refused, and a sandbox is allowed and listed in the file's
 * `targets`, as the refusal of a sandbox the file does not allow asks.
 */

import { existsSync, writeFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { PREBUILT_SEED_TEMPLATES, type EnvInitResult, type EnvTargets } from '@sandforge/shared';
import { sandboxMyDomainOf } from './envTargetHost.js';
import { targetsYamlOf, type EnvTarget } from './envGuards.js';

/** The template a first file names unless `--template` names another: Seed's CRM Starter. */
export const INIT_TEMPLATE = 'prebuilt-crm-starter';

/** The environment a first file names. */
export const INIT_ENV = 'demo-data';

/** What a file that names no `targets` allows. */
const NO_TARGETS: EnvTargets = { kinds: ['scratch', 'developer'], sandboxes: [], protect: [] };

/** The resource a template's file holds: its id without `prebuilt-` nor its last word, as `crm`. */
export function initResourceOf(template: string): string {
  return template.replace(/^prebuilt-/, '').replace(/-(?:starter|demo)$/, '');
}

/** Why `--template` names no built-in Seed template, with those there are; nothing when it does. */
export function initTemplateRefusal(template: string): string | undefined {
  const ids = PREBUILT_SEED_TEMPLATES.map((t) => t.id);
  if (ids.includes(template)) return undefined;
  return `--template ${template} names no built-in Seed template: there is ${ids.join(', ')}.`;
}

/**
 * The file: its version, its name, and its one seed resource; for a sandbox,
 * the `targets` that allow its kind and list it, before the resources.
 */
export function initFileText(
  template: string,
  target?: Pick<EnvTarget, 'kind' | 'organizationId' | 'host'>,
): string {
  return [
    'version: 1',
    `name: ${INIT_ENV}`,
    ...(target?.kind === 'sandbox' ? [targetsYamlOf(NO_TARGETS, target)] : []),
    'resources:',
    `  ${initResourceOf(template)}:`,
    '    kind: seed',
    `    template: ${template}`,
    '',
  ].join('\n');
}

/** A file init would not write, with what to do instead. */
export interface EnvInitRefusal {
  code: 'FILE_EXISTS' | 'FILE_UNWRITTEN';
  message: string;
}

/**
 * The refusal of a file that is there already, or whose folder is not: read
 * before any org is reached. Nothing when the file can be tried.
 */
export function initFileRefusal(file: string): EnvInitRefusal | undefined {
  if (!existsSync(file)) {
    const folder = dirname(file);
    if (existsSync(folder)) return undefined;
    return {
      code: 'FILE_UNWRITTEN',
      message:
        `${file} cannot be written: its folder ${folder} is not there. Create the folder, then ` +
        'run the same line again. Nothing was written.',
    };
  }
  return {
    code: 'FILE_EXISTS',
    message:
      `${file} is there already, and init never writes over a file: plan that one, or give ` +
      '--file to write another. Nothing was written.',
  };
}

/**
 * Write the file, created here and never over one there: the check and the
 * write are one call (`wx`), so a file made in between is not written over.
 */
export function writeInitFile(file: string, text: string): EnvInitRefusal | undefined {
  try {
    writeFileSync(file, text, { flag: 'wx' });
    return undefined;
  } catch (err: unknown) {
    return (
      initFileRefusal(file) ?? {
        code: 'FILE_UNWRITTEN',
        message: `${file} cannot be written: ${err instanceof Error ? err.message : String(err)}. Nothing was written.`,
      }
    );
  }
}

/**
 * What a command says of a file that is not there: the folder looked in, the
 * line that writes a first one there, and the flag that names one elsewhere.
 * Node's own `ENOENT: no such file or directory` told a first run neither.
 *
 * @param init - The line that writes a first file, where the command could
 *   then go on with it; nothing for one that reads what an apply kept.
 */
export function noFileWords(file: string, given: boolean, init?: string): string {
  const none = given
    ? `There is no file ${file}.`
    : `There is no ${basename(file)} in ${dirname(file)}.`;
  const first = init !== undefined ? ` To write a first one there: ${init}` : '';
  const elsewhere = given ? '' : ' To read one from another folder, name it with --file.';
  return `${none}${elsewhere}${first}`;
}

/**
 * What init answers once the file is written: where, what it holds, how it
 * lists the sandbox `--org` named, and the line that plans it, which writes
 * nothing.
 *
 * @param plan - That line, as the reader types it where init ran; with no
 *   `--org`, the alias is left to fill in.
 */
export function initResultOf(
  file: string,
  template: string,
  plan: string,
  target?: Pick<EnvTarget, 'alias' | 'kind' | 'organizationId' | 'host'>,
): EnvInitResult {
  const myDomain = sandboxMyDomainOf(target?.host);
  return {
    file,
    env: INIT_ENV,
    resource: initResourceOf(template),
    template,
    ...(target !== undefined ? { org: { alias: target.alias, kind: target.kind } } : {}),
    ...(target?.kind === 'sandbox'
      ? {
          listed: myDomain !== undefined ? { myDomain } : { organizationId: target.organizationId },
        }
      : {}),
    next: plan,
  };
}

/** What init says of what it wrote, the line that plans it last. */
export function initLines(result: EnvInitResult): string[] {
  const listed =
    result.listed === undefined
      ? []
      : [
          'myDomain' in result.listed
            ? `it lists ${result.org?.alias ?? ''} by its My Domain ${result.listed.myDomain}, ` +
              'which a refresh keeps'
            : `it lists ${result.org?.alias ?? ''} by its Organization Id ` +
              `${result.listed.organizationId}, which a refresh changes: list it again after one`,
        ];
  return [
    `wrote ${result.file}: the environment ${result.env}, its resource ${result.resource} ` +
      `filled from Seed's built-in template ${result.template}`,
    ...listed,
    `next, writing nothing: ${result.next}`,
  ];
}
