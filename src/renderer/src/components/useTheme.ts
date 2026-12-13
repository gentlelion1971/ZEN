// Reads the app theme (data-theme on <html>, set by theme.ts) and
// re-renders when it changes, so theme-aware components (charts,
// diagrams) can redraw for dark/light without a reload.
// All code, comments, log messages and docs in this project are English only.

import { useEffect, useState } from 'react';

export type ThemeName = 'dark' | 'light';

function readTheme(): ThemeName {
  if (typeof document === 'undefined') return 'dark';
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}

export function useTheme(): ThemeName {
  const [theme, setTheme] = useState<ThemeName>(readTheme);
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const update = () => setTheme(readTheme());
    update();
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    return () => observer.disconnect();
  }, []);
  return theme;
}

/** One theme colour from the CSS variables, with a fallback. */
export function themeVar(name: string, fallback: string): string {
  if (typeof document === 'undefined') return fallback;
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

/** The colours a chart or diagram needs, read from the CSS variables. */
export interface ThemeColors {
  text: string;
  muted: string;
  grid: string;
  surface: string;
}

export function readThemeColors(): ThemeColors {
  return {
    text: themeVar('--text', '#e9e9ec'),
    muted: themeVar('--text-muted', '#9d9da8'),
    grid: themeVar('--border-strong', '#3a3b42'),
    surface: themeVar('--bg-surface', '#222329'),
  };
}
