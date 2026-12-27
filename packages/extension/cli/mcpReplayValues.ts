/**
 * What the target of a replay requires and the checkpoint leaves empty, given
 * by a call of `checkpoint_replay`: `defaultValues`, the value of a field, and
 * `placeholders`, a record for a lookup to point at.
 *
 * A replay reads both from the file its `--replay-config` names, so the
 * server writes them to one as the script starts and takes it away as it
 * ends: `<handle>.config.json` beside the files of its run, its owner's
 * alone. The line the server logs and answers names the file, never a value.
 * Sent to a terminal for them until then, an agent could do nothing about the
 * refusal that stops a whole replay.
 */

import { rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { forgeConfigSchema } from '@sandforge/shared';
import * as z from 'zod';
import { makePrivateDir } from '../src/modules/checkpoint/OrgCheckpointStore.js';
import { configPathOf, writePrivate } from './mcpRuns.js';

/** What `--replay-config`, named by a replay's lines, is to `checkpoint_replay`. */
export const REPLAY_CONFIG_WORDS =
  "is the file the server writes this tool's defaultValues and placeholders to for the run, " +
  'taken away once it has ended.';

/** The API name of an object, a field or a record type; a package's record type has its namespace first. */
const apiName = (most: number) =>
  z
    .string()
    .max(most)
    .regex(/^[A-Za-z][A-Za-z0-9_]*$/, 'an API name');

/** How the configuration names the field an entry gives something to. */
const keyOf = (entry: { object: string; field: string }): string =>
  `${entry.object}.${entry.field}`;

/** Refuse a field given twice: the file has one place for it, and the last would win unsaid. */
function eachOnce(
  given: ReadonlyArray<{ object: string; field: string }> | undefined,
  ctx: z.RefinementCtx,
): void {
  const seen = new Set<string>();
  for (const key of (given ?? []).map(keyOf)) {
    if (seen.has(key))
      ctx.addIssue({ code: 'custom', message: `${key} is given twice: give it once` });
    seen.add(key);
  }
}

/** The arguments of `checkpoint_replay` that give what its target requires. */
export const REPLAY_VALUES = {
  // The list the clones take, so that an agent gives both alike.
  defaultValues: forgeConfigSchema.shape.defaultValues
    .superRefine(eachOnce)
    .describe(
      'Values for fields target requires and the checkpoint leaves empty, each {object, field, ' +
        'value}, as {"object":"Account","field":"Region__c","value":"EMEA"}: every record of ' +
        "object that reaches the field empty is created with it; {n} in a text is the record's " +
        'rank, for a field no two records may share. A dry run names the fields to give one; ask ' +
        'the person using you for each value, and give the replay what its dry run was given.',
    ),
  placeholders: z
    .array(
      z.strictObject({
        object: apiName(80),
        field: apiName(80),
        name: z.string().min(1).max(200),
        recordTypeDeveloperName: apiName(97).optional(),
        targetObjectApiName: apiName(80).optional(),
      }),
    )
    .max(200)
    .superRefine(eachOnce)
    .optional()
    .describe(
      'Records for lookups target requires and the checkpoint leaves empty, each {object, field, ' +
        'name}, as {"object":"Contact","field":"Desk__c","name":"Unknown desk"}: one record of ' +
        'that name is created in target, and every record of object that reaches the lookup empty ' +
        'points at it. recordTypeDeveloperName gives it a record type; targetObjectApiName, its ' +
        'object where the lookup takes several. A dry run names the lookups; ask the person ' +
        'using you for each name.',
    ),
};

/** What of a call gives its replay what the target requires. */
export type ReplayValues = z.output<z.ZodObject<typeof REPLAY_VALUES>>;

/** The configuration a call's values make, as `--replay-config` reads it: nothing when it gave none. */
function configOf(given: ReplayValues): Record<string, Record<string, unknown>> | undefined {
  const { defaultValues = [], placeholders = [] } = given;
  if (defaultValues.length + placeholders.length === 0) return undefined;
  return {
    requiredFieldDefaults: Object.fromEntries(
      defaultValues.map((each) => [keyOf(each), each.value]),
    ),
    requiredLookupPlaceholders: Object.fromEntries(
      placeholders.map(({ object, field, ...record }) => [keyOf({ object, field }), record]),
    ),
  };
}

/** What a call is told of its run as it starts: its handle, and a file beside which its own goes. */
interface LaunchOf {
  handle: string;
  summary: string;
}

const fileOf = (launch: LaunchOf): string => configPathOf(dirname(launch.summary), launch.handle);

/** The words of a replay's line that name the file of its values: none when it was given none. */
export function replayValuesFlags(given: ReplayValues, launch: LaunchOf): string[] {
  return configOf(given) !== undefined ? ['--replay-config', fileOf(launch)] : [];
}

/** Write what a call gave to the file its script is about to read. */
export async function keepReplayValues(given: ReplayValues, launch: LaunchOf): Promise<void> {
  const config = configOf(given);
  if (config === undefined) return;
  await makePrivateDir(dirname(launch.summary));
  await writePrivate(fileOf(launch), `${JSON.stringify(config)}\n`);
}

/**
 * Take the file of a run's values away, once its script has ended. A server
 * killed before it could leaves it to the sweep of the next one
 * (`McpRuns.sweep`).
 */
export async function forgetReplayValues(launch: LaunchOf): Promise<void> {
  await rm(fileOf(launch), { force: true }).catch(() => undefined);
}

/** A field a refusal for want of a configuration names: `requiredFieldDefaults["Account.Region__c"]`. */
const LOAD_CONFIG_GAP =
  /\b(requiredFieldDefaults|requiredLookupPlaceholders)\["([^"\].\n]+)\.([^"\]\n]+)"\](\.targetObjectApiName)?/g;

/**
 * What `LOAD_CONFIG`, named by a replay's lines, asks of an agent: the
 * parameters that give each field it names something, to ask the person for. A
 * placeholder this call gave and the target will not take, for a record type
 * it lacks, is given back with what is to correct. Nothing when its lines
 * name no field: such a refusal says its own way out.
 */
export function replayConfigWords(
  args: ReplayValues & { target: string },
  said: string,
): string | undefined {
  if (!/(?<![\w-])LOAD_CONFIG(?![\w-])/.test(said)) return undefined;
  const values = new Map<string, unknown>();
  const records = new Map<string, unknown>();
  for (const [, part, object = '', field = '', ofObject] of said.matchAll(LOAD_CONFIG_GAP)) {
    const key = keyOf({ object, field });
    if (part === 'requiredFieldDefaults') {
      values.set(key, { object, field, value: '…' });
      continue;
    }
    const given = args.placeholders?.find((each) => keyOf(each) === key);
    records.set(key, {
      object,
      field,
      name: given?.name ?? '…',
      ...(given?.recordTypeDeveloperName !== undefined ? { recordTypeDeveloperName: '…' } : {}),
      ...(ofObject !== undefined ? { targetObjectApiName: '…' } : {}),
    });
  }
  const asked = [
    ...(values.size > 0 ? [`defaultValues: ${JSON.stringify([...values.values()])}`] : []),
    ...(records.size > 0 ? [`placeholders: ${JSON.stringify([...records.values()])}`] : []),
  ];
  if (asked.length === 0) return undefined;
  const others =
    (args.defaultValues ?? []).some((each) => !values.has(keyOf(each))) ||
    (args.placeholders ?? []).some((each) => !records.has(keyOf(each)));
  const one = values.size + records.size === 1;
  return (
    `${args.target} requires ${one ? 'the field' : 'the fields'} LOAD_CONFIG names above, and ` +
    `the checkpoint leaves ${one ? 'it' : 'them'} empty. Ask the person using you for ` +
    `${one ? 'the value' : 'each value'}, then call checkpoint_replay again, its dry run first, ` +
    `with ${asked.join(' and ')}${others ? ', beside the others this call gave' : ''}.`
  );
}
