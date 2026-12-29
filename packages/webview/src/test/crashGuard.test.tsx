import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { FC } from 'react';
import { render, screen } from '@testing-library/react';
import { PartBoundary } from '../components/ui/PartBoundary';
import { watchCrashes, type CrashWatch } from './crashGuard';

vi.mock('../hooks/useVSCodeApi', () => ({ getVscodeApi: () => ({ postMessage: vi.fn() }) }));

const Broken: FC = () => {
  throw new TypeError('no answer to read');
};

/** A page whose part crashed, and whose rest is there. */
function pageWithABrokenPart(): void {
  render(
    <>
      <p>The rest</p>
      <PartBoundary>
        <Broken />
      </PartBoundary>
    </>,
  );
}

let watch: CrashWatch;

// The watch of the test stands in front of the one of the set-up, which would fail it.
beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  watch = watchCrashes(console);
});

afterEach(() => {
  watch.stop();
  vi.restoreAllMocks();
});

it('fails a test whose part crashed behind its boundary, and names the error and the part', () => {
  pageWithABrokenPart();
  expect(screen.getByText('The rest')).toBeTruthy();

  expect(() => watch.ended()).toThrow(
    /TypeError: no answer to read\. The above error occurred in the <Broken> component\./,
  );
  // The next test of the file answers for its own.
  expect(() => watch.ended()).not.toThrow();
});

it('leaves a test that silenced the console for a crash it means', () => {
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  pageWithABrokenPart();
  quiet.mockRestore();

  expect(() => watch.ended()).not.toThrow();
});

it('leaves a test that printed something else, and prints it as before', () => {
  const said = vi.fn();
  const output = { error: said };
  const own = watchCrashes(output);

  output.error('Something was refused');

  expect(said).toHaveBeenCalledExactlyOnceWith('Something was refused');
  expect(() => own.ended()).not.toThrow();
  own.stop();
  expect(output.error).toBe(said);
});
