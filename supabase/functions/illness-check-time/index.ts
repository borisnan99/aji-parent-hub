// illness-check-time — set/correct the logged time (checked_at) of a sick-bay daily check.
// A check records the moment it was filled in; staff can set it to the time the check was
// actually done. Access: admins + boarding/medical team (same as the illness function).
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.50.5";
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "content-type": "application/json" } });
const BOARD_TEAM = ["gulfam khan", "zubair patel", "yasin patel", "ihsaanul haque", "omar sher"];
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const url = Deno.env.get("SUPABASE_URL")!;
    const svc = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { db: { schema: "parent_hub" } });
    const asUser = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, { db: { schema: "parent_hub" }, global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } } });
    const { data: { user } } = await asUser.auth.getUser();
    if (!user) return json({ error: "not signed in" }, 401);
    const { data: meRow } = await svc.from("profiles").select("role,full_name,roles,is_active").eq("id", user.id).single();
    const me: any = meRow && ["admin", "staff"].includes(meRow.role) && meRow.is_active !== false ? meRow : null;
    const nm = (me?.full_name || "").trim().toLowerCase();
    if (!me || !(me.role === "admin" || (me.roles || []).includes("medical") || BOARD_TEAM.includes(nm))) return json({ error: "not permitted" }, 403);
    const body = await req.json().catch(() => ({} as any));
    const episode_id = body.episode_id, slot = body.slot, checked_at = body.checked_at;
    if (!episode_id || !slot || !checked_at) return json({ error: "episode_id, slot and checked_at required" }, 400);
    const ts = new Date(checked_at);
    if (isNaN(ts.getTime())) return json({ error: "invalid time" }, 400);
    const { data: existing } = await svc.from("illness_checks").select("id").eq("episode_id", episode_id).eq("slot", slot).maybeSingle();
    if (!existing) return json({ error: "check not found" }, 404);
    const { error } = await svc.from("illness_checks").update({ checked_at: ts.toISOString() }).eq("episode_id", episode_id).eq("slot", slot);
    if (error) return json({ error: error.message }, 500);
    const hm = ts.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/London" });
    await svc.from("illness_events").insert({ episode_id, actor_id: user.id, actor_name: me.full_name || null, kind: "check_time", detail: `${slot} check time set to ${hm}` }).then(() => {}, () => {});
    await svc.from("audit_log").insert({ actor_id: user.id, action: "medical.check_time", entity_type: "medical", entity_id: episode_id, metadata: { slot } }).then(() => {}, () => {});
    return json({ ok: true });
  } catch (e: any) { return json({ error: String(e?.message ?? e) }, 500); }
});
