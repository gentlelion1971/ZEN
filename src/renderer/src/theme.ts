// Theme: polished dark (default) or light. The choice is a plain setting
// ('theme', 'dark' | 'light') so it survives restarts; the <html> element
// carries data-theme and styles.css reads it. The index.html ships with
// data-theme="dark" so the first paint is already dark before settings load.
// All code, comments, log messages and docs in this project are English only.

export type Theme = 'dark' | 'light';

export const THEME_SETTING_KEY = 'theme';
export const DEFAULT_THEME: Theme = 'dark';

export function parseTheme(value: string | undefined | null): Theme {
  return value === 'light' ? 'light' : 'dark';
}

/** Apply a theme to the document right away (no reload needed). */
export function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
}

/** Load the stored theme and apply it. Falls back to dark. */
export async function loadAndApplyTheme(): Promise<Theme> {
  let stored = '';
  try {
    stored = await window.agent.settings.get(THEME_SETTING_KEY, DEFAULT_THEME);
  } catch {
    stored = '';
  }
  const theme = parseTheme(stored || undefined);
  applyTheme(theme);
  return theme;
}

/** Persist a theme choice and apply it immediately. */
export async function saveTheme(theme: Theme): Promise<void> {
  applyTheme(theme);
  await window.agent.settings.set(THEME_SETTING_KEY, theme);
}
