import { describe, expect, it } from 'vitest';
import { withoutSecrets } from '../src/core/common/withoutSecrets.js';
import { KEPT_AT_A_CUT, MOST_HELD, secretFreeLines } from './secretFreeLines.js';

/*
 * Made up for these tests: the `xx` pod of Salesforce's documentation, and
 * values that say they are fake.
 */
const FAKE_SESSION = '00Dxx0000000001!AQfake.session.for.tests_only';
const FAKE_BEARER_VALUE = `fake0bearer0value0for0tests${'0'.repeat(200)}`;

/** What `secretFreeLines` let out, piece by piece, as it let them out. */
function collect(relay?: (line: string) => string | undefined) {
  const out: string[] = [];
  const lines = secretFreeLines((text) => out.push(text), relay);
  return { out, lines, all: () => out.join('') };
}

describe('secretFreeLines', () => {
  it('lets out a line whole once it ends, a secret cut across three pieces replaced', () => {
    const { out, lines } = collect();
    const said = `session ${FAKE_SESSION} kept\nnext`;

    lines.write(said.slice(0, 15));
    lines.write(said.slice(15, 30));
    expect(out).toEqual([]);
    lines.write(said.slice(30));

    expect(out).toEqual(['session <token> kept\n']);
  });

  it('lets out the last line, said without an end, once the script ends, without its secrets', () => {
    const { out, lines } = collect();

    lines.write(`whole\nsession ${FAKE_SESSION}`);
    expect(out).toEqual(['whole\n']);
    lines.end();

    expect(out).toEqual(['whole\n', 'session <token>']);
  });

  it('keeps a line end of a carriage return and a line feed with its line, as one end', () => {
    const { out, lines } = collect();

    lines.write('first\r');
    lines.write('\nsecond\r\n');

    expect(out).toEqual(['first\r\n', 'second\r\n']);
  });

  it('lets out each redraw of a line a carriage return ends as it comes, holding nothing of the ones before', () => {
    const { out, lines } = collect();

    for (let step = 1; step <= 1000; step += 1) lines.write(`Writing Account ${step}/1000\r`);
    // The last one waits for what follows it: a line feed would make it a line end.
    lines.write('done\n');

    expect(out).toHaveLength(1001);
    expect(out[999]).toBe('Writing Account 1000/1000\r');
    expect(out[1000]).toBe('done\n');
  });

  it('runs each line and each redraw through the relay it is given, after its secrets are replaced', () => {
    const seen: string[] = [];
    const { out, lines } = collect((line) => {
      seen.push(line);
      return line.startsWith('quiet') ? undefined : line.toUpperCase();
    });

    lines.write(`quiet line\nstep 1\rtoken ${FAKE_SESSION}\n`);

    expect(seen).toEqual(['quiet line', 'step 1', 'token <token>']);
    expect(out).toEqual(['STEP 1\r', 'TOKEN <TOKEN>\n']);
  });

  it('lets out a line that never ends once it holds more than it may, and loses none of it', () => {
    const { out, lines, all } = collect();
    const piece = 'progress without an end '.repeat(100);
    let said = '';

    while (said.length < MOST_HELD * 3) {
      lines.write(piece);
      said += piece;
    }
    const before = all().length;
    lines.end();

    expect(before).toBeGreaterThanOrEqual(said.length - MOST_HELD - piece.length);
    expect(out.length).toBeGreaterThan(2);
    expect(all()).toBe(said);
  });

  it('never cuts a secret where it lets out part of a line that never ends', () => {
    for (const secret of [FAKE_SESSION, `Bearer ${FAKE_BEARER_VALUE}`]) {
      const { out, lines, all } = collect();
      const length = MOST_HELD + 100;
      // The secret straddles where the cut falls, KEPT_AT_A_CUT before the end.
      const start = length - KEPT_AT_A_CUT - 10;
      const said = `${'y'.repeat(start - 1)} ${secret} ${'z'.repeat(length - start - secret.length - 1)}`;

      lines.write(said);
      expect(out).toEqual([said.slice(0, start)]);
      lines.end();

      expect(all()).toBe(withoutSecrets(said));
      expect(all()).not.toContain('AQfake');
      expect(all()).not.toContain('fake0bearer');
    }
  });
});
