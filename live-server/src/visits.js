// Private visit counter for Last Free Roam, stored in the same D1 database as the tip board.
// What it keeps: plain daily totals only (page views, phone or computer, country,
// the site a visitor came from, and which tabs were opened). Each total is its own
// number; nothing links one total to another, to a person or to a device.
// What it never keeps: IP addresses, hashes of them, cookies, device ids or user agents.
// There is no public read route. The numbers show only on the /mod page (MOD_KEY)
// or to someone with access to the Cloudflare account.
const ORIGINS = ["https://vicewirehub.com", "http://vicewirehub.com", "https://www.vicewirehub.com", "http://www.vicewirehub.com"];
const TABS = ["path", "people", "clips", "field", "dares", "board", "crew"];
const BOT_RE = /bot|crawl|spider|slurp|headless|lighthouse|preview|facebookexternalhit|embedly|pingdom|monitor|curl|wget|python|node-fetch|axios/i;
const KEEP_DAYS = 400, MAX_REFS_PER_DAY = 150;

const SCHEMA = "CREATE TABLE IF NOT EXISTS visits (day TEXT NOT NULL, kind TEXT NOT NULL, key TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, kind, key))";
let ready = false;
async function ensure(env) {
  if (ready) return;
  await env.DB.prepare(SCHEMA).run();
  ready = true;
}

// The day in Chicago time, so totals line up with the site owner's day.
export function chicagoDay(d = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

export function refKey(v) {
  let h = String(v || "").toLowerCase().trim();
  if (!h) return "direct";
  h = h.replace(/^www\./, "").replace(/^m\./, "");
  if (!/^[a-z0-9.-]{1,60}$/.test(h) || !h.includes(".")) return "other";
  if (h === "vicewirehub.com" || h.endsWith(".vicewirehub.com")) return "";
  if (/(^|\.)google\.[a-z.]+$/.test(h)) return "google";
  if (/(^|\.)bing\.com$/.test(h)) return "bing";
  if (/(^|\.)reddit\.com$/.test(h)) return "reddit";
  if (/(^|\.)(t\.co|x\.com|twitter\.com)$/.test(h)) return "x";
  if (/(^|\.)(youtube\.com|youtu\.be)$/.test(h)) return "youtube";
  if (/(^|\.)(facebook\.com|fb\.com|instagram\.com|l\.instagram\.com)$/.test(h)) return h.includes("instagram") ? "instagram" : "facebook";
  if (/(^|\.)tiktok\.com$/.test(h)) return "tiktok";
  if (/(^|\.)discord(app)?\.com$/.test(h)) return "discord";
  return h;
}

const add = (env, day, kind, key) =>
  env.DB.prepare("INSERT INTO visits (day, kind, key, n) VALUES (?, ?, ?, 1) ON CONFLICT (day, kind, key) DO UPDATE SET n = n + 1").bind(day, kind, key);

// POST /board/hit with a small JSON text body. Always answers 204 with no body,
// so the route can't be used to read anything.
export async function handleHit(req, env) {
  const done = new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  if (req.method !== "POST" || !env.DB) return done;
  if (!ORIGINS.includes(req.headers.get("origin") || "")) return done;
  const ua = req.headers.get("user-agent") || "";
  if (!ua || BOT_RE.test(ua)) return done;
  let b;
  try {
    const text = await req.text();
    if (text.length > 600) return done;
    b = JSON.parse(text);
  } catch (e) { return done; }
  if (!b || typeof b !== "object") return done;
  try {
    await ensure(env);
    const day = chicagoDay();
    const rows = [];
    if (b.e === "view") {
      rows.push(add(env, day, "view", "all"));
      rows.push(add(env, day, "device", /Mobi|Android|iPhone|iPad/i.test(ua) ? "phone" : "computer"));
      const c = req.cf && typeof req.cf.country === "string" && /^[A-Z]{2}$/.test(req.cf.country) ? req.cf.country : "unknown";
      rows.push(add(env, day, "country", c));
      let r = refKey(b.ref);
      if (r && r !== "direct" && r !== "other") {
        const known = await env.DB.prepare("SELECT 1 FROM visits WHERE day = ? AND kind = 'ref' AND key = ?").bind(day, r).first();
        if (!known) {
          const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM visits WHERE day = ? AND kind = 'ref'").bind(day).first();
          if (n && n.n >= MAX_REFS_PER_DAY) r = "other";
        }
      }
      if (r) rows.push(add(env, day, "ref", r));
    } else if (b.e === "tabs" && Array.isArray(b.tabs)) {
      const seen = new Set(b.tabs.filter(t => TABS.includes(t)));
      for (const t of seen) rows.push(add(env, day, "tab", t));
    }
    if (rows.length) await env.DB.batch(rows);
    if (Math.random() < 0.01) {
      const cut = chicagoDay(new Date(Date.now() - KEEP_DAYS * 864e5));
      await env.DB.prepare("DELETE FROM visits WHERE day < ?").bind(cut).run();
    }
  } catch (e) { /* counting must never break the page */ }
  return done;
}

// Totals for the /mod page: last 30 days by day, plus 30-day totals by kind.
export async function visitStats(env) {
  if (!env.DB) return { on: false };
  await ensure(env);
  const since = chicagoDay(new Date(Date.now() - 29 * 864e5));
  const days = (await env.DB.prepare("SELECT day, n FROM visits WHERE kind = 'view' AND day >= ? ORDER BY day DESC").bind(since).all()).results || [];
  const kinds = (await env.DB.prepare("SELECT kind, key, SUM(n) AS n FROM visits WHERE kind != 'view' AND day >= ? GROUP BY kind, key ORDER BY n DESC").bind(since).all()).results || [];
  const pick = k => kinds.filter(r => r.kind === k).slice(0, 15).map(r => ({ key: r.key, n: r.n }));
  return { on: true, days, device: pick("device"), country: pick("country"), ref: pick("ref"), tab: pick("tab") };
}
