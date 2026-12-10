// transport — yearly parent transport-details form. Parents submit per son; admins review,
// export for the admissions folder, and apply mapped fields (year group, day/boarding, parent
// contact) to the pupil/parent record. One submission per pupil per academic-year cycle.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.50.5";
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "content-type": "application/json" } });
function currentCycle() { const d = new Date(); const y = d.getUTCFullYear(); const m = d.getUTCMonth() + 1; return m >= 9 ? `${y}-${y + 1}` : `${y - 1}-${y}`; }

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const url = Deno.env.get("SUPABASE_URL")!;
    const svc = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { db: { schema: "parent_hub" } });
    const asUser = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, { db: { schema: "parent_hub" }, global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } } });
    const { data: { user } } = await asUser.auth.getUser();
    if (!user) return json({ error: "not signed in" }, 401);
    const { data: me } = await svc.from("profiles").select("role,full_name,email,primary_mobile").eq("id", user.id).single();
    const { data: acc } = await svc.from("staff_access").select("is_full").eq("user_id", user.id).maybeSingle();
    const privileged = !!me && (me.role === "admin" || acc?.is_full === true);

    const body = await req.json().catch(() => ({} as any));
    const action = body.action || "parent_forms";
    const cycle = (body.cycle || currentCycle()).toString();

    if (action === "parent_forms") {
      const { data: links } = await svc.from("parent_pupil").select("pupil_id").eq("parent_id", user.id);
      const ids = (links ?? []).map((l: any) => l.pupil_id);
      if (!ids.length) return json({ ok: true, cycle, parent_name: me?.full_name || "", parent_contact: me?.primary_mobile || "", sons: [] });
      const { data: ps } = await svc.from("pupils").select("id,first_name,last_name,academic_year,boarding_status,is_active").in("id", ids);
      const { data: subs } = await svc.from("transport_submissions").select("*").eq("cycle", cycle).in("pupil_id", ids);
      const sByP: Record<string, any> = {}; (subs ?? []).forEach((s: any) => (sByP[s.pupil_id] = s));
      const sons = (ps ?? []).filter((p: any) => p.is_active !== false).map((p: any) => ({ pupil_id: p.id, name: `${p.first_name} ${p.last_name}`.trim(), year: p.academic_year || "", boarding_status: p.boarding_status || "", submission: sByP[p.id] || null }));
      return json({ ok: true, cycle, parent_name: me?.full_name || "", parent_contact: me?.primary_mobile || "", sons });
    }

    if (action === "parent_save") {
      const pid = body.pupil_id; if (!pid) return json({ error: "pupil required" }, 400);
      const { data: link } = await svc.from("parent_pupil").select("pupil_id").eq("parent_id", user.id).eq("pupil_id", pid).maybeSingle();
      if (!link && !privileged) return json({ error: "not your son" }, 403);
      const row = { pupil_id: pid, parent_id: user.id, cycle,
        parent_name: (body.parent_name || "").trim() || null,
        student_name: (body.student_name || "").trim() || null,
        year_group: body.year_group || null,
        parent_contact: (body.parent_contact || "").trim() || null,
        student_status: body.student_status || null,
        day_travel_to: body.day_travel_to || null,
        day_travel_home: body.day_travel_home || null,
        day_same_daily: body.day_same_daily === true ? true : (body.day_same_daily === false ? false : null),
        day_collector: (body.day_collector || "").trim() || null,
        board_travel_home: body.board_travel_home || null,
        board_frequency: body.board_frequency || null,
        board_accompanied: body.board_accompanied || null,
        board_other_collector: (body.board_other_collector || "").trim() || null,
        board_alt_arrangements: (body.board_alt_arrangements || "").trim() || null,
        additional_info: (body.additional_info || "").trim() || null,
        confirmed: body.confirmed === true,
        submitted_at: new Date().toISOString(), updated_at: new Date().toISOString() };
      const { error } = await svc.from("transport_submissions").upsert(row, { onConflict: "pupil_id,cycle" });
      if (error) return json({ error: error.message }, 500);
      await svc.from("audit_log").insert({ actor_id: user.id, action: "transport.submit", entity_type: "transport", entity_id: pid, metadata: { cycle } }).then(() => {}, () => {});
      return json({ ok: true });
    }

    if (!privileged) return json({ error: "not permitted" }, 403);

    if (action === "list") {
      const { data: subs } = await svc.from("transport_submissions").select("*").eq("cycle", cycle).order("updated_at", { ascending: false });
      const { data: ps } = await svc.from("pupils").select("id,first_name,last_name,academic_year,boarding_status,is_active").eq("is_active", true).order("last_name");
      const subByP: Record<string, any> = {}; (subs ?? []).forEach((s: any) => (subByP[s.pupil_id] = s));
      const pupils = (ps ?? []).map((p: any) => ({ pupil_id: p.id, name: `${p.first_name} ${p.last_name}`.trim(), year: p.academic_year || "", boarding_status: p.boarding_status || "", submitted: !!subByP[p.id] }));
      const nameByP: Record<string, string> = {}; pupils.forEach((p: any) => (nameByP[p.pupil_id] = p.name));
      const prIds = [...new Set((subs ?? []).map((s: any) => s.parent_id).filter(Boolean))];
      const prMap: Record<string, any> = {}; if (prIds.length) { const { data: pr } = await svc.from("profiles").select("id,full_name,primary_mobile").in("id", prIds); (pr ?? []).forEach((u: any) => (prMap[u.id] = u)); }
      const rows = (subs ?? []).map((s: any) => ({ ...s, pupil_name: nameByP[s.pupil_id] || "(left/unknown)", parent_mobile_current: (prMap[s.parent_id] || {}).primary_mobile || "" }));
      return json({ ok: true, cycle, rows, pupils, submitted: (subs ?? []).length, total: pupils.length });
    }

    if (action === "apply") {
      const pid = body.pupil_id; const fields = Array.isArray(body.fields) ? body.fields : [];
      if (!pid || !fields.length) return json({ error: "nothing to apply" }, 400);
      const { data: sub } = await svc.from("transport_submissions").select("*").eq("pupil_id", pid).eq("cycle", cycle).maybeSingle();
      if (!sub) return json({ error: "no submission" }, 404);
      const pupd: any = {}; let parentMobile: string | null = null;
      if (fields.includes("year") && sub.year_group && sub.year_group !== "Other") pupd.academic_year = sub.year_group;
      if (fields.includes("status") && sub.student_status) pupd.boarding_status = sub.student_status === "boarding" ? "Boarding" : "Commuter";
      if (fields.includes("contact") && sub.parent_contact && sub.parent_id) parentMobile = sub.parent_contact;
      const applied: string[] = [];
      if (Object.keys(pupd).length) { const { error } = await svc.from("pupils").update(pupd).eq("id", pid); if (error) return json({ error: error.message }, 500); applied.push(...Object.keys(pupd)); }
      if (parentMobile) { const { error } = await svc.from("profiles").update({ primary_mobile: parentMobile }).eq("id", sub.parent_id); if (!error) applied.push("parent_mobile"); }
      await svc.from("audit_log").insert({ actor_id: user.id, action: "transport.apply", entity_type: "pupils", entity_id: pid, metadata: { fields: applied, cycle } }).then(() => {}, () => {});
      return json({ ok: true, applied });
    }

    return json({ error: "unknown action" }, 400);
  } catch (e: any) { return json({ error: String(e?.message ?? e) }, 500); }
});
