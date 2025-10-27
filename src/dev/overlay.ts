/*
  Debug overlay for the JSON reactive renderer.

  Features:
  - Flash highlight for nodes updated this frame
  - Outlines around elements and comment-anchored regions
  - Marks Suspense and Error boundaries, fragments, dynamic regions, portals
  - Small toolbar to toggle options and slow-mo updates

  Zero coupling with renderer:
  - Uses a MutationObserver to infer updates and region markers
  - Region markers are the comment node values the renderer already uses
*/

export type OverlayOptions = {
  showOutlines?: boolean;
  flashUpdates?: boolean;
  flashMs?: number;
  markAnchors?: boolean;
  slowMoMs?: number; // adds a small delay on DOM mutations to visualize change
};

type RegionType = "dyn" | "frag" | "suspense" | "error" | "portal";

const REGION_START_TAGS: Record<string, RegionType> = {
  "dyn-start": "dyn",
  "frag-start": "frag",
  "suspense-start": "suspense",
  "error-start": "error",
  portal: "portal",
};
const REGION_END_TAGS: Record<string, RegionType> = {
  "dyn-end": "dyn",
  "frag-end": "frag",
  "suspense-end": "suspense",
  "error-end": "error",
};

export function installDevOverlay(opts: OverlayOptions = {}) {
  const state = {
    showOutlines: !!opts.showOutlines,
    flashUpdates: opts.flashUpdates !== false,
    flashMs: opts.flashMs ?? 350,
    markAnchors: !!opts.markAnchors,
    slowMoMs: opts.slowMoMs ?? 0,
  };

  const rootOverlay = document.createElement("div");
  rootOverlay.style.position = "fixed";
  rootOverlay.style.left = "0";
  rootOverlay.style.top = "0";
  rootOverlay.style.width = "100%";
  rootOverlay.style.height = "100%";
  rootOverlay.style.pointerEvents = "none";
  rootOverlay.style.zIndex = "2147483646";
  rootOverlay.style.mixBlendMode = "normal";
  document.documentElement.appendChild(rootOverlay);

  const style = document.createElement("style");
  style.textContent = `
  .jrdbg-flash {
    box-shadow: 0 0 0 2px #7aa2ff, 0 0 12px #7aa2ff;
    transition: box-shadow .2s ease;
  }
  .jrdbg-outline {
    outline: 1px dashed rgba(170,200,255,.8);
    outline-offset: 2px;
  }
  .jrdbg-anch {
    position: absolute;
    transform: translate(-50%, -100%);
    padding: 1px 4px;
    font: 11px/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    color: #0b1220;
    background: #a2c3ff;
    border-radius: 4px;
    border: 1px solid #5b7dd6;
    pointer-events: none;
  }
  .jrdbg-toolbar {
    position: fixed; right: 12px; bottom: 12px; z-index: 2147483647;
    background: #0f1422; color: #cfe0ff; border: 1px solid #223056; border-radius: 10px;
    box-shadow: 0 3px 18px rgba(0,0,0,.45); padding: 8px 10px; font-size: 12px;
  }
  .jrdbg-toolbar label { display:flex; align-items:center; gap:6px; margin: 5px 0; }
  .jrdbg-toolbar input[type="number"] { width: 70px; background:#0c1220; border:1px solid #1f2e55; color:#dbe6ff; border-radius:6px; padding:2px 6px; }
  .jrdbg-toolbar button { background:#3159c7; border:none; color:#fff; border-radius:8px; padding:6px 10px; cursor:pointer; }
  `;
  document.documentElement.appendChild(style);

  const toolbar = document.createElement("div");
  toolbar.className = "jrdbg-toolbar";
  toolbar.innerHTML = `
    <div style="font-weight:600; margin-bottom:6px">Dev Overlay</div>
    <label><input type="checkbox" id="jr-show" ${state.showOutlines ? "checked" : ""}/> Show outlines</label>
    <label><input type="checkbox" id="jr-flash" ${state.flashUpdates ? "checked" : ""}/> Flash updates</label>
    <label><input type="checkbox" id="jr-anchors" ${state.markAnchors ? "checked" : ""}/> Mark anchors</label>
    <label>Slow-mo (ms) <input type="number" id="jr-slow" min="0" step="50" value="${state.slowMoMs}"/></label>
    <div style="display:flex; gap:6px; margin-top:6px;">
      <button id="jr-clear">Clear flashes</button>
      <button id="jr-hide">Hide overlay</button>
    </div>
  `;
  document.documentElement.appendChild(toolbar);

  const $ = <T extends HTMLElement>(sel: string) =>
    toolbar.querySelector(sel) as T;
  $("#jr-show").addEventListener(
    "change",
    (e: any) => (state.showOutlines = e.target.checked),
  );
  $("#jr-flash").addEventListener(
    "change",
    (e: any) => (state.flashUpdates = e.target.checked),
  );
  $("#jr-anchors").addEventListener("change", (e: any) => {
    state.markAnchors = e.target.checked;
    redrawAnchors();
  });
  $("#jr-slow").addEventListener(
    "change",
    (e: any) => (state.slowMoMs = parseInt(e.target.value, 10) || 0),
  );
  $("#jr-clear").addEventListener("click", () => {
    document
      .querySelectorAll(".jrdbg-flash")
      .forEach((n) => n.classList.remove("jrdbg-flash"));
  });
  $("#jr-hide").addEventListener("click", () => {
    rootOverlay.style.display = "none";
    toolbar.style.display = "none";
  });

  // Track anchors
  const anchorBadges = new WeakMap<Comment, HTMLElement>();
  function redrawAnchors() {
    // Clear all
    rootOverlay.innerHTML = "";
    if (!state.markAnchors) return;

    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_COMMENT,
    );
    let c: Comment | null;
    while ((c = walker.nextNode() as Comment | null)) {
      const type =
        REGION_START_TAGS[c.nodeValue || ""] ||
        REGION_END_TAGS[c.nodeValue || ""];
      if (!type) continue;
      // Position a badge near the comment
      const r = rangeAround(c);
      if (!r) continue;
      const badge = document.createElement("div");
      badge.className = "jrdbg-anch";
      badge.textContent = c.nodeValue || "";
      badge.style.left = r.left + "px";
      badge.style.top = r.top - 6 + "px";
      rootOverlay.appendChild(badge);
      anchorBadges.set(c, badge);
    }
  }

  // Compute a small box around a comment node
  function rangeAround(node: Comment) {
    const rng = document.createRange();
    try {
      rng.setStart(node, 0);
      rng.setEnd(node, 0);
      const rects = rng.getClientRects();
      if (rects.length) {
        return rects[0];
      } else {
        // Try using parent element position
        const el = node.parentElement;
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return {
          left: r.left + r.width / 2,
          top: r.top,
          width: 0,
          height: 0,
        } as DOMRect;
      }
    } catch {
      return null;
    } finally {
      rng.detach();
    }
  }

  // Flash an element briefly
  const flashSet = new WeakSet<Element>();
  function flash(el: Element) {
    if (!state.flashUpdates) return;
    if (flashSet.has(el)) return;
    flashSet.add(el);
    el.classList.add("jrdbg-flash");
    setTimeout(() => {
      el.classList.remove("jrdbg-flash");
      flashSet.delete(el);
    }, state.flashMs);
  }

  // Toggle outline class
  const outlined = new WeakSet<Element>();
  function outline(el: Element) {
    if (!state.showOutlines) return;
    if (outlined.has(el)) return;
    outlined.add(el);
    el.classList.add("jrdbg-outline");
    // remove after some time to avoid permanent clutter
    setTimeout(() => {
      el.classList.remove("jrdbg-outline");
      outlined.delete(el);
    }, 1000);
  }

  // Mutation observer to detect updates
  const mo = new MutationObserver(async (muts) => {
    if (state.slowMoMs)
      await new Promise((res) => setTimeout(res, state.slowMoMs));

    const seen = new Set<Element>();

    for (const m of muts) {
      if (m.type === "childList") {
        m.addedNodes.forEach((n) => {
          const e = n.nodeType === 1 ? (n as Element) : n.parentElement;
          if (e && !seen.has(e)) {
            seen.add(e);
            flash(e);
            outline(e);
          }
        });
        // Anchors may have changed
        if (state.markAnchors) redrawAnchors();
      } else if (m.type === "attributes") {
        const e = m.target as Element;
        if (!seen.has(e)) {
          seen.add(e);
          flash(e);
          outline(e);
        }
      } else if (m.type === "characterData") {
        const e = (m.target as CharacterData).parentElement;
        if (e && !seen.has(e)) {
          seen.add(e);
          flash(e);
          outline(e);
        }
      }
    }
  });

  mo.observe(document.body, {
    childList: true,
    attributes: true,
    characterData: true,
    subtree: true,
    attributeFilter: undefined,
  });

  // initial draw
  redrawAnchors();

  // expose for debug
  (window as any).__JRDBG__ = { opts: state, redrawAnchors };
}
