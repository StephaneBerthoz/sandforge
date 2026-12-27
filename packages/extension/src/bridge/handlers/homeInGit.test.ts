import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BaseMessage } from '@sandforge/shared';

import type { HandlerDeps } from './HandlerTypes.js';
import { newSasDir } from './frozenSasPlace.js';
import { HOME_IN_REPOSITORY, tellCommittedWithHome } from './homeInGit.js';

/*
 * What the panel is told, once a window, while git would commit the folder
 * its checkpoints, replays and runs of the users are kept in.
 */

type Told = BaseMessage & { payload: { level: string; message: string; code?: string } };

let dir: string;
let home: string;
let posted: Told[];

/** A window: its own broker, told once. */
function window(): HandlerDeps {
  return {
    log: vi.fn(),
    nextId: () => 'n-1',
    broker: { postToWebview: (message: Told) => posted.push(message) },
  } as unknown as HandlerDeps;
}

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'sandforge-panel-home-in-git-')));
  home = join(dir, 'home');
  mkdirSync(join(home, '.git'), { recursive: true });
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
  vi.stubEnv('SANDFORGE_JOURNAL_DIR', '');
  posted = [];
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe('tellCommittedWithHome', () => {
  it('tells a window once, whichever folder a run makes, and none once the line it gives is added', () => {
    const deps = window();
    tellCommittedWithHome(deps, join(home, '.sandforge', 'users'));
    tellCommittedWithHome(deps, join(home, '.sandforge', 'checkpoints'));

    expect(posted.map((message) => message.type)).toEqual(['notification']);
    expect(posted[0]?.payload).toMatchObject({ level: 'warning', code: HOME_IN_REPOSITORY });
    expect(posted[0]?.payload).not.toHaveProperty('autoDismissMs');
    expect(posted[0]?.payload.message).toContain(`Add /.sandforge/ to ${join(home, '.gitignore')}`);

    writeFileSync(join(home, '.gitignore'), '/.sandforge/\n');
    tellCommittedWithHome(window(), join(home, '.sandforge', 'users'));
    expect(posted).toHaveLength(1);
  });

  it('gives no code for a folder of another name, which the words of the panel do not name', () => {
    vi.stubEnv('SANDFORGE_JOURNAL_DIR', join(home, 'state'));
    tellCommittedWithHome(window(), join(home, 'state', 'users'));

    expect(posted[0]?.payload.message).toContain(`what SandForge keeps in ${join(home, 'state')} `);
    expect(posted[0]?.payload).not.toHaveProperty('code');
  });

  it('is told of the folder of a replay, which is taken as it is', async () => {
    const replays = join(home, '.sandforge', 'replays', 'an-org', 'a-checkpoint');

    expect(await newSasDir(replays, window(), { replay: {} })).toBe(replays);
    expect(posted[0]?.payload.code).toBe(HOME_IN_REPOSITORY);
  });
});
