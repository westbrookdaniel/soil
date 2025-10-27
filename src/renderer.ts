import { createEffect } from "./reactive";

// Public node types
export type NodeSpec =
  | string
  | number
  | null
  | false
  | (() => NodeSpec) // sync call that may throw Promise or Error
  | FragmentSpec
  | PortalSpec
  | SuspenseSpec
  | ErrorBoundarySpec
  | ElementSpec
  | ComponentFn;

export type ComponentFn = () => NodeSpec;

export type ElementSpec = {
  tag: string;
  key?: string | number;
  children?: NodeSpec[];

  onMount?: (el: Element, onCleanup: (fn: () => void) => void) => void;
  onUpdate?: (el: Element) => void;
  onCleanup?: () => void;

  // inline attributes, styles, events, etc.
  [prop: string]: any;
};

export type FragmentSpec = {
  children: NodeSpec[];
  onMount?: (
    range: { start: Comment; end: Comment },
    onCleanup: (fn: () => void) => void,
  ) => void;
  onUpdate?: (range: { start: Comment; end: Comment }) => void;
  onCleanup?: () => void;
};

export type PortalSpec = {
  portal: Element | string;
  children: NodeSpec[];
  onMount?: (placeholder: Comment, onCleanup: (fn: () => void) => void) => void;
  onUpdate?: (placeholder: Comment) => void;
  onCleanup?: () => void;
};

export type SuspenseSpec = {
  Suspense: true;
  fallback: NodeSpec;
  children: NodeSpec[];
};

export type ErrorBoundarySpec = {
  ErrorBoundary: true;
  fallback: ((err: any) => NodeSpec) | NodeSpec;
  children: NodeSpec[];
};

// Internal cleanup infra
type CleanupFn = () => void;
const nodeCleanups = new WeakMap<Node, Set<CleanupFn>>();
const updateHandlers = new WeakMap<Element | Comment, Set<() => void>>();
const updateQueue = new Set<() => void>();

let observerStarted = false;
function ensureObserver() {
  if (observerStarted) return;
  observerStarted = true;
  const mo = new MutationObserver((muts) => {
    for (const m of muts) {
      m.removedNodes.forEach((n) => runCleanupsDeep(n));
    }
  });
  mo.observe(document.documentElement, { childList: true, subtree: true });
}

function addCleanup(node: Node, fn: CleanupFn) {
  let set = nodeCleanups.get(node);
  if (!set) {
    set = new Set();
    nodeCleanups.set(node, set);
  }
  set.add(fn);
  ensureObserver();
}

function runCleanups(node: Node) {
  const set = nodeCleanups.get(node);
  if (!set) return;
  for (const fn of set) {
    try {
      fn();
    } catch {}
  }
  set.clear();
}

function runCleanupsDeep(node: Node) {
  runCleanups(node);
  for (let c = node.firstChild; c; c = c.nextSibling) runCleanupsDeep(c);
}

function onCleanupRegistrar(node: Node) {
  return (fn: CleanupFn) => addCleanup(node, fn);
}

function addUpdateTarget(target: Element | Comment, cb: () => void) {
  let set = updateHandlers.get(target);
  if (!set) {
    set = new Set();
    updateHandlers.set(target, set);
  }
  set.add(cb);
}

function emitUpdate(target: Element | Comment) {
  const set = updateHandlers.get(target);
  if (!set || set.size === 0) return;
  for (const cb of set) updateQueue.add(cb);
  queueMicrotask(() => {
    for (const cb of updateQueue) cb();
    updateQueue.clear();
  });
}

// Helpers
type Ctx = { suspense?: SuspenseBoundary; error?: ErrorBoundary };

function isPromise(x: any): x is Promise<any> {
  return !!x && typeof x.then === "function";
}

function clearBetween(start: Comment, end: Comment) {
  let n = start.nextSibling;
  while (n && n !== end) {
    const next = n.nextSibling;
    n.parentNode?.removeChild(n);
    n = next;
  }
}

function booleanAttr(el: Element, name: string, value: any) {
  // HTML boolean attributes reflect presence
  if (value && value !== false && value !== "false" && value !== "0")
    el.setAttribute(name, "");
  else el.removeAttribute(name);
}

function setAttr(el: Element, name: string, value: any) {
  // small boolean convenience
  const isBoolean =
    name === "disabled" ||
    name === "checked" ||
    name === "readonly" ||
    name === "required" ||
    name === "hidden" ||
    name === "open";
  if (isBoolean) return booleanAttr(el, name, value);
  if (value == null || value === false) el.removeAttribute(name);
  else el.setAttribute(name, String(value));
}

function reconcileList(
  parent: Node,
  start: Comment,
  end: Comment,
  newItems: NodeSpec[],
  keyFn: (v: NodeSpec, i: number) => any,
  ctx: Ctx,
) {
  const existing: Map<any, Node> = new Map();
  let n = start.nextSibling;
  while (n && n !== end) {
    const k = (n as any).__key;
    if (k != null) existing.set(k, n);
    n = n.nextSibling;
  }

  let marker: Node = end;
  for (let i = newItems.length - 1; i >= 0; i--) {
    const item = newItems[i];
    const key = keyFn(item, i);
    const node = existing.get(key);
    if (node) {
      if (node.nextSibling !== marker) parent.insertBefore(node, marker);
      marker = node;
      existing.delete(key);
    } else {
      const newNode = renderNode(item, parent, marker, ctx.suspense, ctx.error);
      if (newNode) (newNode as any).__key = key;
      marker = newNode ?? marker;
    }
  }
  for (const leftover of existing.values())
    leftover.parentNode?.removeChild(leftover);
}

function renderChildren(
  list: NodeSpec[] | undefined,
  parent: Node,
  before: Node | null,
  ctx: Ctx,
) {
  (list ?? []).forEach((child) =>
    renderNode(child, parent, before, ctx.suspense, ctx.error),
  );
}

// Suspense and Error boundaries

class SuspenseBoundary {
  start: Comment;
  end: Comment;
  parent: Node;
  fallback: NodeSpec;
  pending = new Set<Promise<any>>();
  active = false;
  rerun: () => void;

  constructor(
    parent: Node,
    before: Node | null,
    fallback: NodeSpec,
    rerun: () => void,
  ) {
    this.parent = parent;
    this.fallback = fallback;
    this.start = document.createComment("suspense-start");
    this.end = document.createComment("suspense-end");
    parent.insertBefore(this.start, before);
    parent.insertBefore(this.end, before);
    this.rerun = rerun;

    addCleanup(this.start, () => {
      this.pending.clear();
      clearBetween(this.start, this.end);
    });
  }

  capture(p: Promise<any>) {
    if (!this.pending.has(p)) {
      this.pending.add(p);
      p.finally(() => {
        this.pending.delete(p);
        if (this.pending.size === 0) {
          this.rerun();
        }
      });
    }
    if (!this.active) {
      this.active = true;
      clearBetween(this.start, this.end);
      renderNode(this.fallback, this.parent, this.end, this, undefined);
    }
  }
}

class ErrorBoundary {
  start: Comment;
  end: Comment;
  parent: Node;
  fallback: ErrorBoundarySpec["fallback"];
  error: any = null;

  constructor(
    parent: Node,
    before: Node | null,
    fallback: ErrorBoundarySpec["fallback"],
  ) {
    this.parent = parent;
    this.fallback = fallback;
    this.start = document.createComment("error-start");
    this.end = document.createComment("error-end");
    parent.insertBefore(this.start, before);
    parent.insertBefore(this.end, before);

    addCleanup(this.start, () => {
      this.error = null;
      clearBetween(this.start, this.end);
    });
  }

  capture(err: any) {
    if (this.error !== err) {
      this.error = err;
      clearBetween(this.start, this.end);
      const node =
        typeof this.fallback === "function" &&
        (this.fallback as Function).length > 0
          ? (this.fallback as any)(err)
          : this.fallback;
      renderNode(node, this.parent, this.end, undefined, this);
    }
  }

  reset() {
    if (this.error != null) {
      this.error = null;
      clearBetween(this.start, this.end);
    }
  }
}

// Public entry
export function render(spec: NodeSpec, parent: Node, before?: Node | null) {
  return renderNode(spec, parent, before ?? null, undefined, undefined);
}

// Core render that is aware of async throws and boundaries, with cleanup
function renderNode(
  spec: NodeSpec,
  parent: Node,
  before: Node | null,
  suspense?: SuspenseBoundary,
  error?: ErrorBoundary,
): Node | null {
  if (spec == null || spec === false) return null;

  // dynamic node: a function that returns NodeSpec, may throw Promise or Error
  if (typeof spec === "function") {
    const start = document.createComment("dyn-start");
    const end = document.createComment("dyn-end");
    parent.insertBefore(start, before);
    parent.insertBefore(end, before);

    const eff = createEffect(() => {
      try {
        const val = (spec as any)(); // may throw
        if (suspense) suspense.active = false;
        if (error) error.reset();

        if (Array.isArray(val)) {
          reconcileList(
            parent,
            start,
            end,
            val,
            (x, i) =>
              typeof x === "object" && x && "key" in x ? (x as any).key : i,
            { suspense, error },
          );
        } else {
          clearBetween(start, end);
          renderNode(val, parent, end, suspense, error);
        }
      } catch (e: any) {
        clearBetween(start, end);
        if (isPromise(e)) {
          if (suspense) {
            suspense.capture(e);
          } else {
            e.finally(() => eff.run());
          }
        } else {
          if (error) error.capture(e);
          else throw e;
        }
      }
    });

    // cleanup for this region
    addCleanup(start, () => {
      eff.cleanup();
      clearBetween(start, end);
      start.parentNode && start.parentNode.removeChild(start);
      end.parentNode && end.parentNode.removeChild(end);
    });

    return start;
  }

  // primitives
  if (typeof spec === "string" || typeof spec === "number") {
    const t = document.createTextNode(String(spec));
    parent.insertBefore(t, before);
    // not adding cleanup set for text; parent removal handles it
    return t;
  }

  // component function
  if (typeof (spec as any) === "function") {
    return renderNode((spec as ComponentFn)(), parent, before, suspense, error);
  }

  // fragment
  if (
    !("tag" in spec) &&
    "children" in spec &&
    !("portal" in spec) &&
    !("Suspense" in spec) &&
    !("ErrorBoundary" in spec)
  ) {
    const start = document.createComment("frag-start");
    const end = document.createComment("frag-end");
    parent.insertBefore(start, before);
    parent.insertBefore(end, before);

    // lifecycle
    spec.onMount?.({ start, end }, onCleanupRegistrar(start));
    if (spec.onUpdate)
      addUpdateTarget(start, () => spec.onUpdate!({ start, end }));
    if (spec.onCleanup) addCleanup(start, spec.onCleanup);

    renderChildren(spec.children, parent, end, { suspense, error });

    // cleanup for fragment region
    addCleanup(start, () => {
      clearBetween(start, end);
      start.parentNode && start.parentNode.removeChild(start);
      end.parentNode && end.parentNode.removeChild(end);
    });

    return start;
  }

  // portal
  if (!("tag" in spec) && "portal" in spec) {
    const target =
      typeof spec.portal === "string"
        ? (document.querySelector(spec.portal) as Element | null)
        : spec.portal;
    if (!target)
      throw new Error(`Portal target ${String(spec.portal)} not found`);
    const ph = document.createComment("portal");
    parent.insertBefore(ph, before);

    // lifecycle
    spec.onMount?.(ph, onCleanupRegistrar(ph));
    if (spec.onUpdate) addUpdateTarget(ph, () => spec.onUpdate!(ph));
    if (spec.onCleanup) addCleanup(ph, spec.onCleanup);

    renderChildren(spec.children, target, null, { suspense, error });

    // cleanup for portal placeholder
    addCleanup(ph, () => {
      ph.parentNode && ph.parentNode.removeChild(ph);
      // children inside portal live under target and will be cleaned by observer when removed
    });

    return ph;
  }

  // suspense
  if ("Suspense" in spec) {
    let trigger!: () => void;
    const boundary = new SuspenseBoundary(parent, before, spec.fallback, () =>
      trigger(),
    );
    const eff = createEffect(() => {
      try {
        boundary.active = false;
        clearBetween(boundary.start, boundary.end);
        renderChildren(spec.children, parent, boundary.end, {
          suspense: boundary,
          error,
        });
      } catch (e: any) {
        if (isPromise(e)) boundary.capture(e);
        else if (error) error.capture(e);
        else throw e;
      }
    });
    trigger = () => eff.run();

    // cleanup for suspense boundary
    addCleanup(boundary.start, () => {
      eff.cleanup();
      clearBetween(boundary.start, boundary.end);
      boundary.start.parentNode &&
        boundary.start.parentNode.removeChild(boundary.start);
      boundary.end.parentNode &&
        boundary.end.parentNode.removeChild(boundary.end);
      boundary.pending.clear();
    });

    return boundary.start;
  }

  // error boundary
  if ("ErrorBoundary" in spec) {
    const boundary = new ErrorBoundary(parent, before, spec.fallback);
    try {
      renderChildren(spec.children, parent, boundary.end, {
        suspense,
        error: boundary,
      });
    } catch (e) {
      boundary.capture(e);
    }

    addCleanup(boundary.start, () => {
      clearBetween(boundary.start, boundary.end);
      boundary.start.parentNode &&
        boundary.start.parentNode.removeChild(boundary.start);
      boundary.end.parentNode &&
        boundary.end.parentNode.removeChild(boundary.end);
      boundary.error = null;
    });

    return boundary.start;
  }

  // element
  const el = document.createElement(spec.tag);
  const children = spec.children ?? [];

  // lifecycle hookups
  if (spec.onMount)
    queueMicrotask(() => {
      if (el.isConnected) spec.onMount!(el, onCleanupRegistrar(el));
    });
  if (spec.onCleanup) addCleanup(el, spec.onCleanup);
  if (spec.onUpdate) addUpdateTarget(el, () => spec.onUpdate!(el));

  // attributes, styles, events
  for (const [key, val] of Object.entries(spec)) {
    if (
      key === "tag" ||
      key === "children" ||
      key === "key" ||
      key.startsWith("onM") ||
      key === "onUpdate"
    )
      continue;

    if (key.startsWith("on") && typeof val === "function") {
      el.addEventListener(key.slice(2).toLowerCase(), val as EventListener);
      // listener will be GCed with el, no explicit cleanup needed
      continue;
    }

    if (key === "style" && typeof val === "object" && val != null) {
      for (const [sk, sv] of Object.entries(val)) {
        if (typeof sv === "function" && sv.length === 0) {
          const eff = createEffect(() => {
            try {
              const v = (sv as any)(); // may throw
              if (v == null || v === false) el.style.removeProperty(sk);
              else el.style.setProperty(sk, String(v));
              spec.onUpdate && emitUpdate(el);
            } catch (e: any) {
              if (isPromise(e) && suspense) suspense.capture(e);
              else if (!isPromise(e) && error) error.capture(e);
            }
          });
          addCleanup(el, () => eff.cleanup());
        } else if (sv != null) {
          el.style.setProperty(sk, String(sv));
        }
      }
      continue;
    }

    if (typeof val === "function" && val.length === 0) {
      const eff = createEffect(() => {
        try {
          const v = (val as any)(); // may throw
          setAttr(el, key, v);
          spec.onUpdate && emitUpdate(el);
        } catch (e: any) {
          if (isPromise(e) && suspense) suspense.capture(e);
          else if (!isPromise(e) && error) error.capture(e);
        }
      });
      addCleanup(el, () => eff.cleanup());
    } else if (val != null && val !== false) {
      setAttr(el, key, val);
    }
  }

  // children
  renderChildren(children, el, null, { suspense, error });

  // insert and register cleanup to remove element
  parent.insertBefore(el, before);
  addCleanup(el, () => {
    el.parentNode && el.parentNode.removeChild(el);
  });

  return el;
}
