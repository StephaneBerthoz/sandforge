import { describe, expect, it } from 'vitest';
import { requestsOfTheCommand, requestsUsedLine } from './checkpointRequests.js';

const count = (n: number): string => n.toLocaleString('en-US');

describe('the requests of a rewind and of an undo', () => {
  it('are named part by part, with what the preview said of the last two', () => {
    const requests = requestsOfTheCommand(
      { used: 35, beforeWriting: 9, leftToday: 14_936 },
      64,
      { connection: 5, preview: 29 },
      33,
    );
    expect(requests).toEqual({
      used: 64,
      leftToday: 14_936,
      byPhase: { connection: 5, preview: 24, checks: 9, writes: 26 },
      estimated: 33,
    });
    expect(requestsUsedLine(requests, count)).toBe(
      '  sent 64 API requests to the org: connection 5, preview 24, checks 9, writes 26 ' +
        '(about 33 estimated for the last two); 14,936 left today',
    );
  });

  it('are those of an undo, which has no preview', () => {
    const requests = requestsOfTheCommand(
      { used: 1_036, beforeWriting: 9, leftToday: 13_000 },
      1_041,
      { connection: 5 },
    );
    expect(requestsUsedLine(requests, count)).toBe(
      '  sent 1,041 API requests to the org: connection 5, checks 9, writes 1,027; 13,000 left today',
    );
  });

  it('leave out the writes of a rewind that wrote nothing', () => {
    const requests = requestsOfTheCommand(
      { used: 8, leftToday: 14_960 },
      40,
      { connection: 5, preview: 32 },
      9,
    );
    expect(requests.byPhase).toEqual({ connection: 5, preview: 27, checks: 8 });
    expect(requestsUsedLine(requests, count)).toBe(
      '  sent 40 API requests to the org: connection 5, preview 27, checks 8 (about 9 estimated); ' +
        '14,960 left today',
    );
  });

  it('are those the act counted itself where the command counted fewer', () => {
    const requests = requestsOfTheCommand({ used: 12, beforeWriting: 4, leftToday: 10 }, 0, {
      connection: 0,
    });
    expect(requests).toEqual({ used: 12, leftToday: 10, byPhase: { checks: 4, writes: 8 } });
  });

  it('are said in all where nothing says their parts', () => {
    expect(requestsUsedLine({ used: 40, leftToday: 14_860 }, count)).toBe(
      '  sent 40 API requests to the org; 14,860 left today',
    );
  });
});
