import { execFile, spawnSync } from 'node:child_process';
import { createWriteStream, existsSync, readdirSync, rmSync, type WriteStream } from 'node:fs';
import { once } from 'node:events';
import path from 'node:path';
import { promisify } from 'node:util';

/** Frames a second of a recorded video. */
export const VIDEO_FPS = 25;

/** What one frame lasts, in milliseconds. */
export const FRAME_MS = 1000 / VIDEO_FPS;

/** One caption: a sentence, from when to when it shows. */
export interface Caption {
  startMs: number;
  endMs: number;
  text: string;
}

/** A time as WebVTT writes it: `00:01:02.340`. */
export function vttTime(ms: number): string {
  const whole = Math.round(ms);
  const two = (value: number): string => String(value).padStart(2, '0');
  return (
    `${two(Math.floor(whole / 3_600_000))}:${two(Math.floor(whole / 60_000) % 60)}:` +
    `${two(Math.floor(whole / 1000) % 60)}.${String(whole % 1000).padStart(3, '0')}`
  );
}

/**
 * A WebVTT file of the captions, in the order they are given. Refuses a
 * caption that ends before it starts, or starts before the one ahead of it has
 * ended: a player draws the two on top of each other.
 */
export function webVtt(captions: readonly Caption[]): string {
  captions.forEach((caption, index) => {
    const before = captions[index - 1];
    if (caption.endMs <= caption.startMs || (before && caption.startMs < before.endMs)) {
      throw new Error(`the caption "${caption.text}" is out of time`);
    }
  });
  const escaped = (text: string): string =>
    text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const cues = captions.map(
    ({ startMs, endMs, text }, index) =>
      `${index + 1}\n${vttTime(startMs)} --> ${vttTime(endMs)}\n${escaped(text)}\n`,
  );
  return `WEBVTT\n\n${cues.join('\n')}`;
}

/** How long a reader needs for a caption, the screen beside it included. */
export function readingMs(text: string): number {
  return Math.max(2400, 1100 + text.length * 52);
}

/** The revision a folder of Playwright's browsers carries: `ffmpeg-1013` is 1013. */
function revisionOf(folder: string): number {
  return Number(/^ffmpeg-(\d+)$/.exec(folder)?.[1] ?? Number.NaN);
}

/**
 * The ffmpeg Playwright downloads beside its browsers, the newest there: the
 * one its own videos go through, so that a recording asks for nothing to be
 * installed. `chromium` is the path of any of its browsers.
 */
export function playwrightFfmpeg(chromium: string): string {
  let browsers = path.dirname(chromium);
  while (!/^chromium/.test(path.basename(browsers))) {
    const parent = path.dirname(browsers);
    if (parent === browsers) throw new Error(`${chromium} is not in Playwright's browsers folder`);
    browsers = parent;
  }
  browsers = path.dirname(browsers);
  const binary =
    process.platform === 'win32'
      ? 'ffmpeg-win64.exe'
      : process.platform === 'darwin'
        ? 'ffmpeg-mac'
        : 'ffmpeg-linux';
  const found = readdirSync(browsers)
    .filter((folder) => Number.isFinite(revisionOf(folder)))
    .sort((a, b) => revisionOf(b) - revisionOf(a))
    .map((folder) => path.join(browsers, folder, binary))
    .find((file) => existsSync(file));
  if (!found) throw new Error(`no ffmpeg in ${browsers}: npx playwright install ffmpeg`);
  return found;
}

/**
 * The encoder's arguments: VP9 where this ffmpeg has it, VP8 where it has
 * nothing else, both under the 6 MB the site's page takes. A key frame every
 * four seconds, where a player lands when a viewer moves along the video.
 */
export function encoderArguments(encoders: string): string[] {
  const codec = encoders.includes('libvpx-vp9')
    ? ['-c:v', 'libvpx-vp9', '-crf', '33', '-b:v', '0', '-row-mt', '1']
    : ['-c:v', 'libvpx', '-crf', '18', '-b:v', '700k', '-auto-alt-ref', '1'];
  return [
    ...codec,
    ...['-deadline', 'good', '-cpu-used', '2', '-threads', '4'],
    ...['-g', String(VIDEO_FPS * 4), '-pix_fmt', 'yuv420p'],
  ];
}

/**
 * Writes a video frame by frame, and its captions.
 *
 * Frames are drawn one at a time and each lasts {@link FRAME_MS}, whatever
 * the machine took to draw it: a recording in real time, on a machine busy
 * with something else, came out with a pointer that jumps.
 */
export class VideoRecorder {
  private readonly frames: WriteStream;
  private readonly framesFile: string;
  private last: Uint8Array | undefined;
  private count = 0;
  private readonly told: Caption[] = [];
  private open: { startMs: number; text: string } | undefined;

  /** @param file - The `.webm` to write; its frames wait beside it until then. */
  constructor(private readonly file: string) {
    this.framesFile = `${file}.mjpeg`;
    this.frames = createWriteStream(this.framesFile);
  }

  /** Where the video stands, in milliseconds. */
  get nowMs(): number {
    return this.count * FRAME_MS;
  }

  /** The captions closed so far. */
  get captions(): readonly Caption[] {
    return this.told;
  }

  /** Add a frame, a JPEG. */
  async add(jpeg: Uint8Array): Promise<void> {
    this.last = jpeg;
    this.count += 1;
    if (!this.frames.write(jpeg)) await once(this.frames, 'drain');
  }

  /** Show the last frame again, `times` times. */
  async repeat(times: number): Promise<void> {
    if (!this.last) throw new Error('no frame to repeat');
    for (let i = 0; i < times; i++) await this.add(this.last);
  }

  /** Close the caption on screen, and open the next, if any. */
  caption(text?: string): void {
    if (this.open) this.told.push({ ...this.open, endMs: this.nowMs });
    this.open = text === undefined ? undefined : { startMs: this.nowMs, text };
  }

  /** How long the caption on screen still has to stay to be read. */
  get leftToReadMs(): number {
    if (!this.open) return 0;
    return Math.max(0, this.open.startMs + readingMs(this.open.text) - this.nowMs);
  }

  /** Encode the frames, and drop them. */
  async finish(ffmpeg: string): Promise<void> {
    this.caption();
    this.frames.end();
    await once(this.frames, 'close');
    const { stdout } = spawnSync(ffmpeg, ['-hide_banner', '-encoders'], { encoding: 'utf8' });
    await promisify(execFile)(ffmpeg, [
      ...['-hide_banner', '-loglevel', 'error', '-y'],
      ...['-f', 'image2pipe', '-framerate', String(VIDEO_FPS), '-c:v', 'mjpeg'],
      ...['-i', this.framesFile],
      ...encoderArguments(stdout),
      this.file,
    ]);
    rmSync(this.framesFile);
  }
}
