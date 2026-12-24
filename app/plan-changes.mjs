// Stripe membership changes → a task in the owner's openTodo backlog, with the exact Pocket ID step.
// Stripe changes the payment, not the access: this tells the owner what to change by hand, and when.
//
// POST /hooks/stripe (signed by Stripe). Events used:
//   checkout.session.completed            new member (Payment Link paid)
//   customer.created, customer.updated    remembers each customer's name and email (DATA_DIR/stripe-customers.json)
//   customer.subscription.updated         upgrade or downgrade now, or a cancel set for the end of the period
//   customer.subscription.deleted         membership ended
//   subscription_schedule.created/updated a downgrade the portal set for the end of the paid period
//
// Every change gets one key (subscription + kind + date in Pacific time). openTodo's Idempotency-Key turns
// Stripe's repeats, and the second event for the same change (the scheduled downgrade, then the downgrade
// itself), into the same single task.
// If openTodo can't be reached: one email to MAIL_TO with the whole task, and a 503 so Stripe tries again
// (Stripe retries for up to three days). The email is sent once per change (DATA_DIR/stripe-pending.json).
import { readFile, writeFile, rename, mkdir } from "node:fs/promises";
import { createHmac, timingSafeEqual } from "node:crypto";

// Monthly prices in cents. Only two plans exist, so a scheduled change is always the downgrade to Community
// (the portal only schedules downgrades). Change this when the prices change.
const PLANS = { 1500: { name: "Community", one: false }, 15000: { name: "Community + 1:1", one: true } };
const plan = (price) => PLANS[price?.unit_amount] ?? { name: `the plan at ${((price?.unit_amount ?? 0) / 100).toFixed(2)} a month`, one: false };

export const CLOSED_BY_MEMBER = "Closed by the member in the members app";
const TZ = "America/Los_Angeles";
const day = (sec) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(sec * 1000));
export { day, nice, stripeCustomer, POCKET, RUNBOOK };
const nice = (sec) => new Date(sec * 1000).toLocaleDateString("en-US", { timeZone: TZ, weekday: "short", month: "short", day: "numeric" });

const POCKET = "https://login.underpainting.club";
const RUNBOOK = "https://github.com/alanapost/bug-free-palm-tree/blob/main/OPS-RUNBOOK.md";
const stripeCustomer = (id) => `https://dashboard.stripe.com/customers/${id}`;
const groupStep = (verb, g, who) => ({
  title: `${verb} ${who} ${verb === "Add" ? "to" : "from"} the ${g} group in Pocket ID`,
  minutes: 5,
  note: `Open [Pocket ID](${POCKET}) → Administration → User Groups → **${g}** → ${verb === "Add" ? "add" : "remove"} ${who}.\n\nDone when: ${who} ${verb === "Add" ? "shows" : "no longer shows"} in the ${g} group.`,
});
const checkStep = (cus, what) => ({
  title: `Check in Stripe that ${what}`, minutes: 2,
  note: `Open [their Stripe page](${stripeCustomer(cus)}).\n\nIf it doesn't show this (they changed their mind), complete this task and its other steps without changing anything.`,
});

// Turns one Stripe event into zero or one task: { key, title, due, description, steps: [{ title, note, minutes }] }.
// who(customerId) gives "Name (email)" or a fallback.
export function taskFor(event, who, groups) {
  const o = event.data?.object ?? {}, prev = event.data?.previous_attributes ?? {};
  const now = event.created ?? Math.floor(Date.now() / 1000);
  const G = groups;
  const make = (key, title, due, what, steps, cus) => ({
    key: `stripe-${key}`.replace(/[^A-Za-z0-9._:-]/g, "-").slice(0, 128), title, due: day(due),
    description: `**Next step:** ${steps[0].title}.\n\n${what}\n\n[Their Stripe page](${stripeCustomer(cus)}) · [Onboarding and plan changes in the runbook](${RUNBOOK}#onboarding-checklist-by-hand)\n\n_Added by the members app from Stripe._`,
    steps,
  });

  if (event.type === "checkout.session.completed" && o.mode === "subscription" && o.subscription) {
    const p = plan({ unit_amount: o.amount_subtotal });
    const w = [o.customer_details?.name, o.customer_details?.email && `(${o.customer_details.email})`].filter(Boolean).join(" ") || who(o.customer);
    const steps = [groupStep("Add", G.community, w)];
    if (p.one) steps.push(groupStep("Add", G.one, w));
    steps.push({ title: `Send ${w} the welcome email`, minutes: 10, note: `Copy "Welcome message (new member)" from the [runbook](${RUNBOOK}#welcome-message-new-member) and send it from hello@.${p.one ? "" : " Delete the [1:1 only] part."}` });
    steps.push({ title: `Set up a plan for ${w} after their first sign-in`, minutes: 15, note: `Follow "New member plan" in the [runbook](${RUNBOOK}#new-member-plan-every-member).${p.one ? "" : " Community member: remove the two \"1:1 session\" cards from their copy."}` });
    return make(`${o.subscription}-join`, `Welcome new member ${w} (${p.name})`, now, `${w} joined **${p.name}** on ${nice(now)}. The welcome page promised an email within two days.`, steps, o.customer);
  }

  if (event.type === "customer.subscription.updated") {
    const w = who(o.customer), item = o.items?.data?.[0], before = prev.items?.data?.[0];
    if (before?.price && item?.price) {
      const from = plan(before.price), to = plan(item.price);
      if (from.name === to.name) return null;
      // A switch at a period boundary (a scheduled downgrade) dates from the new period; an upgrade dates from now.
      const start = item.current_period_start ?? o.current_period_start;
      const when = start && Math.abs(now - start) < 86400 ? start : now;
      return change(o.id, o.customer, w, from, to, when);
    }
    const ending = o.cancel_at ?? (o.cancel_at_period_end ? (item?.current_period_end ?? o.current_period_end) : null);
    if (ending && ("cancel_at_period_end" in prev || "cancel_at" in prev)) return cancel(o.id, o.customer, w, plan(item?.price), ending, false);
    return null;
  }

  if (event.type === "customer.subscription.deleted") {
    if (o.cancellation_details?.comment === CLOSED_BY_MEMBER) return null; // the close-account route made its own task
    const ended = o.ended_at ?? o.canceled_at ?? now;
    return cancel(o.id, o.customer, who(o.customer), plan(o.items?.data?.[0]?.price), ended, true);
  }

  if (event.type === "subscription_schedule.created" || event.type === "subscription_schedule.updated") {
    if (!o.subscription || !["active", "not_started"].includes(o.status)) return null;
    const ph = o.phases ?? [], cur = ph[0]?.items?.[0]?.price, next = ph.find((p) => p.start_date > now && p.items?.[0]?.price && p.items[0].price !== cur);
    if (!next) return null;
    return change(o.subscription, o.customer, who(o.customer), PLANS[15000], PLANS[1500], next.start_date);
  }
  return null;

  function change(sub, cus, w, from, to, when) {
    const up = to.one && !from.one, down = from.one && !to.one;
    if (up) return make(`${sub}-up-${day(when)}`, `Give ${w} 1:1s: upgraded to ${to.name}`, when,
      `${w} upgraded from ${from.name} to **${to.name}** on ${nice(when)}. It starts at once, and they have paid for it.`,
      [groupStep("Add", G.one, w), { title: `Copy the two 1:1 session cards into ${w}'s plan`, minutes: 5, note: "From the Member plan template into their plan in openTodo." }], cus);
    if (down) return make(`${sub}-down-${day(when)}`, `End 1:1s for ${w} on ${nice(when)} (moving to ${to.name})`, when,
      `${w} moves from ${from.name} to **${to.name}** on ${nice(when)}. They paid for 1:1s until then, so don't remove access before that day.`,
      [checkStep(cus, `${w} is on ${to.name} now`), groupStep("Remove", G.one, w)], cus);
    return make(`${sub}-plan-${day(when)}`, `Check plan change for ${w} (now ${to.name})`, when,
      `${w} moved from ${from.name} to **${to.name}** on ${nice(when)}. Check which Pocket ID groups they need.`,
      [checkStep(cus, `${w} is on ${to.name}`)], cus);
  }
  function cancel(sub, cus, w, p, when, ended) {
    const steps = [checkStep(cus, ended ? `${w}'s membership has ended` : `${w}'s membership ends on ${nice(when)}`),
      groupStep("Remove", G.community, w)];
    if (p.one) steps.push(groupStep("Remove", G.one, w));
    steps.push({ title: `Archive ${w}'s plan in openTodo`, minutes: 3, note: "Archive, don't delete: they can ask for an export." });
    return make(`${sub}-cancel-${day(when)}`, `Remove access for ${w} on ${nice(when)} (membership ends)`, when,
      ended ? `${w}'s ${p.name} membership ended on ${nice(when)}.` : `${w} cancelled ${p.name}. It ends on ${nice(when)}; they keep access until then.`, steps, cus);
  }
}

// Stripe-Signature: "t=TIMESTAMP,v1=HEX[,v1=HEX]": HMAC-SHA256 of `${t}.${rawBody}`, keyed with the endpoint's whsec_ secret.
export function stripeSigned(raw, header, secret, nowSec = Date.now() / 1000) {
  if (!secret || !header) return false;
  const parts = header.split(",").map((kv) => kv.trim().split("="));
  const t = parts.find(([k]) => k === "t")?.[1];
  if (!t || Math.abs(nowSec - Number(t)) > 300) return false;
  const want = Buffer.from(createHmac("sha256", secret).update(`${t}.${raw}`).digest("hex"));
  return parts.some(([k, v]) => k === "v1" && v && v.length === want.length && timingSafeEqual(Buffer.from(v), want));
}

async function loadJson(dir, name) { try { return JSON.parse(await readFile(`${dir}/${name}`, "utf8")); } catch { return {}; } }
async function saveJson(dir, name, data) {
  await mkdir(dir, { recursive: true });
  await writeFile(`${dir}/${name}.tmp`, JSON.stringify(data));
  await rename(`${dir}/${name}.tmp`, `${dir}/${name}`);
}

// Creates the task and its steps (subtasks, one at a time). The same key always gives the same task ids.
async function createTask(t, cfg) {
  const post = async (key, body) => {
    const r = await fetch(`${cfg.url}/api/v1/tasks`, {
      method: "POST", body: JSON.stringify(body),
      headers: { authorization: `Bearer ${cfg.token}`, "content-type": "application/json", "idempotency-key": key },
    });
    if (r.status === 201 || r.status === 200) return (await r.json()).id;
    if (r.status === 409) return null; // this change already has its task
    throw new Error(`openTodo answered ${r.status}: ${(await r.text()).slice(0, 300)}`);
  };
  const id = await post(t.key, {
    title: t.title, description: t.description, project_id: cfg.project, section_id: cfg.section,
    priority: 1, due: { date: t.due }, flow_mode: "sequential",
    estimate_minutes: t.steps.reduce((n, s) => n + s.minutes, 0),
  });
  if (!id) return;
  for (const [i, s] of t.steps.entries())
    await post(`${t.key}-s${i + 1}`, { title: s.title, description: s.note, project_id: cfg.project, parent_id: id, priority: 1, estimate_minutes: s.minutes });
}

export function stripeHook({ dataDir, env, mail, groups }) {
  return async (req) => {
    const raw = await req.text();
    if (!stripeSigned(raw, req.headers.get("stripe-signature"), env.STRIPE_WEBHOOK_SECRET)) return new Response("no", { status: 401 });
    let event; try { event = JSON.parse(raw); } catch { return new Response("bad", { status: 400 }); }
    const o = event.data?.object ?? {};

    const people = await loadJson(dataDir, "stripe-customers.json");
    const remember = (id, name, email) => { if (id && (name || email)) people[id] = { name: name ?? people[id]?.name ?? "", email: email ?? people[id]?.email ?? "" }; };
    if (event.type === "customer.created" || event.type === "customer.updated") remember(o.id, o.name, o.email);
    if (event.type === "checkout.session.completed") remember(o.customer, o.customer_details?.name, o.customer_details?.email);
    if (["customer.created", "customer.updated", "checkout.session.completed"].includes(event.type)) await saveJson(dataDir, "stripe-customers.json", people);
    const who = (id) => {
      const p = people[id];
      return p ? [p.name, p.email && `(${p.email})`].filter(Boolean).join(" ") : `a member (Stripe customer ${id})`;
    };

    const task = taskFor(event, who, groups);
    if (!task) return new Response("ok");
    return (await deliver(task, { dataDir, env, mail })) ? new Response("ok") : new Response("try again", { status: 503 });
  };
}

// Adds the task to openTodo. If that fails: one email to MAIL_TO with the whole task (once per key), and false.
export async function deliver(task, { dataDir, env, mail }) {
  const cfg = { url: env.OPENTODO_URL ?? "https://plan.underpainting.club", token: env.OPENTODO_TOKEN,
    project: env.OPENTODO_PROJECT ?? "b8f3f737-f1a5-4dab-8636-276318313f07", section: env.OPENTODO_SECTION ?? "dcdc932f-ec47-892d-b11c-eb3f304e87a8" };
  const pending = await loadJson(dataDir, "stripe-pending.json");
  try {
    if (!cfg.token) throw new Error("OPENTODO_TOKEN not set");
    await createTask(task, cfg);
    if (pending[task.key]) { delete pending[task.key]; await saveJson(dataDir, "stripe-pending.json", pending); }
    return true;
  } catch (e) {
    console.error("task not created", task.key, e.message);
    if (!pending[task.key]) {
      const text = [`openTodo didn't take this task (${e.message}). ${task.retry ?? "Stripe will send it again for up to three days, and the task appears by itself once openTodo answers."} If it isn't in your backlog tomorrow, add it by hand:`, "",
        `${task.title} (due ${task.due})`, "", task.description, "", ...task.steps.map((st) => `- ${st.title}: ${st.note.replace(/\n+/g, " ")}`)].join("\n");
      try {
        await mail.send({ host: env.SMTP_HOST ?? "smtp.fastmail.com", user: env.SMTP_USER, pass: env.SMTP_PASS,
          from: env.MAIL_FROM ?? "notify@underpainting.club", to: env.MAIL_TO ?? "hello@underpainting.club",
          subject: `${task.subject ?? "Membership change needs a task"}: ${task.title}`, text });
        pending[task.key] = Date.now();
        await saveJson(dataDir, "stripe-pending.json", pending);
      } catch (m) { console.error("fallback email failed", m.message); }
    }
    return false;
  }
}
