import { describe, expect, it, vi } from 'vitest';
import { memoryRunFile } from './ForgeRunStore.js';
import { HeldRunFile, bytesOf } from './heldRunFile.js';

/** A journal in memory on a disk that takes `room.left` more bytes. */
function onADisk(left: number) {
  const kept = memoryRunFile();
  const room = { left };
  const append = (added: string | Buffer): void => {
    const bytes = bytesOf(added);
    const takes = bytes.subarray(0, room.left);
    kept.append(takes);
    room.left -= takes.length;
    if (takes.length < bytes.length) throw new Error('ENOSPC: no space left on device');
  };
  return { kept, room, file: { ...kept, append } };
}

describe('a journal the disk refuses', () => {
  it('holds what the disk would not take after what it took, and reads both as one file', () => {
    const { kept, file } = onADisk(8);
    const told = vi.fn();
    const held = new HeldRunFile(file, told);

    held.append('one\n');
    expect([held.refused, held.unwritten]).toEqual([undefined, false]);
    held.append('two é\n');
    held.append('three\n');

    expect(told).toHaveBeenCalledExactlyOnceWith('ENOSPC: no space left on device');
    expect([held.refused, held.unwritten]).toEqual(['ENOSPC: no space left on device', true]);
    // The disk has the start of the line, and nothing after it: no line is skipped.
    expect(kept.text()).toBe('one\ntwo ');
    const whole = Buffer.from('one\ntwo é\nthree\n');
    expect(held.size()).toBe(whole.length);
    for (const [from, length] of [
      [0, whole.length],
      [2, 4],
      [6, 5],
      [8, 3],
      [11, 6],
    ] as const) {
      expect(held.read(from, length)).toEqual(whole.subarray(from, from + length));
    }
  });

  it('writes what it held as it is let go, once the disk has room, and says when it still could not', () => {
    const { kept, room, file } = onADisk(2);
    const held = new HeldRunFile(file, () => undefined);
    held.append('one\n');
    held.append('two\n');

    expect(held.onDisk).toBe(2);
    room.left = 3;
    held.retry();
    expect([held.onDisk, held.size()]).toEqual([5, 8]);
    held.close();
    expect(kept.text()).toBe('one\nt');
    expect(held.unwritten).toBe(true);

    room.left = 100;
    held.close();
    expect(kept.text()).toBe('one\ntwo\n');
    expect(held.unwritten).toBe(false);
  });
});
