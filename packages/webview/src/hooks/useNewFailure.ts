import { useEffect, useRef } from 'react';

/**
 * Tell of a failure as it comes, among those a page's requests stand on.
 *
 * A failure stays with its request until that one is sent again: read in a
 * fixed order, the one of an act done with stood in for the one that had just
 * come.
 *
 * @param failures - What each request failed of, or null, always in one order.
 * @param onFailure - Given the failure that was not there on the last render.
 */
export function useNewFailure(
  failures: readonly (string | null)[],
  onFailure: (failure: string) => void,
): void {
  const seen = useRef<readonly (string | null)[]>([]);
  useEffect(() => {
    const came = failures.find((failure, i) => failure && failure !== seen.current[i]);
    seen.current = failures;
    if (came) onFailure(came);
  });
}
