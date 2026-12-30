// Portfolio server: static files + a small private, cookieless visit tracker (no dependencies).
const http = require("http"), fs = require("fs"), path = require("path"), crypto = require("crypto"), os = require("os");
const ROOT = __dirname, PORT = process.env.PORT || 3000;
const TYPES = {".html":"text/html; charset=utf-8",".css":"text/css",".js":"text/javascript",".json":"application/json",".svg":"image/svg+xml",".png":"image/png",".jpg":"image/jpeg",".jpeg":"image/jpeg",".webp":"image/webp",".gif":"image/gif",".ico":"image/x-icon",".mp4":"video/mp4",".pdf":"application/pdf",".woff2":"font/woff2"};
const BLOCK = /(^|\/)(\.|node_modules|package(-lock)?\.json$|server\.js$)/;

/* ---------- stats storage (outside the deployed folder, so it survives deploys) ---------- */
function pickDataDir() {
  const tries = [];
  if (process.env.STATS_DIR) tries.push(process.env.STATS_DIR);
  let d = ROOT;
  while (d !== path.dirname(d)) { if (path.basename(d) === "public_html") { tries.push(path.join(path.dirname(d), "data", "portfolio-stats")); break; } d = path.dirname(d); }
  tries.push(path.join(os.homedir(), "portfolio-stats"), path.join(ROOT, ".stats"));
  for (const t of tries) { try { fs.mkdirSync(t, { recursive: true }); fs.accessSync(t, fs.constants.W_OK); return t; } catch (_) {} }
  return null;
}
const DATA = pickDataDir();
function secret(name, len) {
  if (!DATA) return crypto.randomBytes(len).toString("hex");
  const f = path.join(DATA, name);
  try { return fs.readFileSync(f, "utf8").trim(); } catch (_) {}
  const v = crypto.randomBytes(len).toString("hex"); try { fs.writeFileSync(f, v + "\n", { mode: 0o600 }); } catch (_) {} return v;
}
const SALT = secret(".salt", 16);
const KEY = (process.env.STATS_KEY || secret("ACCESS-KEY.txt", 12)).trim();
const EVENTS = new Set(["visit", "project", "project_time", "feed", "cv", "email_menu", "email", "linkedin", "contact", "store"]);
const BOT = /bot|crawl|spider|slurp|preview|headless|lighthouse|pingdom|monitor|curl|wget|python|axios|facebookexternalhit|embedly/i;
const rate = new Map();
const clip = (v, n = 120) => String(v == null ? "" : v).replace(/[\u0000-\u001f]/g, " ").slice(0, n);

function track(req, body) {
  if (!DATA) return;
  let j; try { j = JSON.parse(body); } catch (_) { return; }
  if (!j || !EVENTS.has(j.e)) return;
  const ua = req.headers["user-agent"] || ""; if (BOT.test(ua)) return;
  const ip = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0].trim();
  const day = new Date().toISOString().slice(0, 10);
  const vh = crypto.createHash("sha256").update(SALT + day + ip + ua).digest("hex").slice(0, 12);   // no IP is stored
  const now = Date.now(), r = rate.get(vh) || { t: now, n: 0 };
  if (now - r.t > 60000) { r.t = now; r.n = 0 } if (++r.n > 120) return; rate.set(vh, r);
  if (rate.size > 5000) rate.clear();
  const country = clip(req.headers["cf-ipcountry"] || req.headers["x-country-code"] || req.headers["geoip-country-code"] || "", 4);
  const ev = { t: new Date().toISOString(), e: j.e, s: clip(j.s, 16), v: vh, p: clip(j.p), n: clip(j.n, 160), x: clip(j.x, 40),
    sec: Math.max(0, Math.min(7200, +j.sec || 0)), sc: Math.max(0, Math.min(100, +j.sc || 0)),
    ref: clip(j.ref, 80), dev: clip(j.dev, 10), lang: clip(j.lang, 12), path: clip(j.path, 60), c: country };
  const f = path.join(DATA, "events-" + day.slice(0, 7) + ".jsonl");
  fs.stat(f, (err, st) => { if (!err && st.size > 60e6) return; fs.appendFile(f, JSON.stringify(ev) + "\n", () => {}); });
}

/* ---------- dashboard ---------- */
function projects() {
  try {
    const s = fs.readFileSync(path.join(ROOT, "index.html"), "utf8"), i = s.indexOf("const P=[\n"), j = s.indexOf("\n];", i);
    return [...s.slice(i, j).matchAll(/\{t:"([^"]+)"[^\n]*?id:"([^"]+)"/g)].map(m => ({ t: m[1], id: m[2] }));
  } catch (_) { return []; }
}
function readEvents(days) {
  if (!DATA) return [];
  const since = days ? Date.now() - days * 864e5 : 0, out = [];
  let files = []; try { files = fs.readdirSync(DATA).filter(f => /^events-\d{4}-\d{2}\.jsonl$/.test(f)).sort(); } catch (_) {}
  for (const f of files) {
    let txt = ""; try { txt = fs.readFileSync(path.join(DATA, f), "utf8"); } catch (_) { continue; }
    for (const line of txt.split("\n")) { if (!line) continue; try { const e = JSON.parse(line); if (Date.parse(e.t) >= since) out.push(e); } catch (_) {} }
  }
  return out;
}
const H = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmtSec = s => !s ? "—" : s < 60 ? Math.round(s) + "s" : Math.floor(s / 60) + "m " + String(Math.round(s % 60)).padStart(2, "0") + "s";
function tally(arr, key) { const m = new Map(); for (const e of arr) { const k = key(e); if (k) m.set(k, (m.get(k) || 0) + 1); } return [...m].sort((a, b) => b[1] - a[1]); }

function dashboard(days, key) {
  const ev = readEvents(days), P = projects();
  const sessions = new Set(ev.map(e => e.s).filter(Boolean)), visits = ev.filter(e => e.e === "visit");
  const visitors = new Set(visits.map(e => e.v)).size;
  const per = new Map(P.map(p => [p.id, { t: p.t, opens: 0, ses: new Set(), time: [], sc: [] }]));
  for (const e of ev) {
    if (e.e !== "project" && e.e !== "project_time") continue;
    if (!per.has(e.p)) per.set(e.p, { t: e.n || e.p, opens: 0, ses: new Set(), time: [], sc: [], gone: 1 });
    const r = per.get(e.p);
    if (e.e === "project") { r.opens++; r.ses.add(e.s); }
    else { const k = e.s || e.t; const o = (r.tm || (r.tm = new Map())).get(k) || { sec: 0, sc: 0 }; o.sec += e.sec; o.sc = Math.max(o.sc, e.sc); r.tm.set(k, o); }
  }
  for (const r of per.values()) for (const o of (r.tm ? r.tm.values() : [])) { if (o.sec >= 1) r.time.push(o.sec); r.sc.push(o.sc); }
  const avg = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0;
  const rows = [...per].map(([id, r]) => ({ id, ...r, uniq: r.ses.size, at: avg(r.time), as: avg(r.sc) })).filter(r => !r.gone || r.opens);
  rows.sort((a, b) => b.uniq - a.uniq || b.opens - a.opens);
  const maxU = Math.max(1, ...rows.map(r => r.uniq));
  const count = n => ev.filter(e => e.e === n).length;
  const uniqCount = n => new Set(ev.filter(e => e.e === n).map(e => e.s)).size;
  const nDays = days || Math.max(1, Math.ceil((Date.now() - Math.min(Date.now(), ...visits.map(e => Date.parse(e.t)))) / 864e5));
  const daily = []; for (let i = Math.min(nDays, 90) - 1; i >= 0; i--) { const d = new Date(Date.now() - i * 864e5).toISOString().slice(0, 10); daily.push([d, new Set(visits.filter(e => e.t.startsWith(d)).map(e => e.s)).size]); }
  const maxD = Math.max(1, ...daily.map(d => d[1]));
  const bars = daily.map(([d, n], i) => { const w = 100 / daily.length, h = n / maxD * 100; return `<rect x="${(i * w + w * .15).toFixed(2)}%" y="${100 - h}%" width="${(w * .7).toFixed(2)}%" height="${h}%" rx="2"><title>${d}: ${n}</title></rect>`; }).join("");
  const list = (pairs, empty) => pairs.length ? `<ol class="kv">${pairs.slice(0, 8).map(([k, v]) => `<li><span>${H(k)}</span><b>${v}</b></li>`).join("")}</ol>` : `<p class="mut">${empty}</p>`;
  const bySes = new Map(); for (const e of ev) { if (!e.s) continue; const s = bySes.get(e.s) || { t: e.t, dev: "", ref: "", c: "", lang: "", pj: [], acts: new Set() }; if (e.e === "visit") { s.t = e.t; s.dev = e.dev; s.ref = e.ref; s.c = e.c; s.lang = e.lang; } if (e.e === "project" && !s.pj.includes(e.n)) s.pj.push(e.n); if (["cv", "email", "linkedin", "contact"].includes(e.e)) s.acts.add(e.e === "cv" ? "CV ↓" : e.e === "email" ? "Email" : e.e === "linkedin" ? "LinkedIn" : "Form ✉"); bySes.set(e.s, s); }
  const recent = [...bySes.values()].sort((a, b) => b.t.localeCompare(a.t)).slice(0, 25);
  const tz = t => new Date(t).toLocaleString("en-GB", { timeZone: "Asia/Jerusalem", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
  const per2 = [[7, "7 days"], [30, "30 days"], [90, "90 days"], [0, "All time"]].map(([d, l]) => `<a href="?k=${encodeURIComponent(key)}&d=${d}" class="${d === days ? "on" : ""}">${l}</a>`).join("");
  const opened = rows.filter(r => r.uniq).length;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>Portfolio stats</title>
<link href="https://fonts.googleapis.com/css2?family=Montserrat:ital,wght@1,900&family=Inter+Tight:wght@400;500;600&display=swap" rel="stylesheet">
<style>:root{color-scheme:dark;--bg:#0a0918;--pan:#15122b;--ln:rgba(255,255,255,.1);--tx:#f5f1fb;--mut:#a9a2c4;--pk:#ff3fc8;--cy:#3fe0ff}
*{box-sizing:border-box;margin:0}body{background:var(--bg);color:var(--tx);font:15px/1.5 "Inter Tight",system-ui,sans-serif;padding:28px max(16px,4vw) 60px}
h1{font:900 italic clamp(30px,5vw,54px)/1 Montserrat,sans-serif;text-transform:uppercase;letter-spacing:-.02em}h1 em{color:var(--pk);font-style:italic}
h2{font:600 12px "Inter Tight";letter-spacing:.18em;text-transform:uppercase;color:var(--mut);margin-bottom:14px}
.top{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:end;gap:16px;margin-bottom:26px}.per{display:flex;gap:6px;flex-wrap:wrap}
.per a{padding:7px 14px;border-radius:99px;border:1px solid var(--ln);color:#ddd;text-decoration:none;font-weight:600;font-size:13px}.per a.on{background:#fff;color:#0a0918}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin-bottom:12px}
.k{background:var(--pan);border:1px solid var(--ln);border-radius:14px;padding:16px}.k b{display:block;font:900 italic 34px/1 Montserrat,sans-serif}.k span{color:var(--mut);font-size:13px}
.k.hl b{color:var(--pk);text-shadow:0 0 18px rgba(255,63,200,.5)}
.card{background:var(--pan);border:1px solid var(--ln);border-radius:16px;padding:20px;margin-top:12px;min-width:0}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px}
svg.ch{width:100%;height:120px;display:block}svg.ch rect{fill:var(--pk)}svg.ch rect:hover{fill:var(--cy)}
.tw{overflow-x:auto}table{width:100%;border-collapse:collapse;font-size:14px}th{text-align:left;font-weight:600;color:var(--mut);font-size:12px;letter-spacing:.08em;text-transform:uppercase;padding:8px 10px;border-bottom:1px solid var(--ln);white-space:nowrap}
td{padding:10px;border-bottom:1px solid var(--ln);vertical-align:middle}td.n{font-variant-numeric:tabular-nums;white-space:nowrap}
.bar{height:8px;border-radius:9px;background:linear-gradient(90deg,var(--pk),var(--cy));min-width:2px}tr.zero td{color:#7d7799}tr.zero .tag{display:inline-block}
.tag{display:none;margin-left:8px;padding:2px 8px;border-radius:99px;font-size:11px;border:1px solid #6b6585;color:#b9b2d3}
.kv{list-style:none;padding:0}.kv li{display:flex;justify-content:space-between;gap:12px;padding:6px 0;border-bottom:1px solid var(--ln)}.kv li span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mut{color:var(--mut)}.foot{margin-top:24px;color:var(--mut);font-size:13px}.rc td{font-size:13px}</style></head><body>
<div class="top"><div><h2>talyankovitz.com · private</h2><h1>Portfolio <em>stats</em></h1></div><nav class="per">${per2}</nav></div>
<div class="kpis"><div class="k hl"><b>${sessions.size}</b><span>Visits</span></div><div class="k"><b>${visitors}</b><span>Unique visitors / day, summed</span></div>
<div class="k"><b>${count("project")}</b><span>Project opens</span></div><div class="k"><b>${opened}/${P.length}</b><span>Projects opened at least once</span></div>
<div class="k hl"><b>${uniqCount("cv")}</b><span>CV downloads</span></div><div class="k"><b>${uniqCount("email")}</b><span>Email clicks</span></div>
<div class="k"><b>${uniqCount("linkedin")}</b><span>LinkedIn clicks</span></div><div class="k"><b>${count("contact")}</b><span>Contact form sent</span></div></div>
<div class="card"><h2>Visits per day</h2><svg class="ch" preserveAspectRatio="none">${bars}</svg><p class="mut" style="font-size:12px;margin-top:6px">${daily.length ? daily[0][0] + " → " + daily[daily.length - 1][0] : ""}</p></div>
<div class="card"><h2>Projects · which ones get opened</h2><div class="tw"><table><thead><tr><th>#</th><th>Project</th><th>Visitors who opened</th><th></th><th>Opens</th><th>Avg. time</th><th>Avg. scrolled</th></tr></thead><tbody>
${rows.map((r, i) => `<tr class="${r.uniq ? "" : "zero"}"><td class="n">${i + 1}</td><td>${H(r.t)}<span class="tag">not opened</span></td><td class="n"><b>${r.uniq}</b>${sessions.size ? ` <span class="mut">(${Math.round(r.uniq / sessions.size * 100)}%)</span>` : ""}</td><td style="width:22%">${r.uniq ? `<div class="bar" style="width:${r.uniq / maxU * 100}%"></div>` : ""}</td><td class="n">${r.opens}</td><td class="n">${fmtSec(r.at)}</td><td class="n">${r.sc.length ? Math.round(r.as) + "%" : "—"}</td></tr>`).join("")}
</tbody></table></div></div>
<div class="grid"><div class="card"><h2>Came from</h2>${list(tally(visits, e => e.ref || "Direct / unknown"), "No visits yet")}</div>
<div class="card"><h2>Device</h2>${list(tally(visits, e => e.dev), "No visits yet")}</div>
<div class="card"><h2>Language / country</h2>${list(tally(visits, e => e.c || e.lang), "No visits yet")}</div>
<div class="card"><h2>Other actions</h2><ol class="kv"><li><span>Opened the feed</span><b>${uniqCount("feed")}</b></li><li><span>Opened the email menu</span><b>${uniqCount("email_menu")}</b></li>${tally(ev.filter(e => e.e === "email"), e => "Email via " + (e.x || "link")).map(([k, v]) => `<li><span>${H(k)}</span><b>${v}</b></li>`).join("")}</ol></div></div>
<div class="card"><h2>Latest visits</h2><div class="tw"><table class="rc"><thead><tr><th>When (Israel)</th><th>Device</th><th>From</th><th>Projects viewed</th><th>Actions</th></tr></thead><tbody>
${recent.map(s => `<tr><td class="n">${tz(s.t)}</td><td>${H(s.dev || "—")}</td><td>${H(s.ref || "Direct")}${s.c ? " · " + H(s.c) : s.lang ? " · " + H(s.lang) : ""}</td><td>${s.pj.length ? H(s.pj.join(" → ")) : '<span class="mut">none</span>'}</td><td>${H([...s.acts].join(", ")) || '<span class="mut">—</span>'}</td></tr>`).join("") || '<tr><td colspan="5" class="mut">No visits yet. Data starts from the moment the tracker went live.</td></tr>'}
</tbody></table></div></div>
<p class="foot">Cookieless: no IP addresses or personal details are stored, only an anonymous daily hash. Visits from this browser are not counted.</p>
<script>try{localStorage.setItem("ty_owner","1")}catch(_){}</script></body></html>`;
}
const LOGIN = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Portfolio stats</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0a0918;color:#f5f1fb;font:16px system-ui}form{display:flex;flex-direction:column;gap:12px;width:min(320px,90vw)}input,button{padding:12px 14px;border-radius:12px;border:1px solid #3a355a;background:#15122b;color:inherit;font:inherit}button{background:#ff3fc8;border:0;color:#160616;font-weight:700;cursor:pointer}</style></head>
<body><form method="get"><b>Portfolio stats</b><input type="password" name="k" placeholder="Access key" aria-label="Access key" autofocus required><input type="hidden" name="d" value="30"><button>Open</button></form></body></html>`;

http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/api/t") {
    if (req.method !== "POST") { res.writeHead(405); return res.end(); }
    let body = ""; req.on("data", c => { body += c; if (body.length > 4096) req.destroy(); });
    req.on("end", () => { track(req, body); res.writeHead(204, { "Cache-Control": "no-store" }); res.end(); });
    return;
  }
  if (url.pathname === "/stats" || url.pathname === "/stats/") {
    const k = url.searchParams.get("k") || "", ok = k.length === KEY.length && crypto.timingSafeEqual(Buffer.from(k), Buffer.from(KEY));
    const d = [0, 7, 30, 90].includes(+url.searchParams.get("d")) ? +url.searchParams.get("d") : 30;
    res.writeHead(ok ? 200 : (k ? 403 : 200), { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" });
    return res.end(ok ? dashboard(d, k) : LOGIN);
  }
  let p = decodeURIComponent(url.pathname);
  if (p.endsWith("/")) p += "index.html";
  const file = path.normalize(path.join(ROOT, p));
  if (!file.startsWith(ROOT) || BLOCK.test(path.relative(ROOT, file))) { res.writeHead(404); return res.end("Not found"); }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) {
      if (!path.extname(p)) { res.writeHead(301, { Location: p + "/" }); return res.end(); }
      res.writeHead(404); return res.end("Not found");
    }
    const type = TYPES[path.extname(file).toLowerCase()] || "application/octet-stream";
    const range = req.headers.range;
    if (range && type === "video/mp4") {
      const [s, e] = range.replace("bytes=", "").split("-");
      const start = parseInt(s, 10), end = e ? parseInt(e, 10) : st.size - 1;
      res.writeHead(206, { "Content-Type": type, "Content-Range": `bytes ${start}-${end}/${st.size}`, "Accept-Ranges": "bytes", "Content-Length": end - start + 1 });
      return fs.createReadStream(file, { start, end }).pipe(res);
    }
    res.writeHead(200, { "Content-Type": type, "Content-Length": st.size, "Cache-Control": type.startsWith("text/html") ? "no-cache" : "public, max-age=86400" });
    fs.createReadStream(file).pipe(res);
  });
}).listen(PORT, () => console.log("Portfolio running on port " + PORT + (DATA ? " · stats in " + DATA : " · stats disabled (no writable folder)")));
