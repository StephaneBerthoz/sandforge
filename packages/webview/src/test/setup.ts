import { configure } from '@testing-library/react';

/*
 * A tab's panel is a chunk of its own, fetched the first time the tab is
 * drawn. Under the whole suite on a CI runner, with coverage, fetching one
 * went past the one second `findBy*` waits by default, and a test that passes
 * alone failed there. Five seconds, well under a test's own fifteen.
 */
configure({ asyncUtilTimeout: 5_000 });
