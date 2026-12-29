import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, it, expect } from 'vitest';

/**
 * Guards on the dead-code gate itself, because a gate that only reports is a
 * report.
 *
 * Knip ran non-blocking for eleven releases and its output grew to 471 lines,
 * of which the single actionable entry was wrong: `src/main.sidepanel.tsx` —
 * the module vite builds into the sidebar bundle the extension actually loads
 * — was listed as unused, because the second `vite build --mode sidepanel`
 * pass was added to package.json and knip.json was never told. Nobody reads
 * 471 lines to find the one line that is a lie about a shipped file.
 *
 * The two halves of the fix live in files that cannot see each other, so both
 * are pinned here against the real sources:
 *   1. every entry vite builds is one knip finds, by reading vite.config.ts;
 *   2. knip.yml lets knip's exit code reach the job.
 */

const REPO_ROOT = join(__dirname, '..', '..', '..');

function readRepoFile(relativePath: string): string {
  return readFileSync(join(REPO_ROOT, relativePath), 'utf-8');
}

interface KnipConfig {
  workspaces: Record<string, { entry?: string[]; project?: string[]; vite?: unknown }>;
  ignore?: string[];
  vite?: unknown;
}

const knipConfig = JSON.parse(readRepoFile('knip.json')) as KnipConfig;
const viteConfig = readRepoFile('packages/webview/vite.config.ts');
const knipWorkflow = readRepoFile('.github/workflows/knip.yml');

/** Every `src/…` module a stretch of vite.config.ts names. */
function modulesNamedIn(source: string): string[] {
  return Array.from(source.matchAll(/'(src\/[^']+\.tsx?)'/g)).map((m) => m[1]);
}

/** The modules it hands to rollup as build entries, which knip reads there. */
const viteBuildEntries = modulesNamedIn(
  /\bentry: path\.resolve\(([^)]*)\)/.exec(viteConfig)?.[1] ?? '',
);

describe('knip dead-code gate', () => {
  const webviewEntry = knipConfig.workspaces['packages/webview'].entry ?? [];

  it('finds every module vite builds into a shipped bundle, read from vite.config.ts by knip itself', () => {
    // Guard the guard: a rewritten vite.config.ts that no longer states its
    // entries as literals would silently make this test assert nothing.
    expect(viteBuildEntries).toEqual(['src/main.sidepanel.tsx', 'src/main.tsx']);

    // What makes knip read it: the file under vite's own name, vite among the
    // package's dependencies, and nothing that turns that reading off.
    const { devDependencies } = JSON.parse(readRepoFile('packages/webview/package.json')) as {
      devDependencies: Record<string, string>;
    };
    expect(devDependencies).toHaveProperty('vite');
    expect(knipConfig.vite).toBeUndefined();
    expect(knipConfig.workspaces['packages/webview'].vite).toBeUndefined();

    // Listed as well, an entry knip finds is one it says is redundant.
    expect(webviewEntry.filter((entry) => viteBuildEntries.includes(entry))).toEqual([]);
  });

  it('is told of every other module vite.config.ts names, which knip does not read there', () => {
    const others = modulesNamedIn(viteConfig).filter((name) => !viteBuildEntries.includes(name));

    expect(others).not.toEqual([]);
    for (const name of others) {
      expect(
        webviewEntry,
        `vite.config.ts names ${name} and knip.json does not list it: knip will report it as an unused file`,
      ).toContain(name);
    }
  });

  it('is wired to fail the job rather than narrate it', () => {
    expect(knipWorkflow).toMatch(/run: pnpm knip /);
    expect(knipWorkflow).not.toMatch(/\|\|\s*true/);
    expect(knipWorkflow).not.toMatch(/continue-on-error/);
    // The PR comment used to tell reviewers the findings do not fail CI.
    // Blocking wording and a blocking job have to move together.
    expect(knipWorkflow).not.toMatch(/non-blocking|informational/i);
  });

  it('carries no suppression for a path that no longer exists', () => {
    const literalPaths = [
      ...(knipConfig.ignore ?? []),
      ...Object.entries(knipConfig.workspaces).flatMap(([workspace, config]) =>
        (config.entry ?? []).map((pattern) => join(workspace, pattern)),
      ),
    ].filter((pattern) => !/[*!]/.test(pattern));

    for (const path of literalPaths) {
      expect(existsSync(join(REPO_ROOT, path)), `knip.json points at missing ${path}`).toBe(true);
    }
  });
});
