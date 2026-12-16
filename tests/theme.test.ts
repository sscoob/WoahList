import { afterEach, describe, expect, it, vi } from "vitest";
import { applyTheme, resolveTheme, THEME_COLORS, watchSystemTheme, type ThemePref } from "../src/core/theme";

function mockDom(prefersLight = false) {
  const dataset: Record<string, string> = {};
  const themeMeta = { content: "#0a0a0c", setAttribute: vi.fn((_: string, v: string) => { themeMeta.content = v; }) };
  const schemeMeta = { content: "dark", setAttribute: vi.fn((_: string, v: string) => { schemeMeta.content = v; }) };
  const listeners = new Set<() => void>();
  const mql = {
    matches: prefersLight,
    addEventListener: vi.fn((_ev: string, fn: () => void) => listeners.add(fn)),
    removeEventListener: vi.fn((_ev: string, fn: () => void) => listeners.delete(fn)),
    trigger(nextLight: boolean) {
      mql.matches = nextLight;
      for (const fn of [...listeners]) fn();
    },
  };
  vi.stubGlobal("document", {
    documentElement: { dataset },
    querySelector: vi.fn((sel: string) => {
      if (sel === 'meta[name="theme-color"]') return themeMeta;
      if (sel === 'meta[name="color-scheme"]') return schemeMeta;
      return null;
    }),
  });
  vi.stubGlobal("matchMedia", vi.fn(() => mql));
  return { dataset, themeMeta, schemeMeta, mql };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("resolveTheme", () => {
  it("keeps explicit dark and light preferences regardless of system setting", () => {
    expect(resolveTheme("dark", false)).toBe("dark");
    expect(resolveTheme("dark", true)).toBe("dark");
    expect(resolveTheme("light", false)).toBe("light");
    expect(resolveTheme("light", true)).toBe("light");
  });

  it("follows prefersLight when preference is system", () => {
    expect(resolveTheme("system", false)).toBe("dark");
    expect(resolveTheme("system", true)).toBe("light");
  });

  it("falls back to dark for missing or unrecognized values", () => {
    expect(resolveTheme(undefined, true)).toBe("dark");
    expect(resolveTheme("sepia" as ThemePref, true)).toBe("dark");
  });
});

describe("applyTheme", () => {
  it("sets dataset.theme and meta theme-color for light and dark", () => {
    const { dataset, themeMeta, schemeMeta } = mockDom(false);

    expect(applyTheme("light")).toBe("light");
    expect(dataset.theme).toBe("light");
    expect(themeMeta.setAttribute).toHaveBeenCalledWith("content", THEME_COLORS.light);
    expect(themeMeta.content).toBe("#f6f6f7");
    expect(schemeMeta.content).toBe("light");

    expect(applyTheme("dark")).toBe("dark");
    expect(dataset.theme).toBe("dark");
    expect(themeMeta.setAttribute).toHaveBeenCalledWith("content", THEME_COLORS.dark);
    expect(themeMeta.content).toBe("#0a0a0c");
    expect(schemeMeta.content).toBe("dark");
  });

  it("resolves system theme using matchMedia and defaults to dark", () => {
    const { dataset, themeMeta } = mockDom(true);
    expect(applyTheme("system")).toBe("light");
    expect(dataset.theme).toBe("light");
    expect(themeMeta.content).toBe("#f6f6f7");

    mockDom(false);
    expect(applyTheme()).toBe("dark");
  });
});

describe("watchSystemTheme", () => {
  it("re-applies theme on system change only when pref is system and cleans up on stop", () => {
    const { dataset, themeMeta, mql } = mockDom(false);
    let pref: ThemePref = "dark";
    const stop = watchSystemTheme(() => pref);

    mql.trigger(true);
    expect(dataset.theme).toBeUndefined();

    pref = "system";
    mql.trigger(true);
    expect(dataset.theme).toBe("light");
    expect(themeMeta.content).toBe("#f6f6f7");

    mql.trigger(false);
    expect(dataset.theme).toBe("dark");
    expect(themeMeta.content).toBe("#0a0a0c");

    stop();
    mql.trigger(true);
    expect(dataset.theme).toBe("dark");
  });
});
