import { describe, expect, it } from 'vitest';

import { versionAt } from './versionsInText.js';

const read = (text: string, before = ''): string | undefined => {
  const end = versionAt(before + text, before.length, before);
  return end === undefined ? undefined : (before + text).slice(before.length, end);
};

describe('versionAt', () => {
  it.each([
    ['12.10.4567.1234', 'version '],
    ['2010.3050.77', 'build '],
    ['120.5.6099.2168', 'Chrome/'],
    ['16.0.17126.20132', ''],
    ['4.18.2205.7', ''],
    ['1.3.6.1.4.1.311.21.8', ''],
    ['0.4567.1234', 'v12.'],
    ['02.03.04.05', 'v01.'],
    ['10.0.19045.3803', 'Windows '],
  ])('reads %s after "%s"', (version, before) => {
    expect(read(`${version} is out`, before)).toBe(version);
  });

  it.each([
    ['33.6.12.34.56.78', ''],
    ['06.12.34.56.78', 'version '],
    ['1.212.555.0123', ''],
    ['49.171.1234567', 'Tel '],
    ['612.345.678', ''],
    ['12.5', 'version '],
    // The five pairs of a phone, and those of other countries, whatever word stands before them.
    ['12.34.56.78', 'T06.'],
    ['12.34.56.78', 'v06.'],
    ['212.555.0147', 'Office '],
    ['212.555.0147', 'Version '],
    ['1.212.555.0147', 'build '],
    ['612.345.678', 'version '],
    ['351.912.345.678', 'release '],
    ['44.20.7946.0958', 'Teams '],
    ['33.6.12.34.56.78', 'version '],
    ['33.0.6.12.34.56.78', ''],
    ['49.0.171.1234567', ''],
  ])('reads none in %s after "%s"', (text, before) => {
    expect(read(text, before)).toBeUndefined();
  });
});
