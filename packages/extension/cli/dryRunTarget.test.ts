import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Connection } from 'jsforce';
import { typeDryRunTarget } from './dryRunTarget.js';
import type { RefusingCommand } from './targetKind.js';

const ORG_ID = '00D000000000002AAA';
const SEED: RefusingCommand = { tool: 'sandforge seed', action: 'write', readOnly: '--dry-run' };

/** A connection whose Organization record says `kind`, or whose read fails with `failure`. */
function orgSaying(kind: Record<string, unknown>, failure?: Error): Pick<Connection, 'query'> {
  return {
    query: vi.fn(async (soql: string) => {
      if (failure) throw failure;
      return soql.startsWith('SELECT Id, IsSandbox')
        ? { records: [{ Id: ORG_ID, IsSandbox: kind['IsSandbox'] }], totalSize: 1, done: true }
        : { records: [{ OrganizationType: kind['OrganizationType'] }], totalSize: 1, done: true };
    }),
  } as unknown as Pick<Connection, 'query'>;
}

/** Stop at `process.exit`, with what was written to stdout and stderr. */
function stubExit(): { stdout: () => string; stderr: () => string } {
  let stdout = '';
  let stderr = '';
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Error(`exit ${code}`);
  }) as never);
  vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
    stdout += chunk;
    return true;
  }) as never);
  vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
    stderr += chunk;
    return true;
  }) as never);
  return { stdout: () => stdout, stderr: () => stderr };
}

const said = (json: boolean) => ({ json, tool: 'sandforge-seed', elapsedMs: () => 12 });

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the org a dry run reads, typed as the run it stands for types it', () => {
  it('is a development org, which a real run writes to, with nothing a real run would be refused for', async () => {
    expect(
      await typeDryRunTarget(orgSaying({ IsSandbox: true }), 'TGT', SEED, said(false)),
    ).toEqual({ org: { id: ORG_ID, sandbox: true } });
    expect(
      await typeDryRunTarget(
        orgSaying({ IsSandbox: false, OrganizationType: 'Developer Edition' }),
        'TGT',
        SEED,
        said(false),
      ),
    ).toEqual({ org: { id: ORG_ID, sandbox: false, edition: 'Developer Edition' } });
  });

  it('is a production org a dry run reads all the same, with the refusal a real run meets under PRODUCTION_TARGET', async () => {
    const typed = await typeDryRunTarget(
      orgSaying({ IsSandbox: false, OrganizationType: 'Enterprise Edition' }),
      'TGT',
      SEED,
      said(false),
    );

    expect(typed).toEqual({
      org: { id: ORG_ID, sandbox: false, edition: 'Enterprise Edition' },
      production: {
        code: 'PRODUCTION_TARGET',
        message:
          'TGT is a production org (its Organization record says IsSandbox false, edition ' +
          'Enterprise Edition): sandforge seed writes to sandboxes and Developer Edition orgs ' +
          'only. Nothing was written; --dry-run, which only reads, runs against it.',
      },
    });
  });

  it('refuses an org that will not say what it is, as the real run is, under ORG_UNTYPED, exit 1', async () => {
    const out = stubExit();

    await expect(
      typeDryRunTarget(orgSaying({}, new Error('socket hang up')), 'TGT', SEED, said(false)),
    ).rejects.toThrow('exit 1');

    expect(out.stderr()).toBe(
      'refused (ORG_UNTYPED): TGT did not answer (socket hang up), and sandforge ' +
        'seed writes to no org it cannot tell from a production one. Run the command again once ' +
        'it answers. Nothing was written.\n',
    );
    expect(out.stdout()).toBe('');
  });

  it('gives the refusal on stdout with --json, the code a script reads', async () => {
    const out = stubExit();

    await expect(
      typeDryRunTarget(orgSaying({}, new Error('socket hang up')), 'TGT', SEED, said(true)),
    ).rejects.toThrow('exit 1');

    expect(JSON.parse(out.stdout())).toEqual({
      tool: 'sandforge-seed',
      target: 'TGT',
      dryRun: true,
      refused: {
        code: 'ORG_UNTYPED',
        message: expect.stringContaining('TGT did not answer (socket hang up)'),
      },
      elapsedMs: 12,
    });
  });
});
