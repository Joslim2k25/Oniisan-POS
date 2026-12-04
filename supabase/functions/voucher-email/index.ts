// Sends the Oniisan digital-voucher emails. Called with {track} (after a purchase) or {id} (after staff approve/reject).
// It reads the voucher itself and only sends the email that matches its current status, once:
//   pending  -> "We received your order" (confirmation)
//   active   -> the voucher itself (code, value, link)
//   rejected -> payment could not be confirmed
// Each new purchase also emails the store (STAFF_EMAIL, default oniisantempura@gmail.com) with the customer's
// details and the payment screenshot attached, so Aimee or Joann can check the payment and release the voucher.
// Mail goes through Brevo (BREVO_API_KEY) or Resend (RESEND_API_KEY). Sender: MAIL_FROM, MAIL_FROM_NAME.
import { createClient } from "npm:@supabase/supabase-js@2";

const SITE = Deno.env.get("SITE_URL") ?? "https://oniisan-pos.vercel.app";
const STAFF = Deno.env.get("STAFF_EMAIL") ?? "oniisantempura@gmail.com";
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const peso = (n: number) => "₱" + Number(n).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const esc = (s: string) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

function shell(title: string, body: string) {
  return `<!doctype html><html><body style="margin:0;background:#f6f4ee;font-family:Arial,Helvetica,sans-serif;color:#1c1c1c">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" style="max-width:520px;background:#fff;border:1px solid #ebe7dc" cellpadding="0" cellspacing="0">
<tr><td style="background:#1f2f55;color:#fff;padding:18px 24px;font-size:20px;font-weight:bold">Oniisan <span style="font-weight:normal;font-size:13px;color:#d9dce6">House of Premium Tempura</span></td></tr>
<tr><td style="padding:24px"><h1 style="font-size:22px;margin:0 0 12px">${title}</h1>${body}</td></tr>
<tr><td style="padding:14px 24px;background:#ebe7dc;font-size:12px;color:#55524c">Oniisan, SM City Bicutan food court. This email was sent because a voucher was bought with this address.</td></tr>
</table></td></tr></table></body></html>`;
}

function build(v: any) {
  const link = `${SITE}/voucher?t=${encodeURIComponent(v.track)}`;
  const name = esc(String(v.buyer_name).split(" ")[0]);
  if (v.status === "pending") {
    return { subject: `We received your Oniisan voucher order (${peso(v.face_value)})`, html: shell("Thank you! We received your order.", `
<p>Hi ${name}, we received your order for a <b>${peso(v.face_value)}</b> Oniisan digital voucher and your payment details (<b>${peso(v.price)}</b>).</p>
<p>Payment reference: <b>${esc(v.pay_ref)}</b></p>
<p><b>What happens next:</b> we check that your payment came in. Your voucher code is released only after your payment is confirmed, and we will email it to you then. Bring the code to our counter at SM City Bicutan to redeem it (dine-in or take-out).</p>
<p>You can check the status anytime:</p>
<p><a href="${link}" style="display:inline-block;background:#c8361f;color:#fff;padding:12px 18px;text-decoration:none;font-weight:bold">Check my voucher</a></p>`) };
  }
  if (v.status === "active") {
    return { subject: `Your Oniisan voucher: ${peso(v.face_value)} is ready`, html: shell("Your voucher is ready!", `
<p>Hi ${name}, your payment is confirmed. Here is your Oniisan digital voucher.</p>
<table role="presentation" width="100%" style="border:2px solid #1f2f55;margin:12px 0" cellpadding="0" cellspacing="0"><tr>
<td style="background:#c8361f;color:#fff;text-align:center;padding:16px;font-size:28px;font-weight:bold;width:40%">${peso(v.face_value)}</td>
<td style="padding:14px 16px"><div style="font-size:12px;color:#55524c">Voucher code</div><div style="font-size:22px;font-weight:bold;letter-spacing:2px;font-family:Courier New,monospace">${esc(v.code)}</div>
<div style="font-size:12px;color:#55524c;margin-top:4px">You paid ${peso(v.price)}</div></td></tr></table>
<p><b>How to redeem:</b></p>
<ol style="padding-left:20px;margin:0 0 12px">
<li>Visit the Oniisan counter: 2nd Level Food Court, Building B, SM City Bicutan, Parañaque (every day, 10 AM to 9 PM).</li>
<li>Order your food at the counter (dine-in or take-out).</li>
<li>Show this code (or the link below) to the cashier before you pay. The amount is deducted from your voucher.</li>
<li>Any balance stays on your voucher for your next visit. No expiry.</li>
</ol>
<p style="font-size:13px;color:#55524c">Vouchers are for orders at the store only, not for online or delivery orders.</p>
<p><a href="${link}" style="display:inline-block;background:#c8361f;color:#fff;padding:12px 18px;text-decoration:none;font-weight:bold">Open my voucher</a></p>
<p style="font-size:12px;color:#55524c">Keep this code private. Anyone who has it can use the balance.</p>`) };
  }
  return { subject: "About your Oniisan voucher order", html: shell("We could not confirm your payment", `
<p>Hi ${name}, we could not confirm your payment for the ${peso(v.face_value)} voucher (reference ${esc(v.pay_ref)}).</p>
${v.reject_reason ? `<p>Reason: ${esc(v.reject_reason)}</p>` : ""}
<p>If you did pay, please reply to this email or message our Facebook page with your payment screenshot so we can fix it.</p>`) };
}

type Att = { name: string; b64: string };
function proofAttachment(dataUrl: string | null): Att[] {
  const m = /^data:image\/(\w+);base64,(.+)$/.exec(dataUrl ?? "");
  return m ? [{ name: `payment.${m[1] === "jpeg" ? "jpg" : m[1]}`, b64: m[2] }] : [];
}
function staffMail(v: any) {
  const when = new Date(v.created_at).toLocaleString("en-PH", { timeZone: "Asia/Manila", dateStyle: "medium", timeStyle: "short" });
  const row = (k: string, val: string) => `<tr><td style="padding:6px 10px;color:#55524c;white-space:nowrap">${k}</td><td style="padding:6px 10px;font-weight:bold">${val}</td></tr>`;
  return { subject: `🎟️ Bagong voucher: ${peso(v.face_value)} ni ${v.buyer_name} (bayad ${peso(v.price)}, ref ${v.pay_ref})`, html: shell("May bagong bumili ng digital voucher", `
<table role="presentation" style="border-collapse:collapse;width:100%;background:#f6f4ee;margin-bottom:14px">
${row("Pangalan", esc(v.buyer_name))}${row("Mobile", esc(v.buyer_phone))}${row("Email", esc(v.buyer_email))}
${row("Voucher", peso(v.face_value))}${row("Dapat na bayad", `<span style="color:#c8361f">${peso(v.price)}</span>`)}
${row("Reference no.", esc(v.pay_ref))}${row("Oras", esc(when))}</table>
<p>Naka-attach ang screenshot ng bayad.</p>
<ol style="padding-left:20px">
<li>I-check sa Netbank / First Circle na pumasok ang <b>${peso(v.price)}</b> na may ref <b>${esc(v.pay_ref)}</b>.</li>
<li>Sa POS: <b>Admin › 🎟️ Vouchers</b> › <b>✅ Natanggap ang bayad</b> › PIN ni Aimee o Joann.</li>
<li>Automatic nang ma-e-email sa customer ang voucher code.</li>
</ol>
<p style="font-size:12px;color:#55524c">Huwag ipadala ang code nang mano-mano bago ma-confirm ang bayad.</p>`) };
}

async function send(to: string, name: string, subject: string, html: string, atts: Att[] = []) {
  const from = Deno.env.get("MAIL_FROM"), fromName = Deno.env.get("MAIL_FROM_NAME") ?? "Oniisan";
  if (!from) throw new Error("MAIL_FROM not set");
  const brevo = Deno.env.get("BREVO_API_KEY"), resend = Deno.env.get("RESEND_API_KEY");
  let r: Response;
  if (brevo) {
    r = await fetch("https://api.brevo.com/v3/smtp/email", { method: "POST", headers: { "api-key": brevo, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ sender: { email: from, name: fromName }, to: [{ email: to, name }], replyTo: { email: from, name: fromName }, subject, htmlContent: html,
        ...(atts.length ? { attachment: atts.map((a) => ({ name: a.name, content: a.b64 })) } : {}) }) });
  } else if (resend) {
    r = await fetch("https://api.resend.com/emails", { method: "POST", headers: { Authorization: `Bearer ${resend}`, "content-type": "application/json" },
      body: JSON.stringify({ from: `${fromName} <${from}>`, to: [to], reply_to: from, subject, html,
        ...(atts.length ? { attachments: atts.map((a) => ({ filename: a.name, content: a.b64 })) } : {}) }) });
  } else throw new Error("No email provider key set");
  if (!r.ok) throw new Error(`mail ${r.status}: ${(await r.text()).slice(0, 200)}`);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ ok: false }, 405);
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  let body: any = {};
  try { body = await req.json(); } catch { /* empty */ }
  let q = db.from("gift_vouchers").select("id,code,track,status,face_value,price,buyer_name,buyer_phone,buyer_email,pay_ref,pay_proof,created_at,reject_reason,mail_received_at,mail_decided_at,mail_staff_at");
  if (body.track) q = q.eq("track", String(body.track).trim());
  else if (body.id) q = q.eq("id", Number(body.id));
  else return json({ ok: false, error: "missing" }, 400);
  const { data: v } = await q.maybeSingle();
  if (!v || !v.buyer_email) return json({ ok: false, error: "not_found" }, 404);
  // store notification (once per purchase), independent of the customer email
  let staffSent = false;
  if (v.status === "pending" && !v.mail_staff_at) {
    const { data: c } = await db.from("gift_vouchers").update({ mail_staff_at: new Date().toISOString() }).eq("id", v.id).is("mail_staff_at", null).select("id");
    if (c?.length) {
      try { const m = staffMail(v); await send(STAFF, "Oniisan", m.subject, m.html, proofAttachment(v.pay_proof)); staffSent = true; }
      catch (e) { await db.from("gift_vouchers").update({ mail_staff_at: null, mail_error: "staff: " + String(e).slice(0, 290) }).eq("id", v.id); }
    }
  }
  const col = v.status === "pending" ? "mail_received_at" : "mail_decided_at";
  if (v[col]) return json({ ok: true, already: true, staffSent });
  // claim the send first so two calls can't both send
  const { data: claimed } = await db.from("gift_vouchers").update({ [col]: new Date().toISOString() }).eq("id", v.id).is(col, null).eq("status", v.status).select("id");
  if (!claimed?.length) return json({ ok: true, already: true });
  try {
    const m = build(v);
    await send(v.buyer_email, v.buyer_name, m.subject, m.html);
    await db.from("gift_vouchers").update({ mail_error: null }).eq("id", v.id);
    return json({ ok: true, sent: v.status });
  } catch (e) {
    await db.from("gift_vouchers").update({ [col]: null, mail_error: String(e).slice(0, 300) }).eq("id", v.id);
    return json({ ok: false, error: "mail_failed" }, 502);
  }
});
