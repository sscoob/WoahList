import { defineConfig, type Plugin } from "vite";
import preact from "@preact/preset-vite";
import { readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version: string };
const VERSION = pkg.version;
const BUILD = `${VERSION}-${Date.now().toString(36)}`;

function listFiles(dir: string, root = dir): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? listFiles(p, root) : [relative(root, p).replace(/\\/g, "/")];
  });
}

/** Writes sw.js (offline cache, network-first pages) and version.json (the update signal). */
function serviceWorker(): Plugin {
  let outDir = "dist";
  return {
    name: "woahlist-sw",
    apply: "build",
    configResolved(c) {
      outDir = c.build.outDir;
    },
    closeBundle() {
      const files = listFiles(outDir).filter(
        (f) =>
          f !== "sw.js" &&
          f !== "version.json" &&
          f !== "index.html" &&
          f !== "og.png" &&
          !f.endsWith(".map") &&
          (!f.endsWith(".woff2") || /latin-wght-normal/.test(f) && !/ext/.test(f)),
      );
      const template = readFileSync(new URL("./src/sw-template.js", import.meta.url), "utf8");
      const page = readFileSync(join(outDir, "index.html"), "utf8");
      const sw = template
        .replace("__BUILD__", () => JSON.stringify(BUILD))
        .replace("__ASSETS__", () => JSON.stringify(files))
        .replace("__PAGE__", () => JSON.stringify(page));
      writeFileSync(join(outDir, "sw.js"), sw);
      writeFileSync(join(outDir, "version.json"), JSON.stringify({ version: VERSION, build: BUILD }));
    },
  };
}

/** Asks for the main font right away instead of after the CSS has loaded. */
function fontFirst(): Plugin {
  return {
    name: "woahlist-font",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler(_html, { bundle }) {
        const font = Object.keys(bundle ?? {}).find((f) => f.includes("inter-latin-wght-normal"));
        if (!font) throw new Error("The main font is missing from the build");
        return [{ tag: "link", attrs: { rel: "preload", as: "font", type: "font/woff2", href: "/WoahList/" + font, crossorigin: "" }, injectTo: "head" }];
      },
    },
  };
}

export default defineConfig({
  base: "/WoahList/",
  plugins: [preact(), fontFirst(), serviceWorker()],
  define: {
    __APP_VERSION__: JSON.stringify(VERSION),
    __BUILD_ID__: JSON.stringify(BUILD),
  },
  build: {
    target: "es2022",
    assetsInlineLimit: 0,
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
  },
} as Parameters<typeof defineConfig>[0]);
