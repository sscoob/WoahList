export type ThemePref = "dark" | "light" | "system";

export const THEME_COLORS: Record<"dark" | "light", string> = {
  dark: "#0a0a0c",
  light: "#f6f6f7",
};

export function resolveTheme(pref: ThemePref | undefined, prefersLight: boolean): "dark" | "light" {
  if (pref === "light") return "light";
  if (pref === "system") return prefersLight ? "light" : "dark";
  return "dark";
}

function systemPrefersLight(): boolean {
  try {
    return typeof matchMedia === "function" && !!matchMedia("(prefers-color-scheme: light)")?.matches;
  } catch {
    return false;
  }
}

export function applyTheme(pref: ThemePref = "dark"): "dark" | "light" {
  const resolved = resolveTheme(pref, systemPrefersLight());
  if (typeof document !== "undefined") {
    if (document.documentElement?.dataset) document.documentElement.dataset.theme = resolved;
    const themeMeta = document.querySelector?.('meta[name="theme-color"]') as HTMLMetaElement | null | undefined;
    if (themeMeta) {
      const color = THEME_COLORS[resolved];
      if (typeof themeMeta.setAttribute === "function") themeMeta.setAttribute("content", color);
      else themeMeta.content = color;
    }
    const schemeMeta = document.querySelector?.('meta[name="color-scheme"]') as HTMLMetaElement | null | undefined;
    if (schemeMeta) {
      if (typeof schemeMeta.setAttribute === "function") schemeMeta.setAttribute("content", resolved);
      else schemeMeta.content = resolved;
    }
  }
  return resolved;
}

export function watchSystemTheme(getPref: () => ThemePref): () => void {
  if (typeof matchMedia !== "function") return () => {};
  const mql = matchMedia("(prefers-color-scheme: light)");
  if (!mql) return () => {};
  const onChange = () => {
    if (getPref() === "system") applyTheme("system");
  };
  if (typeof mql.addEventListener === "function") {
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener?.("change", onChange);
  }
  if (typeof mql.addListener === "function") {
    mql.addListener(onChange);
    return () => mql.removeListener?.(onChange);
  }
  return () => {};
}

/** "Less motion" from Settings. CSS follows the attribute, code asks reduceMotion(). */
export function applyCalm(calm = false) {
  if (typeof document === "undefined" || !document.documentElement?.dataset) return;
  if (calm) document.documentElement.dataset.calm = "1";
  else delete document.documentElement.dataset.calm;
}
