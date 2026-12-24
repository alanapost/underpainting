// Weekly link check: opens every outside link on the public pages and in app/links.mjs,
// and checks that it works AND ends up on the right site. Exit 1 on any problem.
// Run locally: node scripts/link-check.mjs
import { readFileSync } from "node:fs";
import { LINKS } from "../app/links.mjs";

// Where each link must end up (host of the final page after redirects). Links not listed must stay on their own host.
const EXPECT = [
  [/^https:\/\/billing\.stripe\.com\//, /^billing\.stripe\.com$/],
  [/^https:\/\/buy\.stripe\.com\//, /^(buy|checkout)\.stripe\.com$/],
  [/^https:\/\/login\.underpainting\.club\//, /^login\.underpainting\.club$/],
  [/^https:\/\/members\.underpainting\.club\/?$/, /^(members|login)\.underpainting\.club$/], // signed out: sent to sign in
  [/^https:\/\/members\.underpainting\.club\/join$/, /^(members\.underpainting\.club|[a-z0-9-]+\.daily\.co)$/], // open: the room
];
// Sites that refuse automated visitors: only a missing site or a server error counts as broken.
const BOT_WALLS = [/^sammlung\.belvedere\.at$/];

const pages = ["index.html", "free-access/index.html"];
const urls = new Set();
for (const p of pages) for (const m of readFileSync(p, "utf8").matchAll(/href="(https?:\/\/[^"]+)"/g)) urls.add(m[1].replace(/&amp;/g, "&"));
for (const u of Object.values(LINKS)) if (/^https?:/.test(u)) urls.add(u);

let bad = 0;
for (const u of [...urls].sort()) {
  let status, finalHost, err;
  try {
    const r = await fetch(u, { redirect: "follow", headers: { "user-agent": "underpainting-link-check" }, signal: AbortSignal.timeout(20000) });
    status = r.status; finalHost = new URL(r.url).host;
  } catch (e) { err = e.cause?.code ?? e.message; }
  const host = new URL(u).host, wall = BOT_WALLS.some((w) => w.test(host));
  const want = EXPECT.find(([re]) => re.test(u))?.[1] ?? new RegExp(`^${host.replace(/\./g, "\\.")}$`);
  let why = "";
  if (err) why = `can't reach (${err})`;
  else if (status >= 500 || (!wall && status >= 400)) why = `error ${status}`;
  else if (!wall && !want.test(finalHost)) why = `ends up on ${finalHost}, expected ${want.source}`;
  console.log(`${why ? "BROKEN" : "ok    "} ${u}${why ? "  -> " + why : ""}`);
  if (why) bad++;
}
console.log(bad ? `${bad} link(s) need fixing.` : "All links work and go to the right place.");
process.exit(bad ? 1 : 0);
