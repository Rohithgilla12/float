import { useState, useEffect, useCallback } from 'react';
import { ThemeId, THEMES } from '../types/theme';

const THEME_STORAGE_KEY = 'float_notes_theme_v1';
const THEME_BEFORE_DOWNGRADE_KEY = 'float_theme_before_downgrade';

export function useTheme() {
  const [theme, setThemeState] = useState<ThemeId>(() => {
    try {
      const saved = localStorage.getItem(THEME_STORAGE_KEY) as ThemeId;
      if (saved && THEMES[saved]) return saved;
    } catch {}
    return 'obsidian';
  });

  const setTheme = useCallback((newTheme: ThemeId) => {
    setThemeState(newTheme);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, newTheme);
    } catch {}
  }, []);

  // A lapsed licence locks the theme. Keep its brightness and remember it for when Pro returns.
  const fallBackFromLockedTheme = useCallback(() => {
    try {
      localStorage.setItem(THEME_BEFORE_DOWNGRADE_KEY, theme);
    } catch {}
    setTheme(THEMES[theme].isDark ? 'obsidian' : 'latte');
  }, [theme, setTheme]);

  const restoreThemeBeforeDowngrade = useCallback(() => {
    try {
      const saved = localStorage.getItem(THEME_BEFORE_DOWNGRADE_KEY) as ThemeId | null;
      localStorage.removeItem(THEME_BEFORE_DOWNGRADE_KEY);
      if (saved && THEMES[saved]) setTheme(saved);
    } catch {}
  }, [setTheme]);

  const toggleLightDark = () => {
    const current = THEMES[theme];
    if (current.isDark) {
      setTheme('latte');
    } else {
      setTheme('obsidian');
    }
  };

  useEffect(() => {
    // Also update document root class
    const root = document.documentElement;
    Object.keys(THEMES).forEach(t => root.classList.remove(`theme-${t}`));
    root.classList.add(`theme-${theme}`);
  }, [theme]);

  return {
    theme,
    themeConfig: THEMES[theme],
    setTheme,
    fallBackFromLockedTheme,
    restoreThemeBeforeDowngrade,
    toggleLightDark,
    allThemes: Object.values(THEMES),
  };
}
