import { readFileSync } from 'node:fs';

/**
 * The releases What's New lists, newest first, read from the table the panel
 * shows them from (`WHATS_NEW` in `src/pages/Welcome/WhatsNewPage.tsx`).
 *
 * The specs that open What's New asked for 1.0.0, then for 1.70.0 since
 * 1.67.0: releases the table held while it went back to 1.0.0. It keeps the
 * six latest feature releases now, and a version written in a spec would
 * stop being one the panel opens on as releases are added. Read as
 * `scripts/pre-publish-check.sh` reads it, by each `'x.y.z': [` line.
 */
const SOURCE = readFileSync(
  new URL('../../src/pages/Welcome/WhatsNewPage.tsx', import.meta.url),
  'utf8',
);

const TABLE = /export const WHATS_NEW[^=]*=\s*\{([\s\S]*?)\n\};/.exec(SOURCE)?.[1] ?? '';

/** Each listed release, newest first. */
export const WHATS_NEW_RELEASES: readonly string[] = [
  ...TABLE.matchAll(/^ {2}'(\d+\.\d+\.\d+)': \[/gm),
].map(([, version]) => version ?? '');

if (WHATS_NEW_RELEASES.length < 3) {
  throw new Error(
    `What's New lists ${WHATS_NEW_RELEASES.length} releases where this reads its table: the specs need three`,
  );
}

/** The newest release What's New lists: a version the panel opens on. */
export const NEWEST_WHATS_NEW = WHATS_NEW_RELEASES[0] ?? '';
