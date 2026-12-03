/**
 * Doc/code drift guard for `docs/agentforce-test-data.md`, the guide to
 * Seed's test data for an Agentforce agent.
 *
 * Its command-line section gave only the lines of a checkout of this
 * repository, `pnpm exec tsx packages/extension/cli/…`, to a reader who had
 * installed the extension, and nothing said an AI agent could seed a pack:
 * the MCP server's `seed_run` took no pack. Each is held here to the source
 * it paraphrases, read as text.
 *
 * Run from the repo root: npx vitest run docs/agentforce-test-data.docs.test.ts
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const read = (path: string): string =>
  readFileSync(resolve(REPO_ROOT, path), 'utf8').replace(/\r\n/g, '\n');

const GUIDE = read('docs/agentforce-test-data.md');
const SERVER = read('packages/extension/cli/sandforge-mcp.ts');
const PACKS = read('packages/shared/src/constants/scenario-packs.ts');

/** A section of the guide, from its heading to the next one of its level. */
function section(heading: string): string {
  const start = GUIDE.indexOf(`\n## ${heading}\n`);
  if (start === -1) throw new Error(`the guide has no "## ${heading}": re-point this test`);
  const end = GUIDE.indexOf('\n## ', start + 1);
  return GUIDE.slice(start, end === -1 ? undefined : end);
}

/** The ids of the packs SandForge ships, in the order `BUILT_IN_SCENARIO_PACKS` lists them. */
function shippedPackIds(): string[] {
  const list = /export const BUILT_IN_SCENARIO_PACKS[^=]*= \[([^\]]+)\]/.exec(PACKS)?.[1];
  if (!list) throw new Error('the shipped packs are listed otherwise: re-point this test');
  return list
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name.length > 0)
    .map((name) => {
      const id = new RegExp(
        `const ${name}: ScenarioPack = \\{\\n(?:  [a-z]+: [^\\n]+\\n)*?  id: '([a-z-]+)',`,
      ).exec(PACKS)?.[1];
      if (!id) throw new Error(`${name} has no id where it is read: re-point this test`);
      return id;
    });
}

describe('docs/agentforce-test-data.md', () => {
  it('gives the command lines of the npm package first, the checkout after', () => {
    const cli = section('From the command line');
    const lines = cli.split('\n').filter((line) => line.startsWith('npx sandforge seed '));

    // The dry run, the run, then the test file.
    expect(lines.map((line) => line.split(' ')[3])).toEqual([
      '--target',
      '--target',
      '--test-file',
    ]);
    expect(lines[0]).toContain('--dry-run');
    expect(cli).not.toMatch(/^pnpm exec tsx/m);
    expect(cli.indexOf('npx sandforge seed')).toBeLessThan(
      cli.indexOf('pnpm exec tsx packages/extension/cli/sandforge-seed.ts'),
    );
  });

  it('names every pack SandForge ships by the id --scenario takes', () => {
    const ids = shippedPackIds();
    // Positive control: three packs ship.
    expect(ids).toEqual(['retail-orders', 'broadband-support', 'saas-support']);
    for (const id of ids) expect(section('From the command line')).toContain(`\`${id}\``);
  });

  it("says an agent seeds a pack through seed_run's scenario, which the server passes as --scenario", () => {
    const agent = section('From an AI agent');

    expect(agent).toContain('`seed_run` takes a pack as `scenario`');
    expect(agent).toContain('`scenarioSeed`, as `--scenario` and `--scenario-seed`');
    expect(SERVER).toContain(
      "...(args.scenario !== undefined ? ['--scenario', args.scenario] : []),",
    );
    expect(SERVER).toContain("['--scenario-seed', String(args.scenarioSeed)]");
  });
});
