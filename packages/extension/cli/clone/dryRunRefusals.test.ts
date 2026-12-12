import { describe, expect, it } from 'vitest';
import type { Connection } from 'jsforce';
import { typeCloneTarget, typeDryRunCloneTarget } from './dryRunRefusals.js';
import { productionRefusal } from './remove.js';
import { failureAnswer } from '../jsonFailure.js';

/** An org whose Organization record says `row`, its edition `edition`. */
function orgSaying(row: { IsSandbox?: boolean } | undefined, edition?: string): Connection {
  return {
    query: async (soql: string) => {
      if (soql === 'SELECT Id, IsSandbox FROM Organization LIMIT 1') {
        return { records: row === undefined ? [] : [{ Id: '00D000000000001AAA', ...row }] };
      }
      if (soql === 'SELECT OrganizationType FROM Organization LIMIT 1') {
        return { records: [edition === undefined ? {} : { OrganizationType: edition }] };
      }
      throw new Error(`unexpected query: ${soql}`);
    },
  } as unknown as Connection;
}

describe('typeDryRunCloneTarget', () => {
  it('reads a sandbox as one, and says nothing a real run would be refused for', async () => {
    const said: string[] = [];

    const typed = await typeDryRunCloneTarget(orgSaying({ IsSandbox: true }), 'TGT', (line) =>
      said.push(line),
    );

    expect(typed).toEqual({ org: { id: '00D000000000001AAA', sandbox: true } });
    expect(said).toEqual([]);
  });

  it('lets a Developer Edition through, as the real run does', async () => {
    const said: string[] = [];

    const typed = await typeDryRunCloneTarget(
      orgSaying({ IsSandbox: false }, 'Developer Edition'),
      'TGT',
      (line) => said.push(line),
    );

    expect(typed.production).toBeUndefined();
    expect(said).toEqual([]);
  });

  it('names the refusal a real run meets on a production org, in the real run’s words and under its code', async () => {
    const said: string[] = [];

    const typed = await typeDryRunCloneTarget(
      orgSaying({ IsSandbox: false }, 'Enterprise Edition'),
      'TGT',
      (line) => said.push(line),
    );

    const words = productionRefusal('TGT', typed.org, 'clone');
    expect(words).toBe(
      'TGT is a production org (its Organization record says IsSandbox false, edition ' +
        'Enterprise Edition): sandforge clone writes to sandboxes and Developer Edition orgs ' +
        'only. Nothing was written; --dry-run, which only reads, runs against it.',
    );
    expect(typed.production).toEqual({ code: 'PRODUCTION_TARGET', message: words });
    expect(said).toEqual([`  a real run would be refused (PRODUCTION_TARGET): ${words}`]);
  });

  it('takes an org that says no edition for a production org, as the real run does', async () => {
    const typed = await typeDryRunCloneTarget(orgSaying({ IsSandbox: false }), 'TGT', () => {});

    expect(typed.production?.message).toContain('IsSandbox false, and no edition');
  });

  it('ends on what the real run ends on when the target will not say what it is', async () => {
    const said: string[] = [];

    await expect(
      typeDryRunCloneTarget(orgSaying(undefined), 'TGT', (line) => said.push(line)),
    ).rejects.toThrow(
      'The org gave no Organization record: whether it is a sandbox cannot be told.',
    );
    expect(said).toEqual([]);
  });
});

describe('typeCloneTarget', () => {
  it('notes an org it cannot type under ORG_UNTYPED, for the answer the run exits with to say it', async () => {
    const thrown = await typeCloneTarget(orgSaying(undefined)).catch((err: unknown) => err);

    // As the clone's last lines say an error thrown out of its main.
    const said = `FATAL: ${(thrown as Error).stack ?? String(thrown)}\n`;
    expect(failureAnswer({ tool: 'sandforge-clone', exitCode: 1, stderr: said }).refused).toEqual({
      code: 'ORG_UNTYPED',
      message: 'The org gave no Organization record: whether it is a sandbox cannot be told.',
    });
  });

  it('gives the org as typeOrg types it', async () => {
    expect(await typeCloneTarget(orgSaying({ IsSandbox: true }))).toEqual({
      id: '00D000000000001AAA',
      sandbox: true,
    });
  });
});
