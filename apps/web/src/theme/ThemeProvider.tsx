import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";

/** Colour theme; applied as the `dark` class on `<html>`. */
export type Theme = "light" | "dark";
/** localStorage key for an explicit user choice; must match the inline script in index.html. */
const KEY = "pi.theme";

/** Current OS colour-scheme preference; defaults to light when matchMedia is unavailable. */
function systemTheme(): Theme {
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

/** Saved choice if any, otherwise the system preference. Ignores invalid saved values and blocked storage. */
export function initialTheme(): Theme {
  // localStorage can throw (privacy mode, disabled storage); fall through to the system theme.
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === "light" || saved === "dark") return saved;
  } catch {}
  return systemTheme();
}

/** Value exposed by the theme context. `setTheme` and `toggle` both persist the choice. */
interface ThemeCtx {
  theme: Theme;
  setTheme: (t: Theme) => void;
  toggle: () => void;
}

/** Theme context; `null` outside a provider so `useTheme` can fail loudly. */
const Ctx = createContext<ThemeCtx | null>(null);

/**
 * Owns the app theme: starts from the saved or system theme, mirrors it onto `<html class="dark">`,
 * tracks OS changes until the user picks a theme, and saves explicit choices to `pi.theme`.
 */
export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<Theme>(initialTheme);
  // True once a theme is saved; an explicit choice stops system-preference tracking.
  const [explicit, setExplicit] = useState(() => {
    try { return localStorage.getItem(KEY) !== null; } catch { return false; }
  });

  // Keep the root class in sync; index.html sets it before first paint to avoid a flash.
  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
  }, [theme]);

  // Follow system changes until the person picks a theme themselves.
  // The listener is removed on cleanup and when `explicit` flips to true.
  useEffect(() => {
    if (explicit) return;
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    const onChange = () => setThemeState(systemTheme());
    mq?.addEventListener("change", onChange);
    return () => mq?.removeEventListener("change", onChange);
  }, [explicit]);

  /** Apply a theme as an explicit user choice and persist it (storage errors are ignored). */
  const setTheme = useCallback((t: Theme) => {
    setThemeState(t);
    setExplicit(true);
    try { localStorage.setItem(KEY, t); } catch {}
  }, []);

  /** Flip between light and dark; recreated when `theme` changes so it never reads a stale value. */
  const toggle = useCallback(() => setTheme(theme === "dark" ? "light" : "dark"), [theme, setTheme]);

  return <Ctx.Provider value={{ theme, setTheme, toggle }}>{children}</Ctx.Provider>;
}

/**
 * Read the current theme and its setters.
 * @throws If called outside `<ThemeProvider>`.
 */
export function useTheme(): ThemeCtx {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useTheme must be used inside <ThemeProvider>");
  return ctx;
}
