import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { commandOf, typedWord } from '../invocation.js';
import { serverRealDataRefusal, serverRelayOf, serverReplayRefusal } from './envServerGuard.js';

const FILE = join('/work', 'uat project', 'sandforge.yaml');

describe('what an environment the MCP server relays may not do with real data', () => {
  it('knows the server by the relay it names, and names the line a person types on a terminal', () => {
    expect(serverRelayOf({}, FILE, 'uat')).toBeUndefined();
    expect(serverRelayOf({ SANDFORGE_RELAYED_BY: 'sandforge env apply' }, FILE, 'uat')).toBe(
      undefined,
    );
    expect(serverRelayOf({ SANDFORGE_RELAYED_BY: 'sandforge mcp' }, FILE, 'uat')).toEqual({
      line: `${commandOf('env')} apply --file ${typedWord(FILE)} --org uat`,
    });
  });

  it('refuses real data accepted unanonymized, or contact points kept, and lets an anonymized clone go', () => {
    const relay = { line: 'sandforge env apply --file sandforge.yaml --org uat' };
    const what = 'the prod org (PROD)';
    expect(
      serverRealDataRefusal(
        { acceptRealData: true, keepsContactPoints: false, anonymizes: false },
        what,
        relay,
      ),
    ).toBe(
      'its source, the prod org (PROD), is a production org, and the file keeps its personal ' +
        'fields as read (accept: { realData: true }): the MCP server never copies real people’s ' +
        'data as read, whatever a file says. A person applies it on a terminal, the file ' +
        'reviewed: sandforge env apply --file sandforge.yaml --org uat. Or anonymize, and leave ' +
        'contact points neutralized.',
    );
    expect(
      serverRealDataRefusal(
        { acceptRealData: false, keepsContactPoints: true, anonymizes: true },
        what,
        relay,
      ),
    ).toContain('the file keeps its emails and phone numbers (keepContactPoints: true)');
    expect(
      serverRealDataRefusal(
        { acceptRealData: true, keepsContactPoints: false, anonymizes: true },
        what,
        relay,
      ),
    ).toBeUndefined();
    expect(serverReplayRefusal({ keepContactPoints: true }, relay)).toContain(
      'the MCP server never replays them as read',
    );
    expect(serverReplayRefusal({}, relay)).toBeUndefined();
  });
});
