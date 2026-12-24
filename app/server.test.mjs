// Run: node --test app/server.test.mjs
import test from "node:test";
process.env.BASE_URL = "https://members.test";
process.env.OIDC_ISSUER = "https://idp.test";
process.env.OIDC_CLIENT_ID = "cid";
process.env.OIDC_CLIENT_SECRET = "secret";
process.env.SESSION_SECRET = "x".repeat(40);
process.env.ROOM_WORK_SESSION = "https://example.daily.co/ws-test";
process.env.ROOM_ONE_TO_ONE = "https://example.daily.co/oo-test";
process.env.DAILY_API_KEY = "dk";
process.env.ROOM_INTRO = "https://example.daily.co/ic-test";
const dailyCalls = [];
process.env.TYMESLOT_WEBHOOK_TOKEN = "hooktok";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
process.env.DATA_DIR = mkdtempSync(tmpdir() + "/up-");

let groups = ["one-on-one"];
globalThis.fetch = (input) => {
  const u = String(input instanceof Request ? input.url : input);
  const json = (o) => Promise.resolve(new Response(JSON.stringify(o)));
  if (u.endsWith("/.well-known/openid-configuration")) {
    return json({ authorization_endpoint: "https://idp.test/authorize", token_endpoint: "https://idp.test/token", userinfo_endpoint: "https://idp.test/userinfo", end_session_endpoint: "https://idp.test/api/oidc/end-session" });
  }
  if (u === "https://idp.test/token") return json({ access_token: "at" });
  if (u.startsWith("https://api.daily.co/v1/")) {
    dailyCalls.push(u);
    if (u.endsWith("/rooms/ws-test")) return Promise.resolve(new Response("{}", { status: 404 }));
    if (u.includes("/rooms/")) return json({ name: "oo-test" });
    if (u.endsWith("/rooms")) return json({ name: "ws-test" });
    if (u.endsWith("/meeting-tokens")) return json({ token: "tok123" });
  }
  if (u === "https://idp.test/userinfo") return json({ sub: "u1", email: "m@test", given_name: "Sam", preferred_username: "Sam P", groups });
  return Promise.reject(new Error("unexpected fetch " + u));
};

const { handler, safeNext } = await import("./server.mjs");
const assert = (c, m) => { if (!c) throw new Error(m); };
const cookieOf = (r, name) => r.headers.getSetCookie().find((c) => c.startsWith(name + "=")).split(";")[0];

async function signIn() {
  const start = await handler(new Request("https://members.test/login?next=/one-on-one"));
  const loc = new URL(start.headers.get("location"));
  assert(loc.origin === "https://idp.test" && loc.searchParams.get("code_challenge_method") === "S256", "login redirect");
  const cb = await handler(new Request(`https://members.test/callback?code=c&state=${loc.searchParams.get("state")}`, { headers: { cookie: cookieOf(start, "up_login") } }));
  assert(cb.status === 302 && cb.headers.get("location") === "/one-on-one", "callback redirect");
  return cookieOf(cb, "up_session");
}

test("signed-out visitors are sent to sign in", async () => {
  const r = await handler(new Request("https://members.test/"));
  assert(r.status === 302 && r.headers.get("location") === "/login?next=%2F", "redirect");
});

test("1:1 member sees rooms and 1:1 page; room links only after sign-in", async () => {
  groups = ["one-on-one"];
  const c = await signIn();
  const home = await (await handler(new Request("https://members.test/", { headers: { cookie: c } }))).text();
  assert(home.includes("Welcome back, Sam") && home.includes('href="/#studio"') && home.includes("/one-on-one"), "home content");
  const oo = await handler(new Request("https://members.test/one-on-one", { headers: { cookie: c } }));
  assert(oo.status === 200 && (await oo.text()).includes("oo-test"), "1:1 page");
});

test("community member doesn't get the 1:1 page", async () => {
  groups = ["community"];
  const c = await signIn();
  const home = await (await handler(new Request("https://members.test/", { headers: { cookie: c } }))).text();
  assert(!home.includes("/one-on-one") && !home.includes("oo-test"), "no 1:1 on home");
  const oo = await handler(new Request("https://members.test/one-on-one", { headers: { cookie: c } }));
  assert(oo.status === 302, "1:1 blocked");
});

test("signed-in non-member gets the membership page", async () => {
  groups = [];
  const c = await signIn();
  const r = await handler(new Request("https://members.test/", { headers: { cookie: c } }));
  assert(r.status === 403 && !(await r.text()).includes("ws-test"), "no rooms");
});

test("tampered cookie is rejected", async () => {
  groups = ["community"];
  const c = await signIn();
  // Change a middle character of the signature: the last base64 character can carry padding bits only.
  const i = c.length - 10;
  const bad = c.slice(0, i) + (c[i] === "A" ? "B" : "A") + c.slice(i + 1);
  const r = await handler(new Request("https://members.test/", { headers: { cookie: bad } }));
  assert(r.status === 302, "redirect to login");
});

test("static files are served, others are not", async () => {
  const css = await handler(new Request("https://members.test/members/style.css"));
  assert(css.status === 200 && css.headers.get("content-type") === "text/css", "css");
  const secret = await handler(new Request("https://members.test/app/main.ts"));
  assert(secret.status === 302, "source not served");
});

test("sign out clears the session and goes to Pocket ID", async () => {
  const r = await handler(new Request("https://members.test/logout"));
  assert(r.headers.get("location").startsWith("https://idp.test/api/oidc/end-session"), "end session");
  assert(r.headers.getSetCookie().some((c) => c.startsWith("up_session=;")), "cookie cleared");
});

test("admin gets host links, creating a missing room; others are redirected", async () => {
  groups = ["admin"];
  const c = await signIn();
  const r = await (await handler(new Request("https://members.test/host", { headers: { cookie: c } }))).text();
  assert(r.includes("ws-test?t=tok123") && r.includes("oo-test?t=tok123") && r.includes("ic-test?t=tok123"), "host links");
  assert(dailyCalls.some((u) => u.endsWith("/rooms")), "missing room created");
  groups = ["one-on-one"];
  const c2 = await signIn();
  const r2 = await handler(new Request("https://members.test/host", { headers: { cookie: c2 } }));
  assert(r2.status === 302, "non-admin redirected");
});

test("sign-in never redirects off-site", () => {
  for (const bad of ["//evil.com", "/\\evil.com", "/\t/evil.com", "https://evil.com", "javascript:alert(1)", "\\\\evil.com"]) assert(safeNext(bad) === "/", bad);
  assert(safeNext("/one-on-one?x=1") === "/one-on-one?x=1", "same-site kept");
});

test("home settings name what each link does, and the plan link opens the plan", async () => {
  groups = ["community"];
  const c = await signIn();
  const r = await (await handler(new Request("https://members.test/", { headers: { cookie: c } }))).text();
  assert(r.includes('href="https://plan.underpainting.club">Open your plan'), "plan link");
  assert(!r.includes("/user/settings") && !/\bwe\b/i.test(r.replace(/<[^>]+>/g, " ")), "no old plan settings row, no 'we'");
  assert(r.includes("Chat notifications") && r.includes("Close your account"), "action labels");
});

import { createHmac } from "node:crypto";
const hook = (meeting, token = "hooktok", age = 0) => {
  const body = JSON.stringify({ event: "meeting.created", data: { meeting } }), ts = Math.floor(Date.now() / 1000) - age;
  const v1 = createHmac("sha256", token).update(`${ts}.${body}`).digest("hex");
  return handler(new Request("https://members.test/hooks/tymeslot", {
    method: "POST", headers: { "x-tymeslot-signature": `t=${ts},v1=${v1}`, "content-type": "application/json" }, body,
  }));
};
const mtg = (uid, startMs, extra = {}) => ({ uid, start_time: new Date(startMs).toISOString(), end_time: new Date(startMs + 45 * 60e3).toISOString(),
  status: "confirmed", attendee: { email: "M@test", name: "Sam" }, booking_page: { slug: "one-on-one" }, urls: { reschedule: "https://book.test/r/" + uid }, ...extra });

test("Tymeslot webhook: wrong token rejected; 1:1 member sees next booking, then a live join", async () => {
  assert((await hook(mtg("x", Date.now()), "nope")).status === 401, "bad signature rejected");
  assert((await hook(mtg("x", Date.now()), "hooktok", 600)).status === 401, "stale signature rejected");
  groups = ["one-on-one"];
  const c = await signIn();
  let r = await (await handler(new Request("https://members.test/", { headers: { cookie: c } }))).text();
  assert(r.includes("You have two 1:1 calls this month") && r.includes(">Book a 1:1<"), "nudge when nothing booked");
  assert((await hook(mtg("a", Date.now() + 864e5 * 0.5))).status === 200, "hook accepted");
  r = await (await handler(new Request("https://members.test/one-on-one", { headers: { cookie: c } }))).text();
  assert(r.includes("Your next 1:1:") && r.includes("https://book.test/r/a"), "next booking shown");
  await hook(mtg("b", Date.now() - 5 * 60e3));
  r = await (await handler(new Request("https://members.test/", { headers: { cookie: c } }))).text();
  assert(r.includes("Your 1:1 is starting") && r.includes("oo-test"), "live 1:1 join on home");
  await hook(mtg("b", Date.now() - 5 * 60e3, { status: "cancelled", updated_at: "2026-11-10T00:10:00Z" }));
  await hook(mtg("b", Date.now() - 5 * 60e3, { updated_at: "2026-11-10T00:05:00Z" })); // late retry of an older event
  r = await (await handler(new Request("https://members.test/", { headers: { cookie: c } }))).text();
  assert(!r.includes("Your 1:1 is starting"), "cancelled booking ignored");
  groups = ["community"];
  const c2 = await signIn();
  r = await (await handler(new Request("https://members.test/", { headers: { cookie: c2 } }))).text();
  assert(!r.includes("1:1 is") && !r.includes("calls this month"), "community member sees no 1:1 status");
});

test("free access form: emails hello@, honeypot, missing fields, rate limit", async () => {
  const { mail } = await import("./server.mjs");
  const sent = [];
  mail.send = async (m) => { sent.push(m); };
  const post = (fields, ip = "1.2.3.4") => handler(new Request("https://members.test/free-access", {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "fly-client-ip": ip }, body: new URLSearchParams(fields),
  }));
  const ok = { name: "Robin\r\nBcc: x@evil.test", email: "robin@example.com", project: "A website", tier: "Community", pay: "$0" };
  let r = await post(ok, "9.9.9.1");
  assert(r.status === 303 && r.headers.get("location").endsWith("error=1"), "no SMTP settings: honest error");
  process.env.SMTP_USER = "u@test"; process.env.SMTP_PASS = "p";
  r = await post(ok, "9.9.9.2");
  assert(r.headers.get("location") === "https://underpainting.club/free-access/?sent=1", "sent");
  assert(sent.length === 1 && sent[0].replyTo === "robin@example.com" && sent[0].to === "hello@underpainting.club", "goes to hello@, reply-to requester");
  assert(!sent[0].subject.includes("\n") && sent[0].text.includes("A website"), "no header injection; answers included");
  r = await post({ ...ok, website: "spam" }, "9.9.9.3");
  assert(r.headers.get("location").endsWith("sent=1") && sent.length === 1, "honeypot swallowed");
  r = await post({ ...ok, email: "nope" }, "9.9.9.4");
  assert(r.headers.get("location").endsWith("error=missing") && sent.length === 1, "bad email rejected");
  for (let i = 0; i < 5; i++) await post(ok, "9.9.9.5");
  r = await post(ok, "9.9.9.5");
  assert(r.headers.get("location").endsWith("error=1") && sent.length === 6, "sixth in an hour is limited");
  delete process.env.SMTP_USER; delete process.env.SMTP_PASS;
});

test("work session: count is hidden below 5, one per visitor, undo works, room opens only near start", async () => {
  const { nextSession } = await import("./server.mjs");
  // Wed 2026-12-30 10:00 PST = 18:00Z; an evening before is not live, 09:55 is.
  const ns = nextSession(Date.parse("2026-12-29T20:00:00Z"));
  assert(ns.key === "2026-12-30" && ns.start === Date.parse("2026-12-30T18:00:00Z") && !ns.live, "next session " + JSON.stringify(ns));
  assert(nextSession(Date.parse("2026-12-30T17:55:00Z")).live, "live 5 min before");
  assert(nextSession(Date.parse("2026-12-30T19:31:00Z")).key === "2027-01-06", "rolls over after the end");
  assert(nextSession(Date.parse("2027-07-07T17:00:00Z")).start === Date.parse("2027-07-07T17:00:00Z"), "summer time");

  const post = (path, cookie, ip = "1.1.1.1", origin = "https://underpainting.club") => handler(new Request("https://members.test" + path, {
    method: "POST", headers: { accept: "application/json", origin, "fly-client-ip": ip, ...(cookie ? { cookie } : {}) } }));
  const r1 = await post("/work-session/coming");
  const j1 = await r1.json(), me = cookieOf(r1, "up_coming");
  assert(j1.you === true && j1.coming === null, "first person: no number shown " + JSON.stringify(j1));
  const again = await (await post("/work-session/coming", me)).json();
  assert(again.coming === null, "second click from same visitor doesn't count");
  for (let i = 2; i <= 5; i++) await post("/work-session/coming", null, "2.2.2." + i);
  const st = await (await handler(new Request("https://members.test/work-session/status", { headers: { cookie: me } }))).json();
  assert(st.coming === 5 && st.you === true, "5 shown " + JSON.stringify(st));
  const undo = await (await post("/work-session/not-coming", me)).json();
  assert(undo.coming === null && undo.you === false, "undo drops below 5");
  assert((await post("/work-session/coming", null, "3.3.3.3", "https://evil.test")).status === 403, "other sites can't add");
  const form = await handler(new Request("https://members.test/work-session/coming", { method: "POST", headers: { "fly-client-ip": "4.4.4.4" } }));
  assert(form.status === 303 && form.headers.get("location") === "https://underpainting.club/#work-session", "no-JS form goes back");
  const join = await handler(new Request("https://members.test/join"));
  const ok = join.status === 302 ? join.headers.get("location") === "https://example.daily.co/ws-test" : (await join.text()).includes("isn’t open yet");
  assert(ok, "join page");
});

test("calendar invite by email: real invitation, not stored, limits", async () => {
  const { mail, inviteIcs } = await import("./server.mjs");
  const sent = [];
  mail.send = async (m) => { sent.push(m); };
  process.env.SMTP_USER = "u@test"; process.env.SMTP_PASS = "p";
  const post = (email, ip, extra = {}) => handler(new Request("https://members.test/work-session/invite", {
    method: "POST", headers: { accept: "application/json", origin: "https://underpainting.club", "content-type": "application/x-www-form-urlencoded", "fly-client-ip": ip },
    body: new URLSearchParams({ email, ...extra }),
  }));
  let j = await (await post("Pat@Example.com", "7.7.7.1")).json();
  assert(j.result === "sent" && sent.length === 1 && sent[0].to === "pat@example.com", "sent " + JSON.stringify(j));
  assert(sent[0].mime.type.startsWith("multipart/mixed") && sent[0].mime.body.includes("text/calendar; charset=utf-8; method=REQUEST"), "calendar part");
  const ics = inviteIcs("pat@example.com", Date.parse("2026-12-29T20:00:00Z"));
  const flat = ics.replace(/\r\n /g, "");
  assert(flat.includes("METHOD:REQUEST") && flat.includes("DTSTART;TZID=America/Los_Angeles:20261230T100000") && flat.includes("LOCATION:https://members.test/join") && flat.includes("mailto:pat@example.com"), "ics fields");
  assert(ics.split("\r\n").every((l) => Buffer.byteLength(l) <= 75), "folded lines");
  j = await (await post("pat@example.com", "7.7.7.2")).json();
  assert(j.result === "sent" && sent.length === 1, "same address twice a day: not sent again");
  j = await (await post("x@y.test", "7.7.7.3", { website: "bot" })).json();
  assert(sent.length === 1, "honeypot");
  assert((await post("not-an-email", "7.7.7.4")).status === 400, "bad email");
  assert((await post("a@b.test, c@d.test", "7.7.7.4")).status === 400, "no lists of addresses");
  for (let i = 0; i < 3; i++) await post(`p${i}@q.test`, "7.7.7.5");
  assert((await post("p9@q.test", "7.7.7.5")).status === 429, "4th from one IP in an hour is limited");
  delete process.env.SMTP_USER; delete process.env.SMTP_PASS;
});

test("work-session status says only yes/no for signed-in members", async () => {
  const out = await (await handler(new Request("https://members.test/work-session/status"))).json();
  assert(out.member === false, "signed out: no");
  groups = ["community"];
  const c = await signIn();
  const r = await handler(new Request("https://members.test/work-session/status", { headers: { cookie: c } }));
  const j = await r.json();
  assert(j.member === true, "member: yes " + JSON.stringify(j));
  assert(!JSON.stringify(j).includes("ws-test") && !JSON.stringify(j).includes("Sam"), "no room link or name");
  assert(r.headers.get("access-control-allow-origin") === "https://underpainting.club", "only the site may read it");
  groups = [];
  const c2 = await signIn();
  const j2 = await (await handler(new Request("https://members.test/work-session/status", { headers: { cookie: c2 } }))).json();
  assert(j2.member === false, "signed in but not a member: no");
});

// ---------- Stripe membership changes → openTodo tasks ----------
test("Stripe changes become one openTodo task each, dated when access must change", async () => {
  const { mail } = await import("./server.mjs");
  const { createHmac } = await import("node:crypto");
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
  process.env.OPENTODO_TOKEN = "ot_agent";
  process.env.SMTP_USER = "u"; process.env.SMTP_PASS = "p";
  const sent = []; mail.send = async (m) => { sent.push(m); };
  const store = new Map(); const calls = []; let down = false;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const u = String(input);
    if (!u.startsWith("https://plan.underpainting.club/")) return realFetch(input, init);
    if (down) throw new Error("connect ECONNREFUSED");
    const key = init.headers["idempotency-key"], body = JSON.parse(init.body);
    calls.push({ key, body, auth: init.headers.authorization });
    if (store.has(key)) return JSON.stringify(store.get(key).body) === init.body ? new Response(JSON.stringify({ id: store.get(key).id }), { status: 200 }) : new Response("{}", { status: 409 });
    store.set(key, { id: "t" + store.size, body }); return new Response(JSON.stringify({ id: "t" + (store.size - 1) }), { status: 201 });
  };
  const hook = (event, secret = "whsec_test") => {
    const raw = JSON.stringify(event), t = Math.floor(Date.now() / 1000);
    const v1 = createHmac("sha256", secret).update(`${t}.${raw}`).digest("hex");
    return handler(new Request("https://members.test/hooks/stripe", { method: "POST", headers: { "stripe-signature": `t=${t},v1=${v1}` }, body: raw }));
  };
  const now = Math.floor(Date.now() / 1000), end = now + 20 * 86400;
  const pt = (s) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date(s * 1000));
  const parents = () => calls.filter((c) => !c.body.parent_id);
  try {
    assert((await hook({ type: "customer.created", data: { object: { id: "cus_1" } } }, "whsec_wrong")).status === 401, "bad signature refused");

    // New member on Community + 1:1 (paid with the 100% code: subtotal still names the plan)
    let r = await hook({ type: "checkout.session.completed", created: now, data: { object: { mode: "subscription", subscription: "sub_1", customer: "cus_1", amount_subtotal: 15000, amount_total: 0, customer_details: { name: "Pat Lee", email: "pat@example.com" } } } });
    assert(r.status === 200, "join ok");
    let p = parents()[0];
    assert(p.body.title === "Welcome new member Pat Lee (pat@example.com) (Community + 1:1)" && p.body.priority === 1 && p.body.due.date === pt(now), "join task " + JSON.stringify(p.body));
    assert(p.body.section_id === "dcdc932f-ec47-892d-b11c-eb3f304e87a8" && p.auth === "Bearer ot_agent" && p.body.description.startsWith("**Next step:**"), "Now section, agent key, next step");
    assert(calls.filter((c) => c.body.parent_id).length === 4 && calls.some((c) => c.body.title.includes("one-on-one group")), "steps incl. one-on-one group");

    // Downgrade scheduled in the portal for the end of the period, then the downgrade itself: one task, due that day
    calls.length = 0;
    r = await hook({ type: "subscription_schedule.created", created: now, data: { object: { subscription: "sub_1", customer: "cus_1", status: "active", phases: [{ start_date: now - 86400, items: [{ price: "price_one" }] }, { start_date: end, items: [{ price: "price_comm" }] }] } } });
    p = parents()[0];
    assert(r.status === 200 && p.body.due.date === pt(end) && p.body.title.startsWith("End 1:1s for Pat Lee (pat@example.com)"), "downgrade due at period end " + JSON.stringify(p?.body));
    const n = store.size;
    r = await hook({ type: "customer.subscription.updated", created: end + 30, data: { object: { id: "sub_1", customer: "cus_1", items: { data: [{ price: { unit_amount: 1500 }, current_period_start: end }] } }, previous_attributes: { items: { data: [{ price: { unit_amount: 15000 } }] } } } });
    assert(r.status === 200 && store.size === n, "the downgrade itself adds no second task");

    // Same Stripe event twice: no duplicate
    const up = { type: "customer.subscription.updated", created: now, data: { object: { id: "sub_2", customer: "cus_1", items: { data: [{ price: { unit_amount: 15000 }, current_period_start: now - 9 * 86400 }] } }, previous_attributes: { items: { data: [{ price: { unit_amount: 1500 } }] } } } };
    await hook(up); const m = store.size; await hook(up);
    assert(store.size === m && [...store.values()].some((v) => v.body.title.startsWith("Give Pat Lee") && v.body.due.date === pt(now)), "upgrade: due today, once");

    // Cancel at period end: due on the last day, not before
    calls.length = 0;
    await hook({ type: "customer.subscription.updated", created: now, data: { object: { id: "sub_3", customer: "cus_9", cancel_at: end, cancel_at_period_end: true, items: { data: [{ price: { unit_amount: 1500 } }] } }, previous_attributes: { cancel_at_period_end: false, cancel_at: null } } });
    p = parents()[0];
    assert(p.body.due.date === pt(end) && p.body.title.includes("a member (Stripe customer cus_9)"), "cancel due at end, unknown name falls back");

    // Unrelated update: nothing
    calls.length = 0;
    await hook({ type: "customer.subscription.updated", created: now, data: { object: { id: "sub_1", customer: "cus_1", items: { data: [{ price: { unit_amount: 1500 } }] } }, previous_attributes: { default_payment_method: "pm_x" } } });
    assert(calls.length === 0, "card change: no task");

    // openTodo down: one email with the whole task, 503 so Stripe retries; later the retry creates the task
    down = true;
    const del = { type: "customer.subscription.deleted", created: now, data: { object: { id: "sub_4", customer: "cus_1", ended_at: now, items: { data: [{ price: { unit_amount: 15000 } }] } } } };
    sent.length = 0;
    assert((await hook(del)).status === 503 && (await hook(del)).status === 503, "503 while down");
    assert(sent.length === 1 && sent[0].subject.startsWith("Membership change needs a task: Remove access for Pat Lee") && sent[0].text.includes("one-on-one"), "one fallback email");
    down = false;
    assert((await hook(del)).status === 200 && [...store.values()].some((v) => v.body.title.startsWith("Remove access for Pat Lee")), "retry creates it");
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.STRIPE_WEBHOOK_SECRET; delete process.env.OPENTODO_TOKEN; delete process.env.SMTP_USER; delete process.env.SMTP_PASS;
  }
});

test("Close my account: ends Stripe, turns off the login, one task with what's left; only for yourself", async () => {
  const { mail } = await import("./server.mjs");
  process.env.STRIPE_CLOSE_KEY = "rk_test"; process.env.POCKET_ID_API_KEY = "pid_test"; process.env.OPENTODO_TOKEN = "ot_agent";
  mail.send = async () => {};
  const calls = []; let pocketFails = false;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const u = String(input), m = init.method ?? "GET";
    calls.push({ u, m, body: init.body, headers: init.headers });
    const j = (o, status = 200) => new Response(JSON.stringify(o), { status });
    if (u.startsWith("https://api.stripe.com/v1/customers?email=")) return j({ data: [{ id: "cus_7" }] });
    if (u.startsWith("https://api.stripe.com/v1/subscriptions?customer=cus_7")) return j({ data: [
      { id: "sub_live", status: "active", items: { data: [{ price: { unit_amount: 15000 }, current_period_start: Math.floor(Date.now() / 1000) - 10 * 86400, current_period_end: Math.floor(Date.now() / 1000) + 20 * 86400 }] } },
      { id: "sub_old", status: "canceled", items: { data: [] } }] });
    if (u === "https://api.stripe.com/v1/subscriptions/sub_live" && m === "DELETE") return j({ id: "sub_live", status: "canceled" });
    if (u === "https://idp.test/api/users/u1" && m === "PATCH") return pocketFails ? j({ error: "forbidden" }, 403) : j({ id: "u1", disabled: true });
    if (u.startsWith("https://plan.underpainting.club/")) return j({ id: "t" + calls.length }, 201);
    return realFetch(input, init);
  };
  const close = (c, { origin = "https://members.test", confirm = "close" } = {}) => handler(new Request("https://members.test/account/close", {
    method: "POST", headers: { cookie: c, origin, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ confirm, email: "someone@else.test" }),
  }));
  try {
    groups = ["one-on-one"];
    const c = await signIn();
    calls.length = 0;
    assert((await close(c, { origin: "https://evil.test" })).status === 403, "other origin refused");
    assert((await close(c, { confirm: "" })).status === 400, "needs confirm");
    assert(calls.length === 0, "nothing happened before confirm");

    let r = await close(c);
    const out = await r.json();
    assert(r.status === 200 && out.payment === "ended" && out.login === "off", "result " + JSON.stringify(out));
    assert(r.headers.getSetCookie().some((x) => x.startsWith("up_session=;")), "signed out");
    assert(calls[0].u.includes("email=m%40test") && !calls.some((x) => x.u.includes("someone")), "only the session's own email");
    const del = calls.find((x) => x.m === "DELETE");
    assert(del.u.endsWith("sub_live") && String(del.body).includes("cancellation_details"), "only the live subscription, marked as closed by member");
    assert(calls.find((x) => x.m === "PATCH").headers["x-api-key"] === "pid_test", "Pocket ID key used");
    const tasks = calls.filter((x) => x.u.startsWith("https://plan.underpainting.club/")).map((x) => JSON.parse(x.body));
    assert(tasks[0].title.startsWith("Clear data for Sam (m@test): account closed") && tasks[0].priority === 1, "task " + tasks[0].title);
    assert(tasks.some((t) => t.title.startsWith("Decide on a refund for Sam (m@test)'s 20 unused days")), "refund step");
    assert(tasks.some((t) => t.title.includes("in the chat")) && tasks.some((t) => t.title.includes("1:1 bookings")), "data steps");

    // A failed step lands on the task as still open
    calls.length = 0; pocketFails = true;
    const c2 = await signIn();
    calls.length = 0;
    const out2 = await (await close(c2)).json();
    const t2 = calls.filter((x) => x.u.startsWith("https://plan.underpainting.club/")).map((x) => JSON.parse(x.body));
    assert(out2.login === "failed" && t2[0].description.includes("**Still open, because it failed here:** Turn off") && t2[1].title.startsWith("Turn off Sam (m@test)'s login"), "open step first");

    // Admins can't close themselves here
    groups = ["admin"];
    const c3 = await signIn();
    assert((await close(c3)).status === 400, "admin refused");
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.STRIPE_CLOSE_KEY; delete process.env.POCKET_ID_API_KEY; delete process.env.OPENTODO_TOKEN;
  }
});

test("Stripe deletion done by Close my account makes no second task", async () => {
  const { taskFor } = await import("./plan-changes.mjs");
  const ev = { type: "customer.subscription.deleted", created: 1, data: { object: { id: "s", customer: "c", ended_at: 1, cancellation_details: { comment: "Closed by the member in the members app" }, items: { data: [] } } } };
  assert(taskFor(ev, () => "x", { community: "community", one: "one-on-one" }) === null, "skipped");
});

test("members page: menu matches the page; host start is for admins only", async () => {
  groups = ["community"];
  const c = await signIn();
  const r = await (await handler(new Request("https://members.test/", { headers: { cookie: c } }))).text();
  const nav = r.slice(r.indexOf('class="mnav"'), r.indexOf("</nav>"));
  const order = ['href="https://plan.underpainting.club"', 'href="/#studio"', 'href="https://chat.underpainting.club"', 'href="/#account"'].map((h) => nav.indexOf(h));
  assert(order.every((i, k) => i > 0 && (k === 0 || i > order[k - 1])), "menu order");
  assert(!nav.includes('href="/one-on-one"') && r.includes("Add 1:1 calls") && r.includes("Settings in other tools"), "community account section");
  const h = await handler(new Request("https://members.test/host/studio-time", { headers: { cookie: c } }));
  assert(h.status === 302 && h.headers.get("location") === "/", "non-admin can't start as host");
  groups = ["admin"];
  const a = await signIn();
  const h2 = await handler(new Request("https://members.test/host/studio-time", { headers: { cookie: a } }));
  assert(h2.status === 302 && h2.headers.get("location").includes("ws-test?t=tok123"), "admin gets a fresh host link");
});

import { LINKS } from "./links.mjs";
test("every outside link on member pages comes from app/links.mjs (or is a room or the public site)", async () => {
  const ok = (u) => Object.values(LINKS).includes(u) || u.startsWith("https://underpainting.club") ||
    [process.env.ROOM_WORK_SESSION, process.env.ROOM_ONE_TO_ONE].some((r) => u.startsWith(r)) || u.startsWith("https://book.test/r/");
  for (const g of ["community", "one-on-one", "admin"]) {
    groups = [g];
    const c = await signIn();
    for (const path of ["/", "/one-on-one", "/join"]) {
      const r = await handler(new Request("https://members.test" + path, { headers: { cookie: c } }));
      if (r.status !== 200) continue;
      const html = await r.text();
      const bad = [...html.matchAll(/href="((?:https?:|mailto:)[^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, "&")).filter((u) => !ok(u));
      assert(bad.length === 0, `${g} ${path}: links not in app/links.mjs: ${bad.join(" ")}`);
    }
  }
});
