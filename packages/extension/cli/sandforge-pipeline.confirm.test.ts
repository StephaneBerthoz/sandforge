import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('./sfSession.js', async (original) => ({
  ...(await original<typeof import('./sfSession.js')>()),
  loadOrg: vi.fn(),
  makeConn: vi.fn(),
}));
vi.mock('./sandforge-clone.js', async (original) => ({
  ...(await original<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: vi.fn(),
}));
vi.mock('../src/modules/forge/ForgeRunRemoval.js', async (original) => ({
  ...(await original<typeof import('../src/modules/forge/ForgeRunRemoval.js')>()),
  removalOrg: vi.fn(),
}));
vi.mock('../src/core/connection/ConnectionHelper.js', async (original) => ({
  ...(await original<typeof import('../src/core/connection/ConnectionHelper.js')>()),
  getJsforceConnection: vi.fn(),
}));

import { PipelineWorld, WORLD_TARGET_ID, step } from './testing/pipelineWorld.js';

/*
 * The question a run that masks asks before its first step, at the memory
 * org: nothing written before an answer, and nothing after a no.
 */

let dir: string;
let journalBefore: string | undefined;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-pipeline-confirm-'));
  journalBefore = process.env['SANDFORGE_JOURNAL_DIR'];
  process.env['SANDFORGE_JOURNAL_DIR'] = join(dir, 'journal');
});
afterEach(() => {
  if (journalBefore === undefined) delete process.env['SANDFORGE_JOURNAL_DIR'];
  else process.env['SANDFORGE_JOURNAL_DIR'] = journalBefore;
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const ORGS = {
  'reg-uat': {
    alias: 'UAT',
    organizationId: WORLD_TARGET_ID,
    kind: 'sandbox' as const,
    staging: false,
  },
};

const CONTACT_POINTS = {
  id: 'mask-contact-points',
  name: 'Contact points',
  description: '',
  complianceFramework: 'custom',
  rules: [
    { fieldPattern: 'Contact.Email', ruleType: 'fake', description: '' },
    {
      fieldPattern: 'Contact.Phone',
      ruleType: 'mask',
      config: { maskKeepLast: 2 },
      description: '',
    },
  ],
  saved: true,
  createdAt: '2026-11-01T00:00:00.000Z',
};

interface Answer {
  status?: string;
  exit: number;
  refusals?: Array<{ code: string; message: string; wayOut?: string }>;
}

/** A sandbox that holds one contact, and a pipeline that waits, then masks it. */
function masking(): { world: PipelineWorld; file: string; email: () => unknown } {
  const world = new PipelineWorld(dir, [{ alias: 'UAT', organizationId: WORLD_TARGET_ID }]);
  world.env.copyIn('Contact', [{ LastName: 'Copied', Email: 'ada@example.com' }]);
  const file = world.file({
    orgs: ORGS,
    steps: [
      step('s1', 'Wait', 'delay', { seconds: 0 }),
      step('s2', 'Mask', 'anonymize', {
        orgId: 'reg-uat',
        templateId: CONTACT_POINTS.id,
        object: 'Contact',
      }),
    ],
    maskingTemplates: { [CONTACT_POINTS.id]: CONTACT_POINTS },
  });
  return { world, file, email: () => world.env.records('Contact')[0]?.['Email'] };
}

/** A terminal at which `typed` is answered. */
function terminalOf(typed: string): {
  isTTY: true;
  terminal: { input: PassThrough & { isTTY: true }; output: PassThrough };
} {
  const input = Object.assign(new PassThrough(), { isTTY: true as const });
  input.write(`${typed}\n`);
  return { isTTY: true, terminal: { input, output: new PassThrough() } };
}

describe('sandforge pipeline run, of a pipeline that masks', () => {
  it('is refused before its first step where nobody can answer: no terminal, no --yes', async () => {
    const { world, file, email } = masking();

    for (const verb of ['plan', 'run']) {
      const refused = await world.run([verb, '--file', file, '--json']);

      expect(refused.code).toBe(2);
      expect((JSON.parse(refused.stdout) as Answer).refusals).toEqual([
        {
          code: 'RUN_NOT_CONFIRMED',
          message: expect.stringContaining('Anonymize step "Mask" masks Contact in UAT') as string,
          wayOut: 'run it in a terminal, or add --yes.',
        },
      ]);
    }
    expect(email()).toBe('ada@example.com');
  });

  it('asks once at a terminal, saying what the step does, and masks once answered yes', async () => {
    const { world, file, email } = masking();
    const at = terminalOf('y');

    const run = await world.run(['run', '--file', file, '--json'], at);

    expect(run.code).toBe(0);
    const asked = String(at.terminal.output.read());
    expect(asked).toContain('Anonymize step "Mask" masks Contact in UAT with');
    expect(asked.match(/\[y\/N\]/g)).toHaveLength(1);
    expect(email()).not.toBe('ada@example.com');
  });

  it('writes nothing once answered no, no step run', async () => {
    const { world, file, email } = masking();

    const run = await world.run(['run', '--file', file, '--json'], terminalOf('n'));

    expect(run.code).toBe(2);
    expect(JSON.parse(run.stdout) as Answer).toMatchObject({
      exit: 2,
      refusals: [{ code: 'RUN_NOT_CONFIRMED' }],
    });
    expect(run.stderr).not.toContain('"Wait": running');
    expect(email()).toBe('ada@example.com');
  });

  it('asks nothing of a dry run, nor of a line given --yes', async () => {
    const { world, file, email } = masking();

    expect((await world.run(['run', '--file', file, '--dry-run', '--json'])).code).toBe(0);
    expect(email()).toBe('ada@example.com');
    expect((await world.run(['plan', '--file', file, '--yes', '--json'])).code).toBe(0);
    expect(email()).toBe('ada@example.com');
    expect((await world.run(['run', '--file', file, '--yes', '--json'])).code).toBe(0);
    expect(email()).not.toBe('ada@example.com');
  });
});
