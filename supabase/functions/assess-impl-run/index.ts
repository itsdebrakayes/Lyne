/**
 * assess-impl-run: runs a Software Implementation Specialist candidate's files
 * against one part's checks, or replays the offline simulator. No database code
 * and no candidate-facing route: only assess-impl-api may call it, proven by the
 * same internal header assess-api uses for assess-run. Candidate code runs
 * inside QuickJS/WASM with the limits in ../_shared/assess/sandbox.ts.
 */
import { RUNNABLE_PARTS, type RunnablePart } from "../_shared/impl/content.ts";
import { cleanSteps, filesFor, runPart, simulate } from "../_shared/impl/harness.ts";
import { internalHeaderValue } from "../_shared/assess/internal.ts";

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("Not found", { status: 404 });
  const expected = await internalHeaderValue();
  if (!expected || req.headers.get("x-assess-internal") !== expected) return new Response("Not found", { status: 404 });
  let body: { part?: unknown; files?: unknown; steps?: unknown; simulate?: unknown };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "bad json" }, { status: 400 });
  }
  const given = body.files && typeof body.files === "object" ? (body.files as Record<string, unknown>) : {};
  const started = Date.now();
  if (body.simulate === true) {
    const files = filesFor("2b", given);
    const steps = cleanSteps(body.steps);
    if (typeof files === "string" || typeof steps === "string") return Response.json({ error: typeof files === "string" ? files : steps }, { status: 400 });
    return Response.json({ ...(await simulate(files, steps)), elapsedMs: Date.now() - started });
  }
  const part = RUNNABLE_PARTS.find((p) => p === body.part) as RunnablePart | undefined;
  if (!part) return Response.json({ error: "part must be 1a, 2a or 2b" }, { status: 400 });
  const files = filesFor(part, given);
  if (typeof files === "string") return Response.json({ error: files }, { status: 400 });
  return Response.json({ ...(await runPart(part, files)), elapsedMs: Date.now() - started });
});
