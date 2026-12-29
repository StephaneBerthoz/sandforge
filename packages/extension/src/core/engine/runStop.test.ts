import { afterEach, describe, expect, it } from 'vitest';
import { inItsOwnRun, stoppedFromNow, stopsTheCommand, stopsThisRun } from './runStop.js';

describe('the stop of the run a call is made for', () => {
  afterEach(() => stopsTheCommand(() => false));

  it('is told to the calls made within the run, wherever they are made from, and to no other', async () => {
    let stopped = false;
    const [ofTheRun, ofAnother] = await Promise.all([
      inItsOwnRun(async () => {
        const deep = Promise.resolve().then(() => stoppedFromNow());
        stopsThisRun(() => stopped);
        return deep;
      }),
      inItsOwnRun(async () => stoppedFromNow()),
    ]);
    expect([ofTheRun(), ofAnother()]).toEqual([false, false]);
    stopped = true;
    expect([ofTheRun(), ofAnother()]).toEqual([true, false]);
  });

  it('is not told of a run stopped before the call, which gives back what it changed', () => {
    inItsOwnRun(() => {
      stopsThisRun(() => true);
      expect(stoppedFromNow()()).toBe(false);
    });
  });

  it('is that of the command, for every call of its process', () => {
    let stopped = false;
    stopsTheCommand(() => stopped);
    const told = stoppedFromNow();
    const toldInARun = inItsOwnRun(() => stoppedFromNow());
    stopped = true;
    expect([told(), toldInARun()]).toEqual([true, true]);
  });

  it('is that of a step for the calls of the step alone, and that of its run for them too', () => {
    const run = { stopped: false };
    const step = { stopped: false };
    const [ofTheStep, ofTheRun] = inItsOwnRun(() => {
      stopsThisRun(() => run.stopped);
      const told = inItsOwnRun(() => {
        stopsThisRun(() => step.stopped);
        return stoppedFromNow();
      });
      return [told, stoppedFromNow()];
    });
    step.stopped = true;
    expect([ofTheStep(), ofTheRun()]).toEqual([true, false]);
    step.stopped = false;
    run.stopped = true;
    expect([ofTheStep(), ofTheRun()]).toEqual([true, true]);
  });

  it('says nothing outside of a run', () => {
    stopsThisRun(() => true);
    expect(stoppedFromNow()()).toBe(false);
  });
});
