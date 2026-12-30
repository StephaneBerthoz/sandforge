/**
 * The stores of this machine as each module writes them, for the tests of
 * what SandForge left in an org (`orgInventory.ts`) and of the surfaces that
 * list it: the run files of the seeds, syncs and Autopilot copies, a clone's journal and what
 * its removal keeps beside it, a Frozen load's mapping, a run of `sandforge
 * users`, an environment's state, a mute's lease. Fake ids alone.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';

import { organizationKey } from '../checkpoint/OrgCheckpointStore.js';
import { journalRemovalPlan, runKey } from '../forge/cloneRunRemovals.js';
import { nodeRunJournal, type ForgeRunResumeHead } from '../forge/ForgeRunJournal.js';

/** An id shaped as the org gives one, of a key prefix. */
export const fakeId = (prefix: string, n: number): string =>
  `${prefix}${String(n).padStart(12, '0')}AAA`;

/** The user the fixtures' runs write as. */
export const RUN_USER = '005000000000001AAA';

/** The head of a Seed or Sync run's file, as its recorder writes it. */
export interface RunHead {
  targetOrgId: string;
  targetAlias?: string;
  targetOrganizationId?: string;
  realtime?: true;
  writer?: { pid: number; hostStartedAt: string };
  /** A saved configuration's id, and the folder `--store` kept it in. */
  configId?: string;
  configStore?: string;
}

/**
 * A Seed, Sync or Autopilot run's file under `root`: its head, a line per object it
 * created, and its end unless `ended` is false; what its removals did beside
 * it when given.
 */
export function runFile(
  root: string,
  folder: 'seed-runs' | 'sync-runs' | 'autopilot-runs',
  runId: string,
  head: RunHead,
  created: Array<[string, string[]]>,
  options: { ended?: boolean; lines?: unknown[]; removal?: object } = {},
): string {
  mkdirSync(join(root, folder), { recursive: true });
  const at = '2026-12-01T10:00:00.000Z';
  const lines = [
    {
      run: {
        runId,
        configId: `sandforge-${folder.replace('-runs', '')}`,
        configName: runId,
        sourceOrgId: 'SRC',
        startedAt: at,
        ...head,
      },
    },
    ...created.map(([object, ids]) => ({ object, created: ids, at })),
    ...(options.lines ?? []),
    ...(options.ended === false
      ? []
      : [{ end: { at: '2026-12-01T10:05:00.000Z', status: 'success' } }]),
  ];
  const file = join(root, folder, `${runId}.ndjson`);
  writeFileSync(file, `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`);
  if (options.removal !== undefined) {
    writeFileSync(
      join(root, folder, `${runId}.removal.json`),
      JSON.stringify({ version: 1, ...options.removal }),
    );
  }
  return file;
}

/**
 * The folder `sandforge sync --config-file … --store <dir>` keeps a saved
 * configuration in, holding `configIds`, as its store writes them.
 */
export function savedConfigFolder(dir: string, configIds: readonly string[]): void {
  mkdirSync(dir, { recursive: true });
  const entries = Object.fromEntries(
    configIds.map((id) => [
      `sync:config:${id}`,
      { value: JSON.stringify({ id, name: id, objects: [] }), category: 'syncConfigs' },
    ]),
  );
  writeFileSync(join(dir, 'configStore.json'), JSON.stringify(entries));
}

/** A clone's journal under `root`, the records it created, its end, and what it was set up with. */
export async function cloneRan(
  root: string,
  journalId: string,
  target: string,
  created: Array<[string, string]>,
  ended = true,
  setup?: ForgeRunResumeHead,
): Promise<string> {
  const journals = nodeRunJournal(root);
  const from = new Date('2026-12-02T09:00:00.000Z');
  await journals.begin(journalId, target, from, setup);
  const store = journals.open(journalId);
  store.beginPart(from);
  for (const [objectApiName, id] of created) {
    store.setMapping('created', `${id.slice(0, 3)}999${id.slice(6)}`, id, objectApiName);
  }
  store.close();
  if (ended) {
    writeFileSync(
      journals.pathOf(journalId).replace(/\.ndjson$/, '.end.json'),
      `${JSON.stringify({ end: { status: 'success', forgeId: `${journalId}#0`, at: '2026-12-02T09:05:00.000Z' } })}\n`,
    );
  }
  return journals.pathOf(journalId);
}

/**
 * A clone's journal under `root` whose process was killed during a call: its
 * head, the records it created before, and the call sent, no answer to it —
 * as a Bulk API job when `job` names one.
 */
export async function cloneKilledDuringCall(
  root: string,
  journalId: string,
  target: string,
  call: { objectApiName: string; rows: number; at: string; job?: string },
  created: Array<[string, string]> = [],
): Promise<string> {
  const path = await cloneRan(root, journalId, target, created, false);
  const store = nodeRunJournal(root).open(journalId);
  const callId = store.sent(
    call.objectApiName,
    ['Name'],
    Array.from({ length: call.rows }, (_, i) => ({
      sourceId: fakeId('001', 5000 + i),
      fingerprint: 'abcdefghijklmnop',
    })),
    new Date(call.at),
  );
  if (call.job !== undefined) store.jobOpened(callId, call.job);
  store.flush();
  store.close();
  return path;
}

/**
 * The replays of a checkpoint into `key` as their store keeps them under
 * `root` (`<journal>/replays`): the folder of the checkpoint, and a load of it
 * that created `records`, by object. The folder's path.
 */
export function replayed(
  root: string,
  source: string,
  checkpointId: string,
  key: string,
  records: Record<string, string[]>,
): string {
  const folder = join(root, 'replays', organizationKey(source), checkpointId);
  mkdirSync(folder, { recursive: true });
  const keyed = Object.entries(records).flatMap(([object, ids]) =>
    ids.map((id, n) => ({ object, key: `${object}-${n}`, id })),
  );
  writeFileSync(
    join(folder, `referenceid-mapping.${organizationKey(key)}.json`),
    JSON.stringify({
      version: 1,
      orgId: organizationKey(key),
      updatedAt: '2026-12-02T15:00:00.000Z',
      mapping: Object.fromEntries(keyed.map((each) => [each.key, each.id])),
      created: Object.keys(records).map((object) => ({
        objectApiName: object,
        referenceIds: keyed.filter((each) => each.object === object).map((each) => each.key),
      })),
      load: { startedAt: '2026-12-02T14:59:00.000Z', endedAt: '2026-12-02T15:00:00.000Z' },
    }),
  );
  return folder;
}

/**
 * What `sandforge clone --remove <journal>` keeps beside the journal once it
 * left `left`, and, when it kept records changed since the run, how it ended.
 */
export async function removedFromJournal(
  root: string,
  path: string,
  left: string[],
  lastRemoval?: { status: 'partial' | 'failure'; keptChanged: number },
): Promise<void> {
  const read = await nodeRunJournal(root).readAt(path, 'all');
  if (!read) throw new Error(`${path} is no journal`);
  writeFileSync(
    `${path}.removals.json`,
    JSON.stringify({
      tool: 'sandforge-clone',
      version: 1,
      run: runKey(journalRemovalPlan(read)),
      removalStamps: {},
      removalSpans: [],
      removalLeft: left,
      ...(lastRemoval ? { lastRemoval } : {}),
    }),
  );
}

/** A Frozen load's mapping, as a load into `key` keeps it in a sas: what it created, and what it linked. */
export function frozenLoad(
  sas: string,
  key: string,
  created: Record<string, string>,
  linked: Record<string, string> = {},
  organizationId?: string,
): void {
  mkdirSync(sas, { recursive: true });
  writeFileSync(
    join(sas, `referenceid-mapping.${key}.json`),
    JSON.stringify({
      version: 1,
      orgId: key,
      ...(organizationId !== undefined ? { organizationId } : {}),
      updatedAt: '2026-12-03T08:00:00.000Z',
      mapping: { ...created, ...linked },
      created: [{ objectApiName: 'Account', referenceIds: Object.keys(created) }],
      load: { startedAt: '2026-12-03T07:59:00.000Z', endedAt: '2026-12-03T08:00:00.000Z' },
    }),
  );
}

/**
 * A Frozen load into `key` whose every record a removal took back since,
 * kept in the sas's mapping with the call it stopped during — open, or
 * settled as a sweep or the person's word marks it.
 */
export function takenBackLoad(
  sas: string,
  key: string,
  call: { objectApiName: string; rows: number; at: string },
  settledBy?: 'sweep' | 'sweep-list' | 'accepted',
): void {
  mkdirSync(sas, { recursive: true });
  writeFileSync(
    join(sas, `referenceid-mapping.${key}.json`),
    JSON.stringify({
      version: 1,
      orgId: key,
      updatedAt: '2026-12-03T09:00:00.000Z',
      mapping: {},
      created: [],
      load: { startedAt: '2026-12-03T07:59:00.000Z', endedAt: '2026-12-03T08:00:00.000Z' },
      removal: {
        removedAt: '2026-12-03T09:00:00.000Z',
        deleted: 1,
        alreadyGone: 0,
        kept: 0,
        refused: 0,
      },
      inFlight: {
        ...call,
        ...(settledBy !== undefined
          ? { settlement: { by: settledBy, settledAt: '2026-12-03T09:30:00.000Z' } }
          : {}),
      },
    }),
  );
}

/**
 * The journal a Frozen load into `key` left in a sas when its process was
 * killed: its head, then `lines` as the load wrote them (`sending`, `created`).
 */
export function killedLoadJournal(
  sas: string,
  key: string,
  startedAt: string,
  lines: readonly unknown[],
): string {
  mkdirSync(sas, { recursive: true });
  const file = join(sas, `referenceid-mapping.${key}.load-${Date.parse(startedAt)}.ndjson`);
  // A process that is not running: the window whose load was killed.
  const head = { journal: { startedAt, pid: 2_147_483_646 } };
  writeFileSync(file, [head, ...lines].map((line) => `${JSON.stringify(line)}\n`).join(''));
  return file;
}

/** A run of `sandforge users` on `organizationId`, in `<journal>/users`, holding the accesses given. */
export function usersRun(
  journal: string,
  organizationId: string,
  run: number,
  accesses: Array<{ id: string; what: 'permissionSet' | 'group' }>,
  over: Record<string, unknown> = {},
): void {
  const folder = join(journal, 'users', organizationKey(organizationId));
  mkdirSync(folder, { recursive: true });
  const standing = { isActive: true, isFrozen: false, profileId: '00e000000000001AAA' };
  writeFileSync(
    join(folder, `run-${run}.json`),
    JSON.stringify({
      version: 1,
      organizationId: organizationKey(organizationId),
      run,
      status: 'success',
      startedAt: '2026-11-30T08:00:00.000Z',
      endedAt: '2026-11-30T08:01:00.000Z',
      emailsToPeople: 0,
      users: [
        {
          applied: {
            username: 'qa@example.com.test',
            userId: RUN_USER,
            before: standing,
            done: [],
            created: { permissionSetAssignments: [], groupMembers: [] },
          },
          after: standing,
          accesses: accesses.map(({ id, what }) => ({ id, what, name: 'QA_Tools' })),
          inFile: true,
        },
      ],
      ...over,
    }),
  );
}

/**
 * An environment's state in `<journal>/env`, one seed resource whose run is
 * `runId`: taken back whole when `takenBack` says so, as a destroy marks it,
 * and after `replaced`, an earlier run of the resource its replace took back.
 */
export function envSeeded(
  journal: string,
  organizationId: string,
  env: string,
  runId: string,
  status: 'applied' | 'destroyed',
  more: { takenBack?: true; replaced?: string; sas?: string } = {},
): void {
  const folder = join(journal, 'env', organizationKey(organizationId), env);
  mkdirSync(folder, { recursive: true });
  // As `sandforge env apply` writes it: the state, its resource, its run.
  const state = {
    version: 1,
    env,
    lineage: '6f1c2a34-5b7d-4e8f-9a0b-1c2d3e4f5a6b',
    serial: 1,
    sandforgeVersion: '1.87.0',
    updatedAt: '2026-12-01T10:05:00.000Z',
    org: {
      organizationId: organizationKey(organizationId),
      kind: 'scratch',
      username: 'admin@example.com.test',
      alias: 'TGT',
    },
    file: { digest: 'a'.repeat(64) },
    resources: {
      contacts: {
        kind: 'seed',
        fingerprint: 'b'.repeat(64),
        dependsOn: [],
        status,
        runs: [
          ...(more.replaced !== undefined
            ? [
                {
                  n: 1,
                  script: 'sandforge-seed',
                  runId: more.replaced,
                  startedAt: '2026-12-01T09:00:00.000Z',
                  endedAt: '2026-12-01T09:05:00.000Z',
                  exitCode: 0,
                  objects: [{ objectApiName: 'Contact', created: 1, refused: 0 }],
                  takenBack: true,
                },
              ]
            : []),
          {
            n: more.replaced !== undefined ? 2 : 1,
            script: more.sas !== undefined ? 'sandforge-frozen' : 'sandforge-seed',
            ...(more.sas !== undefined ? { sas: more.sas } : { runId }),
            startedAt: '2026-12-01T10:00:00.000Z',
            endedAt: '2026-12-01T10:05:00.000Z',
            exitCode: 0,
            objects: [{ objectApiName: 'Contact', created: 1, refused: 0 }],
            ...(more.takenBack ? { takenBack: true } : {}),
          },
        ],
      },
    },
  };
  writeFileSync(join(folder, 'state.json'), JSON.stringify(state));
}

/** A mute lease journal of the org in `dir`, with its leases, every one of this machine. */
export function muteJournal(
  dir: string,
  organizationId: string,
  list: Array<{ runId: string; pid: number; live: boolean; created: string[] }>,
): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, `${organizationId.slice(0, 15)}-${RUN_USER.slice(0, 15)}.json`),
    JSON.stringify({
      version: 1,
      organizationId,
      userId: RUN_USER,
      leases: list.map(({ runId, pid, live, created }) => ({
        runId,
        host: hostname(),
        pid,
        hostStartedAt: '2026-12-04T11:00:00.000Z',
        acquiredAt: '2026-12-04T11:30:00.000Z',
        endsAt: live ? '2026-12-04T13:00:00.000Z' : '2026-12-04T11:40:00.000Z',
        needs: [],
        assigning: [],
        created: created.map((id) => ({
          id,
          permissionSetId: fakeId('0PS', 1),
          permissionSet: 'SandForge_Mute',
        })),
      })),
    }),
  );
}
