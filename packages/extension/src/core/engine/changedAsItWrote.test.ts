import { describe, expect, it, vi } from 'vitest';
import {
  changedAsItWrote,
  ChangedAsItWrote,
  listenedTo,
  listensForChanges,
} from './changedAsItWrote.js';
import { inItsOwnRun } from './runStop.js';

const A = '001000000000001AAA';
const B = '001000000000002AAA';

describe('the records someone changed as a run wrote', () => {
  it('are told to what listens in the run, wherever its calls are made, and to no other run', async () => {
    const [mine, other] = [vi.fn(), vi.fn()];
    await Promise.all([
      inItsOwnRun(async () => {
        const deep = Promise.resolve().then(() => Promise.resolve());
        listensForChanges(mine);
        await deep;
        changedAsItWrote('Account', [A]);
      }),
      inItsOwnRun(async () => {
        listensForChanges(other);
        await Promise.resolve();
      }),
    ]);
    expect(mine.mock.calls).toEqual([['Account', [A]]]);
    expect(other).not.toHaveBeenCalled();
  });

  it('are told of a step to the run it is a step of', () => {
    const [run, step] = [vi.fn(), vi.fn()];
    inItsOwnRun(() => {
      listensForChanges(run);
      inItsOwnRun(() => {
        listensForChanges(step);
        changedAsItWrote('Account', [A]);
      });
      changedAsItWrote('Account', [B]);
    });
    expect(run.mock.calls).toEqual([
      ['Account', [A]],
      ['Account', [B]],
    ]);
    expect(step.mock.calls).toEqual([['Account', [A]]]);
  });

  it('are told everywhere to what listens outside of a run, a command, until it stops', () => {
    const command = vi.fn();
    const stop = listensForChanges(command);
    inItsOwnRun(() => changedAsItWrote('Account', [A]));
    changedAsItWrote('Account', [B]);
    stop();
    changedAsItWrote('Contact', [A]);
    expect(command.mock.calls).toEqual([
      ['Account', [A]],
      ['Account', [B]],
    ]);
  });

  it('are told once to one that listens to the run and to the part of it that writes', () => {
    const tell = vi.fn();
    inItsOwnRun(() => {
      listensForChanges(tell);
      listenedTo(() => changedAsItWrote('Account', [A]), tell);
      changedAsItWrote('Account', []);
    });
    expect(tell).toHaveBeenCalledTimes(1);
  });

  it('are kept by what hears of them, until it stops', () => {
    inItsOwnRun(() => {
      const theirs = ChangedAsItWrote.heard();
      changedAsItWrote('Account', [A]);
      theirs.stop();
      changedAsItWrote('Account', [B]);
      expect(theirs.ids).toEqual([A]);
    });
  });

  it('are kept no more once forgotten, until they are told again', () => {
    const kept = new ChangedAsItWrote();
    kept.tell('Account', [A, B]);
    kept.forget([A.slice(0, 15)]);
    expect(kept.ids).toEqual([B]);
    kept.forget([B]);
    expect(kept.kept).toEqual({});
    kept.tell('Account', [A]);
    expect(kept.ids).toEqual([A]);
  });

  it('are kept once each, whichever length their id is in, and handed on as they come', () => {
    const onNew = vi.fn();
    const kept = new ChangedAsItWrote(onNew);
    expect(kept.kept).toEqual({});
    kept.tell('Account', [A, A.slice(0, 15)]);
    kept.tell('Account', [B, A]);
    kept.tell('Account', [B]);
    expect(kept.kept).toEqual({ changedAsItWrote: [A.slice(0, 15), B] });
    expect(onNew.mock.calls).toEqual([
      ['Account', [A.slice(0, 15)]],
      ['Account', [B]],
    ]);
  });
});
