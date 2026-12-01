import { useSyncExternalStore } from "react";

export type Theme = "light" | "dark";
const KEY = "talkie-theme";
const listeners = new Set<() => void>();

function current(): Theme {
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

function toggleTheme(): void {
  const next: Theme = current() === "dark" ? "light" : "dark";
  document.documentElement.classList.toggle("dark", next === "dark");
  try {
    localStorage.setItem(KEY, next);
  } catch {
    // Private mode or blocked storage: the theme still applies to this page.
  }
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Dark by default; remembered per browser. index.html applies it before first paint. */
export function useTheme(): [Theme, () => void] {
  return [useSyncExternalStore(subscribe, current), toggleTheme];
}
