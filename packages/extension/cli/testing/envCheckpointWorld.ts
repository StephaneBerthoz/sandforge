/**
 * The checkpoint script run in this process on an environment world's own
 * memory org: its `main`, whole, through the extension's own host
 * (`panelHost.ts`), as `sandforge-checkpoint.host.test.ts` and the MCP
 * server's host test run it. Its takes, previews, rewinds and undos read and
 * write the records the seed and the clone wrote there, so a reset or a
 * destroy by rewind is held to what the checkpoint script itself does to
 * them — never to a stand-in of it.
 *
 * Only what reaches past this machine is stood in for: the host's `connect`,
 * whose `sf` session and identity query are the world's, and the connection
 * the Checkpoints handler reads the org through, which is the world's org.
 * Its describes are given the stamp fields a checkpoint reads; what it runs
 * as records are written reads as nothing, its Tooling API answering no row
 * but the one trigger a test asks for; and during a rewind or an undo its clock moves a second at each read, as
 * time passes while one runs.
 *
 * A test file that uses it mocks, beside what the world asks,
 * `../src/core/connection/ConnectionHelper.js` (`getJsforceConnection`).
 */

import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { vi } from 'vitest';
import type { Connection } from 'jsforce';
import { answerChild, ASKS_CALLER_VARIABLE, type AskCaller } from '../askedByCaller.js';
import { createPanelHost, orgFromIdentity } from '../panelHost.js';
import type { PanelHost, PanelHostOptions, PanelHostWiring } from '../panelHost.js';
import { main as checkpointMain } from '../sandforge-checkpoint.js';
import type { CommandRunner } from '../scriptRunner.js';
import { loadOrg, makeConn } from '../sfSession.js';
import { getJsforceConnection } from '../../src/core/connection/ConnectionHelper.js';
import { TRIGGERS_SOQL } from '../../src/modules/forge/TargetAutomationReader.js';
import {
  conditionSent,
  MEMORY_ORG_USER,
  type MemoryOrgRequest,
} from '../../src/test/memoryRemovalOrg.js';
import { runInProcess, type EnvWorld } from './envWorld.js';
import { noFieldClassified } from '../../src/test/noFieldClassified.js';

/** The fields every object's describe gives, which a checkpoint reads each record's stamps by. */
const STAMP_FIELDS: readonly unknown[] = [
  { name: 'Id', label: 'Id', type: 'id', permissionable: false },
  { name: 'SystemModstamp', label: 'System Modstamp', type: 'datetime', permissionable: false },
  { name: 'CreatedDate', label: 'Created Date', type: 'datetime', permissionable: false },
  {
    name: 'CreatedById',
    label: 'Created By',
    type: 'reference',
    referenceTo: ['User'],
    permissionable: false,
  },
  {
    name: 'LastModifiedDate',
    label: 'Last Modified Date',
    type: 'datetime',
    permissionable: false,
  },
  {
    name: 'LastModifiedById',
    label: 'Last Modified By',
    type: 'reference',
    referenceTo: ['User'],
    permissionable: false,
  },
  { name: 'IsDeleted', label: 'Deleted', type: 'boolean', permissionable: false },
];

/** A field a record's value is written to and given back. */
const writable = (name: string, reference?: string): Record<string, unknown> => ({
  name,
  label: name,
  type: reference !== undefined ? 'reference' : 'string',
  createable: true,
  updateable: true,
  nillable: true,
  ...(reference !== undefined ? { referenceTo: [reference], relationshipName: reference } : {}),
});

/** The objects a checkpoint of the world's org keeps, with the fields it compares: the world's own. */
const CHECKPOINTED: Readonly<Record<string, readonly unknown[]>> = {
  Account: [...STAMP_FIELDS, writable('Name')],
  Contact: [...STAMP_FIELDS, writable('LastName'), writable('AccountId', 'Account')],
  Asset: [...STAMP_FIELDS, writable('Name')],
};

/** The Apex trigger a test's org runs, as `ApexTrigger` gives it. */
const ACCOUNT_TRIGGER: Readonly<Record<string, unknown>> = {
  Name: 'AccountTrigger',
  TableEnumOrId: 'Account',
  EntityDefinition: { QualifiedApiName: 'Account' },
  UsageBeforeInsert: true,
  UsageBeforeUpdate: true,
  UsageBeforeDelete: true,
};

/** What the checkpoint script runs with, beside the world. */
export interface EnvCheckpointWorldOptions {
  /** Where the orgs' locks are: the environment's own, as on a machine. */
  locksDir: string;
  /** What the user the alias connects as holds: both unless a test says otherwise. */
  permissions?: { viewAllData?: boolean; modifyAllData?: boolean };
  /** Called after each run of the checkpoint script: a test moves its fake clock on from it. */
  tick?: () => void;
  /** Texts the org has beside the world's own fields, by object: what a person may write there. */
  alsoFields?: Readonly<Record<string, readonly string[]>>;
  /** The org runs an Apex trigger as an account is written; none unless a test says so. */
  automation?: boolean;
  /** The users of the org by Id, with their names: who a preview says last changed what. */
  users?: Readonly<Record<string, string>>;
}

/**
 * Run a script's `main` in this process as the command that started it with a
 * channel runs it (`spawnRunner`): the script finds the variable set and a
 * `process.send`, and hears its answers as messages of the process. Only the
 * pipe is stood in for: what is said through it, and who answers, is
 * `askedByCaller.ts`'s own on both sides. Nothing of the channel is there
 * when the command answers nothing.
 */
export async function withCallersChannel<T>(
  ask: AskCaller | undefined,
  main: () => Promise<T>,
): Promise<T> {
  if (ask === undefined) return main();
  /** What the script hears of its caller, kept off the test runner's own channel. */
  const toScript = new EventEmitter();
  const child = Object.assign(new EventEmitter(), {
    send: (message: unknown, sent?: (error: Error | null) => void): boolean => {
      toScript.emit('message', message);
      sent?.(null);
      return true;
    },
  });
  answerChild(child as unknown as Pick<ChildProcess, 'on' | 'send'>, ask);
  const { on, once, off, send } = process;
  const own = { on, once, off };
  const heardThere =
    (method: 'on' | 'once' | 'off') =>
    (event: string, listener: (...given: unknown[]) => void): NodeJS.Process => {
      if (event === 'message' || event === 'disconnect') toScript[method](event, listener);
      else (own[method] as (...given: unknown[]) => unknown).call(process, event, listener);
      return process;
    };
  const standIns = {
    on: heardThere('on'),
    once: heardThere('once'),
    off: heardThere('off'),
    send: (message: unknown, ...given: unknown[]): boolean => {
      // The test runner speaks to its own parent meanwhile: its words are its.
      if (!String((message as { kind?: unknown } | null)?.kind).startsWith('sandforge:')) {
        return (send as ((...said: unknown[]) => boolean) | undefined)?.(message, ...given) ?? true;
      }
      child.emit('message', message);
      const sent = given.at(-1);
      if (typeof sent === 'function') sent(null);
      return true;
    },
  };
  const before = Object.keys(standIns).map(
    (name) => [name, Object.getOwnPropertyDescriptor(process, name)] as const,
  );
  // Let go of by the script once answered, the test runner's own channel,
  // when it runs its tests in a process it talks to, would be.
  const { channel } = process;
  if (channel) Object.assign(channel, { ref: () => undefined, unref: () => undefined });
  const asked = process.env[ASKS_CALLER_VARIABLE];
  Object.assign(process, standIns);
  process.env[ASKS_CALLER_VARIABLE] = 'ipc';
  try {
    return await main();
  } finally {
    for (const [name, was] of before) {
      if (was) Object.defineProperty(process, name, was);
      else Reflect.deleteProperty(process, name);
    }
    if (channel) for (const name of ['ref', 'unref']) Reflect.deleteProperty(channel, name);
    if (asked === undefined) delete process.env[ASKS_CALLER_VARIABLE];
    else process.env[ASKS_CALLER_VARIABLE] = asked;
  }
}

/** A page of a query, every record in it. */
const page = (records: unknown[]) => ({ totalSize: records.length, done: true, records });

/**
 * A runner of the scripts against the world: `sandforge-checkpoint` in this
 * process on its org, every other script as the world runs it. Each run is
 * listed among the world's calls.
 */
export function runnerWithCheckpoints(
  world: EnvWorld,
  options: EnvCheckpointWorldOptions,
): CommandRunner {
  const org = world.org;
  for (const [name, fields] of Object.entries(CHECKPOINTED)) {
    const also = options.alsoFields?.[name] ?? [];
    org.changeSchema(name, [...fields, ...also.map((field) => writable(field))]);
  }
  for (const [id, name] of Object.entries(options.users ?? {})) {
    org.add('User', { Id: id, Name: name });
  }
  let ticking = false;
  /** The world's own connection: what it says of its Organization record and its `/limits`. */
  const worldConn = async (alias: string): Promise<Connection> =>
    makeConn(await loadOrg(alias)) as Connection;
  /**
   * The world's Organization record, with the edition every org gives: the
   * world names one for an org that is not a sandbox alone, and a scratch
   * org's is its definition's, a Developer Edition's here.
   */
  const organizationOf = async (
    alias: string,
  ): Promise<{
    totalSize: number;
    done: boolean;
    records: Array<{ Id?: string; IsSandbox?: boolean; OrganizationType: string }>;
  }> => {
    const said = (
      (await (
        await worldConn(alias)
      ).query('SELECT Id, IsSandbox, OrganizationType FROM Organization LIMIT 1')) as {
        records: Array<{ Id: string; IsSandbox?: boolean; OrganizationType?: string }>;
      }
    ).records[0];
    const record = { ...said, OrganizationType: said?.OrganizationType ?? 'Developer Edition' };
    return { totalSize: 1, done: true, records: [record] };
  };
  const connection = (alias: string) => ({
    get version() {
      return org.version;
    },
    request: async (request: MemoryOrgRequest | string) => {
      const url = typeof request === 'string' ? request : request.url;
      if (url.endsWith('/limits') || url.endsWith('/tooling/composite')) {
        return (await worldConn(alias)).request(request as never);
      }
      return org.request(request as MemoryOrgRequest);
    },
    query: async (soql: string, queryOptions?: { scanAll?: boolean }) => {
      if (/\bFROM Organization\b/.test(soql)) return organizationOf(alias);
      if (/\bFROM UserPermissionAccess\b/.test(soql)) {
        return page([
          {
            Id: '0Up000000000001AAA',
            PermissionsViewAllData: options.permissions?.viewAllData ?? true,
            PermissionsModifyAllData: options.permissions?.modifyAllData ?? true,
            PermissionsViewEncryptedData: false,
          },
        ]);
      }
      // The records of the objects it keeps, and the users who changed them;
      // what the org runs as records are written — its flows, its processes,
      // its duplicate rules — is none.
      if (
        new RegExp(`\\bFROM (${[...Object.keys(CHECKPOINTED), 'User'].join('|')})\\b`).test(soql)
      ) {
        return org.query(soql, queryOptions);
      }
      return page([]);
    },
    queryMore: (nextRecordsUrl: string) => org.queryMore(nextRecordsUrl),
    describe: (objectApiName: string) => org.describe(objectApiName),
    describeGlobal: async () => ({
      sobjects: Object.keys(CHECKPOINTED).map((name) => ({
        name,
        label: name,
        queryable: true,
        createable: true,
        updateable: true,
        deletable: true,
        layoutable: true,
      })),
    }),
    tooling: {
      describeGlobal: async () => ({ sobjects: [] }),
      query: async (soql: string) =>
        options.automation === true && soql === TRIGGERS_SOQL
          ? page([ACCOUNT_TRIGGER])
          : noFieldClassified(soql),
      queryMore: async () => page([]),
    },
    sobject: (objectApiName: string) => ({
      update: (
        records: Array<Record<string, unknown>>,
        options?: { headers?: Record<string, string> },
      ) => org.update(objectApiName, records, conditionSent(options)),
      destroy: (ids: string[]) => org.destroy(objectApiName, ids),
    }),
    soap: {
      getServerTimestamp: async () => {
        if (ticking) vi.setSystemTime(Date.now() + 1_000);
        return { timestamp: await org.serverTime() };
      },
      getUserInfo: async () => ({ userId: await org.userId() }),
      undelete: (ids: string[]) => org.undelete(ids),
    },
  });

  // The product's host, but for its `connect`: the org registered as the
  // host's own connect registers it, typed from what it says it is.
  const createHost = (hostOptions: PanelHostOptions): PanelHost => {
    let wiring: PanelHostWiring | undefined;
    const host = createPanelHost({
      ...hostOptions,
      compose: (built) => {
        hostOptions.compose?.(built);
        wiring = built;
      },
    });
    return {
      get posted() {
        return host.posted;
      },
      request: (request) => host.request(request),
      connect: async (alias) => {
        const session = await loadOrg(alias);
        const said = (await organizationOf(alias)).records[0];
        vi.mocked(getJsforceConnection).mockImplementation(
          async () => connection(alias) as unknown as Connection,
        );
        const registered = orgFromIdentity(session, {
          userId: MEMORY_ORG_USER,
          username: session.username,
          displayName: 'Tester',
          orgId: said?.Id ?? world.organizationId,
          orgName: 'Example',
          orgType: said?.OrganizationType ?? '',
          isSandbox: said?.IsSandbox === true,
        });
        if (!wiring) throw new Error('The host built no handlers.');
        await wiring.orgRegistry.saveOrg(registered, {
          loginUrl: session.instanceUrl,
          instanceUrl: session.instanceUrl,
          accessToken: session.accessToken,
          username: session.username,
        });
        return registered;
      },
    };
  };

  return async (script, args, signal, runOptions) => {
    if (script !== 'sandforge-checkpoint') {
      // A script that reaches the org through the extension's helper — a Frozen load, a masking —
      // reaches it as the world connects it, not as the checkpoint script last did.
      vi.mocked(getJsforceConnection).mockImplementation(() => worldConn('the target'));
      return world.runner(script, args, signal, runOptions);
    }
    ticking = args[0] === 'rewind' || args[0] === 'undo';
    try {
      const ask = runOptions?.ask;
      // The script is told of no one: it finds its caller by itself, as in a
      // process of its own.
      const run = await runInProcess((aside) =>
        withCallersChannel(ask && ((found) => aside(() => ask(found))), () =>
          checkpointMain(['node', 'sandforge-checkpoint.ts', ...args], {
            createHost,
            locksDir: options.locksDir,
          }),
        ),
      );
      world.calls.push({ script, args: [...args], code: run.code });
      options.tick?.();
      return run;
    } finally {
      ticking = false;
    }
  };
}
