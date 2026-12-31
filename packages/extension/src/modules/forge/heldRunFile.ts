import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import type { AddressesPlace } from '../../core/common/keptAddresses.js';
import type { RunFile } from './ForgeRunStore.js';

/** The bytes of what is added to a journal. */
export function bytesOf(added: string | Buffer): Buffer {
  return typeof added === 'string' ? Buffer.from(added, 'utf8') : added;
}

/**
 * A run's journal that goes on being read once the disk refuses it.
 *
 * What the disk would not take is held in memory, after what it did take: the
 * offsets the run's index keeps stay true, and the run, which stops there,
 * still says what it created from its journal. The first refusal is told
 * once, and nothing goes to the disk after it, so that a file never skips a
 * line, but for one last try as the file is let go: the room may be back.
 */
export class HeldRunFile implements RunFile {
  private held = Buffer.alloc(0);
  private why: string | undefined;

  /** @param onRefused - Told once, as the disk first refuses a line, with what it said. */
  constructor(
    private readonly file: RunFile,
    private readonly onRefused: (why: string) => void,
  ) {}

  /** Why the disk took no more; undefined while it takes every line. */
  get refused(): string | undefined {
    return this.why;
  }

  /** Whether lines given to the file are not on the disk. */
  get unwritten(): boolean {
    return this.held.length > 0;
  }

  /** The bytes the disk holds: a line that ends past them is in memory alone. */
  get onDisk(): number {
    return this.file.size();
  }

  size(): number {
    return this.file.size() + this.held.length;
  }

  get key(): RunFile['key'] {
    return this.file.key;
  }

  append(added: string | Buffer): void {
    if (this.why !== undefined) {
      this.held = Buffer.concat([this.held, bytesOf(added)]);
      return;
    }
    const before = this.file.size();
    try {
      this.file.append(added);
    } catch (err: unknown) {
      // A disk that fills up takes the start of a line and refuses the rest.
      this.held = Buffer.from(bytesOf(added).subarray(this.file.size() - before));
      this.why = extractErrorMessage(err);
      this.onRefused(this.why);
    }
  }

  read(offset: number, length: number): Buffer {
    const onDisk = this.file.size();
    const end = offset + length;
    if (end <= onDisk || this.held.length === 0) return this.file.read(offset, length);
    const ofHeld = this.held.subarray(Math.max(0, offset - onDisk), end - onDisk);
    if (offset >= onDisk) return Buffer.from(ofHeld);
    return Buffer.concat([this.file.read(offset, onDisk - offset), ofHeld]);
  }

  /** Give the disk what is held once more, as the file is about to be let go. */
  retry(): void {
    if (this.held.length === 0) return;
    const before = this.file.size();
    try {
      this.file.append(this.held);
    } catch {
      // Still refused: what is held is told as not written (`unwritten`).
    }
    this.held = Buffer.from(this.held.subarray(this.file.size() - before));
  }

  /** Where the addresses are kept beside the file, where the file keeps any. */
  addresses(): AddressesPlace | undefined {
    return this.file.addresses?.();
  }

  /** The key kept beside the file, where the file keeps one. */
  maskingKey(): string | undefined {
    return this.file.maskingKey?.();
  }

  close(): void {
    this.retry();
    this.file.close();
  }
}
