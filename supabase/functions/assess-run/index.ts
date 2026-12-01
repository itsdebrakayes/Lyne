/**
 * assess-run: executes candidate code against one level's checks and returns the
 * results. It has no database code and no candidate-facing route: only
 * assess-api may call it, proven by a header derived from a secret both
 * functions already hold. Candidate code itself runs inside QuickJS/WASM with
 * the limits in ../_shared/assess/harness.ts.
 */
import { runLevel } from "../_shared/assess/harness.ts";
import { internalHeaderValue } from "../_shared/assess/internal.ts";

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("Not found", { status: 404 });
  const expected = await internalHeaderValue();
  if (!expected || req.headers.get("x-assess-internal") !== expected) {
    return new Response("Not found", { status: 404 });
  }
  let body: { level?: unknown; code?: unknown };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "bad json" }, { status: 400 });
  }
  const level = body.level === 1 || body.level === 2 ? body.level : null;
  if (!level || typeof body.code !== "string") return Response.json({ error: "level and code are required" }, { status: 400 });
  const started = Date.now();
  const result = await runLevel(level, body.code);
  return Response.json({ ...result, elapsedMs: Date.now() - started });
});
