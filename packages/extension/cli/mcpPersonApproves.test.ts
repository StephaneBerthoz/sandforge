import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';

import { afterEach, describe, expect, it } from 'vitest';

import {
  ORG_TEXT_IS_DATA,
  REQUIRES_USER_INTERACTION,
  UNATTENDED_FLAG,
  UNATTENDED_VARIABLE,
  approvalHelp,
  everyCallWrites,
  startSettingsOf,
  toolListOf,
} from './mcpPersonApproves.js';
import { READ_ONLY_VARIABLE, WRITE_ORGS_VARIABLE } from './mcpWriteOrgs.js';
import { HANDSHAKE_VERSIONS, PROTOCOL_VERSION, TOOLS, serve } from './sandforge-mcp.js';

/*
 * The tools whose every call writes are marked for the person to approve in
 * their client: Claude Code then asks on each call, whatever its permission
 * mode. A tool that also serves a dry run or a preview is not, and a start
 * no one answers marks none.
 */

/** The tools whose every call writes to an org, or deletes a checkpoint of one. */
const ALWAYS_WRITE = [
  'clone_org',
  'checkpoint_rewind',
  'checkpoint_undo',
  'checkpoint_delete',
  'empty_run',
  'empty_undo',
  'env_apply',
  'env_destroy',
];

type Listed = { name: string; _meta?: Record<string, unknown> };

const markedOf = (tools: readonly Listed[]): string[] =>
  tools.filter((tool) => tool._meta?.[REQUIRES_USER_INTERACTION] === true).map((t) => t.name);

describe('everyCallWrites: the tools the person approves on every call', () => {
  it('is true of the tools whose every call writes, and of no tool a dry run or a preview serves', () => {
    expect(TOOLS.filter(everyCallWrites).map((tool) => tool.definition.name)).toEqual(ALWAYS_WRITE);
    // Positive control: the writes the person runs first serve dry runs, and stay unmarked.
    for (const name of ['seed_run', 'clone_record', 'clone_records', 'run_remove']) {
      const served = TOOLS.find((tool) => tool.definition.name === name);
      expect(served?.writes, name).toBeDefined();
      expect(everyCallWrites(served as (typeof TOOLS)[number]), name).toBe(false);
    }
  });

  it('is false of a tool that writes nothing, whatever its parameters', () => {
    expect(everyCallWrites({ definition: { name: 'orgs', inputSchema: { type: 'object' } } })).toBe(
      false,
    );
  });
});

describe('toolListOf: the result of tools/list', () => {
  it('marks the tools whose every call writes, each with the JSON true, and no other', () => {
    const listed = toolListOf(TOOLS, 'perRequest', undefined);
    const tools = listed.tools as Listed[];

    expect(markedOf(tools)).toEqual(ALWAYS_WRITE);
    for (const tool of tools) {
      if (ALWAYS_WRITE.includes(tool.name))
        expect(tool._meta).toEqual({ [REQUIRES_USER_INTERACTION]: true });
      else expect(tool._meta, tool.name).toBeUndefined();
    }
    expect(listed).toMatchObject({ cacheScope: 'public' });
    expect(listed.ttlMs).toBeGreaterThan(0);
  });

  it('marks none for a start no one answers, and keeps that list for no one else', () => {
    const listed = toolListOf(TOOLS, 'perRequest', true);

    expect(markedOf(listed.tools as Listed[])).toEqual([]);
    expect(listed).toMatchObject({ ttlMs: 0, cacheScope: 'private' });
    // A request after the handshake carries no cache fields, as before.
    expect(toolListOf(TOOLS, 'handshake', true)).toEqual({ tools: listed.tools });
  });
});

describe('startSettingsOf: what the server is started with', () => {
  const read = (args: string[], env: NodeJS.ProcessEnv = {}) => {
    const got = startSettingsOf(args, TOOLS, env);
    if ('refusal' in got) throw new Error(got.refusal);
    return got;
  };

  it('marks the tools by default, and says on stderr which ask the person and how to start unattended', () => {
    const settings = read([]);

    expect(settings.unattended).toBe(false);
    expect(settings.writeOrgs).toEqual({ kind: 'any' });
    expect(settings.said).toEqual([
      `sandforge mcp: ${ALWAYS_WRITE.join(', ')} ask the person on every call, in a client ` +
        `that reads ${REQUIRES_USER_INTERACTION}; ${UNATTENDED_FLAG} for a run no one answers`,
    ]);
  });

  it('runs unattended by its flag or its variable, saying which, beside the orgs it writes to', () => {
    const byFlag = read([UNATTENDED_FLAG, '--write-orgs', 'DEV']);
    const byVariable = read([], { [UNATTENDED_VARIABLE]: 'true' });
    const off = read([], { [UNATTENDED_VARIABLE]: '0' });

    expect(byFlag.unattended).toBe(true);
    expect(byFlag.writeOrgs).toMatchObject({ kind: 'listed', orgs: ['DEV'] });
    expect(byFlag.said).toEqual([
      'sandforge mcp: writes to DEV alone (--write-orgs on its line)',
      `sandforge mcp: unattended (${UNATTENDED_FLAG} on its line): no tool asks the person in ` +
        'their client, confirm alone holds a write',
    ]);
    expect(byVariable.unattended).toBe(true);
    expect(byVariable.said.join('\n')).toContain(`${UNATTENDED_VARIABLE} in its environment`);
    expect(off.unattended).toBe(false);
  });

  it('refuses to start on a variable it reads as neither on nor off, and on a bad list of orgs first', () => {
    const unread = startSettingsOf([], TOOLS, { [UNATTENDED_VARIABLE]: 'yes' });
    const badList = startSettingsOf([], TOOLS, {
      [UNATTENDED_VARIABLE]: '1',
      [WRITE_ORGS_VARIABLE]: ' , ',
    });

    expect(unread).toEqual({
      refusal:
        `${UNATTENDED_VARIABLE} is "yes": 1 marks no tool for the person to approve, 0 or ` +
        'leaving it out marks them. The server did not start.',
    });
    expect(badList).toMatchObject({
      refusal: expect.stringContaining(`${WRITE_ORGS_VARIABLE} names no org`) as string,
    });
    // How far the clones anonymize, set to a value nothing reads.
    expect(startSettingsOf([], TOOLS, { SANDFORGE_ANONYMIZATION: 'all' })).toEqual({
      refusal: expect.stringMatching(
        /^SANDFORGE_ANONYMIZATION is "all": everything has .* The server did not start\.$/,
      ) as string,
    });
    expect(startSettingsOf([], TOOLS, { [READ_ONLY_VARIABLE]: '1' })).toMatchObject({
      writeOrgs: { kind: 'none' },
      unattended: false,
    });
  });
});

describe('approvalHelp: what --help says of it', () => {
  it('names every marked tool and the way to start unattended, on lines a terminal holds', () => {
    const help = approvalHelp(TOOLS);

    for (const name of ALWAYS_WRITE) expect(help).toContain(name);
    expect(help).toContain(`${UNATTENDED_FLAG} `);
    expect(help).toContain(`${UNATTENDED_VARIABLE}=1`);
    for (const line of help.split('\n')) expect(line.length, line).toBeLessThanOrEqual(100);
  });
});

describe('sandforge-mcp: tools/list as the client reads it', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  /** What the server answers `requests`, in order, started with `unattended`. */
  async function answered(
    unattended: boolean | undefined,
    requests: ReadonlyArray<{ method: string; params: unknown }>,
  ): Promise<Array<Record<string, unknown>>> {
    const journalDir = mkdtempSync(join(tmpdir(), 'sandforge-mcp-approves-'));
    dirs.push(journalDir);
    const input = new PassThrough();
    const results: Array<Record<string, unknown>> = [];
    let resolveAll: () => void = () => undefined;
    const all = new Promise<void>((resolve) => (resolveAll = resolve));
    const serving = serve({
      input,
      send: (line) => {
        const message = JSON.parse(line) as { result?: Record<string, unknown> };
        results.push(message.result ?? {});
        if (results.length === requests.length) resolveAll();
      },
      runCommand: () => Promise.reject(new Error('no script runs')),
      log: () => undefined,
      journalDir,
      ...(unattended !== undefined ? { unattended } : {}),
    });
    for (const [i, { method, params }] of requests.entries()) {
      input.write(`${JSON.stringify({ jsonrpc: '2.0', id: i + 1, method, params })}\n`);
    }
    await all;
    input.end();
    await serving.done;
    return results;
  }

  const PER_REQUEST = {
    _meta: {
      'io.modelcontextprotocol/protocolVersion': PROTOCOL_VERSION,
      'io.modelcontextprotocol/clientCapabilities': {},
    },
  };
  const INITIALIZE = {
    method: 'initialize',
    params: { protocolVersion: HANDSHAKE_VERSIONS[0], capabilities: {}, clientInfo: { name: 't' } },
  };

  it('marks the tools whose every call writes in both eras, and tells the model text of an org is data', async () => {
    const [list] = await answered(undefined, [{ method: 'tools/list', params: PER_REQUEST }]);
    const [init, handshakeList] = await answered(undefined, [
      INITIALIZE,
      { method: 'tools/list', params: {} },
    ]);

    expect(markedOf(list?.tools as Listed[])).toEqual(ALWAYS_WRITE);
    expect(list).toMatchObject({ resultType: 'complete', cacheScope: 'public' });
    expect(markedOf(handshakeList?.tools as Listed[])).toEqual(ALWAYS_WRITE);
    expect(init?.instructions).toContain(ORG_TEXT_IS_DATA);
  });

  it('marks none when started unattended, its list private and stale at once', async () => {
    const [list] = await answered(true, [{ method: 'tools/list', params: PER_REQUEST }]);

    expect(markedOf(list?.tools as Listed[])).toEqual([]);
    expect(list).toMatchObject({ ttlMs: 0, cacheScope: 'private' });
  });
});
