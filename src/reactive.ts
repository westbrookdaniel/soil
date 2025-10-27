type Cleanup = () => void;

interface Subscriber {
  run(): void;
}
interface Readable<T> {
  read(): T; // may throw Promise or Error for async
  subscribe(sub: Subscriber): void;
  unsubscribe(sub: Subscriber): void;
}

type AsyncState<T> =
  | { s: "value"; v: T }
  | { s: "pending"; p: Promise<T> }
  | { s: "error"; e: any };

class Effect implements Subscriber {
  private cleanups: Cleanup[] = [];
  private fn: () => void;
  constructor(fn: () => void) {
    this.fn = fn;
    this.run();
  }
  run() {
    this.cleanup();
    Reactive.active = this;
    try {
      this.fn();
    } finally {
      Reactive.active = null;
    }
  }
  addCleanup(fn: Cleanup) {
    this.cleanups.push(fn);
  }
  cleanup() {
    for (const c of this.cleanups) c();
    this.cleanups = [];
  }
}

namespace Reactive {
  export let active: Subscriber | Computed<any> | null = null;
}

function isPromise<T = any>(x: any): x is Promise<T> {
  return !!x && typeof x.then === "function";
}

/* Writable source signal */
class Source<T> implements Readable<T> {
  private subs = new Set<Subscriber>();
  private st: AsyncState<T>;
  private ver = 0;

  constructor(initial: T | Promise<T>) {
    // init as value, then set to trigger correct pending semantics if needed
    this.st = { s: "value", v: undefined as T };
    this.set(initial);
  }

  read(): T {
    const act = Reactive.active as any;
    if (act) {
      if (typeof act.addDep === "function") act.addDep(this);
      else this.subs.add(act as Subscriber);
    }
    const st = this.st;
    if (st.s === "value") return st.v;
    if (st.s === "error") throw st.e;
    throw st.p;
  }

  set(next: T | Promise<T>) {
    const cur = ++this.ver;
    if (isPromise(next)) {
      const p = next.then(
        (v) => {
          if (cur !== this.ver) return v;
          this.st = { s: "value", v };
          this.notify();
          return v;
        },
        (e) => {
          if (cur !== this.ver) return;
          this.st = { s: "error", e };
          this.notify();
          throw e;
        },
      );
      this.st = { s: "pending", p };
      this.notify();
    } else {
      this.st = { s: "value", v: next };
      this.notify();
    }
  }

  subscribe(sub: Subscriber) {
    this.subs.add(sub);
  }
  unsubscribe(sub: Subscriber) {
    this.subs.delete(sub);
  }
  private notify() {
    for (const s of [...this.subs]) s.run();
  }
}

/* Computed signal from a function. Auto tracks deps. Supports manual recompute(). */
class Computed<T> implements Readable<T>, Subscriber {
  private subs = new Set<Subscriber>();
  private deps = new Set<Readable<unknown>>();
  private compute: () => T | Promise<T>;
  private st: AsyncState<T> | null = null;
  private ver = 0;
  private scheduled = false;

  constructor(fn: () => T | Promise<T>) {
    this.compute = fn;
    this._runNow();
  }

  /* external manual refresh */
  recompute() {
    this.scheduleRun();
  }

  /* Subscriber interface - called by deps on change */
  run() {
    this.scheduleRun();
  }

  read(): T {
    const act = Reactive.active as any;
    if (act) {
      if (typeof act.addDep === "function") act.addDep(this);
      else this.subs.add(act as Subscriber);
    }
    const st = this.st!;
    if (st.s === "value") return st.v;
    if (st.s === "error") throw st.e;
    throw st.p;
  }

  addDep(dep: Readable<unknown>) {
    if (!this.deps.has(dep)) {
      this.deps.add(dep);
      dep.subscribe(this);
    }
  }

  subscribe(sub: Subscriber) {
    this.subs.add(sub);
  }
  unsubscribe(sub: Subscriber) {
    this.subs.delete(sub);
  }
  private notify() {
    for (const s of [...this.subs]) s.run();
  }

  private scheduleRun() {
    if (this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      this._runNow();
    });
  }

  private _runNow() {
    // unsubscribe from old deps
    for (const d of this.deps) d.unsubscribe(this);
    this.deps.clear();

    const prev = Reactive.active;
    Reactive.active = this;
    try {
      const cur = ++this.ver;
      const out = this.compute();
      if (isPromise(out)) {
        const p = out.then(
          (v) => {
            if (cur !== this.ver) return v;
            this.st = { s: "value", v };
            this.notify();
            return v;
          },
          (e) => {
            // if (cur !== this.ver) return; TODO this might be needed
            this.st = { s: "error", e };
            this.notify();
            throw e;
          },
        );
        this.st = { s: "pending", p };
        this.notify();
      } else {
        this.st = { s: "value", v: out };
        this.notify();
      }
    } finally {
      Reactive.active = prev;
    }
  }
}

/* Public API */

/* Overload 1: source signal - returns [getter, setter] */
export function createSignal<T>(
  initial: T | Promise<T>,
): [() => T, (v: T | Promise<T>) => void];

/* Overload 2: computed signal - returns [getter, recompute] */
export function createSignal<T>(
  compute: () => T | Promise<T>,
): [() => T, () => void];

export function createSignal<T>(arg: any): any {
  if (typeof arg === "function") {
    const comp = new Computed<T>(arg);
    const getter = () => comp.read();
    const recompute = () => comp.recompute();
    return [getter, recompute] as const;
  } else {
    const src = new Source<T>(arg);
    const getter = () => src.read();
    const setter = (v: T | Promise<T>) => src.set(v);
    return [getter, setter] as const;
  }
}

export function createEffect(fn: () => void): Effect {
  return new Effect(fn);
}
