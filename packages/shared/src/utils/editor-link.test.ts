import { describe, expect, it } from 'vitest';
import { editorLinkBase, seedTemplateLink } from './editor-link.js';

describe('the links that open SandForge', () => {
  it('start on the scheme of the editor they are copied in, a fork’s included', () => {
    expect(editorLinkBase('vscode', 'Publisher.name')).toBe('vscode://Publisher.name');
    expect(editorLinkBase('vscode-insiders', 'Publisher.name')).toBe(
      'vscode-insiders://Publisher.name',
    );
    expect(editorLinkBase('cursor', 'Publisher.name')).toBe('cursor://Publisher.name');
  });

  it('name a template in a parameter, and nothing else', () => {
    const link = new URL(seedTemplateLink('vscode://Publisher.name', 'prebuilt-crm-starter'));
    expect(link.pathname).toBe('/seed');
    expect([...link.searchParams]).toEqual([['template', 'prebuilt-crm-starter']]);
  });

  it('keep a template’s id whole whatever it holds', () => {
    const link = new URL(seedTemplateLink('vscode://Publisher.name', 'a&org=b c'));
    expect([...link.searchParams]).toEqual([['template', 'a&org=b c']]);
  });
});
