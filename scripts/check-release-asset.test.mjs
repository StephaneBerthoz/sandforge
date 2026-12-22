/**
 * Tests for check-release-asset.mjs, the check run before a release is
 * published: GitHub takes no file on a published release, and the README
 * downloads the latest one's `sandforge.vsix`.
 *
 * Run: node --test scripts/check-release-asset.test.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { assetVerdict, check } from './check-release-asset.mjs';

const named = (...names) => names.map((name) => ({ name }));

test('a draft that carries the package under its version refuses, and the way out it names passes', () => {
  const draft = { isDraft: true, assets: named('release-1.92.0.vsix') };

  const refused = assetVerdict('v1.92.0', draft);
  assert.equal(refused.ok, false);
  const said = refused.lines.join('\n');
  assert.match(
    said,
    /v1\.92\.0 does not carry sandforge\.vsix \(it carries release-1\.92\.0\.vsix\)/,
  );
  const [, file] = /gh release upload v1\.92\.0 (\S+)/.exec(said) ?? [];
  assert.equal(file, 'sandforge.vsix', said);

  // `gh release upload` names the file after its own name: what it attaches.
  const attached = { ...draft, assets: [...draft.assets, ...named(file)] };
  assert.deepEqual(assetVerdict('v1.92.0', attached), {
    ok: true,
    lines: ['v1.92.0 carries sandforge.vsix'],
  });
});

test('a draft with no file at all says so', () => {
  const { ok, lines } = assetVerdict('v1.92.0', { isDraft: true, assets: [] });

  assert.equal(ok, false);
  assert.match(lines[0], /\(it carries no file\)/);
});

test('a release already published without the package says that only the next release can carry it', () => {
  const { ok, lines } = assetVerdict('v1.92.0', {
    isDraft: false,
    assets: named('release-1.92.0.vsix'),
  });

  assert.equal(ok, false);
  const said = lines.join('\n');
  assert.match(said, /v1\.92\.0 is published without sandforge\.vsix/);
  assert.match(said, /until the next release carries sandforge\.vsix/);
  assert.doesNotMatch(said, /gh release upload/, 'it names a way out GitHub refuses');
});

test('reads the release of the tag it is given, with or without its v', () => {
  const asked = [];
  const read = (tag) => {
    asked.push(tag);
    return { isDraft: true, assets: named('sandforge.vsix') };
  };

  assert.equal(check('1.92.0', read).ok, true);
  assert.equal(check('v1.92.0', read).ok, true);
  assert.deepEqual(asked, ['v1.92.0', 'v1.92.0']);
});

test('a release gh cannot read fails with the first line gh gave', () => {
  const read = () => {
    throw Object.assign(new Error('Command failed: gh release view'), {
      stderr: 'release not found\nmore\n',
    });
  };

  assert.deepEqual(check('v1.92.0', read), {
    ok: false,
    lines: ['v1.92.0 was not read: release not found'],
  });
});

test('the release flow of CONTRIBUTING names the check before the draft is published', () => {
  const text = readFileSync(join(import.meta.dirname, '..', 'CONTRIBUTING.md'), 'utf8');
  const flow = text.slice(text.indexOf('## Release flow'));

  const checked = flow.indexOf('node scripts/check-release-asset.mjs vX.Y.Z');
  assert.ok(checked !== -1, 'the release flow does not name the check');
  const published = flow.indexOf('gh release edit vX.Y.Z --draft=false');
  assert.ok(
    published > checked,
    'the release flow does not say the check comes before the publish',
  );
});
