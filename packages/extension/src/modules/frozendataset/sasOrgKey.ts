/**
 * Which files of a sas hold the loads into an org.
 *
 * They are named after the id the org is known by: the panel's is the
 * Organization Id it was registered with, the command line's the one it answers
 * with. Of a sandbox refreshed since it was registered, the two differ, and
 * the sas they share kept the page's loads and the command line's apart: a load
 * of the page was none to `sandforge frozen remove`, and the next one from a
 * terminal wrote its records a second time. The files say which org their loads
 * were into, and are found by it.
 */

import { closeSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import path from 'node:path';
import {
  PER_ORG_JOURNAL,
  PER_ORG_MAPPING,
  REFERENCEID_MAPPING_FILENAME,
} from './SasReferenceIdMappingStore.js';
import { SasPathGuard } from './SasPathGuard.js';

/** What is read of a file: its head, which says the org before anything else. */
const HEAD_BYTES = 4_096;

const NAMED_ORG = /"organizationId":\s*"(00D[0-9A-Za-z]{12}(?:[0-9A-Za-z]{3})?)"/;
const REGISTERED_ORG = /"orgId":\s*"([A-Za-z0-9_-]{1,128})"/;

const sameOrg = (a: string, b: string): boolean => a.slice(0, 15) === b.slice(0, 15);

/** The first bytes of a file; nothing of one that cannot be read. */
function headOfFile(file: string): string {
  let descriptor: number | undefined;
  try {
    descriptor = openSync(file, 'r');
    const bytes = Buffer.alloc(HEAD_BYTES);
    return bytes.toString('utf8', 0, readSync(descriptor, bytes, 0, HEAD_BYTES, 0));
  } catch {
    return '';
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

/** The last file of a key written, and the org it says its loads were into. */
interface KeyRead {
  writtenAt: number;
  organizationId?: string;
}

/** What the files of a sas say, by the id they are named after: the last written of each. */
function keysOf(sasDir: string, guard: SasPathGuard): Map<string, KeyRead> {
  const keys = new Map<string, KeyRead>();
  let dir: string;
  let names: string[];
  try {
    dir = guard.assertOutsideRepo(sasDir);
    names = readdirSync(dir);
  } catch {
    return keys;
  }
  const read = (name: string, key: string | undefined, head: string): void => {
    if (key === undefined) return;
    let writtenAt = 0;
    try {
      writtenAt = statSync(path.join(dir, name)).mtimeMs;
    } catch {
      return;
    }
    if ((keys.get(key)?.writtenAt ?? -1) > writtenAt) return;
    const organizationId = NAMED_ORG.exec(head)?.[1];
    keys.set(key, { writtenAt, ...(organizationId !== undefined ? { organizationId } : {}) });
  };
  for (const name of names) {
    const key = PER_ORG_MAPPING.exec(name)?.[1] ?? PER_ORG_JOURNAL.exec(name)?.[1];
    if (key !== undefined) read(name, key, headOfFile(path.join(dir, name)));
  }
  // The one file of before, of the org it names while that org has none of its own.
  if (names.includes(REFERENCEID_MAPPING_FILENAME)) {
    const head = headOfFile(path.join(dir, REFERENCEID_MAPPING_FILENAME));
    const key = REGISTERED_ORG.exec(head)?.[1];
    if (key !== undefined && !keys.has(key)) read(REFERENCEID_MAPPING_FILENAME, key, head);
  }
  return keys;
}

/**
 * The key of the files that hold the loads into the org known as `orgId`,
 * which answers with `organizationId`: its own, unless they are of the org it
 * was before a refresh, or there are none, and those of another key say they
 * are of the org it is.
 */
function keyIn(
  keys: ReadonlyMap<string, KeyRead>,
  orgId: string,
  organizationId: string | undefined,
): string {
  if (organizationId === undefined) return orgId;
  const own = keys.get(orgId);
  const isOfIt = ({ organizationId: named }: KeyRead): boolean =>
    named !== undefined && sameOrg(named, organizationId);
  if (own && (own.organizationId === undefined || isOfIt(own))) return orgId;
  const [other] = [...keys]
    .filter(([key, read]) => key !== orgId && isOfIt(read))
    .sort(([, a], [, b]) => b.writtenAt - a.writtenAt);
  return other?.[0] ?? orgId;
}

/** {@link keyIn}, read from the sas: what a store of its loads is bound to. */
export function sasOrgKeyOf(
  sasDir: string,
  orgId: string,
  organizationId: string | undefined,
  guard: SasPathGuard = new SasPathGuard(),
): string {
  return keyIn(keysOf(sasDir, guard), orgId, organizationId);
}

/** The org the last file of `key` written says its loads were into, when it says it. */
export function organizationIdOfSasKey(
  sasDir: string,
  key: string,
  guard: SasPathGuard,
): string | undefined {
  return keysOf(sasDir, guard).get(key)?.organizationId;
}

/**
 * The orgs of `orgs` whose loads the files of a key hold, by the id each is
 * known by: the key itself when it is of none of them, and none for the files
 * an org left behind at its refresh, once others hold its loads.
 */
export function orgsOfSasKeys(
  sasDir: string,
  orgs: ReadonlyArray<{ id: string; organizationId: string | undefined }>,
  guard: SasPathGuard,
): (key: string) => readonly string[] {
  const keys = keysOf(sasDir, guard);
  const held = new Map<string, string[]>();
  for (const { id, organizationId } of orgs) {
    const key = keyIn(keys, id, organizationId);
    held.set(key, [...(held.get(key) ?? []), id]);
  }
  const known = new Set(orgs.map(({ id }) => id));
  return (key) => held.get(key) ?? (known.has(key) ? [] : [key]);
}
