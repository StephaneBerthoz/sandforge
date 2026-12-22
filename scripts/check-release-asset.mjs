#!/usr/bin/env node
/**
 * Whether a GitHub release carries its package as `sandforge.vsix`, asked
 * while the release is still a draft.
 *
 * The README downloads `releases/latest/download/sandforge.vsix`, and GitHub
 * takes no file on a published release: one published without it leaves that
 * link broken until the next release. The release workflow runs this before
 * it publishes its draft, and a release drafted by hand runs it before
 * `gh release edit vX.Y.Z --draft=false`.
 *
 *   node scripts/check-release-asset.mjs v1.92.0
 *
 * Exit: 0 the release carries it; 1 it does not, or `gh` could not read it.
 */
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** The name every release carries its package under. */
const PACKAGE_ASSET = 'sandforge.vsix';

/**
 * What a release carries, said in lines.
 *
 * @param {string} tag
 * @param {{ isDraft: boolean, assets: { name: string }[] }} release - What
 *   `gh release view <tag> --json isDraft,assets` prints.
 * @returns {{ ok: boolean, lines: string[] }}
 */
export function assetVerdict(tag, { isDraft, assets }) {
  const names = assets.map(({ name }) => name);
  if (names.includes(PACKAGE_ASSET)) {
    return { ok: true, lines: [`${tag} carries ${PACKAGE_ASSET}`] };
  }
  const carries = names.length > 0 ? `it carries ${names.join(', ')}` : 'it carries no file';
  if (!isDraft) {
    return {
      ok: false,
      lines: [
        `${tag} is published without ${PACKAGE_ASSET} (${carries}).`,
        `GitHub takes no file on a published release: the README's download link stays broken ` +
          `until the next release carries ${PACKAGE_ASSET}.`,
      ],
    };
  }
  return {
    ok: false,
    lines: [
      `${tag} does not carry ${PACKAGE_ASSET} (${carries}), and the README downloads it from the latest release.`,
      `Attach it before you publish, from the folder where \`pnpm package\` wrote it: ` +
        `gh release upload ${tag} ${PACKAGE_ASSET}`,
      `GitHub names a file after its own name; a #label changes only the text shown.`,
    ],
  };
}

/**
 * Read the release of a tag, given with or without its `v`, and say what it
 * carries.
 *
 * @param {string} given
 * @param {(tag: string) => { isDraft: boolean, assets: { name: string }[] }} read
 */
export function check(given, read) {
  const tag = given.startsWith('v') ? given : `v${given}`;
  let release;
  try {
    release = read(tag);
  } catch (error) {
    const said = String(error?.stderr || error?.message || error).trim();
    return { ok: false, lines: [`${tag} was not read: ${said.split('\n')[0]}`] };
  }
  return assetVerdict(tag, release);
}

const readWithGh = (tag) =>
  JSON.parse(
    execFileSync('gh', ['release', 'view', tag, '--json', 'isDraft,assets'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }),
  );

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const given = process.argv[2];
  if (!given) {
    console.error('Usage: node scripts/check-release-asset.mjs vX.Y.Z');
    process.exitCode = 1;
  } else {
    const { ok, lines } = check(given, readWithGh);
    (ok ? console.log : console.error)(lines.join('\n'));
    process.exitCode = ok ? 0 : 1;
  }
}
