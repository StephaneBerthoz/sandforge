import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { PREBUILT_SEED_TEMPLATES, editorLinkBase, seedTemplateLink } from '@sandforge/shared';
import { landingOf } from './editorLink';
import { MODULE_COMMANDS } from './moduleCommands';
import { SIDE_PANEL_COMMAND } from './startupOpen';

const BASE = editorLinkBase('vscode', 'Publisher.sandforge');
const [SHIPPED] = PREBUILT_SEED_TEMPLATES;

/** A link as VS Code hands it to the extension: its path and its query, both decoded. */
function handed(link: string): { path: string; query: string } {
  const url = new URL(link);
  return { path: decodeURIComponent(url.pathname), query: decodeURIComponent(url.search.slice(1)) };
}

/** Everything a link can have the extension do: these commands, with these arguments. */
const PAGE_COMMANDS = new Set([SIDE_PANEL_COMMAND, ...MODULE_COMMANDS.map((m) => m.command)]);
const SHIPPED_IDS = new Set(PREBUILT_SEED_TEMPLATES.map((template) => template.id));

/** What every page a link names is told: that a link asks for it. */
const intent = { fromLink: true };

/** Whether a landing only opens a page, as a link's: a command of the closed list, and at most a shipped template on Seed. */
function onlyOpensAPage(landing: ReturnType<typeof landingOf>): boolean {
  if (!PAGE_COMMANDS.has(landing.command)) return false;
  if (landing.intent === undefined) {
    return landing.command === SIDE_PANEL_COMMAND || landing.unknown === 'template';
  }
  const { fromLink, seedTemplateId, ...rest } = landing.intent;
  if (fromLink !== true || Object.keys(rest).length > 0) return false;
  if (seedTemplateId === undefined) return true;
  return landing.command === 'sandforge.openSeed' && SHIPPED_IDS.has(seedTemplateId);
}

describe('a link that names a page', () => {
  it('opens each page SandForge has by the command its launcher row runs, told only that a link asks', () => {
    expect(MODULE_COMMANDS.length).toBeGreaterThan(10);
    for (const { command, moduleId } of MODULE_COMMANDS) {
      expect(landingOf(handed(`${BASE}/${moduleId}`)), moduleId).toEqual({ command, intent });
      expect(landingOf(handed(`${BASE}/${moduleId}/`)), moduleId).toEqual({ command, intent });
    }
  });

  it('opens the launcher when it names none', () => {
    expect(landingOf(handed(BASE))).toEqual({ command: SIDE_PANEL_COMMAND });
    expect(landingOf(handed(`${BASE}/`))).toEqual({ command: SIDE_PANEL_COMMAND });
  });

  it('opens the launcher, and says so, when this version has no such page', () => {
    for (const path of ['/nowhere', '/seed/run', '/Seed', '/__proto__', '/constructor', '//seed']) {
      expect(landingOf({ path, query: '' }), path).toEqual({
        command: SIDE_PANEL_COMMAND,
        unknown: 'page',
      });
    }
  });
});

describe('a link that names a seed template', () => {
  it('opens Seed on each template SandForge ships, from the link the gallery copies', () => {
    expect(PREBUILT_SEED_TEMPLATES.length).toBeGreaterThan(3);
    for (const { id } of PREBUILT_SEED_TEMPLATES) {
      expect(landingOf(handed(seedTemplateLink(BASE, id))), id).toEqual({
        command: 'sandforge.openSeed',
        intent: { fromLink: true, seedTemplateId: id },
      });
    }
  });

  it('opens the gallery, and says so, for a template SandForge does not ship', () => {
    for (const query of [
      'template=saved-uat-refresh',
      'template=',
      `template=${SHIPPED.id} `,
      `template=${SHIPPED.id}&template=other`,
      `template=${'x'.repeat(5_000)}`,
    ]) {
      expect(landingOf({ path: '/seed', query }), query.slice(0, 60)).toEqual({
        command: 'sandforge.openSeed',
        unknown: 'template',
      });
    }
  });

  it('opens the template through the address that sends a browser on, which adds itself to the link', () => {
    // https://vscode.dev/redirect?url=<link> answers with the link, and its
    // own `url` parameter added to it.
    const link = seedTemplateLink(BASE, SHIPPED.id);
    expect(landingOf(handed(`${link}&url=${encodeURIComponent(link)}`))).toEqual({
      command: 'sandforge.openSeed',
      intent: { fromLink: true, seedTemplateId: SHIPPED.id },
    });
  });

  it('is read on Seed alone', () => {
    expect(landingOf({ path: '/forge', query: `template=${SHIPPED.id}` })).toEqual({
      command: 'sandforge.openForge',
      intent,
    });
  });
});

describe('a link from a hostile page', () => {
  it('chooses no org, starts no sign-in, no fill and no run: what it adds is not read', () => {
    const hostile: Array<[string, string, string]> = [
      ['/orgs', 'orgAction=login-web', 'sandforge.openOrgs'],
      ['/orgs', 'orgAction=import-cli', 'sandforge.openOrgs'],
      ['/orgs', 'reconnectOrgId=00DXX0000000001', 'sandforge.openOrgs'],
      ['/seed', 'seedMode=fill&targetOrgId=00DXX0000000001', 'sandforge.openSeed'],
      ['/seed', 'seedSection=scenario&run=true', 'sandforge.openSeed'],
      ['/forge', 'recordId=001XX0000000001&execute=1', 'sandforge.openForge'],
      ['/checkpoint', 'takeCheckpoint=true&org=prod', 'sandforge.openCheckpoints'],
      ['/automation', 'automationTemplateId=x&run=1', 'sandforge.openAutomation'],
    ];
    for (const [path, query, command] of hostile) {
      expect(landingOf({ path, query }), `${path}?${query}`).toEqual({ command, intent });
    }
    expect(
      landingOf({
        path: '/seed',
        query: `template=${SHIPPED.id}&targetOrgId=00DXX0000000001&seedMode=fill&start=1`,
      }),
    ).toEqual({
      command: 'sandforge.openSeed',
      intent: { fromLink: true, seedTemplateId: SHIPPED.id },
    });
  });

  it('names no command of its own: a command of SandForge or of VS Code in the path opens the launcher', () => {
    for (const path of [
      '/sandforge.openSeed',
      '/sandforge.openOrgInBrowser',
      '/workbench.action.terminal.new',
      '/../seed',
      '/seed\u0000',
      `/${'seed/'.repeat(5_000)}`,
    ]) {
      expect(landingOf({ path, query: '' }), path.slice(0, 60)).toEqual({
        command: SIDE_PANEL_COMMAND,
        unknown: 'page',
      });
    }
  });

  it('opens a page and nothing more, whatever its path and its query hold', async () => {
    const pages = MODULE_COMMANDS.map((m) => `/${m.moduleId}`);
    const templates = [...SHIPPED_IDS].map((id) => `template=${id}`);
    await fc.assert(
      fc.property(
        fc.oneof(fc.string(), fc.constantFrom(...pages), fc.webPath()),
        fc.oneof(
          fc.string(),
          fc.webQueryParameters(),
          fc.tuple(fc.constantFrom(...templates), fc.string()).map((parts) => parts.join('&')),
        ),
        (path, query) => onlyOpensAPage(landingOf({ path, query })),
      ),
      { numRuns: 2_000 },
    );
  });

  it('is not read past its first characters: a query too long opens the page without it', () => {
    expect(landingOf({ path: '/forge', query: `a=${'b'.repeat(1_000_000)}` })).toEqual({
      command: 'sandforge.openForge',
      intent,
    });
  });
});
