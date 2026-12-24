import { createServer } from "node:http";
import { readFile, writeFile, rename, mkdir } from "node:fs/promises";
import { timingSafeEqual, createHmac } from "node:crypto";
import { pathToFileURL } from "node:url";
import { connect as tlsConnect } from "node:tls";
import { LINKS } from "./links.mjs";
import { stripeHook } from "./plan-changes.mjs";
import { closeAccount } from "./close-account.mjs";

// Underpainting members app: signs members in through Pocket ID and serves their page.
// Plain Node 20+ with no dependencies: `node app/server.mjs` (PORT, default 8000). No database. Settings come from env vars:
//   BASE_URL            https://members.underpainting.club
//   OIDC_ISSUER         https://login.underpainting.club
//   OIDC_CLIENT_ID, OIDC_CLIENT_SECRET   from the Pocket ID app
//   SESSION_SECRET      32+ random characters
//   ROOM_WORK_SESSION, ROOM_ONE_TO_ONE   Daily room URLs (kept out of the public repo)
//   ROOM_INTRO          optional; intro-call room, listed on /host
//   TYMESLOT_WEBHOOK_TOKEN  optional; token set on Tymeslot's webhook to POST /hooks/tymeslot
//   STRIPE_WEBHOOK_SECRET   optional; signing secret (whsec_) of the Stripe webhook to POST /hooks/stripe
//   OPENTODO_TOKEN          openTodo Agent key, limited to the underpainting club workspace: membership changes become tasks
//   STRIPE_CLOSE_KEY, POCKET_ID_API_KEY  optional; let POST /account/close end a member's payment and login (see app/close-account.mjs)
//   OPENTODO_URL, OPENTODO_PROJECT, OPENTODO_SECTION  optional; default plan.underpainting.club, project "underpainting club", section Now
//   DATA_DIR (default /data; a Fly volume) holds bookings.json
//   SESSIONS_PER_MONTH (default 2)
//   DAILY_API_KEY       lets admins get host links at /host (rooms are created there if missing)
//   SMTP_USER, SMTP_PASS  Fastmail login + app password; lets the public free access form email hello@
//   SMTP_HOST (default smtp.fastmail.com, port 465), MAIL_FROM (default notify@underpainting.club), MAIL_TO (default hello@underpainting.club)
//   SITE_URL (default https://underpainting.club) where the form lives
//   COMING_SHOW_FROM (default 5) smallest "people planning to attend" number shown on the public site
//   INVITES_PER_DAY (default 20) cap on work-session calendar invites emailed per day; MAIL_ORGANIZER (default hello@)
//   GROUP_COMMUNITY (default "community"), GROUP_ONE_ON_ONE (default "one-on-one"), GROUP_ADMIN (default "admin")

const env = (k, d) => {
  const v = process.env[k] ?? d;
  if (v === undefined) throw new Error(`Missing env var ${k}`);
  return v;
};
const BASE_URL = env("BASE_URL", "http://localhost:8000");
const ISSUER = env("OIDC_ISSUER", "https://login.underpainting.club");
const G_COMMUNITY = env("GROUP_COMMUNITY", "community");
const G_ONE = env("GROUP_ONE_ON_ONE", "one-on-one");
const G_ADMIN = env("GROUP_ADMIN", "admin");
const ROOT = new URL("../", import.meta.url); // repo root
const COOKIE = "up_session";
const SESSION_DAYS = 14;


// ---------- signed cookies (HMAC-SHA256) ----------
const enc = new TextEncoder();
let keyP;
const key = () =>
  keyP ??= crypto.subtle.importKey("raw", enc.encode(env("SESSION_SECRET")), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
const b64u = (b) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

async function seal(data) {
  const body = b64u(enc.encode(JSON.stringify(data)));
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await key(), enc.encode(body)));
  return `${body}.${b64u(sig)}`;
}
async function unseal(token) {
  if (!token) return null;
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  try {
    const ok = await crypto.subtle.verify("HMAC", await key(), unb64u(sig), enc.encode(body));
    return ok ? JSON.parse(new TextDecoder().decode(unb64u(body))) : null;
  } catch {
    return null;
  }
}
const getCookie = (req, name) =>
  req.headers.get("cookie")?.split(/;\s*/).find((c) => c.startsWith(name + "="))?.slice(name.length + 1);
const setCookie = (name, value, maxAge) =>
  `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;

// ---------- OIDC (authorization code + PKCE, confidential client) ----------
let discP;
const discovery = () =>
  discP ??= fetch(`${ISSUER}/.well-known/openid-configuration`).then((r) => {
    if (!r.ok) { discP = undefined; throw new Error(`Discovery failed: ${r.status}`); }
    return r.json();
  });
const randomStr = () => b64u(crypto.getRandomValues(new Uint8Array(32)));
const sha256 = async (s) => b64u(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s))));

// Only same-site paths: "//evil.com", "/\\evil.com" and tab tricks all resolve off-site and fall back to "/".
function safeNext(next) {
  try {
    const u = new URL(next, "https://members.invalid");
    return u.origin === "https://members.invalid" && next.startsWith("/") ? u.pathname + u.search : "/";
  } catch { return "/"; }
}

async function login(req) {
  const d = await discovery();
  const state = randomStr(), verifier = randomStr();
  const next = new URL(req.url).searchParams.get("next") ?? "/";
  const u = new URL(d.authorization_endpoint);
  u.search = new URLSearchParams({
    response_type: "code", client_id: env("OIDC_CLIENT_ID"), redirect_uri: `${BASE_URL}/callback`,
    scope: "openid profile email groups", state, code_challenge: await sha256(verifier), code_challenge_method: "S256",
  }).toString();
  return new Response(null, {
    status: 302,
    headers: { location: u.toString(), "set-cookie": setCookie("up_login", await seal({ state, verifier, next: safeNext(next) }), 600) },
  });
}

async function callback(req) {
  const url = new URL(req.url);
  const pending = await unseal(getCookie(req, "up_login"));
  if (!pending || url.searchParams.get("state") !== pending.state || !url.searchParams.get("code")) return redirect("/login");
  const d = await discovery();
  const tok = await fetch(d.token_endpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", authorization: "Basic " + btoa(`${env("OIDC_CLIENT_ID")}:${env("OIDC_CLIENT_SECRET")}`) },
    body: new URLSearchParams({ grant_type: "authorization_code", code: url.searchParams.get("code"), redirect_uri: `${BASE_URL}/callback`, code_verifier: pending.verifier }),
  });
  if (!tok.ok) return page("Sign-in problem", `<p>Sign-in didn't finish (${tok.status}). <a href="/login">Try again</a>.</p>`, null, 502);
  const { access_token } = await tok.json();
  const ui = await fetch(d.userinfo_endpoint, { headers: { authorization: `Bearer ${access_token}` } });
  if (!ui.ok) return page("Sign-in problem", `<p>Couldn't read your account (${ui.status}). <a href="/login">Try again</a>.</p>`, null, 502);
  const info = await ui.json();
  const s = {
    sub: info.sub, email: info.email ?? "", name: info.given_name ?? info.name ?? "", user: info.preferred_username ?? "",
    groups: Array.isArray(info.groups) ? info.groups : [], exp: Date.now() + SESSION_DAYS * 864e5,
  };
  const h = new Headers({ location: pending.next });
  h.append("set-cookie", setCookie(COOKIE, await seal(s), SESSION_DAYS * 86400));
  h.append("set-cookie", setCookie("up_login", "", 0));
  return new Response(null, { status: 302, headers: h });
}

async function logout() {
  let dest = "https://underpainting.club/";
  try {
    const d = await discovery();
    if (d.end_session_endpoint) {
      const u = new URL(d.end_session_endpoint);
      u.searchParams.set("client_id", env("OIDC_CLIENT_ID"));
      u.searchParams.set("post_logout_redirect_uri", "https://underpainting.club/");
      dest = u.toString();
    }
  } catch { /* fall back to the home page */ }
  return new Response(null, { status: 302, headers: { location: dest, "set-cookie": setCookie(COOKIE, "", 0) } });
}

// ---------- pages ----------
const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const redirect = (to) => new Response(null, { status: 302, headers: { location: to } });
const isMember = (s) => s.groups.some((g) => [G_COMMUNITY, G_ONE, G_ADMIN].includes(g));
const hasOne = (s) => s.groups.some((g) => [G_ONE, G_ADMIN].includes(g));



function page(title, body, s, status = 200, scripts = "", bodyClass = "") {
  const right = s && isMember(s) && bodyClass !== "full" ? memberNav(s) : s ? `<a class="back" href="/logout">Sign out</a>` : "";
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow"><title>${esc(title)} · Underpainting</title>
<link rel="icon" href="/brand/favicon.svg"><link rel="stylesheet" href="/members/style.css"></head>
<body${bodyClass ? ` class="${bodyClass}"` : ""}>
<header><div class="wrap"><a class="wordmark" href="/">Underpainting</a>${right}</div></header>
<main class="wrap">
${body}
</main>
<footer><div class="wrap">Questions? <a href="${LINKS.contact}">hello@underpainting.club</a></div></footer>
<script src="/members/vendor/daily-js-0.94.0.js"></script>
<script src="/members/members.js"></script>
${scripts}</body></html>`;
  return new Response(html, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}

const ptTime = (t, o = {}) => new Date(t).toLocaleString("en-US", { timeZone: WS_TZ, hour: "numeric", minute: "2-digit", ...o }).replace(":00", "").replace(" AM", "am").replace(" PM", "pm");
const ptDay = (t) => new Date(t).toLocaleDateString("en-US", { timeZone: WS_TZ, weekday: "long", month: "long", day: "numeric" });
const wsRange = (ns) => `${ptDay(ns.start)}, ${ptTime(ns.start)}–${ptTime(ns.end)} Pacific`;
const inRoomText = (n) => (n && n >= 2 ? ` ${n} people are in the room.` : "");

// Signed-in menu: the same items, in the same order, as the members page. Plan and Chat open the tools themselves.
function memberNav(s) {
  const dot = nextSession().live ? `<span class="ndot" title="Open now"></span>` : "";
  return `<nav class="mnav" aria-label="Members">
      <a href="${LINKS.plan}">Plan</a>
      <a href="/#studio">Studio time${dot}</a>
${hasOne(s) ? `      <a href="/one-on-one">1:1s</a>\n` : ""}      <a href="${LINKS.chat}">Chat</a>
      <a href="/#account">Account</a>
      <a class="out" href="/logout">Sign out</a>
    </nav>`;
}

// The top of the members page. One pattern in every version: a line, its link right under it, a gap, one button.
async function heroState(s, ones, ns, now = Date.now()) {
  const dot = `<span class="dot" aria-hidden="true"></span>`;
  const line = (text, link) => `<p class="status">${text}</p>\n      <p class="calline">${link}</p>`;
  const btn = (href, text) => `<div class="btns wide"><a class="btn" href="${href}">${text}</a></div>`;
  const planLink = `<a class="textlink" href="${LINKS.plan}">Open your plan</a>`;
  const studio = line(`Next studio time: <strong>${wsRange(ns)}</strong>`, `<a class="textlink" href="/members/work-session.ics" download>Add studio time to your calendar</a>`);
  if (isAdmin(s) && now >= ns.start - 30 * 60e3 && now < ns.end) {
    const early = now < ns.start;
    // Before the start, no count: Daily's presence may not include people knocking at the door, so a number could be wrong.
    const who = early ? "" : inRoomText(await inRoom());
    return `${line(`${dot}${early ? `Studio time starts at ${ptTime(ns.start)} Pacific.` : `Studio time is open now, until ${ptTime(ns.end)} Pacific.`}${who}`, `<a class="textlink" href="/host">All host links</a>`)}
      ${btn("/host/studio-time", "Start studio time as host")}`;
  }
  if (ones?.live) return `${line(`${dot}Your 1:1 is starting.`, planLink)}
      ${btn(esc(env("ROOM_ONE_TO_ONE")), "Join your 1:1")}`;
  if (ns.live) return `${line(`${dot}Studio time is open now, until ${ptTime(ns.end)} Pacific.${inRoomText(await inRoom())}`, planLink)}
      ${btn(esc(env("ROOM_WORK_SESSION")), "Join studio time")}`;
  if (ones && !ones.next && ones.left > 0) {
    const text = ones.left === PER_MONTH && PER_MONTH === 2 ? "You have two 1:1 calls this month. <strong>Pick a time for the first one while the calendar has room.</strong>"
      : `You have ${ones.left} 1:1 ${ones.left === 1 ? "call" : "calls"} left this month. <strong>Pick a time while the calendar has room.</strong>`;
    return `${line(text, `<a class="textlink" href="/one-on-one#book">Book a 1:1</a>`)}
      <div class="pair">${studio}</div>
      ${btn("/one-on-one#book", "Book a 1:1")}`;
  }
  if (ones?.next) return `${line(`Your next 1:1: <strong>${whenText(ones.next.start)}</strong>`, `<a class="textlink" href="${esc(ones.next.reschedule || "/one-on-one")}">Manage your 1:1</a>`)}
      <div class="pair">${studio}</div>
      ${btn(LINKS.plan, "Open your plan")}`;
  return `${studio}
      ${btn(LINKS.plan, "Open your plan")}`;
}

async function home(s) {
  const one = hasOne(s), admin = isAdmin(s);
  const ones = await myOnes(s);
  const ns = nextSession();
  const hello = s.name ? `Welcome back, ${esc(s.name)}` : "Welcome back";
  const count = ones ? `This month: ${ones.booked} booked, ${ones.left} still open to book.` : "";
  const onesRow = one ? `
      <div class="item" id="ones">
        <h2>Your 1:1s</h2>
        <div class="body">
          ${ones?.next ? `<p>Your next 1:1 is <strong>${whenText(ones.next.start)}</strong>.</p>` : `<p>Two 45-minute calls a month, about your plan and what comes next.${ones && !ones.booked ? " None booked yet this month." : ""}</p>`}
          ${count ? `<p class="muted">${count}</p>` : ""}
          <p class="links2"><a class="textlink" href="/one-on-one#book">Book a 1:1</a>${ones?.next ? `<a class="textlink" href="${esc(ones.next.reschedule || "/one-on-one")}">Manage your 1:1</a>` : ""}</p>
        </div>
      </div>` : "";
  const tier = admin ? "" : one
    ? `<p class="mtier">Community + 1:1</p>
          <ul>
            <li><a href="${LINKS.billing}">Change to Community only</a><span>From your next billing date. Opens your billing page on Stripe.</span></li>
            <li><a href="${LINKS.billing}">Change your card or cancel</a><span>Opens your billing page on Stripe</span></li>
          </ul>`
    : `<p class="mtier">Community</p>
          <ul>
            <li><a href="${LINKS.billing}">Add 1:1 calls</a><span>Change to Community + 1:1. Opens your billing page on Stripe. I turn on 1:1 booking for you after the change.</span></li>
            <li><a href="${LINKS.billing}">Change your card or cancel</a><span>Opens your billing page on Stripe</span></li>
          </ul>`;
  const body = `<section class="mhero">
    <div class="inner">
      <h1>${hello}</h1>
      ${await heroState(s, ones, ns)}
    </div>
  </section>

  <section class="rows">
    <div class="inner">
      <div class="item" id="plan">
        <h2>Your plan</h2>
        <div class="body">
          <p>Everything you’re working on, and the few things that matter now.</p>
          <p><a class="textlink" href="${LINKS.plan}">Open your plan</a></p>
        </div>
      </div>
      <div class="item" id="studio">
        <h2>Studio time</h2>
        <div class="body">
          <p>Wednesdays, 10–11:30am Pacific. A supportive co-working group call: say what you’re working on, then work side by side.</p>
          <p class="muted">The room opens 10 minutes before it starts.</p>
          <p class="links2">${ns.live ? `<a class="textlink" href="${esc(env("ROOM_WORK_SESSION"))}">Join studio time</a>` : `<a class="textlink" href="/members/work-session.ics" download>Add to your calendar</a>`}${admin ? `<a class="textlink" href="/host">All host links</a>` : ""}</p>
        </div>
      </div>${onesRow}
      <div class="item" id="chat">
        <h2>Chat</h2>
        <div class="body">
          <p>Ask a question, share what you’re working on, or show what you made.</p>
          <p><a class="textlink" href="${LINKS.chat}">Open chat</a></p>
        </div>
      </div>
    </div>
  </section>

  <section class="account" id="account">
    <div class="inner">
      <h2>Manage your account</h2>
      ${tier ? `<div class="agroup">
        <h3>Your membership</h3>
        <div class="gbody">
          ${tier}
        </div>
      </div>` : ""}
      <div class="agroup">
        <h3>Settings in other tools</h3>
        <div class="gbody">
          <p class="muted">Each link opens that tool’s own settings page.</p>
          <ul>
            <li><a href="${LINKS.signIn}">Sign-in and passkeys</a><span>Opens your Underpainting sign-in page</span></li>
            <li><a href="${LINKS.chatSettings}">Chat notifications</a><span>Opens the chat’s settings</span></li>
${one ? `            <li><span class="plain">Manage your 1:1s</span><span>Change the time or cancel from the link in your booking email</span></li>\n` : ""}          </ul>
        </div>
      </div>
      <div class="agroup">
        <h3>Close your account</h3>
        <div class="gbody">
          <ul>
            <li><a href="${LINKS.close}">Ask by email</a><span>I remove you from every tool and confirm by email</span></li>
          </ul>
        </div>
      </div>
    </div>
  </section>`;
  return page("Members", body, s, 200, "", "dash");
}

// One press starts studio time as host: a fresh owner link, admins only (checked here, on the server).
async function hostStudio(s) {
  try { return redirect(await hostLink(env("ROOM_WORK_SESSION"))); }
  catch (e) { return page("Host", `  <div class="intro"><h1>Host</h1><p>${esc(String(e.message ?? e))}. Check DAILY_API_KEY in the app's secrets.</p></div>`, s, 502); }
}

// ---------- 1:1 bookings (from Tymeslot webhooks, kept in one JSON file) ----------
const DATA_DIR = process.env.DATA_DIR ?? "/data";
const PER_MONTH = Number(process.env.SESSIONS_PER_MONTH ?? 2);
const ONE_SLUG = "one-on-one";
let bookings = null; // { [uid]: { email, start, end, status, slug, name, reschedule } }

async function loadBookings() {
  if (bookings) return bookings;
  try { bookings = JSON.parse(await readFile(`${DATA_DIR}/bookings.json`, "utf8")); } catch { bookings = {}; }
  return bookings;
}
async function saveBookings() {
  await mkdir(DATA_DIR, { recursive: true });
  await writeFile(`${DATA_DIR}/bookings.json.tmp`, JSON.stringify(bookings));
  await rename(`${DATA_DIR}/bookings.json.tmp`, `${DATA_DIR}/bookings.json`);
}

async function tymeslotHook(req) {
  // Signature header "t=TIMESTAMP,v1=HEX": HMAC-SHA256 of `${t}.${rawBody}` keyed with the token; reject if older than 5 minutes.
  const key = process.env.TYMESLOT_WEBHOOK_TOKEN, raw = await req.text();
  const sig = Object.fromEntries((req.headers.get("x-tymeslot-signature") ?? "").split(",").map((kv) => kv.trim().split("=")));
  const fresh = Math.abs(Date.now() / 1000 - Number(sig.t)) <= 300;
  const want = key && sig.t ? createHmac("sha256", key).update(`${sig.t}.${raw}`).digest("hex") : "";
  const got = sig.v1 ?? "";
  if (!want || !fresh || got.length !== want.length || !timingSafeEqual(Buffer.from(got), Buffer.from(want))) return new Response("no", { status: 401 });
  let body = null; try { body = JSON.parse(raw); } catch {}
  const m = body?.data?.meeting;
  if (!m?.uid) return new Response("ok"); // test pings and other events
  await loadBookings();
  // Retries are harmless (same uid overwrites); a late retry of an older update must not undo a newer one.
  const prev = bookings[m.uid];
  if (prev?.updated && m.updated_at && Date.parse(m.updated_at) < Date.parse(prev.updated)) return new Response("ok");
  bookings[m.uid] = { updated: m.updated_at ?? "",
    email: (m.attendee?.email ?? "").toLowerCase(), name: m.attendee?.name ?? "",
    start: m.start_time, end: m.end_time, status: m.status ?? "", slug: m.booking_page?.slug ?? "",
    reschedule: m.urls?.reschedule ?? "",
  };
  const cutoff = Date.now() - 400 * 864e5; // keep about a year
  for (const [k, b] of Object.entries(bookings)) if (Date.parse(b.end) < cutoff) delete bookings[k];
  await saveBookings();
  return new Response("ok");
}

const ptMonth = (t) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit" }).format(t);
const live = (b, now) => Date.parse(b.start) - 10 * 60e3 <= now && now <= Date.parse(b.end);

async function myOnes(s, now = Date.now()) {
  if (!s.groups.includes(G_ONE) || !s.email) return null;
  const all = Object.values(await loadBookings()).filter((b) => b.email === s.email.toLowerCase() && b.slug === ONE_SLUG && !/cancel/i.test(b.status));
  const month = all.filter((b) => ptMonth(new Date(b.start)) === ptMonth(new Date(now)));
  const next = all.filter((b) => Date.parse(b.end) >= now).sort((a, b) => Date.parse(a.start) - Date.parse(b.start))[0] ?? null;
  return { used: month.filter((b) => Date.parse(b.end) < now).length, booked: month.length, left: Math.max(0, PER_MONTH - month.length), next, live: next && live(next, now) };
}

const whenText = (iso) => `<time class="local" datetime="${esc(iso)}">${esc(new Date(iso).toLocaleString("en-US", { timeZone: "America/Los_Angeles", weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" }))} Pacific</time>`;

function oneStatus(o) {
  if (!o) return "";
  if (o.live) return `    <p class="when live"><span class="dot" aria-hidden="true"></span>Your 1:1 is starting</p>
    <div class="actions">
      <a class="btn" href="${esc(env("ROOM_ONE_TO_ONE"))}" onclick="return joinRoom(this.href, 'oo-stage')">Join your 1:1</a>
      <a href="${LINKS.plan}">Open your plan</a>
    </div>
    <div class="stage" id="oo-stage"></div>`;
  const count = `${o.used} of ${PER_MONTH} sessions used this month${o.booked > o.used ? `, ${o.booked - o.used} booked` : ""}.`;
  if (o.next) return `    <p>Your next 1:1 is ${whenText(o.next.start)}.${o.next.reschedule ? ` <a href="${esc(o.next.reschedule)}">Reschedule</a>` : ""}</p>
    <p class="muted">${count}</p>`;
  if (o.left > 0) return `    <p>You have ${o.left} 1:1 ${o.left === 1 ? "session" : "sessions"} left this month. <a href="/one-on-one#book">Book one now</a> while there's time on the calendar.</p>
    <p class="muted">${count}</p>`;
  return `    <p class="muted">${count}</p>`;
}

function oneOnOne(s, o) {
  const room = esc(env("ROOM_ONE_TO_ONE"));
  const dot = `<span class="dot" aria-hidden="true"></span>`;
  const line = (text, link) => `<p class="status">${text}</p>\n      <p class="calline">${link}</p>`;
  const btn = (href, text) => `<div class="btns wide"><a class="btn" href="${href}">${text}</a></div>`;
  const plan = `<a class="textlink" href="${LINKS.plan}">Open your plan</a>`;
  let top;
  if (o?.live) top = `${line(`${dot}Your 1:1 is starting.`, plan)}\n      ${btn(room, "Join your 1:1")}`;
  else if (o?.next) top = `${line(`Your next 1:1: <strong>${whenText(o.next.start)}</strong>`, `<a class="textlink" href="${esc(o.next.reschedule || "#book")}">Manage your 1:1</a>`)}\n      ${btn("#book", "Book another 1:1")}`;
  else if (o && o.left > 0) top = `${line(o.left === PER_MONTH && PER_MONTH === 2 ? "You have two 1:1 calls this month. <strong>Pick a time for the first one while the calendar has room.</strong>" : `You have ${o.left} 1:1 ${o.left === 1 ? "call" : "calls"} left this month. <strong>Pick a time while the calendar has room.</strong>`, plan)}\n      ${btn("#book", "Book a 1:1")}`;
  else top = `${line("Both of this month’s 1:1 calls are booked or done.", plan)}\n      ${btn("#book", "See the calendar")}`;
  const count = o ? `This month: ${o.booked} booked, ${o.left} still open to book.` : "";
  const body = `<section class="mhero">
    <div class="inner">
      <h1>Your 1:1s</h1>
      ${top}
    </div>
  </section>

  <section class="rows">
    <div class="inner">
      <div class="item">
        <h2>How it works</h2>
        <div class="body">
          <p>Two 45-minute calls a month, about your plan and what comes next.</p>
          ${count ? `<p class="muted">${count}</p>` : ""}
          <p class="muted">To change the time or cancel, use the link in your booking email.</p>
        </div>
      </div>
      <div class="item">
        <h2>Joining a call</h2>
        <div class="body">
          <p>The room opens 10 minutes before your call. You’ll wait at the door for a moment until you’re let in.</p>
          <p><a class="textlink" href="${room}">Go to the 1:1 room</a></p>
        </div>
      </div>
      <div class="item wide" id="book">
        <h2>Book a 1:1</h2>
        <div class="body">
          <div id="tymeslot-booking" data-username="paint/one-on-one" data-locale="en" data-max-width="900"></div>
          <p class="muted">Calendar not showing? <a href="${LINKS.book}">Book on the booking page</a>.</p>
        </div>
      </div>
    </div>
  </section>`;
  return page("Your 1:1s", body, s, 200, `<script src="https://book.underpainting.club/embed.js" async></script>\n`, "dash");
}

// ---------- host links for admins (Daily owner tokens, made fresh each visit) ----------
const isAdmin = (s) => s.groups.includes(G_ADMIN);
const roomName = (url) => new URL(url).pathname.replace(/^\//, "");

async function daily(path, body) {
  const r = await fetch(`https://api.daily.co/v1${path}`, {
    method: body ? "POST" : "GET",
    headers: { authorization: `Bearer ${env("DAILY_API_KEY")}`, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { ok: r.ok, status: r.status, data: await r.json().catch(() => ({})) };
}

async function hostLink(roomUrl) {
  const name = roomName(roomUrl);
  const room = await daily(`/rooms/${name}`);
  if (room.status === 404) {
    const made = await daily("/rooms", { name, privacy: "private", properties: { enable_knocking: true, enable_prejoin_ui: true } });
    if (!made.ok) throw new Error(`Couldn't create room ${name} (${made.status})`);
  } else if (!room.ok) throw new Error(`Couldn't check room ${name} (${room.status})`);
  const tok = await daily("/meeting-tokens", { properties: { room_name: name, is_owner: true, exp: Math.floor(Date.now() / 1000) + 6 * 3600 } });
  if (!tok.ok || !tok.data.token) throw new Error(`Couldn't make a host link for ${name} (${tok.status})`);
  return `${roomUrl}?t=${tok.data.token}`;
}

async function host(s) {
  let body;
  try {
    const intro = process.env.ROOM_INTRO;
    const [ws, oo, ic] = await Promise.all([hostLink(env("ROOM_WORK_SESSION")), hostLink(env("ROOM_ONE_TO_ONE")), intro ? hostLink(intro) : null]);
    body = `  <div class="intro"><h1>Host</h1><p>Host links let you admit people at the door. They last 6 hours; reload this page for fresh ones.</p></div>
  <section><div class="actions">
    <a class="btn" href="${esc(ws)}" target="_blank" rel="noopener">Host studio time</a>
    <a href="${esc(oo)}" target="_blank" rel="noopener">Host a 1:1</a>
    ${ic ? `<a href="${esc(ic)}" target="_blank" rel="noopener">Host an intro call</a>` : ""}
  </div>
  <p class="note">${(await loadComing(nextSession().key)).count} said they’re coming to the next studio time. Visitors see the number from ${SHOW_FROM}.</p></section>`;
  } catch (e) {
    body = `  <div class="intro"><h1>Host</h1><p>${esc(String(e.message ?? e))}. Check DAILY_API_KEY in the app's secrets.</p></div>`;
  }
  return page("Host", body, s);
}

function notMember(s) {
  return page("Membership", `  <div class="intro"><h1>No active membership</h1>
    <p>You’re signed in as ${esc(s.email)}, but this account isn’t linked to a membership yet.</p></div>
  <section><div class="actions"><a class="btn" href="https://underpainting.club/#membership">See membership</a>
  <a href="${LINKS.contact}">Ask by email</a></div></section>`, s, 403);
}

// ---------- static files from the repo (styles, scripts, fonts, brand) ----------
const TYPES = { css: "text/css", js: "text/javascript", woff2: "font/woff2", svg: "image/svg+xml", png: "image/png", ico: "image/x-icon", ics: "text/calendar", txt: "text/plain" };
const STATIC = /^\/(members\/(style\.css|members\.js|work-session\.ics|vendor\/[\w.-]+)|fonts\/[\w.-]+|brand\/[\w.-]+\.(svg|png|ico))$/;

async function serveStatic(path) {
  if (!STATIC.test(path) || path.includes("..")) return null;
  try {
    const data = await readFile(new URL("." + path, ROOT));
    return new Response(data, { headers: { "content-type": TYPES[path.split(".").pop()] ?? "application/octet-stream", "cache-control": "public, max-age=3600" } });
  } catch {
    return null;
  }
}

// ---------- public free access form (POST from underpainting.club/free-access/, emailed to hello@) ----------
// Minimal SMTP over TLS (port 465, AUTH PLAIN). No dependencies; one message per connection.
function smtpSend({ host, port = 465, user, pass, from, to, replyTo, subject, text, mime, tls = {} }) {
  return new Promise((resolve, reject) => {
    const sock = tlsConnect({ host, port, servername: host, ...tls });
    sock.setTimeout(15000, () => sock.destroy(new Error("SMTP timeout")));
    let buf = "", waiter = null;
    const next = () => new Promise((res, rej) => { waiter = { res, rej }; pump(); });
    function pump() {
      const m = buf.match(/(?:^|\r\n)(\d{3}) [^\r\n]*\r\n/);
      if (!m || !waiter) return;
      const end = m.index + m[0].length;
      const w = waiter; waiter = null; buf = buf.slice(end);
      w.res(Number(m[1]));
    }
    sock.setEncoding("utf8");
    sock.on("data", (d) => { buf += d; pump(); });
    sock.on("error", (e) => { if (waiter) waiter.rej(e); reject(e); });
    const step = async (line, ok) => {
      if (line !== null) sock.write(line + "\r\n");
      const code = await next();
      if (!ok.includes(code)) throw new Error(`SMTP ${code} after ${line === null ? "connect" : line.split(" ")[0]}`);
    };
    const hdr = (v) => /^[\x20-\x7e]*$/.test(v) ? v : `=?UTF-8?B?${Buffer.from(v).toString("base64")}?=`;
    const b64 = (t) => Buffer.from(t.replace(/\r?\n/g, "\r\n")).toString("base64").replace(/.{76}/g, "$&\r\n");
    // mime: { type, body } for a ready-made multipart body (calendar invites); otherwise plain text.
    const body = mime ? mime.body : b64(text);
    const msg = [
      `From: Underpainting <${from}>`, `To: ${to}`, ...(replyTo ? [`Reply-To: ${replyTo}`] : []),
      `Subject: ${hdr(subject)}`, `Date: ${new Date().toUTCString().replace("GMT", "+0000")}`,
      `Message-ID: <${randomStr()}@${from.split("@")[1]}>`, "MIME-Version: 1.0",
      ...(mime ? [`Content-Type: ${mime.type}`] : ["Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64"]), "", body,
    ].join("\r\n");
    (async () => {
      await step(null, [220]);
      await step(`EHLO ${from.split("@")[1]}`, [250]);
      await step(`AUTH PLAIN ${Buffer.from(`\0${user}\0${pass}`).toString("base64")}`, [235]);
      await step(`MAIL FROM:<${from}>`, [250]);
      await step(`RCPT TO:<${to}>`, [250, 251]);
      await step("DATA", [354]);
      await step(msg + "\r\n.", [250]); // base64 body never starts a line with "."
      sock.end("QUIT\r\n");
      resolve();
    })().catch((e) => { sock.destroy(); reject(e); });
  });
}
export const mail = { send: smtpSend };

const onClose = closeAccount({ baseUrl: BASE_URL, issuer: ISSUER, env: process.env, mail, dataDir: DATA_DIR, adminGroup: G_ADMIN });
const onStripe = stripeHook({ dataDir: DATA_DIR, env: process.env, mail, groups: { community: G_COMMUNITY, one: G_ONE } });

const SITE = process.env.SITE_URL ?? "https://underpainting.club";
const hits = new Map(); // ip -> recent submit times; resets on restart, which is fine
function limited(ip, now = Date.now()) {
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < 3600e3);
  recent.push(now); hits.set(ip, recent);
  if (hits.size > 5000) hits.clear();
  return recent.length > 5;
}
async function freeAccess(req) {
  const back = (q) => new Response(null, { status: 303, headers: { location: `${SITE}/free-access/?${q}` } });
  let f;
  try { f = await req.formData(); } catch { return back("error=1"); }
  const g = (k, n = 4000) => String(f.get(k) ?? "").trim().slice(0, n);
  if (g("website")) return back("sent=1"); // honeypot: bots fill it, people never see it
  const ip = req.headers.get("fly-client-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0].trim() ?? "?";
  if (limited(ip)) return back("error=1");
  const one = (v) => v.replace(/[\r\n]+/g, " ");
  const name = one(g("name", 200)), email = one(g("email", 200)), tier = one(g("tier", 50));
  if (!name || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email) || !g("project") || !tier) return back("error=missing");
  if (!process.env.SMTP_USER || !process.env.SMTP_PASS) { console.error("free access: SMTP_USER/SMTP_PASS not set"); return back("error=1"); }
  const text = [
    `Name: ${name}`, `Email: ${email}`, "",
    "What they're working on:", g("project"), "",
    "What's in the way right now:", g("stuck") || "-", "",
    `Membership that would help: ${tier}`, `What they can pay each month: ${one(g("pay", 100)) || "-"}`, "",
    "Anything else:", g("else") || "-", "",
    "Reply to this email to answer them directly.",
  ].join("\n");
  try {
    await mail.send({
      host: process.env.SMTP_HOST ?? "smtp.fastmail.com", user: process.env.SMTP_USER, pass: process.env.SMTP_PASS,
      from: process.env.MAIL_FROM ?? "notify@underpainting.club", to: process.env.MAIL_TO ?? "hello@underpainting.club",
      replyTo: email, subject: `Free access request: ${name}`, text,
    });
  } catch (e) { console.error("free access: send failed", e.message); return back("error=1"); }
  return back("sent=1");
}


// ---------- public work session: next time, "I'll come this week" count, who's in the room ----------
// The count is one number per session in DATA_DIR/coming.json: no names, emails or IPs are stored.
// It belongs to the next session, so it starts again at 0 once a session ends.
// Below SHOW_FROM the number isn't shown to visitors (an empty room shouldn't be advertised); /host always shows it.
const WS_TZ = "America/Los_Angeles", WS_START_H = 10, WS_LEN_MIN = 90, WS_EARLY_MIN = 10;
const SHOW_FROM = Number(process.env.COMING_SHOW_FROM ?? 5);
function laParts(t) {
  const p = {};
  for (const x of new Intl.DateTimeFormat("en-US", { timeZone: WS_TZ, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", weekday: "short" }).formatToParts(new Date(t))) p[x.type] = x.value;
  return p;
}
function laToUtc(y, m, d, h, mi) {
  const guess = Date.UTC(y, m - 1, d, h, mi), p = laParts(guess);
  return guess - (Date.UTC(+p.year, p.month - 1, +p.day, +p.hour, +p.minute) - guess);
}
export function nextSession(now = Date.now()) {
  for (let i = -1; i < 9; i++) {
    const p = laParts(now + i * 864e5);
    if (p.weekday !== "Wed") continue;
    const start = laToUtc(+p.year, +p.month, +p.day, WS_START_H, 0), end = start + WS_LEN_MIN * 6e4;
    if (end > now) return { key: `${p.year}-${p.month.padStart(2, "0")}-${p.day.padStart(2, "0")}`, start, end, live: now >= start - WS_EARLY_MIN * 6e4 };
  }
}

let coming = null; // { key, count }
async function loadComing(key) {
  if (!coming) { try { coming = JSON.parse(await readFile(`${DATA_DIR}/coming.json`, "utf8")); } catch { coming = { key, count: 0 }; } }
  if (coming.key !== key) coming = { key, count: 0 };
  return coming;
}
async function saveComing() {
  await mkdir(DATA_DIR, { recursive: true });
  await writeFile(`${DATA_DIR}/coming.json.tmp`, JSON.stringify(coming));
  await rename(`${DATA_DIR}/coming.json.tmp`, `${DATA_DIR}/coming.json`);
}

let presence = { at: 0, n: null }; // cached 30 s so a busy page doesn't call Daily on every view
async function inRoom() {
  if (!process.env.DAILY_API_KEY) return null;
  if (Date.now() - presence.at < 30e3) return presence.n;
  try {
    const r = await daily(`/rooms/${roomName(env("ROOM_WORK_SESSION"))}/presence`);
    presence = { at: Date.now(), n: r.ok ? Number(r.data.total_count ?? 0) : null };
  } catch { presence = { at: Date.now(), n: null }; }
  return presence.n;
}

const cors = () => ({ "access-control-allow-origin": SITE, "access-control-allow-credentials": "true", vary: "origin" });
const wsHits = new Map();
const COMING_COOKIE = "up_coming";

async function isSignedInMember(req) {
  const s = await unseal(getCookie(req, COOKIE));
  return !!(s && s.exp >= Date.now() && isMember(s));
}

async function wsStatus(req) {
  const ns = nextSession(), c = await loadComing(ns.key);
  const online = ns.live ? await inRoom() : null;
  const body = {
    start: new Date(ns.start).toISOString(), end: new Date(ns.end).toISOString(), live: ns.live,
    coming: c.count >= SHOW_FROM ? c.count : null, you: getCookie(req, COMING_COOKIE) === ns.key,
    online: online !== null && online >= 2 ? online : null, // 1 is just the host
    member: await isSignedInMember(req), // yes/no only: the home page sends members straight to /join
  };
  return new Response(JSON.stringify(body), { headers: { "content-type": "application/json", "cache-control": "no-store", ...cors() } });
}

async function wsComing(req, undo) {
  const origin = req.headers.get("origin");
  if (origin && origin !== SITE && origin !== BASE_URL) return new Response("no", { status: 403 });
  const ns = nextSession(), c = await loadComing(ns.key);
  const mine = getCookie(req, COMING_COOKIE) === ns.key;
  const ip = req.headers.get("fly-client-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0].trim() ?? "?";
  const recent = (wsHits.get(ip) ?? []).filter((t) => Date.now() - t < 3600e3);
  const ok = recent.length < 10;
  if (ok) { recent.push(Date.now()); wsHits.set(ip, recent); if (wsHits.size > 5000) wsHits.clear(); }
  let cookie = null;
  if (ok && !undo && !mine && c.count < 500) { c.count++; await saveComing(); cookie = setCookie(COMING_COOKIE, ns.key, 8 * 86400); }
  if (ok && undo && mine) { c.count = Math.max(0, c.count - 1); await saveComing(); cookie = setCookie(COMING_COOKIE, "", 0); }
  const h = new Headers(cors());
  if (cookie) h.append("set-cookie", cookie);
  if (!(req.headers.get("accept") ?? "").includes("application/json")) { // plain form post, no JavaScript
    h.set("location", `${SITE}/#work-session`);
    return new Response(null, { status: 303, headers: h });
  }
  h.set("content-type", "application/json");
  return new Response(JSON.stringify({ coming: c.count >= SHOW_FROM ? c.count : null, you: undo ? false : (mine || !!cookie) }), { headers: h });
}

// Public door for calendars: opens the room from 10 minutes before the start; otherwise says when.
async function wsJoin(req) {
  const ns = nextSession();
  if (ns.live) return redirect(env("ROOM_WORK_SESSION"));
  const when = new Date(ns.start).toLocaleString("en-US", { timeZone: WS_TZ, weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" });
  const member = await isSignedInMember(req);
  const next = member
    ? `    <p>Until then, open your plan and pick your one thing for studio time, so you can start right away.</p>
    <div class="actions"><a class="btn" href="${LINKS.plan}">Open your plan</a>
    <a href="/members/work-session.ics" download>Add to your calendar</a></div>`
    : `    <div class="actions"><a class="btn" href="/members/work-session.ics" download>Add to your calendar</a>
    <a href="${SITE}/#work-session">Get the invite by email</a></div>`;
  return page("Studio time", `  <div class="closed">
    <h1>Studio time isn’t open yet</h1>
    <p>The next one is <time class="local" datetime="${new Date(ns.start).toISOString()}">${esc(when)} Pacific</time>. This link opens the room 10 minutes before it starts.</p>
${next}
  </div>`, null, 200, "", "full");
}

// ---------- calendar invite by email (public form on the home page) ----------
// Sends one calendar invitation that mail apps show with "add to calendar". The address is used to send it and
// is not stored. Limits: 3 an hour per IP, 1 a day per address (kept only as a hash in memory), INVITES_PER_DAY overall.
const INVITES_PER_DAY = Number(process.env.INVITES_PER_DAY ?? 20);
const ORGANIZER = process.env.MAIL_ORGANIZER ?? "hello@underpainting.club";
let invitesToday = { day: "", n: 0, sent: new Set() };
const ipInvites = new Map();
const icsText = (t) => t.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
// Fold at 75 bytes (RFC 5545), never inside a character.
const icsFold = (line) => {
  const out = []; let cur = "";
  for (const ch of line) {
    if (Buffer.byteLength(cur + ch) > 75) { out.push(cur); cur = " "; }
    cur += ch;
  }
  out.push(cur); return out.join("\r\n");
};
const icsStamp = (t) => new Date(t).toISOString().replace(/[-:]/g, "").replace(/\.\d+/, "");
export const WS_AGENDA = [
  "A supportive co-working group call. Say what you're working on, then work side by side for an hour. Free, and you can come any week.", "",
  "First 15 minutes: how last week's one thing went, and what you're working on today.",
  "Then an hour of work, side by side.",
  "Then 5 minutes: everyone names one thing they'll do by next Wednesday.",
  "The last 10 minutes are optional, for anyone who wants to talk something through.", "",
  `Join: ${BASE_URL}/join (opens 10 minutes before the start)`,
  `Say you're coming this week: ${process.env.SITE_URL ?? "https://underpainting.club"}/#work-session`,
].join("\n");

export function inviteIcs(to, now = Date.now()) {
  const day = nextSession(now).key.replace(/-/g, "");
  return [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Underpainting//Work session//EN", "CALSCALE:GREGORIAN", "METHOD:REQUEST",
    "BEGIN:VTIMEZONE", "TZID:America/Los_Angeles",
    "BEGIN:DAYLIGHT", "TZOFFSETFROM:-0800", "TZOFFSETTO:-0700", "TZNAME:PDT", "DTSTART:19700308T020000", "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU", "END:DAYLIGHT",
    "BEGIN:STANDARD", "TZOFFSETFROM:-0700", "TZOFFSETTO:-0800", "TZNAME:PST", "DTSTART:19701101T020000", "RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU", "END:STANDARD",
    "END:VTIMEZONE", "BEGIN:VEVENT",
    `UID:work-session-${day}-${randomStr().slice(0, 12)}@underpainting.club`, `DTSTAMP:${icsStamp(now)}`, "SEQUENCE:0",
    `DTSTART;TZID=America/Los_Angeles:${day}T100000`, `DTEND;TZID=America/Los_Angeles:${day}T113000`, "RRULE:FREQ=WEEKLY;BYDAY=WE",
    "SUMMARY:Underpainting studio time", `LOCATION:${BASE_URL}/join`, `URL:${BASE_URL}/join`,
    `DESCRIPTION:${icsText(WS_AGENDA)}`,
    `ORGANIZER;CN=Underpainting:mailto:${ORGANIZER}`,
    `ATTENDEE;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=FALSE:mailto:${to}`,
    "STATUS:CONFIRMED", "TRANSP:OPAQUE", "END:VEVENT", "END:VCALENDAR",
  ].map(icsFold).join("\r\n") + "\r\n";
}

function inviteMime(to) {
  const b = "up-" + randomStr().slice(0, 16), a = "upa-" + randomStr().slice(0, 16);
  const b64 = (t) => Buffer.from(t.replace(/\r?\n/g, "\r\n")).toString("base64").replace(/.{76}/g, "$&\r\n");
  const ics = inviteIcs(to);
  const text = `Here's Underpainting studio time for your calendar, every week: Wednesdays, 10–11:30am Pacific (1–2:30pm Eastern).\n\n${WS_AGENDA}\n\nIf the invite doesn't show up as an event, open the attached invite.ics.\n\nYour address was used only to send this email. It isn't kept or added to any list. To stop, delete the event from your calendar.`;
  return {
    type: `multipart/mixed; boundary="${b}"`,
    body: [
      `--${b}`, `Content-Type: multipart/alternative; boundary="${a}"`, "",
      `--${a}`, "Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64", "", b64(text),
      `--${a}`, 'Content-Type: text/calendar; charset=utf-8; method=REQUEST', "Content-Transfer-Encoding: base64", "", b64(ics),
      `--${a}--`,
      `--${b}`, 'Content-Type: application/ics; name="invite.ics"', 'Content-Disposition: attachment; filename="invite.ics"', "Content-Transfer-Encoding: base64", "", b64(ics),
      `--${b}--`, "",
    ].join("\r\n"),
  };
}

async function wsInvite(req) {
  const json = (req.headers.get("accept") ?? "").includes("application/json");
  const done = (result, status = 200) => json
    ? new Response(JSON.stringify({ result }), { status, headers: { "content-type": "application/json", ...cors() } })
    : new Response(null, { status: 303, headers: { location: `${SITE}/?invite=${result}#work-session` } });
  const origin = req.headers.get("origin");
  if (origin && origin !== SITE && origin !== BASE_URL) return new Response("no", { status: 403 });
  let f;
  try { f = await req.formData(); } catch { return done("error", 400); }
  if (String(f.get("website") ?? "")) return done("sent"); // honeypot
  const to = String(f.get("email") ?? "").trim().toLowerCase().slice(0, 200);
  if (!/^[^\s@<>,;:"]+@[^\s@<>,;:"]+\.[^\s@<>,;:"]+$/.test(to)) return done("bad-email", 400);
  const ip = req.headers.get("fly-client-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0].trim() ?? "?";
  const recent = (ipInvites.get(ip) ?? []).filter((t) => Date.now() - t < 3600e3);
  const today = new Date().toISOString().slice(0, 10);
  if (invitesToday.day !== today) invitesToday = { day: today, n: 0, sent: new Set() };
  const h = createHmac("sha256", env("SESSION_SECRET")).update(to).digest("hex");
  if (invitesToday.sent.has(h)) return done("sent"); // already sent today; don't send again or say so
  if (recent.length >= 3 || invitesToday.n >= INVITES_PER_DAY) return done("busy", 429);
  if (!process.env.SMTP_USER || !process.env.SMTP_PASS) { console.error("invite: SMTP_USER/SMTP_PASS not set"); return done("error", 503); }
  recent.push(Date.now()); ipInvites.set(ip, recent); if (ipInvites.size > 5000) ipInvites.clear();
  invitesToday.n++; invitesToday.sent.add(h);
  try {
    await mail.send({
      host: process.env.SMTP_HOST ?? "smtp.fastmail.com", user: process.env.SMTP_USER, pass: process.env.SMTP_PASS,
      from: process.env.MAIL_FROM ?? "notify@underpainting.club", to, replyTo: ORGANIZER,
      subject: "Underpainting studio time: Wednesdays, 10am Pacific", mime: inviteMime(to),
    });
  } catch (e) { console.error("invite: send failed", e.message); invitesToday.sent.delete(h); return done("error", 502); }
  console.log(`invite: sent (${invitesToday.n} today)`); // no address in logs
  return done("sent");
}

// ---------- router ----------
export { safeNext };
export async function handler(req) {
  const { pathname } = new URL(req.url);
  if (pathname === "/healthz") return new Response("ok");
  if (pathname === "/login") return login(req);
  if (pathname === "/callback") return callback(req);
  if (pathname === "/logout") return logout();
  if (pathname === "/hooks/tymeslot" && req.method === "POST") return tymeslotHook(req);
  if (pathname === "/hooks/stripe" && req.method === "POST") return onStripe(req);
  if (pathname === "/free-access" && req.method === "POST") return freeAccess(req);
  if (pathname === "/work-session/status") return wsStatus(req);
  if (pathname === "/work-session/coming" && req.method === "POST") return wsComing(req, false);
  if (pathname === "/work-session/not-coming" && req.method === "POST") return wsComing(req, true);
  if (pathname === "/work-session/invite" && req.method === "POST") return wsInvite(req);
  if (pathname === "/join") return wsJoin(req);
  const file = await serveStatic(pathname);
  if (file) return file;

  const s = await unseal(getCookie(req, COOKIE));
  if (!s || s.exp < Date.now()) return redirect(`/login?next=${encodeURIComponent(pathname)}`);
  if (!isMember(s)) return notMember(s);
  if (pathname === "/account/close" && req.method === "POST") return onClose(req, s, setCookie(COOKIE, "", 0));
  if (pathname === "/" || pathname === "/work-session") return home(s);
  if (pathname === "/one-on-one") return hasOne(s) ? oneOnOne(s, await myOnes(s)) : redirect("/");
  if (pathname === "/host") return isAdmin(s) ? host(s) : redirect("/");
  if (pathname === "/host/studio-time") return isAdmin(s) ? hostStudio(s) : redirect("/");
  return page("Not found", `<div class="intro"><h1>Page not found</h1><p><a href="/">Back to your page</a></p></div>`, s, 404);
}

// ---------- Node HTTP adapter ----------
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? 8000);
  createServer(async (nreq, nres) => {
    try {
      const chunks = [];
      if (nreq.method !== "GET" && nreq.method !== "HEAD") for await (const c of nreq) chunks.push(c);
      const req = new Request(new URL(nreq.url, BASE_URL), { method: nreq.method, headers: nreq.headers, body: chunks.length ? Buffer.concat(chunks) : undefined });
      const res = await handler(req);
      const headers = {};
      res.headers.forEach((v, k) => { if (k !== "set-cookie") headers[k] = v; });
      const cookies = res.headers.getSetCookie();
      if (cookies.length) headers["set-cookie"] = cookies;
      nres.writeHead(res.status, headers);
      nres.end(Buffer.from(await res.arrayBuffer()));
    } catch (e) {
      console.error(e);
      nres.writeHead(500, { "content-type": "text/plain" }).end("Something went wrong.");
    }
  }).listen(port, () => console.log(`members app on :${port}`));
}
