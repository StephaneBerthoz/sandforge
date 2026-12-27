import type { Page } from '@playwright/test';
import { VSCODE_DEFAULT_STYLES } from '../fixtures/vscode-default-styles';
import { hostColours, vscodeTheme } from '../../src/styles/testing/vscodeThemes';

/** VS Code's default themes, and the two they replaced. */
export const HOST_THEMES = ['Light 2026', 'Dark 2026', 'Light Modern', 'Dark Modern'] as const;
export type HostTheme = (typeof HOST_THEMES)[number];

/**
 * Paint a page as VS Code paints a webview under a theme, before it loads:
 * the theme's colours on the root, and the host's default stylesheet first.
 */
export async function paintHostTheme(page: Page, theme: HostTheme): Promise<void> {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(
    ({ colours, defaultStyles }: { colours: Record<string, string>; defaultStyles: string }) => {
      const paint = (): void => {
        for (const [name, value] of Object.entries(colours)) {
          document.documentElement.style.setProperty(`--vscode-${name}`, value);
        }
      };
      const prependDefaultStyles = (): void => {
        const style = document.createElement('style');
        style.id = '_defaultStyles';
        style.textContent = defaultStyles;
        document.head.prepend(style);
      };
      if (document.documentElement) paint();
      else document.addEventListener('DOMContentLoaded', paint);
      if (document.head) prependDefaultStyles();
      else document.addEventListener('DOMContentLoaded', prependDefaultStyles);
    },
    { colours: hostColours(vscodeTheme(theme)), defaultStyles: VSCODE_DEFAULT_STYLES },
  );
}
