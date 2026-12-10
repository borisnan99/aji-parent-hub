// illness — Sick bay: pupil illness watch (raise, timed checks, change outcome, resolve) + medical alerts (asthma) + Pharmacy First + pain relief + ordered chain of events.
// Boarders and commuters can both be raised (a commuter may be given medication or sent home). Resolved cases stay listed for a month.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.50.5";
import webpush from "npm:web-push@3.6.7";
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
    const action = body.action || "list";
    const audit = (a: string, eid?: string | null, md?: any) => svc.from("audit_log").insert({ actor_id: user.id, action: a, entity_type: "medical", entity_id: eid ?? null, metadata: md ?? null }).then(() => {}, () => {});
    const ACTLAB: Record<string, string> = { class: "Sent to class", bed_rest: "Bed rest", pharmacy_first: "Pharmacy First", appointment: "Book appointment", sent_home: "Sent home" };
    const logEvent = (episode_id: string, kind: string, detail: string) => svc.from("illness_events").insert({ episode_id, actor_id: user.id, actor_name: me.full_name || null, kind, detail }).then(() => {}, () => {});
    const { data: cfgRows } = await svc.from("app_config").select("key,value");
    const cfg: any = {}; (cfgRows ?? []).forEach((r: any) => cfg[r.key] = r.value);
    try { if (cfg.vapid_public) webpush.setVapidDetails(cfg.vapid_subject, cfg.vapid_public, cfg.vapid_private); } catch { /* ignore */ }
    async function pushTo(uid: string, title: string, b: string, kind: string) { const { data: subs } = await svc.from("push_subscriptions").select("endpoint,p256dh,auth").eq("user_id", uid); let n = 0; for (const s of subs ?? []) { try { await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify({ title, body: b, url: "/", kind })); n++; } catch (e: any) { if (e?.statusCode === 404 || e?.statusCode === 410) await svc.from("push_subscriptions").delete().eq("endpoint", s.endpoint); } } return n; }
    const brevoReady = !!(cfg.brevo_api_key && cfg.brevo_sender_email && cfg.brevo_sender_email !== "PENDING");
    async function notifyParent(pupil_id: string, subject: string, title: string, pushBody: string, msg: string, emailSubject: string, attach?: { path: string; name: string; type: string } | null) {
      const { data: pp } = await svc.from("parent_pupil").select("parent_id").eq("pupil_id", pupil_id);
      let any = false;
      for (const pid of (pp ?? []).map((x: any) => x.parent_id)) {
        let convId: string | null = null;
        const { data: conv } = await svc.from("conversations").select("id").eq("parent_id", pid).order("last_message_at", { ascending: false }).limit(1);
        if (conv && conv[0]) convId = conv[0].id; else { const { data: nc } = await svc.from("conversations").insert({ parent_id: pid, subject, status: "open", last_message_at: new Date().toISOString() }).select("id").single(); convId = nc?.id ?? null; }
        if (convId) { await svc.from("messages").insert({ conversation_id: convId, sender_id: user.id, sender_role: "staff", body: msg, read_by_staff: true, read_by_parent: false, attachment_path: attach?.path || null, attachment_name: attach?.name || null, attachment_type: attach?.type || null }); await svc.from("conversations").update({ last_message_at: new Date().toISOString(), status: "open" }).eq("id", convId); }
        await pushTo(pid, title, pushBody, "message");
        if (brevoReady) { const { data: prof } = await svc.from("profiles").select("email,full_name").eq("id", pid).single(); if (prof?.email) { try { await fetch("https://api.brevo.com/v3/smtp/email", { method: "POST", headers: { "api-key": cfg.brevo_api_key, "content-type": "application/json", accept: "application/json" }, body: JSON.stringify({ sender: { name: cfg.brevo_sender_name, email: cfg.brevo_sender_email }, to: [{ email: prof.email, name: prof.full_name }], subject: emailSubject, htmlContent: `<div style="font-family:system-ui,Arial,sans-serif;max-width:560px;margin:auto"><h2 style="color:#14294D">${emailSubject}</h2><p style="white-space:pre-wrap">${msg}</p><hr style="border:none;border-top:1px solid #E8E3D6"/><p style="color:#6E6A60;font-size:12px">Al Jamiatul Islamiyah — Bolton Darul Uloom</p></div>` }) }); } catch { /* ignore */ } } }
        any = true;
      }
      return any;
    }

    if (action === "boarders") {
      const { data: ps } = await svc.from("pupils").select("id,first_name,last_name,academic_year,boarding_status,is_active").eq("is_active", true).order("last_name");
      const ids = (ps ?? []).map((p: any) => p.id);
      const med: Record<string, any> = {};
      if (ids.length) { const { data: m } = await svc.from("pupil_medical").select("*").in("pupil_id", ids); (m ?? []).forEach((r: any) => med[r.pupil_id] = r); }
      return json({ ok: true, boarders: (ps ?? []).map((p: any) => ({ id: p.id, name: `${p.first_name} ${p.last_name}`.trim(), academic_year: p.academic_year || "", boarding_status: p.boarding_status || "", commuter: p.boarding_status !== "Boarding", asthma: !!med[p.id]?.asthma, inhaler: !!med[p.id]?.inhaler, conditions: med[p.id]?.conditions || "", alert: med[p.id]?.alert || "" })) });
    }

    if (action === "set_medical") {
      if (!body.pupil_id) return json({ error: "pupil_id required" }, 400);
      const row = { pupil_id: body.pupil_id, asthma: body.asthma === true, inhaler: body.inhaler === true, conditions: (body.conditions || "").trim() || null, alert: (body.alert || "").trim() || null, updated_by: user.id, updated_at: new Date().toISOString() };
      const { error } = await svc.from("pupil_medical").upsert(row, { onConflict: "pupil_id" });
      if (error) return json({ error: error.message }, 500);
      await audit("medical.set_alert", body.pupil_id, { asthma: row.asthma });
      return json({ ok: true });
    }

    if (action === "raise") {
      const pupil_id = body.pupil_id; if (!pupil_id) return json({ error: "pupil required" }, 400);
      const prStatus = body.pain_relief === "given" ? "given" : (body.pain_relief === "not_given" ? "not_given" : null);
      const prMed = (body.pr_medication || "").trim(); const prDose = (body.pr_dose || "").trim();
      const ep: any = { pupil_id, on_date: (body.on_date || new Date().toISOString().slice(0, 10)).slice(0, 10), presented: body.presented || null, raised_by: body.raised_by || user.id, symptoms: (body.symptoms || "").trim() || null, action: body.ep_action || null, action_notes: (body.action_notes || "").trim() || null, asthma_flagged: body.asthma_flagged === true, pain_relief: prStatus, pr_medication: prStatus === "given" ? (prMed || null) : null, pr_dose: prStatus === "given" ? (prDose || null) : null, created_by: user.id };
      const { data: epRow, error } = await svc.from("illness_episodes").insert(ep).select().single();
      if (error) return json({ error: error.message }, 500);
      if (prStatus === "given" && prMed) { await svc.from("medication_log").insert({ pupil_id, medication: prMed, dose: prDose || null, reason: "Pain relief (sick bay)", given_by: me.full_name || null, parent_notified: false, logged_by: user.id }); }
      await logEvent(epRow.id, "raised", `Opened sick bay — came ${ep.presented || "in"} · ${ACTLAB[ep.action] || "monitoring"}${ep.symptoms ? " · " + ep.symptoms : ""}`);
      if (prStatus === "given") await logEvent(epRow.id, "pain_relief", `Pain relief given${prMed ? ": " + prMed : ""}${prDose ? " " + prDose : ""}`);
      else if (prStatus === "not_given") await logEvent(epRow.id, "pain_relief", "Pain relief not given");
      await audit("medical.illness_raise", epRow.id, { pupil_id, asthma_flagged: ep.asthma_flagged });
      const { data: pup } = await svc.from("pupils").select("first_name,last_name,academic_year").eq("id", pupil_id).single();
      const childName = pup ? `${pup.first_name} ${pup.last_name}`.trim() : "A pupil";
      const when = ep.presented === "afternoon" ? "this afternoon" : "this morning";
      const ACT: Record<string, string> = { class: "he is well enough to return to class today, though he may not be 100%", bed_rest: "he is resting in the sick bay", pharmacy_first: "he has been taken to Pharmacy First", appointment: "a doctor's appointment has been booked for today", sent_home: "he is being sent home to rest" };
      const actLab = ACT[ep.action] || "he is being monitored";
      let teachers_notified = 0;
      if (body.notify_teachers !== false) {
        const ids = new Set<string>();
        const [a, b2, c] = await Promise.all([svc.from("class_teachers").select("user_id"), svc.from("subject_teachers").select("teacher_id"), svc.from("classes").select("teacher_id")]);
        (a.data ?? []).forEach((r: any) => r.user_id && ids.add(r.user_id));
        (b2.data ?? []).forEach((r: any) => r.teacher_id && ids.add(r.teacher_id));
        (c.data ?? []).forEach((r: any) => r.teacher_id && ids.add(r.teacher_id));
        const title = `🤒 ${childName} (${pup?.academic_year || ""}) unwell today`;
        const bt = `${childName} was unwell ${when}. Please keep an eye on him today — he may miss lessons or need care.`;
        for (const uid of ids) teachers_notified += await pushTo(uid, title, bt, "illness");
      }
      let parent_notified = false;
      if (body.notify_parent !== false) {
        const sym = ep.symptoms ? `\n\nSymptoms: ${ep.symptoms}` : "";
        const home = ep.action === "sent_home" ? "\n\nAs he is local, he is being sent home to rest — we will be in touch about collection." : "";
        const checksLine = (ep.action === "sent_home" || ep.action === "class") ? "" : "\n\nAs part of our care, he will be checked regularly through the day — at breakfast, break, lunch (including whether he has eaten), afternoon, evening and before he sleeps — and we will keep you updated.";
        const msg = `Assalamu alaikum,\n\nThis is a message from Al Jamiatul Islamiyah.\n\nYour son ${childName} was unwell ${when} and presented to the staff. ${actLab.charAt(0).toUpperCase() + actLab.slice(1)}.${sym}${home}${checksLine}\n\nPlease contact the school if you have any questions. May Allah grant him a swift recovery.`;
        parent_notified = await notifyParent(pupil_id, "Health", `${childName} is unwell today`, "We are caring for him and will keep you updated.", msg, `${childName} — unwell today`);
      }
      await svc.from("illness_episodes").update({ parent_notified, teachers_notified }).eq("id", epRow.id);
      return json({ ok: true, id: epRow.id, teachers_notified, parent_notified });
    }

    if (action === "pain_relief") {
      const episode_id = body.episode_id; if (!episode_id) return json({ error: "episode_id required" }, 400);
      const status = body.status === "given" ? "given" : "not_given";
      const { data: ep } = await svc.from("illness_episodes").select("pupil_id").eq("id", episode_id).single();
      if (!ep) return json({ error: "not found" }, 404);
      const medName = (body.medication || "").trim(); const dose = (body.dose || "").trim();
      if (status === "given" && !medName) return json({ error: "medication required when pain relief is given" }, 400);
      await svc.from("illness_episodes").update({ pain_relief: status, pr_medication: status === "given" ? medName : null, pr_dose: status === "given" ? (dose || null) : null }).eq("id", episode_id);
      if (status === "given") { await svc.from("medication_log").insert({ pupil_id: ep.pupil_id, medication: medName, dose: dose || null, reason: "Pain relief (sick bay)", given_by: me.full_name || null, parent_notified: false, logged_by: user.id }); }
      await logEvent(episode_id, "pain_relief", status === "given" ? `Pain relief given${medName ? ": " + medName : ""}${dose ? " " + dose : ""}` : "Pain relief not given");
      await audit("medical.pain_relief", episode_id, { status });
      return json({ ok: true });
    }

    if (action === "pharmacy_update") {
      const episode_id = body.episode_id; if (!episode_id) return json({ error: "episode_id required" }, 400);
      const med = (body.medication || "").trim(); if (!med) return json({ error: "medication required" }, 400);
      const dose = (body.dose || "").trim(); const freq = (body.frequency || "").trim(); const outcome = (body.outcome || "").trim(); const photo_path = body.photo_path || null;
      const { data: ep } = await svc.from("illness_episodes").select("pupil_id").eq("id", episode_id).single();
      if (!ep) return json({ error: "not found" }, 404);
      await svc.from("illness_episodes").update({ pf_medication: med, pf_dose: dose || null, pf_frequency: freq || null, pf_outcome: outcome || null, pf_photo_path: photo_path, pf_sent_at: new Date().toISOString() }).eq("id", episode_id);
      await svc.from("medication_log").insert({ pupil_id: ep.pupil_id, medication: med, dose: dose || null, reason: "Pharmacy First" + (outcome ? ": " + outcome : ""), given_by: me.full_name || null, parent_notified: true, notes: freq ? ("How often: " + freq) : null, logged_by: user.id });
      await logEvent(episode_id, "pharmacy_first", `Pharmacy First — ${med}${dose ? " " + dose : ""}${freq ? " · " + freq : ""}${outcome ? " · " + outcome : ""}`);
      const { data: pup } = await svc.from("pupils").select("first_name,last_name").eq("id", ep.pupil_id).single();
      const childName = pup ? `${pup.first_name} ${pup.last_name}`.trim() : "your son";
      let photoUrl: string | null = null; if (photo_path) { const { data: su } = await svc.storage.from("attachments").createSignedUrl(photo_path, 1209600); photoUrl = su?.signedUrl || null; }
      const details = `Medication: ${med}${dose ? " (" + dose + ")" : ""}\nHow often: ${freq || "as directed"}${outcome ? "\nOutcome: " + outcome : ""}`;
      const msg = `Assalamu alaikum,\n\n${childName} was seen today at Pharmacy First. This is the medication he has been given, which we will administer as directed:\n\n${details}\n\nA photo of the medication is attached. Please contact the school if you have any questions. May Allah grant him a swift recovery.`;
      const { data: pp } = await svc.from("parent_pupil").select("parent_id").eq("pupil_id", ep.pupil_id);
      let parent_notified = false;
      for (const pid of (pp ?? []).map((x: any) => x.parent_id)) {
        let convId: string | null = null;
        const { data: conv } = await svc.from("conversations").select("id").eq("parent_id", pid).order("last_message_at", { ascending: false }).limit(1);
        if (conv && conv[0]) convId = conv[0].id; else { const { data: nc } = await svc.from("conversations").insert({ parent_id: pid, subject: "Health", status: "open", last_message_at: new Date().toISOString() }).select("id").single(); convId = nc?.id ?? null; }
        if (convId) { await svc.from("messages").insert({ conversation_id: convId, sender_id: user.id, sender_role: "staff", body: msg, read_by_staff: true, read_by_parent: false, attachment_path: photo_path, attachment_name: photo_path ? "Medication.jpg" : null, attachment_type: photo_path ? "image/jpeg" : null }); await svc.from("conversations").update({ last_message_at: new Date().toISOString(), status: "open" }).eq("id", convId); }
        await pushTo(pid, `${childName} — Pharmacy First`, "Medication details and a photo have been sent to you.", "message");
        if (brevoReady) { const { data: prof } = await svc.from("profiles").select("email,full_name").eq("id", pid).single(); if (prof?.email) { try { await fetch("https://api.brevo.com/v3/smtp/email", { method: "POST", headers: { "api-key": cfg.brevo_api_key, "content-type": "application/json", accept: "application/json" }, body: JSON.stringify({ sender: { name: cfg.brevo_sender_name, email: cfg.brevo_sender_email }, to: [{ email: prof.email, name: prof.full_name }], subject: `${childName} — Pharmacy First medication`, htmlContent: `<div style="font-family:system-ui,Arial,sans-serif;max-width:560px;margin:auto"><h2 style="color:#14294D">${childName} — Pharmacy First</h2><p style="white-space:pre-wrap">${msg}</p>${photoUrl ? `<img src="${photoUrl}" alt="Medication" style="max-width:100%;border-radius:8px;margin-top:10px"/>` : ""}<hr style="border:none;border-top:1px solid #E8E3D6"/><p style="color:#6E6A60;font-size:12px">Al Jamiatul Islamiyah — Bolton Darul Uloom</p></div>` }) }); } catch { /* ignore */ } } }
        parent_notified = true;
      }
      await audit("medical.pharmacy_first", episode_id, { pupil_id: ep.pupil_id });
      return json({ ok: true, parent_notified });
    }

    if (action === "list") {
      const cutoff = new Date(Date.now() - 30 * 864e5).toISOString();
      const { data: openEps } = await svc.from("illness_episodes").select("*").eq("status", "open").order("created_at", { ascending: false }).limit(200);
      const { data: resEps } = await svc.from("illness_episodes").select("*").eq("status", "resolved").gte("resolved_at", cutoff).order("resolved_at", { ascending: false }).limit(200);
      const eps = [...(openEps ?? []), ...(resEps ?? [])];
      const ids = eps.map((e: any) => e.pupil_id);
      const pm: Record<string, any> = {}; if (ids.length) { const { data } = await svc.from("pupils").select("id,first_name,last_name,academic_year,boarding_status").in("id", ids); (data ?? []).forEach((p: any) => pm[p.id] = p); }
      const rb = [...new Set(eps.map((e: any) => e.raised_by).filter(Boolean))];
      const nmm: Record<string, string> = {}; if (rb.length) { const { data } = await svc.from("profiles").select("id,full_name").in("id", rb); (data ?? []).forEach((u: any) => nmm[u.id] = u.full_name); }
      const epIds = eps.map((e: any) => e.id);
      const cc: Record<string, number> = {}; if (epIds.length) { const { data } = await svc.from("illness_checks").select("episode_id").in("episode_id", epIds); (data ?? []).forEach((c: any) => cc[c.episode_id] = (cc[c.episode_id] || 0) + 1); }
      return json({ ok: true, rows: eps.map((e: any) => ({ ...e, pupil_name: pm[e.pupil_id] ? `${pm[e.pupil_id].first_name} ${pm[e.pupil_id].last_name}` : "(unknown)", academic_year: pm[e.pupil_id]?.academic_year || "", commuter: pm[e.pupil_id] ? pm[e.pupil_id].boarding_status !== "Boarding" : false, raised_by_name: nmm[e.raised_by] || null, checks_done: cc[e.id] || 0 })) });
    }

    if (action === "get") {
      if (!body.episode_id) return json({ error: "episode_id required" }, 400);
      const { data: ep } = await svc.from("illness_episodes").select("*").eq("id", body.episode_id).single();
      if (!ep) return json({ error: "not found" }, 404);
      const { data: checks } = await svc.from("illness_checks").select("*").eq("episode_id", body.episode_id);
      const { data: events } = await svc.from("illness_events").select("*").eq("episode_id", body.episode_id).order("at", { ascending: true });
      const who = [...new Set([...(checks ?? []).map((c: any) => c.checked_by), ep.raised_by].filter(Boolean))];
      const nmm: Record<string, string> = {}; if (who.length) { const { data } = await svc.from("profiles").select("id,full_name").in("id", who); (data ?? []).forEach((u: any) => nmm[u.id] = u.full_name); }
      const { data: pup } = await svc.from("pupils").select("first_name,last_name,academic_year,boarding_status").eq("id", ep.pupil_id).single();
      const { data: pmed } = await svc.from("pupil_medical").select("asthma,inhaler,conditions,alert").eq("pupil_id", ep.pupil_id).maybeSingle();
      let pf_photo_url: string | null = null; if (ep.pf_photo_path) { const { data: su } = await svc.storage.from("attachments").createSignedUrl(ep.pf_photo_path, 3600); pf_photo_url = su?.signedUrl || null; }
      const byslot: Record<string, any> = {}; (checks ?? []).forEach((c: any) => byslot[c.slot] = { ...c, checked_by_name: nmm[c.checked_by] || null });
      return json({ ok: true, episode: { ...ep, pupil_name: pup ? `${pup.first_name} ${pup.last_name}` : "", academic_year: pup?.academic_year || "", commuter: pup ? pup.boarding_status !== "Boarding" : false, raised_by_name: nmm[ep.raised_by] || null, asthma: !!pmed?.asthma, inhaler: !!pmed?.inhaler, conditions: pmed?.conditions || "", alert: pmed?.alert || "", pf_photo_url }, checks: byslot, events: events || [] });
    }

    if (action === "check_save") {
      if (!body.episode_id || !body.slot) return json({ error: "episode_id and slot required" }, 400);
      const row = { episode_id: body.episode_id, slot: body.slot, checked_by: body.checked_by || user.id, checked_at: new Date().toISOString(), same: body.same === true, ate: (body.ate || "").trim() || null, notes: (body.notes || "").trim() || null };
      const { data, error } = await svc.from("illness_checks").upsert(row, { onConflict: "episode_id,slot" }).select().single();
      if (error) return json({ error: error.message }, 500);
      await logEvent(body.episode_id, "check", `${body.slot} check${row.same ? " · all the same" : ""}${row.ate ? " · ate: " + row.ate : ""}${row.notes ? " · " + row.notes : ""}`);
      await audit("medical.illness_check", body.episode_id, { slot: body.slot });
      return json({ ok: true, id: data.id });
    }

    if (action === "edit") {
      if (!body.episode_id) return json({ error: "episode_id required" }, 400);
      const { data: cur } = await svc.from("illness_episodes").select("action,pupil_id").eq("id", body.episode_id).single();
      const upd: any = {};
      if (body.symptoms !== undefined) upd.symptoms = (body.symptoms || "").trim() || null;
      if (body.ep_action !== undefined) upd.action = body.ep_action || null;
      if (body.presented !== undefined) upd.presented = body.presented || null;
      if (body.action_notes !== undefined) upd.action_notes = (body.action_notes || "").trim() || null;
      if (body.notes !== undefined) upd.notes = (body.notes || "").trim() || null;
      if (!Object.keys(upd).length) return json({ error: "nothing to update" }, 400);
      const { error } = await svc.from("illness_episodes").update(upd).eq("id", body.episode_id);
      if (error) return json({ error: error.message }, 500);
      let parent_notified = false;
      if (body.ep_action !== undefined && cur && (cur.action || null) !== (body.ep_action || null)) {
        await logEvent(body.episode_id, "action_change", `Outcome changed: ${ACTLAB[cur.action] || cur.action || "—"} → ${ACTLAB[body.ep_action] || body.ep_action || "—"}${(body.action_notes || "").trim() ? " · " + (body.action_notes || "").trim() : ""}`);
        if (body.ep_action === "sent_home" && cur.pupil_id) {
          const { data: pup } = await svc.from("pupils").select("first_name,last_name").eq("id", cur.pupil_id).single();
          const childName = pup ? `${pup.first_name} ${pup.last_name}`.trim() : "your son";
          const msg = `Assalamu alaikum,\n\nThis is a message from Al Jamiatul Islamiyah.\n\nAfter caring for your son ${childName} today, we feel it is best for him to go home to rest. As he is local, we will be in touch about collection.\n\nPlease contact the school if you have any questions. May Allah grant him a swift recovery.`;
          parent_notified = await notifyParent(cur.pupil_id, "Health", `${childName} — going home to rest`, "We feel it is best for him to go home. We will be in touch about collection.", msg, `${childName} — going home to rest`);
          if (parent_notified) { await logEvent(body.episode_id, "parent_notified", "Parent told he is being sent home to rest"); await svc.from("illness_episodes").update({ parent_notified: true }).eq("id", body.episode_id); }
        }
      }
      await audit("medical.illness_edit", body.episode_id, null);
      return json({ ok: true, parent_notified });
    }

    if (action === "resolve") {
      if (!body.episode_id) return json({ error: "episode_id required" }, 400);
      const reopen = body.reopen === true;
      const { error } = await svc.from("illness_episodes").update({ status: reopen ? "open" : "resolved", resolved_at: reopen ? null : new Date().toISOString() }).eq("id", body.episode_id);
      if (error) return json({ error: error.message }, 500);
      await logEvent(body.episode_id, reopen ? "reopened" : "resolved", reopen ? "Case reopened" : "Marked recovered / resolved");
      await audit("medical.illness_resolve", body.episode_id, null);
      return json({ ok: true });
    }

    return json({ error: "unknown action" }, 400);
  } catch (e: any) { return json({ error: String(e?.message ?? e) }, 500); }
});
