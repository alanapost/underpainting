// "Close my account": POST /account/close from a signed-in member, for their own account only.
// Cancels their Stripe membership at once, turns off their Pocket ID user (no more sign-ins anywhere),
// then puts one priority 1 task in the owner's backlog with what is still to do: the data each tool keeps,
// a possible refund, and any step that failed here.
//
// Needs (Fly secrets):
//   STRIPE_CLOSE_KEY   Stripe restricted key: Customers Read, Subscriptions Write. Nothing else.
//   POCKET_ID_API_KEY  Pocket ID API key with only the users:write scope (Pocket ID 3.0+).
// Either can be missing: that step then goes on the task as "do it by hand".
//
// The request must come from the members app's own page (Origin header), carry confirm=close, and come with a
// valid session. It never takes an email or user id from the request: both come from the signed session.
import { CLOSED_BY_MEMBER, day, nice, stripeCustomer, POCKET, deliver } from "./plan-changes.mjs";

const STRIPE = "https://api.stripe.com/v1";
const LIVE = ["active", "trialing", "past_due", "unpaid", "incomplete"];

async function stripe(key, path, method = "GET", form) {
  const r = await fetch(`${STRIPE}${path}`, {
    method, body: form ? new URLSearchParams(form) : undefined,
    headers: { authorization: `Bearer ${key}`, ...(form ? { "content-type": "application/x-www-form-urlencoded" } : {}) },
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Stripe ${r.status}: ${j.error?.message ?? ""}`.trim());
  return j;
}

// Cancels every live subscription of every Stripe customer with this email. Returns what it did.
async function cancelStripe(key, email, now) {
  const out = { customers: [], ended: [] };
  const list = await stripe(key, `/customers?email=${encodeURIComponent(email)}&limit=10`);
  for (const c of list.data ?? []) {
    out.customers.push(c.id);
    const subs = await stripe(key, `/subscriptions?customer=${c.id}&status=all&limit=20`);
    for (const sub of (subs.data ?? []).filter((x) => LIVE.includes(x.status))) {
      await stripe(key, `/subscriptions/${sub.id}`, "DELETE", { "cancellation_details[comment]": CLOSED_BY_MEMBER });
      const item = sub.items?.data?.[0];
      const end = item?.current_period_end ?? sub.current_period_end, start = item?.current_period_start ?? sub.current_period_start;
      out.ended.push({ id: sub.id, customer: c.id, cents: item?.price?.unit_amount ?? 0, end, start,
        free: sub.discount?.coupon?.percent_off === 100 }); // newer API versions don't show the coupon here; the refund note says to check
    }
  }
  return out;
}

async function loginOff(issuer, key, sub) {
  const r = await fetch(`${issuer}/api/users/${encodeURIComponent(sub)}`, {
    method: "PATCH", body: JSON.stringify({ disabled: true }),
    headers: { "x-api-key": key, "content-type": "application/merge-patch+json" },
  });
  if (!r.ok) throw new Error(`Pocket ID ${r.status}: ${(await r.text()).slice(0, 200)}`);
}

export function closeAccount({ baseUrl, issuer, env, mail, dataDir, adminGroup }) {
  return async (req, s, clearCookie) => {
    if (new URL(baseUrl).origin !== req.headers.get("origin")) return Response.json({ error: "wrong origin" }, { status: 403 });
    let confirm = "";
    try { confirm = String((await req.formData()).get("confirm") ?? ""); } catch {}
    if (confirm !== "close") return Response.json({ error: "confirm=close is needed" }, { status: 400 });
    if (s.groups.includes(adminGroup)) return Response.json({ error: "admins can't close their account here" }, { status: 400 });

    const now = Math.floor(Date.now() / 1000), who = [s.name, s.email && `(${s.email})`].filter(Boolean).join(" ") || `Pocket ID user ${s.sub}`;
    const result = { payment: "not found", login: "off" }, open = [], later = [], done = [];

    // Payment first: if the login went off but payment kept going, that would be the worse half.
    if (!env.STRIPE_CLOSE_KEY || !s.email) {
      result.payment = "by hand";
      open.push({ title: `Cancel ${who}'s membership in Stripe`, minutes: 3, note: `The members app couldn't do it (${!s.email ? "no email on their login" : "no Stripe key set"}). [Stripe customers](https://dashboard.stripe.com/customers) → search their email → subscription → **Cancel subscription** → **Immediately**.\n\nDone when: no active subscription is left.` });
    } else {
      try {
        const st = await cancelStripe(env.STRIPE_CLOSE_KEY, s.email, now);
        result.payment = st.ended.length ? "ended" : "not found";
        for (const e of st.ended) {
          done.push(`Stripe membership ended (${stripeCustomer(e.customer)}).`);
          const left = e.end ? Math.max(0, Math.round((e.end - now) / 86400)) : 0, total = e.end && e.start ? Math.max(1, Math.round((e.end - e.start) / 86400)) : 30;
          if (!e.free && e.cents > 0 && left > 0) later.push({ title: `Decide on a refund for ${who}'s ${left} unused days`, minutes: 5,
            note: `They paid until ${nice(e.end)}. At full price that is about $${(e.cents / 100 * left / total).toFixed(2)}. Check what they really paid on [their Stripe page](${stripeCustomer(e.customer)}) (a discount code lowers it). To refund: their last payment → **Refund** → partial amount.\n\nDone when: refunded, or you decided not to.` });
        }
        if (!st.ended.length) done.push(st.customers.length ? "Stripe: no active membership was left to end." : "Stripe: no customer with their email, so nothing to cancel. If they paid with another email, check by hand.");
      } catch (e) {
        result.payment = "failed";
        open.push({ title: `Cancel ${who}'s membership in Stripe`, minutes: 3, note: `The members app tried and failed (${e.message}). [Stripe customers](https://dashboard.stripe.com/customers) → search ${s.email} → subscription → **Cancel subscription** → **Immediately**.\n\nDone when: no active subscription is left.` });
      }
    }

    if (!env.POCKET_ID_API_KEY) {
      result.login = "by hand";
      open.push({ title: `Turn off ${who}'s login in Pocket ID`, minutes: 3, note: `The members app has no Pocket ID key yet. [Pocket ID](${POCKET}) → Administration → Users → ${who} → **Disable**.\n\nDone when: the user shows as disabled.` });
    } else {
      try { await loginOff(issuer, env.POCKET_ID_API_KEY, s.sub); done.push("Pocket ID login turned off: no new sign-ins anywhere."); }
      catch (e) {
        result.login = "failed";
        open.push({ title: `Turn off ${who}'s login in Pocket ID`, minutes: 3, note: `The members app tried and failed (${e.message}). [Pocket ID](${POCKET}) → Administration → Users → ${who} → **Disable**.\n\nDone when: the user shows as disabled.` });
      }
    }

    const steps = [...open, ...later,
      { title: `Deactivate ${who} in the chat`, minutes: 3, note: "A chat already open on their device stays signed in until its session ends. [Chat admin](https://chat.underpainting.club) → Administration → Users → them → **Deactivate**. Keep their messages unless they asked you to delete them.\n\nDone when: the user shows as deactivated." },
      { title: `Cancel ${who}'s future 1:1 bookings`, minutes: 3, note: "[Tymeslot](https://book.underpainting.club) → dashboard → bookings → cancel any future booking with their email. Skip if they had none.\n\nDone when: no future booking with their email is left." },
      { title: `Archive ${who}'s plan in openTodo`, minutes: 3, note: "Archive, don't delete: they can ask for an export within 30 days. Delete it after that if they asked for deletion.\n\nDone when: their plan is archived." },
      { title: `Reply to ${who} that their account is closed`, minutes: 5, note: `From hello@, to ${s.email || "their email"}: say what was ended, whether a refund is coming, and that they can ask for an export of their plan or for their chat messages to be deleted.\n\nDone when: sent.` },
    ];
    const task = {
      key: `close-${s.sub}-${now}`.replace(/[^A-Za-z0-9._:-]/g, "-").slice(0, 128),
      title: `Clear data for ${who}: account closed ${nice(now)}`, due: day(now), steps,
      subject: "Account closed, needs a task", retry: "The member's request was handled, but openTodo didn't answer, so this task exists only in this email.",
      description: `**Next step:** ${steps[0].title}.\n\n${who} closed their account in the members app on ${nice(now)}.\n\n${done.map((d) => `- Done: ${d}`).join("\n")}${open.length ? `\n- **Still open, because it failed here:** ${open.map((o) => o.title).join("; ")}.` : ""}\n\n_Added by the members app._`,
    };
    await deliver(task, { dataDir, env, mail });

    const h = new Headers({ "content-type": "application/json" });
    h.append("set-cookie", clearCookie);
    return new Response(JSON.stringify(result), { status: 200, headers: h });
  };
}
