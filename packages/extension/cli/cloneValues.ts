/**
 * `sandforge clone --verify <summary> --values`: the values of what a clone
 * that anonymized created, each copy read in the target and set against its
 * source record, read again in the org the run read from
 * (`verifyCloneMasking`), said in the lines of `sandforge dataops verify`,
 * and its attestation written to the file `--out` names.
 *
 * What the run anonymized is read from its summary, before any org is
 * contacted: a run that did not anonymize, or a summary that does not name
 * the fields it anonymized, is refused, and the records can still be
 * verified without `--values`.
 */

import { basename } from 'node:path';

import * as z from 'zod';
import type { ForgeRunObjectRecords, MaskingVerification } from '@sandforge/shared';

import { randomUUID } from 'node:crypto';

import { verificationExitCode, verificationLines, writeAttestation } from './dataopsVerify.js';
import { FAILED_EXIT } from './exitCodes.js';
import { VERIFY_MAX_REQUESTS } from '../src/modules/dataops/maskingVerification.js';
import {
  verifyCloneMasking,
  type CloneOrg,
  type CloneToVerify,
} from '../src/modules/forge/forgeMaskingVerify.js';

/** An API name, as a summary names an object or a field. */
const API_NAME = /^[A-Za-z][A-Za-z0-9_]{0,79}$/;

/** What `--values` reads of a summary, beside what a removal reads. */
const valuesSummarySchema = z.object({
  anonymize: z.boolean().optional(),
  anonymizationMode: z.enum(['standard', 'everything']).optional(),
  anonymizedFields: z
    .record(z.string().regex(API_NAME), z.array(z.string().regex(API_NAME)))
    .optional(),
  elapsedMs: z.number().nonnegative().optional(),
  finishedAt: z.iso.datetime().optional(),
  result: z
    .object({
      contactPoints: z.object({ neutralized: z.boolean() }).optional().catch(undefined),
    })
    .optional(),
});

/** What a clone's summary says it anonymized, for `--values`: the clone to verify but its records. */
export type ValuesOfRun = Omit<CloneToVerify, 'records' | 'remapTable'>;

/**
 * What the run a summary describes anonymized, or why `--values` cannot read
 * its values, said after the file's name: a summary that does not say
 * whether it anonymized — a journal, or one printed before the summary said
 * it —, a run that did not anonymize, one that names no field it anonymized.
 * Exported so it can be tested.
 */
export function valuesOfSummary(
  raw: unknown,
  summaryPath: string,
): { values: ValuesOfRun } | { refusal: string } {
  const without = 'Its records can still be verified without --values.';
  const read = valuesSummarySchema.safeParse(raw);
  if (!read.success || read.data.anonymize === undefined) {
    return {
      refusal:
        'does not say whether the run anonymized: --values reads it from the summary the run ' +
        `printed with --json, and a journal does not keep it. ${without}`,
    };
  }
  const summary = read.data;
  if (!summary.anonymize) {
    return {
      refusal:
        "is of a run that did not anonymize: its copies hold the source's values as they are, " +
        `and there is no masking to verify. ${without} Clone with --anonymize, or ` +
        '--anonymize-everything, for copies whose values are anonymized.',
    };
  }
  if (summary.anonymizedFields === undefined) {
    return {
      refusal:
        'does not name the fields the run anonymized (anonymizedFields), which a summary names ' +
        `from SandForge 1.87.0 on: --values cannot tell what to compare. ${without}`,
    };
  }
  if (Object.values(summary.anonymizedFields).every((fields) => fields.length === 0)) {
    return {
      refusal: `is of a run that anonymized no field: there is nothing of it to compare. ${without}`,
    };
  }
  const finished = summary.finishedAt !== undefined ? Date.parse(summary.finishedAt) : NaN;
  return {
    values: {
      runId: basename(summaryPath),
      anonymized: summary.anonymizedFields,
      mode: summary.anonymizationMode ?? 'standard',
      contactPointsNeutralized: summary.result?.contactPoints?.neutralized === true,
      ...(Number.isFinite(finished)
        ? { startedAt: new Date(finished - (summary.elapsedMs ?? 0)) }
        : {}),
    },
  };
}

/** The orgs `--values` reads, by the names its lines say them by. */
export interface ValuesOrgs {
  target: { org: CloneOrg; name: string; type?: string };
  source: { org: CloneOrg; name: string; type?: string };
}

/**
 * Verify the values of a clone's records and say it: its lines through
 * `say`, the attestation written to `out` when it names a file.
 *
 * @returns The exit code of `sandforge dataops verify` — 0 when no value was
 *   left and every copy was read, 1 otherwise — and the verification.
 */
export async function verifyValuesAndSay(
  orgs: ValuesOrgs,
  run: ValuesOfRun & {
    records: readonly ForgeRunObjectRecords[];
    remapTable: Record<string, string>;
  },
  options: {
    verificationId: string;
    maxRequests: number;
    out?: string;
    say: (line: string) => void;
  },
): Promise<{ code: number; verification: MaskingVerification }> {
  const verification = await verifyCloneMasking(
    { source: orgs.source.org, target: orgs.target.org },
    run,
    {
      verificationId: options.verificationId,
      target: { name: orgs.target.name, ...(orgs.target.type ? { type: orgs.target.type } : {}) },
      source: { name: orgs.source.name, ...(orgs.source.type ? { type: orgs.source.type } : {}) },
      maxRequests: options.maxRequests,
    },
  );
  for (const line of verificationLines(verification)) options.say(line);
  if (options.out !== undefined) {
    const sha256 = writeAttestation(options.out, verification);
    options.say(`attestation: ${options.out} (SHA-256 of its JSON: ${sha256})`);
  }
  return { code: verificationExitCode(verification), verification };
}

/**
 * `--values` once the records were verified: refused, exit 1, when the org
 * the run read from cannot be read, no value compared; else the copies'
 * values verified and said ({@link verifyValuesAndSay}), and handed to
 * `audit` to be recorded as a masking verification of Forge.
 */
export async function verifyValuesOfRun(
  values: ValuesOfRun,
  run: {
    records: readonly ForgeRunObjectRecords[];
    remapTable: Record<string, string>;
    source: { unavailable: string } | ValuesOrgs['source'];
    target: ValuesOrgs['target'];
    out?: string;
    maxRequests?: number;
    say: (line: string) => void;
    audit: (verification: MaskingVerification) => void;
  },
): Promise<{ code: number; verification?: MaskingVerification }> {
  if ('unavailable' in run.source) {
    process.stderr.write(
      `--values reads each copy's source record, and ${run.source.unavailable}: no value was ` +
        'compared.\n',
    );
    return { code: FAILED_EXIT };
  }
  const verified = await verifyValuesAndSay(
    { source: run.source, target: run.target },
    { ...values, records: run.records, remapTable: run.remapTable },
    {
      verificationId: `sandforge-clone-${randomUUID()}`,
      maxRequests: run.maxRequests ?? VERIFY_MAX_REQUESTS,
      ...(run.out !== undefined ? { out: run.out } : {}),
      say: run.say,
    },
  );
  run.audit(verified.verification);
  return verified;
}
