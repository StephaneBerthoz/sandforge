import { readFileSync } from 'node:fs';

/**
 * Every route `PanelRouter` can mount, for the specs that open each one.
 *
 * The extension opens one module per panel (`__SANDFORGE_MODULE__`), and this
 * list is that contract seen from the webview side. `rendered-text.spec.ts`
 * and `narrow-panel.spec.ts` each kept a copy, and only the first held its
 * copy to the router: a route added there would have been opened by one and
 * never measured by the other. Both read this one, and both hold it to the
 * router's own table (`routesTheRouterMounts`).
 */
export const PANEL_ROUTES: readonly string[] = [
  'home',
  'orgs',
  'forge',
  'frozen',
  'checkpoint',
  'recovery',
  'monitor',
  'compare',
  'dataops',
  'automation',
  'migration',
  'reports',
  'settings',
  'help',
  'seed',
  'sync',
  'autopilot',
  'ai',
];

/**
 * The routes the router's table mounts, sorted, read from its source: the
 * keys of `panelComponents` in `src/PanelRouter.tsx`. Null when the table is
 * not where this expects it.
 */
export function routesTheRouterMounts(): string[] | null {
  const router = readFileSync(new URL('../../src/PanelRouter.tsx', import.meta.url), 'utf8');
  const table = /const panelComponents[^{]*\{([\s\S]*?)\n\};/.exec(router);
  if (!table) return null;
  return [...(table[1] ?? '').matchAll(/^\s{2}(\w+):/gm)].map((m) => m[1] ?? '').sort();
}
