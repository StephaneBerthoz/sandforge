import { expect, test } from '@playwright/test';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import {
  encoderArguments,
  FRAME_MS,
  playwrightFfmpeg,
  readingMs,
  VideoRecorder,
  vttTime,
  webVtt,
} from './videoRecorder';

/**
 * What the demo video's captions and frames are written with. The video itself
 * is filmed by hand (demo-video.spec.ts); this runs with the suite.
 */

/** Where Playwright keeps ffmpeg's binary, by the name each system gives it. */
const BINARY =
  process.platform === 'win32'
    ? 'ffmpeg-win64.exe'
    : process.platform === 'darwin'
      ? 'ffmpeg-mac'
      : 'ffmpeg-linux';

test('writes a time as WebVTT reads it, hours included', () => {
  expect(vttTime(0)).toBe('00:00:00.000');
  expect(vttTime(65_040)).toBe('00:01:05.040');
  expect(vttTime(3_723_004.4)).toBe('01:02:03.004');
});

test('writes a cue for each caption, its text kept from being read as a tag', () => {
  const vtt = webVtt([
    { startMs: 0, endMs: 2400, text: 'Accounts & contacts' },
    { startMs: 2400, endMs: 5000, text: 'a <b> c' },
  ]);
  expect(vtt).toBe(
    'WEBVTT\n\n' +
      '1\n00:00:00.000 --> 00:00:02.400\nAccounts &amp; contacts\n\n' +
      '2\n00:00:02.400 --> 00:00:05.000\na &lt;b&gt; c\n',
  );
});

test('refuses captions that a player would draw over one another, or never', () => {
  const first = { startMs: 0, endMs: 2000, text: 'first' };
  expect(() => webVtt([first, { startMs: 1960, endMs: 4000, text: 'second' }])).toThrow(/second/);
  expect(() => webVtt([{ ...first, endMs: 0 }])).toThrow(/first/);
});

test('leaves a caption on screen as long as it takes to read it', async () => {
  const video = new VideoRecorder(test.info().outputPath('paced.webm'));
  const text = 'Contacts, cases and opportunities hold records.';
  expect(video.leftToReadMs).toBe(0);
  video.caption(text);
  await video.add(new Uint8Array([1]));
  expect(video.leftToReadMs).toBe(readingMs(text) - FRAME_MS);
  await video.repeat(250);
  expect(video.leftToReadMs).toBe(0);
  video.caption();
  expect(video.captions).toEqual([{ startMs: 0, endMs: 251 * FRAME_MS, text }]);
  // A longer sentence stays longer, and a short one long enough to be seen.
  expect(readingMs(text.repeat(2))).toBeGreaterThan(readingMs(text));
  expect(readingMs('Gone.')).toBe(2400);
});

test('takes the newest ffmpeg Playwright downloaded beside its browsers', () => {
  const browsers = test.info().outputPath('browsers');
  const chromium = path.join(browsers, 'chromium-1200', 'chrome-linux', 'chrome');
  expect(() => playwrightFfmpeg(chromium)).toThrow();
  for (const folder of ['chromium-1200', 'ffmpeg-999', 'ffmpeg-1011', 'ffmpeg-1013']) {
    mkdirSync(path.join(browsers, folder), { recursive: true });
  }
  expect(() => playwrightFfmpeg(chromium)).toThrow(/playwright install ffmpeg/);
  writeFileSync(path.join(browsers, 'ffmpeg-999', BINARY), '');
  writeFileSync(path.join(browsers, 'ffmpeg-1011', BINARY), '');
  // 1013 has no binary yet, as a download under way leaves it.
  expect(playwrightFfmpeg(chromium)).toBe(path.join(browsers, 'ffmpeg-1011', BINARY));
});

test('encodes in VP9 where ffmpeg has it, in VP8 otherwise', () => {
  expect(encoderArguments(' V..... libvpx  VP8\n V..... libvpx-vp9  VP9')).toContain('libvpx-vp9');
  expect(encoderArguments(' V..... libvpx  VP8')).toContain('libvpx');
});

test('keeps the frames where the encoder failed, and drops them once it has not', async () => {
  test.skip(process.platform === 'win32', 'the stand-in encoder is a shell script');
  const encoder = test.info().outputPath('ffmpeg');
  const made = test.info().outputPath('made.webm');
  const film = async (script: string): Promise<void> => {
    writeFileSync(encoder, `#!/bin/sh\n[ "$2" = -encoders ] && exit 0\n${script}\n`);
    chmodSync(encoder, 0o755);
    const video = new VideoRecorder(made);
    await video.add(new Uint8Array([0xff, 0xd8]));
    await video.finish(encoder);
  };
  await expect(film('echo "no such codec" >&2; exit 1')).rejects.toThrow(/no such codec/);
  expect(existsSync(`${made}.mjpeg`)).toBe(true);
  // The last argument is the file to write.
  await film('for last; do :; done; printf film > "$last"');
  expect(readFileSync(made, 'utf8')).toBe('film');
  expect(existsSync(`${made}.mjpeg`)).toBe(false);
});
