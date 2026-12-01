// מחזיר רק אילו לילות תפוסים, בלי שום פרט על האורחים.
// כתובת יומן ה-Airbnb נשמרת במשתנה סביבה AIRBNB_ICAL_URL ב-Netlify, ולא בקוד.
const toDate = s => new Date(Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8)));
const iso = d => d.toISOString().slice(0, 10);

export default async () => {
  const url = process.env.AIRBNB_ICAL_URL;
  if (!url) return Response.json({ error: "AIRBNB_ICAL_URL is not set" }, { status: 500 });
  try {
    const res = await fetch(url, { headers: { "User-Agent": "LuzCabin-availability" } });
    if (!res.ok) throw new Error(`iCal ${res.status}`);
    const text = (await res.text()).replace(/\r\n[ \t]/g, "");
    const busy = new Set();
    for (const ev of text.split("BEGIN:VEVENT").slice(1)) {
      const s = ev.match(/DTSTART[^:\n]*:(\d{8})/);
      const e = ev.match(/DTEND[^:\n]*:(\d{8})/);
      if (!s || !e) continue;
      const end = toDate(e[1]);
      for (let d = toDate(s[1]); d < end; d.setUTCDate(d.getUTCDate() + 1)) busy.add(iso(d));
    }
    return Response.json(
      { busy: [...busy].sort(), updated: new Date().toISOString() },
      { headers: { "Cache-Control": "public, max-age=900" } }
    );
  } catch (err) {
    return Response.json({ error: "could not load calendar" }, { status: 502 });
  }
};

export const config = { path: "/api/availability" };
