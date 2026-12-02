/**
 * `sandforge dataops verify`, and the verification `anonymize --verify` runs
 * at the end of its run: the records a masking wrote over, read again by Id
 * against the values its snapshot, or its slices, kept, through the
 * extension's own `DataOpsVerifyHandler`, and an attestation of what was
 * found written to the file `--out` names.
 *
 * It reads only. It exits 0 when every record kept was read and none holds a
 * value it held before; 1 when one does, in the masked field or in another
 * text field of its record, when records were not read or no slice kept
 * them, or when the verification was refused.
 */

import { writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';

import type { MaskingVerification } from '@sandforge/shared';
import { orgTypeOf } from '@sandforge/shared';

import { defaultBackupStoreOf, openBackupStore } from './backupStore.js';
import { SF_ALIAS_RE, refuseUnreadArguments, type CommandFlags } from './commandLine.js';
import { DONE_EXIT, FAILED_EXIT } from './exitCodes.js';
import { fileConfigStore } from './fileConfigStore.js';
import { commandOf } from './invocation.js';
import { loadOrg } from './sfSession.js';
import { AuthProvider } from '../src/core/connection/AuthProvider.js';
import { BackgroundOperationRegistry } from '../src/core/engine/BackgroundOperationRegistry.js';
import { extractErrorMessage } from '../src/core/common/extractErrorMessage.js';
import { DataOpsVerifyHandler } from '../src/bridge/handlers/DataOpsVerifyHandler.js';
import { BackupRecordStore, nodeBackupFiles } from '../src/modules/dataops/BackupRecordStore.js';
import { attestationJson, attestationMarkdown } from '../src/modules/dataops/maskingAttestation.js';
import { VERIFY_MAX_REQUESTS } from '../src/modules/dataops/maskingVerification.js';

/** What `verify` reads after its command. */
const VERIFY_FLAGS: CommandFlags = {
  words: 1,
  switches: ['--json'],
  values: ['--org', '--backup', '--store', '--max-requests', '--out'],
};

/** The most requests `--max-requests` takes. */
const MAX_REQUESTS_MOST = 1_000_000;

/** What `verify` settled from its line. */
export interface VerifyArgs {
  org: string;
  backup: string;
  storeDir: string;
  maxRequests?: number;
  out?: string;
  json: boolean;
}

/** Say why the line cannot be read, and stop: exit 2. */
function refuseLine(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

/**
 * Where `--out` writes the attestation, in the format its extension names,
 * or why it cannot: Markdown for `.md`, JSON for `.json`.
 */
export function attestationFormatOf(out: string): 'markdown' | 'json' | undefined {
  const extension = extname(out).toLowerCase();
  return extension === '.md' ? 'markdown' : extension === '.json' ? 'json' : undefined;
}

/** `--max-requests`, read as a number of requests, or the line refused. */
export function maxRequestsOf(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!/^[1-9]\d{0,6}$/.test(value) || Number(value) > MAX_REQUESTS_MOST) {
    refuseLine(`Not a number of requests, 1 to ${MAX_REQUESTS_MOST}: "${value}"`);
  }
  return Number(value);
}

/** `--out`, read as a file of a format an attestation is written in, or the line refused. */
export function outOf(value: string | undefined): string | undefined {
  if (value !== undefined && attestationFormatOf(value) === undefined) {
    refuseLine(
      `--out writes the attestation in Markdown or in JSON: name a .md or a .json file, not ` +
        `"${value}".`,
    );
  }
  return value;
}

/** Read the line of `verify`, or explain why it cannot be read. */
export function parseVerifyArgs(argv: string[]): VerifyArgs {
  const args = argv.slice(2);
  refuseUnreadArguments(args, VERIFY_FLAGS);
  const get = (flag: string): string | undefined => {
    const at = args.indexOf(flag);
    return at >= 0 ? args[at + 1] : undefined;
  };
  const org = get('--org');
  if (!org) refuseLine('Missing --org. Run with --help.');
  if (!SF_ALIAS_RE.test(org)) refuseLine(`Not an sf alias: "${org}"`);
  const backup = get('--backup');
  if (!backup) {
    refuseLine(
      'Missing --backup: the snapshot a masking run printed, or its set of slices. ' +
        `${commandOf('backup')} --list --org ${org} lists them.`,
    );
  }
  const maxRequests = maxRequestsOf(get('--max-requests'));
  const out = outOf(get('--out'));
  return {
    org,
    backup,
    storeDir: get('--store') ?? defaultBackupStoreOf(),
    ...(maxRequests !== undefined ? { maxRequests } : {}),
    ...(out !== undefined ? { out } : {}),
    json: args.includes('--json'),
  };
}

/** What a verdict says on the command line. */
const VERDICT_LINES: Readonly<Record<MaskingVerification['verdict'], string>> = {
  clean: 'No value left: every record kept was read, and none holds a value it held before.',
  left:
    'Values left: records still hold a value they held before the masking, in a field or in ' +
    'their field history.',
  incomplete:
    'Incomplete: no value was found left, but records were not read, or no slice kept them.',
};

/** What a value found elsewhere was found as, in a line. */
const FOUND_AS: Readonly<Record<string, string>> = {
  email: 'email address',
  phone: 'phone number',
  name: 'full name',
};

/** The Ids a line shows, the first ones: the page shows them to open, the line to find. */
function idsWords(ids: readonly string[] | undefined, count: number): string {
  if (!ids || ids.length === 0) return '';
  const shown = ids.slice(0, 10);
  return ` — ${shown.join(', ')}${count > shown.length ? ', …' : ''}`;
}

/**
 * What a verification found, line by line: per object its counts, each
 * value left by field and each value found elsewhere with the Ids of their
 * first records, what was read, and the verdict last. Exported so it can be
 * tested.
 */
export function verificationLines(verification: MaskingVerification): string[] {
  const kept = verification.from === 'slices' ? 'set of slices' : 'snapshot';
  const lines = [
    `verify ${verification.backupId} (${kept}` +
      `${verification.template ? ` of ${verification.template.name}` : ''}` +
      `${verification.keptAt ? `, kept ${verification.keptAt}` : ''}) in ${verification.org.name}`,
  ];
  for (const object of verification.objects) {
    lines.push(
      `  ${object.objectApiName}: ${object.kept} kept, ${object.verified} verified, ` +
        `${object.gone} gone since, ${object.notRead} not read` +
        `${object.notReadCode ? ` (${object.notReadCode})` : ''}`,
    );
    for (const field of object.fields.filter((f) => f.left > 0)) {
      lines.push(
        `    ${field.fieldApiName}: ${field.left} value(s) left of ${field.compared} compared` +
          idsWords(field.leftIds, field.left),
      );
    }
    for (const found of object.elsewhere) {
      lines.push(
        `    found elsewhere: ${found.fieldApiName} (${FOUND_AS[found.as] ?? found.as}) on ` +
          `${found.records} record(s)${idsWords(found.ids, found.records)}`,
      );
    }
    if (object.fieldsUnseen && object.fieldsUnseen.length > 0) {
      lines.push(
        `    not compared, the org no longer shows them: ${object.fieldsUnseen.join(', ')}`,
      );
    }
  }
  for (const history of verification.history ?? []) {
    lines.push(
      `  field history of ${history.objectApiName}: ` +
        (history.notTracked
          ? 'none kept'
          : history.unread !== undefined
            ? `not read (${history.unread})`
            : `${history.left ?? 0} line(s) of ${history.historyObject ?? 'its history'} ` +
              'still hold a value of a masked field'),
    );
  }
  if (verification.slices) {
    lines.push(
      `  slices: ${verification.slices.read} read, ${verification.slices.restored} restored ` +
        `since, ${verification.slices.notTaken} never backed up; ` +
        `${verification.totals.notKept} record(s) no slice kept`,
    );
  }
  const { reads } = verification;
  lines.push(
    `  read: ${reads.requests} request(s) of at most ${reads.maxRequests}, ` +
      `${(reads.durationMs / 1000).toFixed(1)} s` +
      (reads.stoppedAtBound ? ' — stopped at that bound: --max-requests reads further' : ''),
  );
  const compared = verification.objects.reduce(
    (sum, o) => sum + o.fields.reduce((n, f) => n + f.compared, 0),
    0,
  );
  if (compared > 0 && verification.totals.valuesLeft === compared) {
    lines.push(
      '  Every value compared is still there: the run wrote nothing, or the backup was ' +
        'restored since.',
    );
  }
  lines.push(VERDICT_LINES[verification.verdict]);
  return lines;
}

/** The exit code of a verification: 0 when nothing was left and every record was read, 1 otherwise. */
export function verificationExitCode(verification: MaskingVerification): number {
  return verification.verdict === 'clean' ? DONE_EXIT : FAILED_EXIT;
}

/**
 * Write the attestation of a verification to `out`, Markdown or JSON by its
 * extension, readable by its owner alone; the SHA-256 of its JSON.
 */
export function writeAttestation(out: string, verification: MaskingVerification): string {
  const { text, sha256 } = attestationJson(verification);
  const content =
    attestationFormatOf(out) === 'markdown' ? attestationMarkdown(verification) : text;
  writeFileSync(out, content, { encoding: 'utf8', mode: 0o600 });
  return sha256;
}

/**
 * Run a verification through `verifier` and say it: its lines, through
 * `log`; the attestation, when `out` names a file; with `json`, the
 * verification as the panel receives it, on stdout.
 *
 * @returns The exit code the verification comes to, and the verification
 *   when there was one.
 */
export async function verifyAndSay(
  verifier: Pick<DataOpsVerifyHandler, 'verify'>,
  request: { orgId: string; backupId: string; maxRequests?: number },
  say: { json: boolean; out?: string; log: (line: string) => void },
): Promise<{ code: number; verification?: MaskingVerification }> {
  let verification: MaskingVerification;
  try {
    verification = await verifier.verify(request);
  } catch (err: unknown) {
    const code = (err as { code?: unknown }).code;
    process.stderr.write(
      `verify refused${typeof code === 'string' ? ` (${code})` : ''}: ${extractErrorMessage(err)}\n`,
    );
    return { code: FAILED_EXIT };
  }
  for (const line of verificationLines(verification)) say.log(line);
  if (say.out !== undefined) {
    const sha256 = writeAttestation(say.out, verification);
    say.log(`attestation: ${say.out} (SHA-256 of its JSON: ${sha256})`);
  }
  if (say.json) {
    process.stdout.write(
      `${JSON.stringify({ tool: 'sandforge-dataops', command: 'verify', verification }, null, 2)}\n`,
    );
  }
  return { code: verificationExitCode(verification), verification };
}

/** `sandforge dataops verify`: verify the masking whose values a snapshot or a set kept. */
export async function verifyMain(argv: string[]): Promise<void> {
  const args = parseVerifyArgs(argv);
  const log = (line: string): void => {
    process[args.json ? 'stderr' : 'stdout'].write(`${line}\n`);
  };
  const refused = openBackupStore(args.storeDir);
  if (refused !== undefined) {
    process.stderr.write(`${refused}\n`);
    process.exitCode = FAILED_EXIT;
    return;
  }
  const session = await loadOrg(args.org);
  const identity = await new AuthProvider().validateConnection(
    session.accessToken,
    session.instanceUrl,
  );
  const org = {
    alias: args.org,
    orgType: orgTypeOf({ isSandbox: identity.isSandbox, edition: identity.orgType }),
    metadata: { apiVersion: '66.0', edition: identity.orgType },
  };
  const verifier = new DataOpsVerifyHandler({
    log: (message: string) => {
      if (/^\[WARN\]/.test(message)) log(`  ${message}`);
    },
    broker: { postToWebview: () => undefined },
    orgManager: { getOrg: () => org },
    orgRegistry: {
      getCredentials: async () => ({
        accessToken: session.accessToken,
        instanceUrl: session.instanceUrl,
      }),
    },
    configStore: fileConfigStore(join(args.storeDir, 'snapshots.json')),
    infraServices: { backgroundRegistry: new BackgroundOperationRegistry() },
    nextId: () => `cli-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  } as never);
  verifier.setBackupRecordStore(new BackupRecordStore(nodeBackupFiles(args.storeDir)));
  const { code } = await verifyAndSay(
    verifier,
    {
      orgId: args.org,
      backupId: args.backup,
      maxRequests: args.maxRequests ?? VERIFY_MAX_REQUESTS,
    },
    { json: args.json, ...(args.out !== undefined ? { out: args.out } : {}), log },
  );
  if (code !== DONE_EXIT) process.exitCode = code;
}
