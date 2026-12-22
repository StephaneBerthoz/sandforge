import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useOrgStore } from '../../stores/useOrgStore';

const webview = vi.hoisted(() => ({ posted: [] as unknown[] }));

vi.mock('../../hooks/useVSCodeApi', () => {
  const api = {
    postMessage: (message: unknown) => webview.posted.push(message),
    getState: () => undefined,
    setState: () => undefined,
  };
  return { useVSCodeApi: () => api, getVscodeApi: () => api };
});

import {
  cliOrgImportedOf,
  firstOrgToFill,
  newCliOrgsOf,
  useNewCliOrgImport,
  type NewCliOrg,
} from './useNewCliOrgImport';

/** A message from the extension, as the launcher receives it. */
function fromExtension(type: string, payload: unknown): void {
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { data: { type, payload } }));
  });
}

const FRESH: NewCliOrg = { username: 'scratch@acme.test', name: 'feature-x', presumed: 'scratch' };
const OLDER: NewCliOrg = {
  username: 'dev@acme.test',
  name: '00Dxx0000000002EAA',
  presumed: 'developer',
};

describe('useNewCliOrgImport', () => {
  beforeEach(() => {
    webview.posted = [];
    useOrgStore.setState({ orgs: [], selectedOrgId: null });
  });

  it('keeps the orgs the extension tells, and a list that is not one leaves them', () => {
    const { result } = renderHook(() => useNewCliOrgImport());
    fromExtension('sidebar:newCliOrgs', { orgs: [FRESH, OLDER] });
    fromExtension('sidebar:newCliOrgs', { orgs: 'broken' });

    expect(result.current.orgs).toEqual([FRESH, OLDER]);
    expect(webview.posted).toEqual([]);
  });

  it('imports one org on start, and says it was imported and not filled until it is read', () => {
    const { result } = renderHook(() => useNewCliOrgImport());

    act(() => result.current.start(FRESH));
    expect(webview.posted).toEqual([
      { type: 'sidebar:importCliOrg', payload: { username: 'scratch@acme.test' } },
    ]);
    expect(result.current.importing).toEqual({
      username: 'scratch@acme.test',
      name: 'feature-x',
      state: 'importing',
    });

    // The answer of another org's import changes nothing here.
    fromExtension('sidebar:cliOrgImported', { username: 'dev@acme.test', orgId: 'org-dev' });
    expect(result.current.importing?.state).toBe('importing');

    fromExtension('sidebar:cliOrgImported', { username: 'scratch@acme.test', orgId: 'org-new' });
    expect(result.current.importing).toEqual({
      username: 'scratch@acme.test',
      name: 'feature-x',
      state: 'notFilled',
    });
    expect(useOrgStore.getState().selectedOrgId).toBe('org-new');

    act(() => result.current.dismiss());
    expect(result.current.importing).toBeNull();
  });

  it('lets the import go once Seed opens on the fill, and keeps why one failed', () => {
    const { result } = renderHook(() => useNewCliOrgImport());

    act(() => result.current.start(FRESH));
    fromExtension('sidebar:cliOrgImported', {
      username: 'scratch@acme.test',
      orgId: 'org-new',
      filling: true,
    });
    expect(result.current.importing).toBeNull();

    act(() => result.current.start(OLDER));
    fromExtension('sidebar:cliOrgImported', { username: 'dev@acme.test', error: 'no token' });
    expect(result.current.importing).toEqual({
      username: 'dev@acme.test',
      name: '00Dxx0000000002EAA',
      state: 'failed',
      reason: 'no token',
    });
  });
});

describe('firstOrgToFill', () => {
  it('offers a scratch org before a Developer Edition, whichever was written last', () => {
    const scratch: NewCliOrg = { ...FRESH, username: 'later@acme.test' };
    expect(firstOrgToFill([OLDER, scratch])).toBe(scratch);
    expect(firstOrgToFill([OLDER])).toBe(OLDER);
    expect(firstOrgToFill([])).toBeUndefined();
  });
});

describe('newCliOrgsOf', () => {
  it('reads the orgs the extension tells', () => {
    expect(newCliOrgsOf({ orgs: [FRESH, OLDER] })).toEqual([FRESH, OLDER]);
  });

  it.each([
    ['no list', {}],
    ['an org taken for production', { orgs: [{ ...FRESH, presumed: 'production' }] }],
    ['a sandbox', { orgs: [{ ...FRESH, presumed: 'sandbox' }] }],
    ['an org with no user', { orgs: [{ ...FRESH, username: '' }] }],
    ['an org with no name', { orgs: [{ ...FRESH, name: 7 }] }],
  ])('reads nothing of %s', (_what, payload) => {
    expect(newCliOrgsOf(payload)).toBeUndefined();
  });
});

describe('cliOrgImportedOf', () => {
  it('reads how an import ended, and nothing of what is no answer', () => {
    expect(cliOrgImportedOf({ username: 'a@b.test', orgId: 'o', filling: true })).toEqual({
      username: 'a@b.test',
      orgId: 'o',
      filling: true,
    });
    expect(cliOrgImportedOf({ username: 'a@b.test', notNew: true })).toEqual({
      username: 'a@b.test',
      notNew: true,
    });
    expect(cliOrgImportedOf({ orgId: 'o' })).toBeUndefined();
    expect(cliOrgImportedOf(null)).toBeUndefined();
  });
});
