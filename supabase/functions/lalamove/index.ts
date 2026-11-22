// Lalamove booking for online delivery orders (POS "Book Lalamove" button).
// Secrets (Supabase → Edge Functions → Secrets):
//   LALAMOVE_API_KEY, LALAMOVE_API_SECRET   required (from partnerportal.lalamove.com)
//   LALAMOVE_ENV          "sandbox" (default) or "production"
//   LALAMOVE_SENDER_PHONE store contact number, e.g. +639171234567 (required by Lalamove)
//   LALAMOVE_SENDER_NAME  default "Oniisan Tempura"
//   STORE_LAT, STORE_LNG, STORE_ADDRESS     pickup point (default: SM City Bicutan food court)
//   LALAMOVE_SERVICE      default "MOTORCYCLE"
// The API secret never leaves this function; the POS only sends an order id.
import { createClient } from "npm:@supabase/supabase-js@2";

const env = (k: string, d = "") => (Deno.env.get(k) ?? d).trim();
const KEY = env("LALAMOVE_API_KEY");
const SECRET = env("LALAMOVE_API_SECRET");
// The key itself says which server it belongs to (pk_prod_… / pk_test_…), so a missing or mistyped LALAMOVE_ENV can't send production keys to the sandbox.
const LL_ENV = KEY.startsWith("pk_prod_") ? "production" : KEY.startsWith("pk_test_") ? "sandbox"
  : (env("LALAMOVE_ENV", "sandbox").toLowerCase() === "production" ? "production" : "sandbox");
const BASE = LL_ENV === "production" ? "https://rest.lalamove.com" : "https://rest.sandbox.lalamove.com";
const SENDER_PHONE = env("LALAMOVE_SENDER_PHONE");
const SENDER_NAME = env("LALAMOVE_SENDER_NAME", "Oniisan Tempura");
const STORE = {
  lat: env("STORE_LAT", "14.4870683"),
  lng: env("STORE_LNG", "121.0440722"),
  address: env("STORE_ADDRESS", "Oniisan Tempura, 2nd Level Food Court, Building B, SM City Bicutan, Doña Soledad Ave., Parañaque City"),
};
const SERVICE = env("LALAMOVE_SERVICE", "MOTORCYCLE");
const ACTIVE = ["ASSIGNING_DRIVER", "ON_GOING", "PICKED_UP"];

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const toE164 = (p: string) => {
  const d = String(p || "").replace(/[^\d+]/g, "");
  if (/^\+639\d{9}$/.test(d)) return d;
  if (/^09\d{9}$/.test(d)) return "+63" + d.slice(1);
  if (/^639\d{9}$/.test(d)) return "+" + d;
  return d;
};

async function hmacHex(secret: string, msg: string) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(msg));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Signed call to Lalamove API v3. Body is wrapped in {data: ...} as the API expects.
async function ll(method: string, path: string, data?: unknown) {
  const body = data === undefined ? "" : JSON.stringify({ data });
  const ts = Date.now().toString();
  const sig = await hmacHex(SECRET, `${ts}\r\n${method}\r\n${path}\r\n\r\n${body}`);
  const res = await fetch(BASE + path, {
    method,
    headers: {
      Authorization: `hmac ${KEY}:${ts}:${sig}`,
      Market: "PH",
      "Request-ID": crypto.randomUUID(),
      "Content-Type": "application/json",
    },
    body: body || undefined,
  });
  const text = await res.text();
  let parsed: any = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { /* not json */ }
  if (!res.ok) {
    const msg = parsed?.errors?.map((e: any) => e.message || e.id).join("; ") || parsed?.message || text || `HTTP ${res.status}`;
    throw new Error(`Lalamove: ${msg}`);
  }
  return parsed?.data ?? parsed;
}

async function loadOrder(id: string) {
  const { data, error } = await db.from("online_orders").select("*").eq("id", id).single();
  if (error || !data) throw new Error("Order not found");
  return data;
}

function checkBookable(o: any) {
  if (o.order_type !== "delivery") throw new Error("Pickup order ito, hindi delivery.");
  if (!["accepted", "ready", "out_for_delivery"].includes(o.status)) throw new Error("I-accept muna ang order bago mag-book ng rider.");
  if (!o.delivery_lat || !o.delivery_lng) throw new Error("Walang naka-pin na lokasyon ang order.");
  if (Date.now() - new Date(o.created_at).getTime() > 24 * 3600 * 1000) throw new Error("Lumang order na (higit 24 oras).");
  if (o.lalamove_order_id && ACTIVE.includes(o.lalamove_status || "")) throw new Error("May naka-book nang rider para sa order na ito.");
  if (LL_ENV === "production" && String(o.customer_name || "").startsWith("[TEST]")) throw new Error("TEST order: hindi puwedeng mag-book ng totoong rider.");
}

const stopsFor = (o: any) => [
  { coordinates: { lat: String(STORE.lat), lng: String(STORE.lng) }, address: STORE.address },
  {
    coordinates: { lat: String(o.delivery_lat), lng: String(o.delivery_lng) },
    address: [o.delivery_address, o.delivery_landmark ? `(Landmark: ${o.delivery_landmark})` : ""].filter(Boolean).join(" "),
  },
];

const statusNote = (st: string, drv: any) => {
  const who = drv ? [drv.name, drv.plateNumber, drv.phone].filter(Boolean).join(" · ") : "";
  switch (st) {
    case "ASSIGNING_DRIVER": return "Lalamove: naghahanap ng rider…";
    case "ON_GOING": return `Lalamove: papunta na ang rider sa tindahan${who ? " — " + who : ""}`;
    case "PICKED_UP": return `Lalamove: nasa rider na${who ? " — " + who : ""}`;
    case "COMPLETED": return `Lalamove: na-deliver${who ? " — " + who : ""}`;
    default: return `Lalamove: ${st}${who ? " — " + who : ""}`;
  }
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  let p: any = {};
  try { p = await req.json(); } catch { return json({ error: "Invalid JSON" }, 400); }
  const action = String(p.action || "");

  if (action === "config") {
    return json({ configured: !!(KEY && SECRET), senderPhone: !!toE164(SENDER_PHONE).match(/^\+\d{8,15}$/), env: LL_ENV });
  }
  if (!KEY || !SECRET) return json({ error: "Hindi pa naka-set ang Lalamove API keys (LALAMOVE_API_KEY / LALAMOVE_API_SECRET)." }, 503);

  try {
    const id = String(p.order_id || "");
    if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: "order_id required" }, 400);
    const o = await loadOrder(id);

    if (action === "quote") {
      checkBookable(o);
      const q = await ll("POST", "/v3/quotations", { serviceType: SERVICE, language: "en_PH", stops: stopsFor(o), isRouteOptimized: false });
      return json({
        quotationId: q.quotationId, expiresAt: q.expiresAt,
        total: Number(q.priceBreakdown?.total), currency: q.priceBreakdown?.currency || "PHP",
        senderStopId: q.stops?.[0]?.stopId, recipientStopId: q.stops?.[1]?.stopId,
        customerPaid: Number(o.delivery_fee) || 0, env: LL_ENV,
      });
    }

    if (action === "place") {
      checkBookable(o);
      const sender = toE164(SENDER_PHONE);
      if (!/^\+\d{8,15}$/.test(sender)) return json({ error: "Kulang ang LALAMOVE_SENDER_PHONE (contact number ng tindahan) sa Supabase secrets." }, 503);
      const { quotation_id, sender_stop_id, recipient_stop_id } = p;
      if (!quotation_id || !sender_stop_id || !recipient_stop_id) return json({ error: "Kumuha muna ng quote." }, 400);
      const remarks = [`Order ${o.order_code}`, o.delivery_landmark ? `Landmark: ${o.delivery_landmark}` : "", "Kunin sa Oniisan Tempura, 2nd Level Food Court, SM Bicutan"].filter(Boolean).join(" · ");
      const r = await ll("POST", "/v3/orders", {
        quotationId: String(quotation_id),
        sender: { stopId: String(sender_stop_id), name: SENDER_NAME, phone: sender },
        recipients: [{ stopId: String(recipient_stop_id), name: String(o.customer_name || "Customer").replace(/^\[TEST\]\s*/, ""), phone: toE164(o.customer_phone), remarks: remarks.slice(0, 1000) }],
        isPODEnabled: true,
        metadata: { onlineOrderId: o.id, orderCode: o.order_code },
      });
      const st = r.status || "ASSIGNING_DRIVER";
      await db.from("online_orders").update({
        lalamove_order_id: r.orderId, lalamove_status: st, lalamove_share_link: r.shareLink || null,
        lalamove_fee: Number(r.priceBreakdown?.total) || null, lalamove_driver: null,
        lalamove_booked_at: new Date().toISOString(), lalamove_env: LL_ENV, rider_note: statusNote(st, null),
      }).eq("id", o.id);
      return json({ ok: true, orderId: r.orderId, status: st, shareLink: r.shareLink, fee: Number(r.priceBreakdown?.total) || null });
    }

    if (action === "refresh") {
      if (!o.lalamove_order_id) return json({ error: "Walang Lalamove booking ang order na ito." }, 400);
      const r = await ll("GET", `/v3/orders/${o.lalamove_order_id}`);
      let drv: any = null;
      if (r.driverId) {
        try {
          const d = await ll("GET", `/v3/orders/${o.lalamove_order_id}/drivers/${r.driverId}`);
          drv = { name: d.name, phone: d.phone, plateNumber: d.plateNumber, photo: d.photo || null };
        } catch { /* driver details only available near pickup time */ }
      }
      const st = r.status;
      const upd: any = { lalamove_status: st, lalamove_share_link: r.shareLink || o.lalamove_share_link, rider_note: statusNote(st, drv || o.lalamove_driver) };
      if (drv) upd.lalamove_driver = drv;
      if (st === "PICKED_UP" && ["accepted", "ready"].includes(o.status)) upd.status = "out_for_delivery";
      if (st === "COMPLETED" && o.status !== "completed") upd.status = "completed";
      await db.from("online_orders").update(upd).eq("id", o.id);
      return json({ ok: true, status: st, driver: drv || o.lalamove_driver, shareLink: upd.lalamove_share_link, orderStatus: upd.status || o.status });
    }

    if (action === "cancel") {
      if (!o.lalamove_order_id || !ACTIVE.includes(o.lalamove_status || "")) return json({ error: "Walang aktibong Lalamove booking." }, 400);
      await ll("DELETE", `/v3/orders/${o.lalamove_order_id}`);
      await db.from("online_orders").update({ lalamove_status: "CANCELED", rider_note: "Lalamove: na-cancel ng tindahan", ...(o.status === "out_for_delivery" ? { status: "ready" } : {}) }).eq("id", o.id);
      return json({ ok: true });
    }

    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    return json({ error: String((e as Error).message || e) }, 400);
  }
});
