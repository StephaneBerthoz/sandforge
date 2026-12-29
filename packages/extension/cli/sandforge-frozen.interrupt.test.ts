import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection } from 'jsforce';
import type { BackgroundOperationRegistry } from '../src/core/engine/BackgroundOperationRegistry.js';

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('./sfSession.js', () => ({
  loadOrg: vi.fn(async (alias: string) => ({
    alias,
    username: 'someone@example.invalid',
    instanceUrl: 'https://target.example.invalid',
    accessToken: 'token',
  })),
  makeConn: vi.fn(),
}));

/** The question a load asks without --yes, which a stop comes at, as a person's Ctrl-C does. */
const asked = vi.hoisted(() => ({ signal: undefined as 'SIGINT' | 'SIGTERM' | undefined }));
vi.mock('./prompt.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./prompt.js')>();
  return {
    ...actual,
    confirm: vi.fn(async () => {
      if (asked.signal) process.emit(asked.signal);
      return true;
    }),
  };
});

/** What the load the fake handler runs saw: whether its run was stopped through the registry. */
const seen = vi.hoisted(() => ({
  aborted: false,
  registered: false,
  signal: 'SIGINT' as 'SIGINT' | 'SIGTERM',
  /** A read before the load, which a stop comes during: a reload's of the loads it replaces, a dry run's. */
  readStoppedAt: undefined as string | undefined,
  /** Whether the load was sent. */
  loadSent: false,
  /** The code the stopped load ends on: a cancel's, unless a case says another. */
  code: 'LOAD_CANCELLED',
  /** The load into the target the status names, which a removal takes back. */
  loadRecords: undefined as Array<Record<string, unknown>> | undefined,
}));

// The handler's load, as the registry sees it: registered under the request's
// id with its controller, going on until that controller is aborted — a
// Ctrl-C comes once it runs — and ending as the handler ends a cancelled load.
vi.mock('../src/bridge/handlers/FrozenDatasetHandler.js', () => ({
  FrozenDatasetHandler: class {
    private registry?: BackgroundOperationRegistry;
    constructor(
      private readonly deps: {
        broker: { postToWebview: (message: Record<string, unknown>) => void };
      },
    ) {}
    setRegistry(registry: BackgroundOperationRegistry): void {
      this.registry = registry;
    }
    setTargetAutomation(): void {}
    setMuteOffered(): void {}
    setRemovalReads(): void {}
    setSaltKeeper(): void {}
    setOtherModuleRuns(): void {}
    setRemovalAsker(): void {}
    async handle(msg: { id: string; type: string }): Promise<boolean> {
      if (msg.type === 'frozen:status' && seen.loadRecords) {
        this.deps.broker.postToWebview({
          type: 'frozen:status:response',
          correlationId: msg.id,
          payload: { status: { loadRecords: seen.loadRecords } },
        });
      }
      if (msg.type === seen.readStoppedAt) process.emit(seen.signal);
      if (msg.type === 'frozen:load') seen.loadSent = true;
      // Sent once a read was stopped, the load answers at once: it waited on
      // a stop that had come already.
      if (msg.type !== 'frozen:load' || seen.readStoppedAt !== undefined) return true;
      const controller = new AbortController();
      const stopped = new Promise<void>((resolve) =>
        controller.signal.addEventListener('abort', () => resolve(), { once: true }),
      );
      this.registry?.register(msg.id, 'frozen', 'Loading', stopped, controller);
      seen.registered = this.registry !== undefined;
      process.emit(seen.signal);
      await stopped;
      seen.aborted = controller.signal.aborted;
      this.deps.broker.postToWebview({
        type: 'frozen:load:error',
        correlationId: msg.id,
        payload: {
          message: seen.code === 'LOAD_CANCELLED' ? 'Operation cancelled' : 'The target went away',
          code: seen.code,
        },
      });
      return true;
    }
  },
}));

import { makeConn } from './sfSession.js';
import { frozenInterruptedLine, main, stoppedAtItsQuestionLine } from './sandforge-frozen.js';

const argv = (...args: string[]): string[] => ['node', 'sandforge-frozen.ts', ...args];

let sasDir: string;
let configPath: string;
let errors: string[];

beforeEach(() => {
  sasDir = mkdtempSync(join(tmpdir(), 'sandforge-frozen-interrupt-'));
  configPath = join(sasDir, 'frozen.json');
  writeFileSync(configPath, JSON.stringify({ rootObject: 'Account', sasDir }));
  vi.mocked(makeConn).mockReturnValue({
    query: vi.fn(async () => ({
      done: true,
      totalSize: 1,
      records: [{ Id: '00D000000000009AAA', IsSandbox: true }],
    })),
  } as unknown as Connection);
  errors = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((() => true) as never);
  vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
    errors.push(String(chunk));
    return true;
  }) as never);
  seen.aborted = false;
  seen.registered = false;
  seen.signal = 'SIGINT';
  seen.readStoppedAt = undefined;
  seen.loadSent = false;
  seen.loadRecords = undefined;
  seen.code = 'LOAD_CANCELLED';
  asked.signal = undefined;
  process.exitCode = undefined;
});

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
  rmSync(sasDir, { recursive: true, force: true });
});

describe('sandforge-frozen stopped at its question', () => {
  it('says it stopped at the question with nothing written, never that it says what it wrote, and exits 130', async () => {
    // It said "the load stops after the call under way, and says what it
    // wrote", and ended there: nothing was under way, and nothing was written.
    asked.signal = 'SIGINT';
    const exit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${String(code)}`);
    }) as never);

    const ended = await main(argv('load', '--config', configPath, '--target', 'TGT')).catch(
      (err: unknown) => err,
    );

    expect(ended).toEqual(new Error('exit 130'));
    expect(exit).toHaveBeenCalledWith(130);
    expect(seen.registered).toBe(false);
    const said = errors.join('');
    expect(said).toContain(
      'interrupted at its question: the load stopped before it wrote anything\n',
    );
    expect(said).not.toContain('says what it wrote');
    expect(process.listenerCount('SIGINT')).toBe(0);
  });

  it('says of a removal stopped at its question that it deleted nothing, and of a replay that it wrote nothing', () => {
    expect(stoppedAtItsQuestionLine('remove')).toBe(
      'interrupted at its question: the removal stopped before it deleted anything',
    );
    expect(stoppedAtItsQuestionLine('load')).toBe(
      'interrupted at its question: the load stopped before it wrote anything',
    );
  });
});

describe('sandforge-frozen stopped while it reads, before its question', () => {
  it('stops a reload after the read under way, asks nothing, sends no load, says nothing was written, and exits 130', async () => {
    // It said "the load stops after the call under way, and says what it
    // wrote" as it read what the reload replaces, then went on to its
    // question, or with --yes to the load itself.
    seen.readStoppedAt = 'frozen:status';

    await main(argv('load', '--config', configPath, '--target', 'TGT', '--reload', '--yes'));

    expect(seen.loadSent).toBe(false);
    const said = errors.join('');
    expect(said).toContain(
      'interrupted: the load stops after the call under way, before it writes anything ' +
        '(Ctrl-C again ends it at once)\n',
    );
    expect(said).toContain(frozenInterruptedLine('load', false));
    expect(said).not.toContain('says what it wrote');
    expect(process.exitCode).toBe(130);
    expect(process.listenerCount('SIGINT')).toBe(0);
  });

  it('says of a dry run stopped as it read that it wrote nothing, never that the sas keeps what it wrote', () => {
    expect(frozenInterruptedLine('dry run', false)).toBe(
      'interrupted: the dry run stopped before it was through, and wrote nothing',
    );
  });

  it('stops a dry run the same way, its words a dry run’s, and exits 143 at a SIGTERM', async () => {
    seen.readStoppedAt = 'frozen:load:preview';
    seen.signal = 'SIGTERM';

    await main(argv('load', '--config', configPath, '--target', 'TGT', '--dry-run'));

    const said = errors.join('');
    expect(said).toContain(
      'interrupted: the dry run stops after the call under way, before it writes anything ' +
        '(a second signal ends it at once)\n',
    );
    expect(said).toContain(
      'interrupted: the dry run stopped before it was through, and wrote nothing\n',
    );
    expect(said).not.toContain('what it wrote is recorded');
    expect(process.exitCode).toBe(143);
  });
});

describe('sandforge-frozen remove stopped while it reads, before its question', () => {
  it('says it deletes nothing, then that it stopped before it deleted anything, and exits 130', async () => {
    // It said "the remove stops after the call under way, and says what it
    // wrote", then that what it deleted was recorded: it had deleted nothing.
    seen.readStoppedAt = 'frozen:remove';
    seen.loadRecords = [
      {
        orgId: '00D000000000009AAA',
        loadedAt: '2026-11-01T10:00:00.000Z',
        created: [{ objectApiName: 'Account', count: 2 }],
        linked: 0,
        recorded: true,
      },
    ];

    await main(argv('remove', '--config', configPath, '--target', 'TGT', '--yes'));

    const said = errors.join('');
    expect(said).toContain(
      'interrupted: the removal stops after the call under way, before it deletes anything ' +
        '(Ctrl-C again ends it at once)\n',
    );
    expect(said).toContain(
      'interrupted: the removal stopped before it deleted anything, and `remove` again deletes ' +
        'the records of the load\n',
    );
    expect(said).not.toContain('says what it wrote');
    expect(said).not.toContain('what it deleted is recorded');
    expect(process.exitCode).toBe(130);
  });

  it('keeps for a removal stopped once it deletes the line that says what it deleted is recorded', () => {
    expect(frozenInterruptedLine('remove', true)).toBe(
      'interrupted: the removal stopped before it was through; what it deleted is recorded, and ' +
        '`remove` again deletes what it left',
    );
  });
});

describe('sandforge-frozen at Ctrl-C', () => {
  it("stops the load through the handler's registry, says what keeps it, and exits 130", async () => {
    // Killed outright, a load left the records it had written in the target
    // and no record of them in the sas.
    await main(argv('load', '--config', configPath, '--target', 'TGT', '--yes'));

    expect(seen).toMatchObject({ registered: true, aborted: true });
    expect(errors.join('')).toContain(frozenInterruptedLine('load'));
    expect(frozenInterruptedLine('load')).toContain('`remove` takes it back');
    expect(process.exitCode).toBe(130);
    expect(process.listenerCount('SIGINT')).toBe(0);
  });

  it('says the stop once and its end once, never the load it stopped as an error', async () => {
    // Run for real, a Ctrl-C just after "loading into…" read three times,
    // once as an error: "! frozen:load:error: The load was cancelled before
    // it created or purged a record… [LOAD_CANCELLED]", between the line
    // of the stop and the line it ends on.
    const printed: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
      printed.push(String(chunk));
      return true;
    }) as never);

    await main(argv('load', '--config', configPath, '--target', 'TGT', '--yes'));

    const said = printed.join('') + errors.join('');
    expect(said).not.toContain('frozen:load:error');
    expect(said).not.toMatch(/^! /m);
    expect(said.match(/^interrupted/gm)).toHaveLength(2);
    expect(said).toContain(frozenInterruptedLine('load'));
    expect(process.exitCode).toBe(130);
  });

  it('still says as an error a failure that ends the load once stopped: it is no echo of the stop', async () => {
    seen.code = 'LOAD_ERROR';
    const printed: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
      printed.push(String(chunk));
      return true;
    }) as never);

    await main(argv('load', '--config', configPath, '--target', 'TGT', '--yes'));

    expect(printed.join('')).toContain('! frozen:load:error: The target went away [LOAD_ERROR]');
  });

  it('stops the load the same way at a SIGTERM, as Jenkins sends on abort or timeout, and exits 143', async () => {
    seen.signal = 'SIGTERM';

    await main(argv('load', '--config', configPath, '--target', 'TGT', '--yes'));

    expect(seen).toMatchObject({ registered: true, aborted: true });
    expect(errors.join('')).toContain(frozenInterruptedLine('load'));
    // A CI job cancelled, or a closed terminal: nobody is there to press Ctrl-C.
    expect(errors.join('')).toContain(
      'interrupted: the load stops after the call under way, and says what it wrote ' +
        '(a second signal ends it at once)\n',
    );
    expect(errors.join('')).not.toContain('Ctrl-C again');
    expect(process.exitCode).toBe(143);
    expect(process.listenerCount('SIGTERM')).toBe(0);
  });
});
