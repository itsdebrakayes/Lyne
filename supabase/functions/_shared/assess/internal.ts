/**
 * The header assess-api sends to assess-run. Both functions run in the same
 * Supabase project and already receive SUPABASE_DB_URL, so a hash of it is a
 * shared secret that needs no extra configuration and never travels raw.
 */
export async function internalHeaderValue(): Promise<string | null> {
  const secret = Deno.env.get("SUPABASE_DB_URL");
  if (!secret) return null;
  const bytes = new TextEncoder().encode(`assess-run:${secret}`);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
