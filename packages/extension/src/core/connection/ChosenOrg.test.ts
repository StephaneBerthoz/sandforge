import { describe, expect, it } from 'vitest';
import { ChosenOrg } from './ChosenOrg';

/** What a workspace keeps from one window to the next, as VS Code hands it over. */
function workspace(): ConstructorParameters<typeof ChosenOrg>[0] & { held: Map<string, unknown> } {
  const held = new Map<string, unknown>();
  return {
    held,
    get: <T>(key: string) => held.get(key) as T | undefined,
    update: (key: string, value: unknown) => {
      if (value === undefined) held.delete(key);
      else held.set(key, value);
      return Promise.resolve();
    },
  };
}

describe('ChosenOrg', () => {
  it('is none until one is chosen, then that one in the next window of the workspace', () => {
    const kept = workspace();
    const window = new ChosenOrg(kept);
    expect(window.id).toBeUndefined();
    window.choose('org-dev');
    window.choose('org-uat');
    expect(window.id).toBe('org-uat');
    expect(new ChosenOrg(kept).id).toBe('org-uat');
    expect(new ChosenOrg(workspace()).id).toBeUndefined();
  });

  it('follows the org the Salesforce CLI targets for this window alone', () => {
    const kept = workspace();
    const window = new ChosenOrg(kept);
    window.follow('org-cli');
    expect(window.id).toBe('org-cli');
    expect(new ChosenOrg(kept).id).toBeUndefined();
  });

  it('forgets the choice, in the next window too', () => {
    const kept = workspace();
    const window = new ChosenOrg(kept);
    window.choose('org-dev');
    window.forget();
    expect(window.id).toBeUndefined();
    expect(new ChosenOrg(kept).id).toBeUndefined();
  });

  it('takes nothing kept that is no org id', () => {
    const kept = workspace();
    new ChosenOrg(kept).choose('org-dev');
    const [key] = kept.held.keys();
    for (const other of ['', 3, { id: 'org-dev' }, null]) {
      kept.held.set(key, other);
      expect(new ChosenOrg(kept).id).toBeUndefined();
    }
  });

  it('holds for the window a choice the workspace could not keep', async () => {
    const window = new ChosenOrg({
      get: () => undefined,
      update: () => Promise.reject(new Error('storage is closed')),
    });
    window.choose('org-dev');
    await Promise.resolve();
    expect(window.id).toBe('org-dev');
  });
});
