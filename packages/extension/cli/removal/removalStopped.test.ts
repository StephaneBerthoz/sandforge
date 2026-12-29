import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ForgeUndoObjectResult } from '@sandforge/shared';
import { RELAYED_BY_VARIABLE } from '../scriptRunner.js';
import { removalStoppedLine } from './removalStopped.js';

const object = (objectApiName: string, notReached: number): ForgeUndoObjectResult => ({
  objectApiName,
  planned: 5,
  deleted: 5 - notReached,
  alreadyGone: 0,
  keptChanged: 0,
  keptDependents: 0,
  heldBy: [],
  unchecked: [],
  refused: 0,
  reasons: [],
  ...(notReached > 0 ? { notReached } : {}),
});

const WORDS = ['--remove', 'seed.json', '--target', 'TGT'];

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('the last line of a removal a stop cut', () => {
  it('says how many records are left, of which objects, and the line that takes them', () => {
    expect(
      removalStoppedLine(
        'seed',
        { status: 'cancelled', objects: [object('Contact', 2), object('Account', 3)] },
        WORDS,
      ),
    ).toBe(
      'interrupted: the removal stopped before it was through, with 5 record(s) left to ' +
        'remove (Contact 2, Account 3); the same line takes it up: pnpm exec tsx ' +
        'packages/extension/cli/sandforge-seed.ts --remove seed.json --target TGT',
    );
  });

  it('says nothing of a removal no stop cut, whatever it left', () => {
    expect(
      removalStoppedLine('seed', { status: 'partial', objects: [object('Account', 0)] }, WORDS),
    ).toBeUndefined();
    expect(removalStoppedLine('seed', { status: 'success', objects: [] }, WORDS)).toBeUndefined();
  });

  it('quotes a word a shell would split', () => {
    const line = removalStoppedLine(
      'seed',
      { status: 'cancelled', objects: [object('Account', 1)] },
      ['--remove', 'my runs/seed.json', '--target', 'TGT'],
    );
    expect(line).toMatch(/--remove ['"]my runs\/seed\.json['"] --target TGT$/);
  });

  it('counts the relations a clone had filled that the stop kept from being emptied again', () => {
    const line = removalStoppedLine(
      'clone',
      {
        status: 'cancelled',
        objects: [],
        relations: {
          planned: 3,
          givenBack: 1,
          alreadyEmpty: 0,
          keptChanged: 0,
          refused: 0,
          notReached: 2,
          reasons: [],
        },
      },
      ['--remove', 'run.json'],
    );
    expect(line).toContain(', with 2 record(s) left to empty again (AccountContactRelation 2); ');
  });

  it('counts apart what a Sync removal had left to give back and to bring back', () => {
    const line = removalStoppedLine(
      'sync',
      {
        status: 'cancelled',
        objects: [object('Contact', 0)],
        restored: [
          {
            objectApiName: 'Account',
            planned: 4,
            restored: 1,
            keptChanged: 0,
            alreadyGone: 0,
            refused: 0,
            notKept: 0,
            notReached: 3,
            reasons: [],
          },
        ],
        undeleted: [
          {
            objectApiName: 'Case',
            planned: 2,
            undeleted: 0,
            alreadyBack: 0,
            goneForGood: 0,
            refused: 0,
            notReached: 2,
            reasons: [],
          },
        ],
      },
      WORDS,
    );
    expect(line).toContain(
      'with 3 record(s) left to give their values back (Account 3), 2 record(s) left to bring ' +
        'back (Case 2); the',
    );
  });

  it('says so when its deletes were through and what comes with them was not', () => {
    expect(
      removalStoppedLine('seed', { status: 'cancelled', objects: [object('Account', 0)] }, WORDS),
    ).toContain('through, its deletes done and what goes with them not; the same line');
  });

  it('names no line of the script to whoever reads it through another command', () => {
    vi.stubEnv(RELAYED_BY_VARIABLE, 'sandforge env destroy');
    const line = removalStoppedLine(
      'seed',
      { status: 'cancelled', objects: [object('Account', 1)] },
      WORDS,
    );
    expect(line).toContain('(Account 1); the next removal of the run takes it up');
    expect(line).not.toContain('sandforge-seed.ts');
  });
});
