// Offline test of the private visit counter. Needs no installs: node test/visits-test.mjs
import { DatabaseSync } from "node:sqlite";
import { handleHit, visitStats, refKey, chicagoDay } from "../src/visits.js";
const db = new DatabaseSync(":memory:");
const stmt = (sql, args = []) => ({
  bind: (...a) => stmt(sql, a),
  run: async () => { db.prepare(sql).run(...args); return { success: true }; },
  first: async () => db.prepare(sql).get(...args) ?? null,
  all: async () => ({ results: db.prepare(sql).all(...args) }),
});
const env = { DB: { prepare: s => stmt(s), batch: async list => { for (const s of list) await s.run(); } } };
let fails = 0;
const ok = (c, l) => { console.log((c ? "PASS " : "FAIL ") + l); if (!c) fails++; };
const PHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile Safari";
const PC = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130";
const hit = (body, h = {}) => {
  const r = new Request("https://w.example/board/hit", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { origin: "https://vicewirehub.com", "user-agent": PC, "cf-connecting-ip": "9.9.9.9", ...h } });
  Object.defineProperty(r, "cf", { value: { country: "US" } });
  return handleHit(r, env);
};
let r = await hit({ e: "view", ref: "www.reddit.com" });
ok(r.status === 204 && (await r.text()) === "", "answers 204 with no body");
await hit({ e: "view", ref: "" }, { "user-agent": PHONE });
await hit({ e: "view", ref: "vicewirehub.com" });
await hit({ e: "view" }, { origin: "https://evil.example" });
await hit({ e: "view" }, { "user-agent": "Googlebot/2.1" });
await hit({ e: "view" }, { "user-agent": "" });
await hit("not json");
await hit("x".repeat(900));
await hit({ e: "tabs", tabs: ["clips", "clips", "dares", "<script>", "admin"] });
const s = await visitStats(env);
ok(s.days.length === 1 && s.days[0].n === 3 && s.days[0].day === chicagoDay(), "3 real views counted, bots and other sites skipped");
ok(JSON.stringify(s.device) === JSON.stringify([{ key: "computer", n: 2 }, { key: "phone", n: 1 }]), "phone vs computer");
ok(s.ref.find(x => x.key === "reddit")?.n === 1 && s.ref.find(x => x.key === "direct")?.n === 1 && s.ref.length === 2, "came-from sites, own site skipped");
ok(s.tab.length === 2 && s.tab.every(x => x.n === 1), "only known tabs, once each");
ok(s.country[0].key === "US" && s.country[0].n === 3, "country totals");
const cols = db.prepare("PRAGMA table_info(visits)").all().map(c => c.name).join(",");
ok(cols === "day,kind,key,n", "table holds only day, kind, key, count");
const dump = JSON.stringify(db.prepare("SELECT * FROM visits").all());
ok(!dump.includes("9.9.9.9") && !dump.includes("Mozilla"), "no IP or browser string stored");
ok(refKey("t.co") === "x" && refKey("evil<x>") === "other" && refKey("m.facebook.com") === "facebook", "referrer names cleaned");
for (let i = 0; i < 160; i++) await hit({ e: "view", ref: "site" + i + ".example" });
const refs = db.prepare("SELECT COUNT(*) AS n FROM visits WHERE kind='ref'").get().n;
ok(refs <= 152, "referrer list capped per day (" + refs + ")");
console.log(fails ? fails + " failed" : "all passed");
process.exit(fails ? 1 : 0);
