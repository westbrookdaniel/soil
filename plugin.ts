import type { Plugin, IndexHtmlTransformResult } from "vite";

type Opts = {
  rendererIds?: (RegExp | string)[];
  include?: (RegExp | string)[];
  exclude?: (RegExp | string)[];
  clientId?: string; // virtual id
};

const VIRTUAL_ID = "/@hmr-plugin";

const toRE = (x: RegExp | string) =>
  typeof x === "string" ? new RegExp(x) : x;
const matches = (id: string, arr?: (RegExp | string)[]) =>
  !arr || arr.some((r) => toRE(r).test(id));
const excludes = (id: string, arr?: (RegExp | string)[]) =>
  arr && arr.some((r) => toRE(r).test(id));

export default function plugin(opts: Opts = {}): Plugin {
  const clientId = opts.clientId ?? VIRTUAL_ID;
  const rendererIds = opts.rendererIds ?? [/\/renderer\.(t|j)sx?$/];
  const include = opts.include ?? [/\.(t|j)sx?$/];
  const exclude = opts.exclude ?? [/node_modules/];

  return {
    name: "hmr-plugin",
    enforce: "pre",

    resolveId(id) {
      if (id === clientId) return id;
      return null;
    },

    load(id) {
      if (id !== clientId) return null;

      // The tiny client runtime
      return `
const mounts = new Set();
// record of modules that updated, not strictly required but can be useful
const dirtyMods = new Set();

function shallowClear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
}

function rerenderAll() {
  for (const m of mounts) {
    try {
      // m.spec can be a function component or a plain tree
      shallowClear(m.parent);
      // call through the wrapped render again with the original args
      m.render(m.spec, m.parent, null);
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error('[hmr] rerender error', e);
    }
  }
}

export function __wrapRender(originalRender, ownerModuleId) {
  return function wrappedRender(spec, parent, before) {
    const out = originalRender(spec, parent, before);
    mounts.add({ render: originalRender, spec, parent });
    return out;
  }
}

export function __markDirty(modId) {
  dirtyMods.add(modId);
}

if (import.meta.hot) {
  // accept broadcast from the dev server
  import.meta.hot.on('hmr:rerender', () => {
    rerenderAll();
  });
  // also accept direct accept calls from transformed modules
  import.meta.hot.accept((mods) => {
    rerenderAll();
  });
}

if (typeof window !== 'undefined') {
  // expose for debugging
  window.__HMR__ = {
    __wrapRender,
    __markDirty,
    rerenderAll,
    mounts,
  };
}
export default {};
`;
    },

    transformIndexHtml(html): IndexHtmlTransformResult {
      // inject client runtime early
      return {
        html,
        tags: [
          {
            tag: "script",
            attrs: { type: "module", src: clientId },
            injectTo: "head",
          },
        ],
      };
    },

    transform(code, id) {
      if (excludes(id, exclude)) return null;

      let out = code;
      let injectedImport = false;

      // 1) If this file looks like your renderer, wrap its exported `render`
      if (matches(id, rendererIds)) {
        // Try to detect a named export `render`
        // We will import the client and re-export a wrapped version
        const hasRenderExport =
          /\bexport\s+(?:function\s+render\b|const\s+render\b|let\s+render\b|var\s+render\b)/.test(
            code,
          ) || /\bexport\s+\{\s*render\s*(?:as\s+\w+)?\s*\}/.test(code);

        if (hasRenderExport) {
          // import client helpers
          out =
            `import { __wrapRender } from '${clientId}';\n` +
            out
              // wrap exported render function declaration s1
              .replace(
                /\bexport\s+function\s+render\s*\(([^)]*)\)\s*\{/,
                (m, args) =>
                  `export function render(${args}){\n/* wrapped render */\n`,
              )
              // ensure the binding is wrapped at the end of module if it is a variable export
              .replace(
                /\bexport\s+(const|let|var)\s+render\s*=\s*([^\n;]+);?/,
                (m, kind, init) =>
                  `let __orig_render = ${init};\nexport const render = __wrapRender(__orig_render, import.meta.url);`,
              );

          // If it's a function export, we need to wrap the call at end by redefining
          if (/\bexport\s+function\s+render\b/.test(out)) {
            // add footer to wrap it
            out += `\n;render = __wrapRender(render, import.meta.url);\n`;
          }

          injectedImport = true;
        }
      }

      // 2) Auto-accept HMR in source modules to avoid full reload
      if (matches(id, include)) {
        if (!injectedImport) {
          out = `import { __markDirty } from '${clientId}';\n` + out;
        } else {
          out = out.replace(
            `import { __wrapRender } from '${clientId}';`,
            `import { __wrapRender, __markDirty } from '${clientId}';`,
          );
        }

        // add a uniform accept footer
        out += `
if (import.meta.hot) {
  import.meta.hot.accept(() => {
    try { __markDirty(import.meta.url); } catch {}
    import.meta.hot.send && import.meta.hot.send('hmr:rerender');
  });
}
`;
      }

      return out === code ? null : out;
    },

    handleHotUpdate(ctx) {
      // Broadcast a re-render request to clients
      ctx.server.ws.send({
        type: "custom",
        event: "hmr:rerender",
        data: {},
      });
      // let Vite continue normal HMR graph handling
      return;
    },
  };
}
