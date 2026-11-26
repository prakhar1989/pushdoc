import { createSignal } from "solid-js";

export type Theme = "light" | "dark";

export const THEME_COLORS: Record<Theme, string> = {
  light: "#faf9f5",
  dark: "#111110",
};

export function syncThemeColorMeta(theme: Theme) {
  if (typeof document === "undefined") return;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute("content", THEME_COLORS[theme]);
  }
  const colorScheme = document.querySelector('meta[name="color-scheme"]');
  if (colorScheme) {
    colorScheme.setAttribute("content", theme);
  }
}

function readInitialTheme(): Theme {
  if (typeof document === "undefined") return "light";
  const attr = document.documentElement.dataset.theme;
  if (attr === "dark" || attr === "light") return attr;
  return window.matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

const [themeSignal, setThemeSignal] = createSignal<Theme>(readInitialTheme());

export function useTheme() {
  function setTheme(next: Theme) {
    setThemeSignal(next);
    if (typeof document !== "undefined") {
      document.documentElement.dataset.theme = next;
      document.documentElement.classList.toggle("dark", next === "dark");
      syncThemeColorMeta(next);
    }
    try {
      localStorage.setItem("artifacts-theme", next);
    } catch {
      // ignore storage errors
    }
  }

  function toggleTheme() {
    setTheme(themeSignal() === "dark" ? "light" : "dark");
  }

  return {
    theme: themeSignal,
    setTheme,
    toggleTheme,
  };
}
