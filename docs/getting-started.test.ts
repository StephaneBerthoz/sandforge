import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * Documentation gate for Getting Started and the two pages it sends readers
 * to: the launcher and Home, and the ways to connect an org.
 *
 * The guide was a reference: 3,807 words, a paragraph of 475 on Home alone,
 * and two counts of the command-line scripts that had gone stale, linked
 * first from the README, Help and the site. It now walks a first fill in ten
 * minutes, and what it no longer says lives in `launcher-and-home.md` and
 * `connecting-orgs.md`. This file holds the guide to that length, and holds
 * those two pages to the sources they paraphrase — the launcher's own lists,
 * the hero's rule and the labels the panel shows — so the next module added to
 * the sidebar, or a hero that words its step otherwise, breaks the doc loudly.
 *
 * `docs/` is not a workspace package, so this sits beside the documents it
 * guards rather than in a package suite — which also means `pnpm test` does
 * not sweep it up. Run it explicitly, from the repo root:
 *
 *   npx vitest run docs/getting-started.test.ts
 */

const DOCS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(DOCS_DIR, '..');

// Line endings are normalised because the markers below are LF-anchored
// (`## heading\n`), and none of them match on a CRLF checkout.
const read = (relativePath: string): string =>
  readFileSync(resolve(REPO_ROOT, relativePath), 'utf8').replace(/\r\n/g, '\n');

const GUIDE = read('docs/getting-started.md');
const LAUNCHER = read('docs/launcher-and-home.md');
const CONNECTING = read('docs/connecting-orgs.md');
const PAGES = {
  'docs/getting-started.md': GUIDE,
  'docs/launcher-and-home.md': LAUNCHER,
  'docs/connecting-orgs.md': CONNECTING,
};
const SIDE_PANEL = read('packages/webview/src/SidePanel.tsx');
const HOME_PAGE = read('packages/webview/src/pages/Home/HomePage.tsx');
const HERO_FOR = read('packages/webview/src/navigation/heroFor.ts');
const NAV_GROUPS_SRC = read('packages/webview/src/navigation/navGroups.tsx');
const EN = JSON.parse(read('packages/webview/src/i18n/locales/en.json')) as {
  nav: Record<string, string>;
  sidePanel: { group: Record<string, string>; needsSecondOrg: string };
  home: {
    hero: Record<string, string>;
    checkpoint: Record<string, string>;
  };
};
const MODULE_COMMANDS_SRC = read('packages/extension/src/composition/moduleCommands.ts');
const SHORTCUTS_SRC = read('packages/webview/src/hooks/useGlobalShortcuts.ts');

/** English nav labels — the strings the launcher actually renders. */
const NAV_LABELS = EN.nav;

/** The rows navGroups.tsx declares — those the launcher, Home and Help list — by route id. */
const NAV_ROWS = [
  ...NAV_GROUPS_SRC.matchAll(/\bid: '([^']+)',\s*labelKey: '[^']+',\s*icon: </g),
].map((m) => m[1]);

/**
 * Route ids of a list of navGroups.tsx (`TOOL_ITEMS`), in its order. Each is a
 * row navGroups.tsx declares.
 *
 * Read from the source text rather than imported: this file runs outside the
 * webview package (no JSX transform, no path aliases), and the lists are
 * plain literals whose shape is stable.
 */
function navIds(listName: string): string[] {
  const rowList = new RegExp(
    `const ${listName}: readonly NavItem\\[\\] = \\[([\\s\\S]*?)\\n\\];`,
  ).exec(NAV_GROUPS_SRC);
  if (!rowList) {
    throw new Error(`${listName} not found in navGroups.tsx — update this test with it`);
  }
  const ids = [...rowList[1].matchAll(/\bid: '([^']+)'/g)].map((m) => m[1]);
  const undeclared = ids.filter((id) => !NAV_ROWS.includes(id));
  if (undeclared.length > 0) {
    throw new Error(`${undeclared.join(', ')}, listed by ${listName}, is no row of navGroups.tsx`);
  }
  return ids;
}

/** A group of `NAV_GROUPS`, as navGroups.tsx declares it. */
interface NavGroupSource {
  id: string;
  /** Its rows in their order, each with the condition it is listed under, if any. */
  rows: Array<{ id: string; shownWhen?: string }>;
}

/**
 * The groups of `NAV_GROUPS` in their order, each with its rows: what the
 * launcher, Home and Help list. A group is `id: '…', labelKey:
 * 'sidePanel.group.…', items: [`, its rows the objects up to the next group.
 */
function navGroups(): NavGroupSource[] {
  const starts = [
    ...NAV_GROUPS_SRC.matchAll(/\bid: '(\w+)',\s*labelKey: 'sidePanel\.group\.\w+',\s*items: \[/g),
  ];
  if (starts.length === 0) {
    throw new Error('no group of NAV_GROUPS found in navGroups.tsx — update this test with it');
  }
  const end = NAV_GROUPS_SRC.indexOf('export const MODULE_ITEMS');
  return starts.map((start, i) => {
    const body = NAV_GROUPS_SRC.slice(
      (start.index ?? 0) + start[0].length,
      starts[i + 1]?.index ?? end,
    );
    const rows = [
      ...body.matchAll(/\{\s*id: '([\w-]+)',\s*labelKey: '[^']+',\s*icon: <[^}]*\}/g),
    ].map((row) => ({ id: row[1], shownWhen: /shownWhen: '(\w+)'/.exec(row[0])?.[1] }));
    return { id: start[1], rows };
  });
}

/** Labels for a nav array, in the order the launcher shows them. */
const labelsFor = (arrayName: string): string[] =>
  navIds(arrayName).map((id) => {
    const label = NAV_LABELS[id];
    if (!label) {
      throw new Error(`nav.${id} missing from en.json`);
    }
    return label;
  });

/** The body of a page's `## ` section, up to the next one. */
function section(page: string, heading: string): string {
  const start = page.indexOf(`## ${heading}\n`);
  expect(start, `"## ${heading}" section missing`).toBeGreaterThan(-1);
  const rest = page.slice(start);
  const end = rest.indexOf('\n## ', 1);
  return end === -1 ? rest : rest.slice(0, end);
}

/** The bullet whose label is `- **<name>**`. */
function bullet(body: string, name: string): string {
  const line = body.split('\n').find((l) => l.startsWith(`- **${name}**`));
  expect(line, `"- **${name}**" bullet missing from the launcher section`).toBeDefined();
  return line as string;
}

/**
 * A label of the catalogue as a page writes it: an interpolation
 * (`{{alias}}`) as the placeholder a reader replaces (`\<alias\>`).
 */
const asWritten = (label: string): string => label.replace(/\{\{(\w+)\}\}/g, '\\<$1\\>');

/** The longest a paragraph or a list item of the guide may run, in words. */
const LONGEST_PARAGRAPH = 45;

/** The most words the guide may hold, code left out: about ten minutes of reading, 700 aimed at. */
const MOST_WORDS = 750;

/** The words a reader reads: link targets, code blocks and list markers left out. */
const wordsOf = (text: string): string[] =>
  text
    .replace(/\]\([^)]*\)/g, ']')
    .split(/\s+/)
    .filter((word) => /[\p{L}\p{N}]/u.test(word));

/**
 * The guide's paragraphs and list items, each a block a reader takes in one
 * go: headings, images, rules and code blocks left out.
 */
function paragraphsOf(page: string): string[] {
  const blocks = page
    .replace(/^```[\s\S]*?^```/gm, '')
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    .filter((block) => block !== '' && !/^(?:#|!\[|---$|\|)/.test(block));
  return blocks.flatMap((block) =>
    /^(?:[-*]|\d+\.) /.test(block)
      ? block.split(/\n(?=(?:[-*]|\d+\.) )/).map((item) => item.replace(/^(?:[-*]|\d+\.) /, ''))
      : [block],
  );
}

describe('docs/getting-started.md', () => {
  it('references only screenshots that exist on disk, as do the two pages it sends readers to', () => {
    const referenced = Object.entries(PAGES).flatMap(([page, text]) =>
      [...text.matchAll(/!\[[^\]]*\]\(([^)\s]+)\)/g)].map((m) => ({ page, image: m[1] })),
    );
    // Positive control: the guide and the launcher's page show what they describe.
    expect(new Set(referenced.map(({ page }) => page)).size).toBe(2);
    const dangling = referenced.filter(({ image }) => !existsSync(resolve(DOCS_DIR, image)));
    expect(dangling).toEqual([]);
  });

  it('reads in about ten minutes: no paragraph past 45 words, the page within 750', () => {
    // A paragraph of 475 words on Home and one of 211 on the hero made it a
    // reference; what they said is on the launcher's page now.
    const paragraphs = paragraphsOf(GUIDE);
    // Positive control: the walk reads the steps one by one.
    expect(paragraphs.some((p) => p.startsWith('Click **Execute Forge**'))).toBe(true);
    const long = paragraphs
      .map((p) => ({ words: wordsOf(p).length, opens: p.slice(0, 60) }))
      .filter(({ words }) => words > LONGEST_PARAGRAPH);
    expect(long).toEqual([]);
    const words = wordsOf(GUIDE.replace(/^```[\s\S]*?^```/gm, '').replace(/^!\[.*$/gm, ''));
    expect(words.length).toBeLessThanOrEqual(MOST_WORDS);
  });

  it('sends the reader to the launcher’s page and the connection page', () => {
    expect(section(GUIDE, 'Connect Your Org')).toContain('](connecting-orgs.md)');
    expect(section(GUIDE, 'Connect Your Org')).toContain('](launcher-and-home.md)');
    expect(LAUNCHER).toContain('](getting-started.md)');
    expect(CONNECTING).toContain('](getting-started.md)');
  });

  it('says what the launcher and Home offer once the seed is done, as they word it', () => {
    // Positive control: the launcher draws both steps with these keys.
    expect(SIDE_PANEL).toContain("t('home.hero.takeCheckpoint', { alias: hero.alias })");
    expect(SIDE_PANEL).toContain("t('home.hero.checkpointTaken', { alias: hero.alias, age })");
    const step = GUIDE.split('\n').find((line) => /^5\. /.test(line)) ?? '';
    for (const label of [
      EN.home.hero.takeCheckpoint,
      EN.home.hero.checkpointTaken,
      EN.home.checkpoint.rewind,
      EN.home.hero.fillAgain,
    ]) {
      expect(step).toContain(`**${asWritten(label)}**`);
    }
  });
});

describe('docs/launcher-and-home.md', () => {
  const body = section(LAUNCHER, 'The launcher');

  it('lists the launcher’s groups in its order, each with its modules in theirs', () => {
    // Positive control: the launcher draws its modules from NAV_GROUPS.
    expect(SIDE_PANEL).toMatch(/NAV_GROUPS\.map\(/);
    const groups = navGroups();
    expect(groups).toHaveLength(5);
    const at = groups.map((group) => {
      const heading = EN.sidePanel.group[group.id];
      expect(heading, `sidePanel.group.${group.id} missing from en.json`).toBeDefined();
      const line = bullet(body, heading);
      const positions = group.rows.map(({ id }) => {
        const label = NAV_LABELS[id];
        expect(label, `nav.${id} missing from en.json`).toBeDefined();
        expect(line, `module "${label}" missing from the ${heading} group`).toContain(label);
        return line.indexOf(label);
      });
      expect(positions).toEqual([...positions].sort((a, b) => a - b));
      return body.indexOf(line);
    });
    expect(at).toEqual([...at].sort((a, b) => a - b));
  });

  it('says when a module is listed only under a condition', () => {
    const conditioned = navGroups().flatMap((group) =>
      group.rows
        .filter((row) => row.shownWhen !== undefined)
        .map((row) => ({ group: group.id, ...row })),
    );
    // Positive control: Back into service, once a sandbox is registered.
    expect(conditioned.map((row) => row.id)).toContain('recovery');
    for (const row of conditioned) {
      expect(row.shownWhen).toBe('sandboxRegistered');
      expect(bullet(body, EN.sidePanel.group[row.group])).toMatch(
        new RegExp(`${NAV_LABELS[row.id]}, listed once a sandbox is registered`),
      );
    }
  });

  it('says what stands under Copy between orgs while fewer than two orgs are connected', () => {
    expect(SIDE_PANEL).toContain("t('sidePanel.needsSecondOrg')");
    expect(bullet(body, EN.sidePanel.group.copy)).toContain(`**${EN.sidePanel.needsSecondOrg}**`);
  });

  it('says what stands under Fill an org and under Automate beside their modules', () => {
    const ROWS = read('packages/webview/src/navigation/launcherRows.tsx');
    // Positive control: the launcher draws each row under its group, with these words.
    expect(SIDE_PANEL).toMatch(/group\.id === 'fill' && \(\s*<AgentforceTestDataRow/);
    expect(SIDE_PANEL).toMatch(/group\.id === 'automate' && <AgentSetupRow \/>/);
    expect(ROWS).toContain("t('sidePanel.agentforceTestData')");
    expect(ROWS).toContain("t('sidePanel.agent.title')");
    const strings = EN.sidePanel as unknown as {
      agentforceTestData: string;
      agent: { title: string };
    };

    expect(bullet(body, EN.sidePanel.group.fill)).toContain(`**${strings.agentforceTestData}**`);
    expect(bullet(body, EN.sidePanel.group.automate)).toContain(`**${strings.agent.title}**`);
    expect(bullet(body, EN.sidePanel.group.automate)).toContain('(mcp.md)');
  });

  it('says the agent panel leads, in VS Code, with the button that adds the server for GitHub Copilot', () => {
    const PANEL = read('packages/webview/src/components/ui/AgentMcpSetup.tsx');
    // Positive control: the panel draws the editor's install link above the line it copies.
    expect(PANEL).toContain("t('sidePanel.agent.addToVsCode')");
    expect(PANEL.indexOf("t('sidePanel.agent.addToVsCode')")).toBeLessThan(
      PANEL.indexOf('data-testid={`${testId}-line`}'),
    );
    const label = (EN.sidePanel as unknown as { agent: { addToVsCode: string } }).agent.addToVsCode;
    const automate = bullet(body, EN.sidePanel.group.automate);

    expect(automate).toContain(`in VS Code, first **${asWritten(label)}**`);
    expect(automate.indexOf(`**${asWritten(label)}**`)).toBeLessThan(
      automate.indexOf('`.mcp.json`'),
    );
  });

  it('says where that button is not offered, and how the server is added there', () => {
    const HOST = read('packages/extension/src/extension.ts');
    // Positive control: both views are given no scheme to build the button's link on in such a window.
    expect(HOST.match(/setUriScheme\(installSchemeOf\(vscode\.env\)\)/g)).toHaveLength(2);
    const automate = bullet(body, EN.sidePanel.group.automate);
    const said =
      'In a window open on WSL, SSH, a container or a codespace, that button is not there';

    expect(automate).toContain(said);
    expect(automate.slice(automate.indexOf(said))).toContain(
      '**MCP: Open Remote User Configuration**',
    );
  });

  it('names no section the launcher no longer has', () => {
    for (const gone of [
      'Advanced',
      'Modules',
      'Orgs / Ops',
      'Open Full UI',
      'Running / Last Operation',
    ]) {
      expect(body, gone).not.toContain(`- **${gone}**`);
    }
    expect(body).not.toContain('Open Full UI');
    expect(body).not.toContain(NAV_LABELS.grappe);
  });

  it('lists every tool the launcher renders', () => {
    const line = bullet(body, 'Tools');
    for (const label of labelsFor('TOOL_ITEMS')) {
      expect(line, `tool "${label}" missing`).toContain(label);
    }
  });

  it('presents Home as the button beside the mark, which the launcher draws there', () => {
    // Positive control: the button beside the mark is named nav.home.
    expect(SIDE_PANEL).toMatch(
      /data-testid="sidepanel-brand"[\s\S]*?\{t\('nav\.home'\)\}[\s\S]*?<\/div>/,
    );
    expect(bullet(body, NAV_LABELS.home)).toContain('Beside the SandForge mark');
    expect(bullet(body, 'Tools')).not.toContain(NAV_LABELS.home);
  });

  it('says the hero moves on from the fill as heroFor reads it, in the launcher’s words', () => {
    const hero = section(LAUNCHER, 'The hero');
    // The runs that fill an org, as the rule reads them from the last run's action.
    const fills = /const FILL_ACTIONS: ReadonlySet<string> = new Set\(\[([^\]]*)\]\)/.exec(
      HERO_FOR,
    )?.[1];
    expect(fills, 'FILL_ACTIONS moved — re-point this test').toBeDefined();
    expect([...(fills ?? '').matchAll(/'(\w+)'/g)].map((m) => m[1])).toEqual([
      'seed_execute',
      'frozen_load',
    ]);
    expect(hero).toContain('a Seed or a Frozen Dataset load');
    for (const label of [
      EN.home.hero.takeCheckpoint,
      EN.home.hero.checkpointTaken,
      EN.home.checkpoint.rewind,
      EN.home.hero.fillAgain,
    ]) {
      expect(hero).toContain(`**${asWritten(label)}**`);
    }
    // Rule 0: nothing in its place while what the org received is read.
    expect(HERO_FOR).toContain("if ('pending' in history) return { kind: 'none' };");
    expect(hero).toMatch(/While that is read, no hero shows/);
  });

  it('says the fill is of no Dev Hub once several orgs are connected, as heroFor reads it', () => {
    // Positive control: the rule of several orgs leaves out an org marked a Dev Hub.
    expect(HERO_FOR).toContain('if (selected.devHub === true) return undefined;');
    const fill = section(LAUNCHER, 'The hero')
      .split('\n')
      .find((line) => line.includes(`**${asWritten('Fill {{alias}} with demo data')}**`));
    expect(fill).toMatch(/with several, when the org selected is [^.]*no Dev Hub/);
    // Alone, a Dev Hub leads with the sandbox still to add.
    expect(HERO_FOR).toContain("fillable[0].devHub === true ? { kind: 'addSandbox'");
    expect(fill).toMatch(/connected, no other, and no Dev Hub/);
    expect(section(LAUNCHER, 'The hero')).toMatch(
      /\*\*Add the sandbox to fill\*\* -- with production orgs alone, or a Dev Hub alone/,
    );
    expect(fill).toMatch(/An import of several orgs selects [^.]*never a Dev Hub/);
  });

  it('says the hero’s why where Home shows it, and no recommendation card', () => {
    // Positive control: Home draws the why under the fill and under Forge.
    expect(HOME_PAGE.match(/\{why && <SmartActionWhy recommendation=\{why\} \/>\}/g)).toHaveLength(
      2,
    );
    expect(HOME_PAGE).not.toMatch(/<SmartActionCard\b/);
    const home = section(LAUNCHER, 'Home');
    // The why has no title on Home: it is the reason, under the hero's own words.
    expect(home).toMatch(/- The reason, under \*\*Fill \\<alias\\> with demo data\*\*/);
    expect(home).not.toMatch(/\*\*Why\*\*/);
    expect(LAUNCHER).not.toMatch(/Recommended action|Its recommendation offers/);
  });

  it('documents the Ctrl+K route for as long as `home` has no module command', () => {
    const home = section(LAUNCHER, 'Home');
    const hasHomeCommand = /moduleId: 'home'/.test(MODULE_COMMANDS_SRC);
    if (hasHomeCommand) {
      // `home` became a real command: the "in-panel only" wording is now a
      // lie and the section has to be rewritten around the new entry point.
      expect(home).not.toMatch(/in-panel view only/);
    } else {
      expect(home).toMatch(/\bHome\b/);
      expect(home).toMatch(/Ctrl\+K/);
    }
    // Both in-panel routes, not just the palette. The section called the
    // palette "the one way in" while the chord map has bound `h` to home
    // since chords existed, so the sentence sent readers the long way
    // round and the gate did not notice: it only looked for "Ctrl+K".
    if (/\bh:\s*'home'/.test(SHORTCUTS_SRC)) {
      expect(home).not.toMatch(/the one way in/);
      expect(home).toMatch(/`G`/);
      expect(home).toMatch(/Ctrl\+K/);
    }
  });
});

describe('the org card of docs/connecting-orgs.md', () => {
  /** The labels a type badge can read, as `orgTypeLabel` takes them from the catalogue. */
  const BADGES = Object.values(
    (
      JSON.parse(read('packages/webview/src/i18n/locales/en.json')) as {
        common: { orgType: Record<string, string> };
      }
    ).common.orgType,
  );
  /** The environment tags a badge shows as the user wrote them. */
  const TAGS = [
    ...(
      /const ENV_TAGS = \[([\s\S]*?)\]/.exec(
        read('packages/webview/src/utils/orgFormatters.ts'),
      )?.[1] ?? ''
    ).matchAll(/'([^']+)'/g),
  ].map((m) => m[1]);

  it('names every badge the card can show, and no other', () => {
    // The guide promised "PROD/SBX": no badge reads SBX, and a sandbox is
    // shown by its kind.
    const step = CONNECTING.split('\n').find((line) => /^\d\. Once connected/.test(line));
    expect(step, 'the step that shows the org card').toBeDefined();
    expect(TAGS.length).toBeGreaterThan(3);

    const named = [...(step ?? '').matchAll(/\b[A-Z]{2,}(?: [A-Z]{2,})*\b/g)].map((m) => m[0]);
    expect(named.filter((word) => !BADGES.includes(word) && !TAGS.includes(word))).toEqual([]);
    expect(BADGES.filter((badge) => !named.includes(badge))).toEqual([]);
  });
});
