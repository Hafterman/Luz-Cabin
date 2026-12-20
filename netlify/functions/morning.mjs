// חיבור בין דוחות ההכנסות (Airbnb ו-Grow) לבין מורנינג (חשבונית ירוקה).
// הפרטים הרגישים נשמרים רק במשתני סביבה ב-Netlify, לא בקוד:
//   ADMIN_PASSWORD      סיסמה לעמוד הניהול
//   MORNING_API_ID      מזהה מפתח ה-API של מורנינג
//   MORNING_API_SECRET  הסוד של מפתח ה-API
//   MORNING_ENV         "sandbox" לבדיקות (ברירת מחדל) או "production" להפקה אמיתית
//   MURSHE_FROM         התאריך שממנו העסק עוסק מורשה, למשל 2027-01-01
const BASES = {
  production: "https://api.greeninvoice.co.il/api/v1",
  sandbox: "https://sandbox.d.greeninvoice.co.il/api/v1",
};
// מאז עדכון ה-API של 2026, הטוקן מונפק בשירות זהות נפרד (OAuth client credentials)
const TOKEN_URLS = {
  production: "https://api.morning.co/idp/v1/oauth/token",
  sandbox: "https://api.sandbox.morning.dev/idp/v1/oauth/token",
};
const env = () => (process.env.MORNING_ENV === "production" ? "production" : "sandbox");
const base = () => BASES[env()];
const RECEIPT = 400;          // קבלה (עוסק פטור)
const TAX_INVOICE_RECEIPT = 320; // חשבונית מס / קבלה (עוסק מורשה)

async function token() {
  const res = await fetch(TOKEN_URLS[env()], {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ grant_type: "client_credentials",
      client_id: process.env.MORNING_API_ID, client_secret: process.env.MORNING_API_SECRET }),
  });
  const data = await res.json().catch(() => ({}));
  const tk = data.token || data.access_token;
  if (!res.ok || !tk) throw new Error(`מורנינג סירבה להתחברות (${res.status}): ${data.error_description || data.error || data.errorMessage || ""}`);
  return tk;
}

async function api(tk, path, body) {
  const res = await fetch(`${base()}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${tk}` },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.errorMessage || `שגיאה ${res.status}`);
  return data;
}

// מסמכים שכבר קיימים במורנינג בטווח התאריכים (מורחב, כי קבלה ידנית יכולה להיות בתאריך אחר)
const shift = (d, days) => { const x = new Date(d + "T00:00:00Z"); x.setUTCDate(x.getUTCDate() + days); return x.toISOString().slice(0, 10); };
async function existingDocs(tk, fromDate, toDate) {
  const codes = new Set(), docs = [];
  for (let page = 1; page <= 30; page++) {
    const r = await api(tk, "/documents/search", { fromDate: shift(fromDate, -45), toDate: shift(toDate, 60), page, pageSize: 100 });
    for (const d of r.items || []) {
      const text = `${d.description || ""} ${d.remarks || ""}`;
      const m = [...text.matchAll(/(?:Airbnb|Grow)\s+([A-Z0-9]{6,})/g)].map(x => x[1]);
      m.forEach(c => codes.add(c));
      if (!m.length) docs.push({
        number: d.number, type: d.type, date: d.documentDate || d.date || "",
        name: (d.client && d.client.name) || "", amount: Number(d.amount ?? d.total ?? 0),
        status: d.status,
      });
    }
    if (!r.pages || page >= r.pages) break;
  }
  return { codes: [...codes], docs };
}
const existingCodes = async (tk, f, t) => (await existingDocs(tk, f, t)).codes;

// מורנינג לא מאפשר מסמך בתאריך מוקדם מהמסמך האחרון מאותו סוג, אז המסמך מופק בתאריך של היום,
// ותאריך התשלום בפועל (ההעברה מ-Airbnb) נשמר בשורת התשלום ובהערות.
const todayIL = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jerusalem" });
function documentFor(b) {
  const murshe = b.date >= (process.env.MURSHE_FROM || "2027-01-01");
  const src = b.source === "Grow" ? "Grow" : "Airbnb";
  const paid = b.date.split("-").reverse().join(".");
  const pay = { date: b.date, type: Number(b.paymentType) || 4, price: b.amount, currency: "ILS" };
  if (pay.type === 3) { pay.dealType = 1; pay.numPayments = 1; if (b.card) pay.cardNum = String(b.card); }
  if (pay.type === 10) pay.appType = Number(b.appType) || 1; // אפליקציית תשלום: 1 = ביט
  const doc = {
    type: murshe ? TAX_INVOICE_RECEIPT : RECEIPT,
    date: todayIL(),
    lang: "he",
    currency: "ILS",
    description: `${src} ${b.code}`,
    remarks: src === "Grow"
      ? `תשלום ישיר (Grow) ${b.code} · שולם ב-${paid}${b.desc ? ` · ${b.desc}` : ""}`
      : `הזמנת Airbnb ${b.code} · הועבר ב-${paid}${b.start ? ` · כניסה ${b.start}` : ""}${b.nights ? ` · ${b.nights} לילות` : ""}`,
    client: { name: b.guest || (src === "Grow" ? "אורח" : "אורח Airbnb"), add: false },
    payment: [pay],
  };
  if (murshe) {
    doc.income = [{
      description: `לינה ב-Luz Cabin${b.desc ? ` · ${b.desc}` : ""}${b.nights ? ` · ${b.nights} לילות` : ""}${b.start ? ` מ-${b.start}` : ""}`,
      quantity: 1, price: b.amount, currency: "ILS", vatType: 1, // המחיר כולל מע״מ
    }];
  }
  return doc;
}

export default async (req) => {
  if (req.method !== "POST") return Response.json({ error: "POST only" }, { status: 405 });
  const pass = process.env.ADMIN_PASSWORD;
  let given = req.headers.get("x-admin-password") || "";
  try { given = decodeURIComponent(given); } catch {}
  if (!pass || given !== pass)
    return Response.json({ error: "סיסמה שגויה" }, { status: 401 });
  if (!process.env.MORNING_API_ID || !process.env.MORNING_API_SECRET)
    return Response.json({ error: "חסרים MORNING_API_ID / MORNING_API_SECRET ב-Netlify" }, { status: 500 });

  try {
    const body = await req.json();
    const tk = await token();
    if (body.action === "check") {
      const ex = await existingDocs(tk, body.fromDate, body.toDate);
      return Response.json({ env: env(), murshe_from: process.env.MURSHE_FROM || "2027-01-01",
        existing: ex.codes, manual: ex.docs });
    }
    if (body.action === "create") {
      const done = new Set(await existingCodes(tk, body.fromDate, body.toDate));
      const results = [];
      for (const b of body.bookings || []) {
        if (done.has(b.code)) { results.push({ code: b.code, status: "skipped", message: "כבר קיים מסמך" }); continue; }
        try {
          const d = await api(tk, "/documents", documentFor(b));
          done.add(b.code);
          results.push({ code: b.code, status: "ok", number: d.number, type: d.type,
            url: (d.url && (d.url.he || d.url.origin)) || null });
        } catch (e) {
          results.push({ code: b.code, status: "error", message: e.message });
        }
        await new Promise(r => setTimeout(r, 300));
      }
      return Response.json({ env: env(), results });
    }
    return Response.json({ error: "פעולה לא מוכרת" }, { status: 400 });
  } catch (e) {
    return Response.json({ error: e.message }, { status: 502 });
  }
};

export const config = { path: "/api/morning" };
