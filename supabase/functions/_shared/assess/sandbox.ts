/**
 * The sandbox every DKS Technologies assessment runs candidate code in.
 *
 * Candidate code is untrusted. It never runs as JavaScript of this process: it
 * is evaluated inside QuickJS compiled to WebAssembly, with a memory cap, a
 * stack cap and a deadline on every evaluation. The only capabilities it gets
 * are the simulated commands each assessment's harness passes in, exposed
 * through one host function whose arguments and results cross the boundary as
 * JSON strings. The simulated systems and the expected answers stay on this side.
 *
 * This file holds no checks or answers; those live in each assessment's private harness.
 */
import {
  newQuickJSWASMModuleFromVariant,
  newVariant,
  shouldInterruptAfterDeadline,
  type QuickJSContext,
  type QuickJSRuntime,
  type QuickJSWASMModule,
} from "npm:quickjs-emscripten-core@0.32.0";
import variant from "npm:@jitl/quickjs-singlefile-mjs-release-sync@0.32.0";

export type { QuickJSRuntime };

export const LIMITS = {
  memoryBytes: 32 * 1024 * 1024,
  stackBytes: 512 * 1024,
  perCallMs: 250,
  seedMs: 700,
  runBudgetMs: 1200,
  codeChars: 20000,
  argChars: 64 * 1024,
  logLines: 40,
  logLineChars: 240,
  maxRows: 5000,
};

export type CheckResult = {
  id: string;
  title: string;
  passed: boolean;
  expected: string;
  actual: string;
  notes: string[];
  logs: string[];
  probes?: { late: number | null; missing: number | null; baseline: number; target: number; records: number };
};

/**
 * The WebAssembly heap QuickJS runs in, in 64 KiB pages: 16 MiB to start, never
 * more than 64 MiB. QuickJS's own byte limit undercounts what some allocation
 * patterns take from this heap (growing arrays fragment it badly), so the heap
 * is capped as well: a candidate's code hits "out of memory" here instead of
 * taking the whole function past its memory limit.
 */
const HEAP_PAGES = { initial: 256, maximum: 1024 };
/** A run that grew the heap past this, or broke the module, gets a fresh module for the next run. */
const RECYCLE_HEAP_BYTES = 32 * 1024 * 1024;

export type Sandbox = { mod: Promise<QuickJSWASMModule>; memory: WebAssembly.Memory; broken: boolean };
let current: Sandbox | null = null;
export function sandbox(): Sandbox {
  if (!current) {
    const memory = new WebAssembly.Memory(HEAP_PAGES);
    current = { mod: newQuickJSWASMModuleFromVariant(newVariant(variant, { wasmMemory: memory })), memory, broken: false };
  }
  return current;
}
export function recycleIfSpent(box: Sandbox) {
  if (current === box && (box.broken || box.memory.buffer.byteLength > RECYCLE_HEAP_BYTES)) current = null;
}

export class StoreError extends Error {
  constructor(name: string, message: string) {
    super(message);
    this.name = name;
  }
}

export type Ops = Record<string, (args: unknown[]) => unknown>;

/** Wall-clock budget for one whole run, so a candidate's infinite loop costs at most this much in total. */
export class Budget {
  private endsAt: number;
  constructor(ms: number) { this.endsAt = Date.now() + ms; }
  slice(ms: number): number { return Math.max(0, Math.min(ms, this.endsAt - Date.now())); }
}
export type CallOutcome =
  | { ok: true; value: unknown }
  | { ok: false; error: string; kind: "timeout" | "error" | "missing" | "compile" | "memory" };

export const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

function prelude(namespaces: Record<string, string[]>): string {
  return `"use strict";
(() => {
  const host = globalThis.__host;
  delete globalThis.__host;
  const P = JSON.parse, S = JSON.stringify;
  const call = (op, a) => {
    let payload;
    try { payload = S(a); } catch (e) { throw new TypeError("arguments must be plain data"); }
    const r = P(host(op, payload === undefined ? "[]" : payload));
    if (r.e !== undefined) { const err = new Error(r.e); err.name = r.n || "StoreError"; throw err; }
    return r.v;
  };
  const ns = ${JSON.stringify(namespaces)};
  for (const name of Object.keys(ns)) {
    const api = {};
    for (const fn of ns[name]) api[fn] = (...a) => call(name + "." + fn, a);
    Object.defineProperty(globalThis, name, { value: Object.freeze(api), writable: false, configurable: false });
  }
  const show = (v) => { try { return typeof v === "string" ? v : S(v); } catch (e) { return String(v); } };
  Object.defineProperty(globalThis, "console", { value: Object.freeze({
    log: (...a) => call("console.log", [a.map(show).join(" ")]),
    error: (...a) => call("console.log", ["[error] " + a.map(show).join(" ")]),
    warn: (...a) => call("console.log", ["[warn] " + a.map(show).join(" ")]),
  }), writable: false, configurable: false });
  let seed = 20261128;
  Math.random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  Date.now = () => call("clock.now", []);
  Object.defineProperty(globalThis, "__invoke", { value: (fn, name, stores, argsJson) => {
    if (typeof fn !== "function") return S({ missing: name });
    const out = fn(...stores, ...P(argsJson));
    if (out && typeof out.then === "function") return S({ async: true });
    return S({ value: out === undefined ? null : out });
  }, writable: false, configurable: false });
  Object.defineProperty(globalThis, "__apply", { value: (fn, name, argsJson) => {
    if (typeof fn !== "function") return S({ missing: name });
    const out = fn(...P(argsJson));
    if (out && typeof out.then === "function") return S({ async: true });
    return S({ value: out === undefined ? null : out });
  }, writable: false, configurable: false });
})();`;
}

/**
 * One file of code. Several files share one global scope, as scripts on one
 * page do. An internal file is the harness's own (a test kit, say): errors are
 * located in the candidate's file that called into it, never in it.
 */
export type SourceFile = { name: string; code: string; internal?: boolean };

/** One "server process": a context in which the candidate code is evaluated once and then called. */
export class Instance {
  private vm: QuickJSContext;
  private located: boolean;
  private internal = new Set(["harness.js", "prelude.js"]);
  compileError: string | null = null;

  constructor(private rt: QuickJSRuntime, code: string | SourceFile[], ops: Ops, namespaces: Record<string, string[]>, private logs: string[], private budget: Budget) {
    this.vm = rt.newContext();
    this.located = Array.isArray(code);
    const vm = this.vm;
    const host = vm.newFunction("__host", (opH, argH) => {
      let reply: unknown;
      try {
        const op = vm.getString(opH);
        const raw = vm.getString(argH);
        if (raw.length > LIMITS.argChars) throw new StoreError("RangeError", "argument too large for the simulator");
        const args = JSON.parse(raw);
        if (op === "console.log") {
          if (this.logs.length < LIMITS.logLines) this.logs.push(String(args[0]).slice(0, LIMITS.logLineChars));
          else if (this.logs.length === LIMITS.logLines) this.logs.push("… further output truncated");
          reply = { v: null };
        } else {
          const fn = ops[op];
          if (!fn) throw new StoreError("TypeError", `unknown command ${op}`);
          const v = fn(Array.isArray(args) ? args : []);
          reply = { v: v === undefined ? null : v };
        }
      } catch (e) {
        const err = e as Error;
        reply = { e: err.message ?? String(e), n: err.name ?? "Error" };
      }
      return vm.newString(JSON.stringify(reply));
    });
    vm.setProp(vm.global, "__host", host);
    host.dispose();
    this.eval(prelude(namespaces), LIMITS.perCallMs, "prelude.js");
    const files: SourceFile[] = Array.isArray(code) ? code : [{ name: "solution.js", code }];
    for (const f of files) if (f.internal) this.internal.add(f.name);
    for (const f of files) {
      const r = this.eval(f.code, LIMITS.perCallMs, f.name);
      if (!r.ok) {
        this.compileError = r.error;
        break;
      }
    }
  }

  private eval(src: string, wanted: number, file = "solution.js"): CallOutcome {
    const ms = this.budget.slice(wanted);
    if (ms <= 0) return { ok: false, error: "not run: this test run used its whole time budget (an earlier call hit the time limit)", kind: "timeout" };
    this.rt.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + ms));
    const res = this.vm.evalCode(src, file);
    if (res.error) {
      const dumped = this.vm.dump(res.error);
      res.error.dispose();
      return describeError(dumped, ms, this.located ? this.internal : null);
    }
    const value = this.vm.dump(res.value);
    res.value.dispose();
    return { ok: true, value };
  }

  private settle(r: CallOutcome, fnName: string): CallOutcome {
    if (!r.ok) return r;
    let parsed: { value?: unknown; missing?: string; async?: boolean };
    try { parsed = JSON.parse(String(r.value)); } catch { return { ok: false, error: "the function returned something that is not plain data", kind: "error" }; }
    if (parsed.missing) return { ok: false, error: `function ${parsed.missing} is not defined`, kind: "missing" };
    if (parsed.async) return { ok: false, error: `${fnName} must be synchronous (it returned a Promise)`, kind: "error" };
    return { ok: true, value: parsed.value };
  }

  /** Calls fnName(store, ...args): each store is an in-sandbox global (db, log, disk…) the function receives first, in order. */
  call(fnName: string, store: string | string[], args: unknown[], ms = LIMITS.perCallMs): CallOutcome {
    if (this.compileError) return { ok: false, error: this.compileError, kind: "compile" };
    const stores = (Array.isArray(store) ? store : [store]).join(", ");
    const src = `__invoke(typeof ${fnName} === "function" ? ${fnName} : null, ${JSON.stringify(fnName)}, [${stores}], ${JSON.stringify(JSON.stringify(args))})`;
    return this.settle(this.eval(src, ms, "harness.js"), fnName);
  }

  /** Calls fnName(...args) with plain-data arguments. */
  apply(fnName: string, args: unknown[], ms = LIMITS.perCallMs): CallOutcome {
    if (this.compileError) return { ok: false, error: this.compileError, kind: "compile" };
    const src = `__apply(typeof ${fnName} === "function" ? ${fnName} : null, ${JSON.stringify(fnName)}, ${JSON.stringify(JSON.stringify(args))})`;
    return this.settle(this.eval(src, ms, "harness.js"), fnName);
  }

  /** Runs harness-owned code inside the instance. */
  run(src: string, ms: number): CallOutcome {
    if (this.compileError) return { ok: false, error: this.compileError, kind: "compile" };
    return this.eval(src, ms, "harness.js");
  }

  dispose() {
    this.vm.dispose();
  }
}

function describeError(dumped: unknown, ms: number, internal: Set<string> | null): CallOutcome {
  const e = (dumped ?? {}) as { name?: string; message?: string; stack?: string };
  const name = e.name ?? "Error";
  const message = e.message ?? String(dumped);
  if (name === "InternalError" && /interrupted/i.test(message)) {
    return { ok: false, error: `stopped after ${ms} ms (time limit). Look for a loop that does not end, or work that grows with the log.`, kind: "timeout" };
  }
  if (/out of memory/i.test(message)) return { ok: false, error: "ran out of memory in the simulator", kind: "memory" };
  const at = internal ? [...String(e.stack ?? "").matchAll(/\(?([\w.-]+\.js):(\d+)/g)].find((m) => !internal.has(m[1])) : undefined;
  const where = at ? ` (${at[1]} line ${at[2]})` : "";
  return { ok: false, error: `${name}: ${message}${where}`, kind: "error" };
}

export async function withRuntime<T>(box: Sandbox, fn: (rt: QuickJSRuntime) => T): Promise<T> {
  const mod = await box.mod;
  const rt = mod.newRuntime();
  rt.setMemoryLimit(LIMITS.memoryBytes);
  rt.setMaxStackSize(LIMITS.stackBytes);
  try {
    return fn(rt);
  } catch (e) {
    box.broken = true;
    throw e;
  } finally {
    try {
      rt.dispose();
    } catch {
      box.broken = true;
    }
  }
}
