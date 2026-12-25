#!/usr/bin/env bash
# Automated half of DESIGN.md: scans the visible text and CSS of public pages
# for the cheap-to-catch smells. Exit 1 if anything is found.
# Run locally:  bash scripts/design-check.sh
set -u
cd "$(dirname "$0")/.."
# Public pages: every tracked .html outside brand/ (an internal reference page) and members/ (old forwarders). New pages are picked up automatically.
PAGES=$(git ls-files '*.html' | grep -vE '^(brand|members)/')
SHARED_CSS=site.css   # the one stylesheet every public page links
fail=0
flag() { echo "DESIGN: $1"; fail=1; }

for f in $PAGES; do
  [ -f "$f" ] || continue
  text=$(perl -0pe 's/<(style|script)\b.*?<\/\1>//gis; s/<[^>]+>/ /g' "$f")
  css="$(perl -0ne 'print $1 while /<style\b[^>]*>(.*?)<\/style>/gis' "$f")$(cat "$SHARED_CSS")"

  # T5 Copy voice: hype verbs; T5b project voice: no we/us, say "your plan"
  m=$(grep -oiwE 'elevate|supercharge|unlock|unleash|seamless(ly)?|empower(ing)?|revolutioni[sz]e|game-?changer|effortless(ly)?|leverage|transformative|cutting-edge|next-level' <<<"$text" | sort -u | tr '\n' ' ')
  [ -n "$m" ] && flag "$f hype words: $m"
  m=$(grep -owE '\b([Ww]e|[Oo]ur|[Oo]urs)\b' <<<"$text" | sort -u | tr '\n' ' ')
  [ -n "$m" ] && flag "$f uses we/our (one person runs this, say I/you): $m"
  m=$(grep -oiwE 'board|shared plan' <<<"$text" | sort -u | tr '\n' ' ')
  [ -n "$m" ] && flag "$f uses insider terms (say \"your plan\"): $m"
  # STYLE.md word list: words to avoid and the old name of studio time
  m=$(grep -oiwE 'fields?|experts?|work sessions?|working sessions?' <<<"$text" | sort -fu | tr '\n' ' ')
  [ -n "$m" ] && flag "$f uses words STYLE.md avoids (say \"area\", \"Studio time\"): $m"
  n=$(grep -oiwE 'coach(es|ing)?' <<<"$text" | wc -l)
  [ "$n" -gt 1 ] && flag "$f says coach/coaching $n times (once, in the FAQ only)"

  # T4 Leakage: tool and stack names in public copy
  m=$(grep -oiwE 'fly\.io|oidc|pocket id|vikunja|opentodo|pikapods|mcp|llm|claude|chatgpt|github pages|rocket\.chat|tymeslot' <<<"$text" | sort -u | tr '\n' ' ')
  [ -n "$m" ] && flag "$f names tools members don't need to know: $m"

  # T7 Iconography: no emoji in copy
  m=$(perl -CS -ne 'print "$&\n" while /[\x{1F300}-\x{1FAFF}\x{2600}-\x{27BF}]/g' <<<"$text" | sort -u | tr '\n' ' ')
  [ -n "$m" ] && flag "$f has emoji: $m"

  # T2 Eyebrows: no monospace type on public pages
  grep -qiE 'monospace|[a-z ]mono[\x27" ,;]' <<<"$css" && flag "$f uses a monospace font"

  # T1 Motivation: animation and gradients need a reason written next to them
  if grep -qiE '@keyframes|animation:|linear-gradient|radial-gradient' <<<"$css"; then
    grep -qiE '/\*[^*]*why:' <<<"$css" || flag "$f has animation/gradient with no /* why: ... */ comment"
  fi
done

# T9 Outside companies: only ones the user said yes to. Scans the whole file, scripts and styles included.
# To add a company, the user says yes first; then add its domain here and note it in DECISIONS.md.
ALLOWED='underpainting\.club|stripe\.com|stats\.uptimerobot\.com|w3\.org|belvedere\.at'  # belvedere.at: picture credit link (user, 2026-12-24)
# influences page links (user yes, 2026-12-24): wikipedia, nytimes, bluemoon.ee, State Library of NSW, edwardtufte.com; creativecommons.org = license link the CC BY credit needs
ALLOWED="$ALLOWED|wikipedia\.org|nytimes\.com|bluemoon\.ee|sl\.nsw\.gov\.au|edwardtufte\.com|creativecommons\.org|flickr\.com"  # flickr.com: credit link for the murmuration photo the user chose (2026-12-25)
for f in $PAGES places.js work-session.js; do
  [ -f "$f" ] || continue
  m=$(grep -oiE 'google|gstatic|doubleclick|youtube|facebook|instagram|meta\.com|fbcdn|twitter|x\.com|tiktok|linkedin|microsoft|bing\.com|amazon|cloudflare|jsdelivr|unpkg|cdnjs|gravatar|hotjar|segment\.(io|com)|mixpanel|plausible' "$f" | sort -fu | tr '\n' ' ')
  [ -n "$m" ] && flag "$f mentions an outside company the user hasn't approved: $m"
  m=$(grep -oiE '(https?:)?//[a-z0-9.-]+\.[a-z]{2,}' "$f" | sed -E 's#^(https?:)?//##' | grep -viE "(^|\.)($ALLOWED)$" | sort -fu | tr '\n' ' ')
  [ -n "$m" ] && flag "$f links to a domain not on the approved list: $m"
done

# T12 Same frame on every page (user, 2026-12-24, after the influences page shipped without it): each public page opens
# with the home page's menu and dark picture band. A page that doesn't yet is listed in FRAME_EXCEPTIONS with a reason.
FRAME_EXCEPTIONS=""   # none: every public page uses the shared frame
for f in $PAGES; do
  [ -f "$f" ] || continue
  grep -qx "$f" <<<"$(tr ' ' '\n' <<<"$FRAME_EXCEPTIONS")" && continue
  grep -q '<header class="top' "$f" || flag "$f has no shared top menu (copy header.top from index.html)"
  grep -q 'class="hero' "$f" || flag "$f has no picture band (copy the .hero band from index.html; inner pages use .hero.band)"
  for l in 'Studio time' 'Prices' 'Questions' 'Member login'; do grep -q ">$l<" "$f" || flag "$f menu is missing \"$l\""; done
  [ "$f" != index.html ] && grep -q 'class="under"' "$f" && flag "$f uses the layered mark; pages use the plain wordmark (the layered one is an unused leftover from the redesign previews; index.html keeps a hidden copy)"
done

# T10 Style budget (DESIGN.md "Style reference"): distinct font sizes and hex colors per stylesheet may only go down.
# When you merge styles down, lower the numbers here in the same commit. Never raise them without a DESIGN.md change.
budget() { # file  max-font-sizes  max-colors  css
  local n c
  n=$(grep -oE 'font-size:[^;}]+' <<<"$4" | sort -u | wc -l)
  c=$(perl -pe 's/url\("data:[^"]*"\)//g' <<<"$4" | grep -oiE '#[0-9a-f]{3,6}\b' | tr 'A-F' 'a-f' | sort -u | wc -l)
  [ "$n" -gt "$2" ] && flag "$1 uses $n font sizes (budget $2): reuse a size from DESIGN.md Style reference"
  [ "$c" -gt "$3" ] && flag "$1 uses $c colors (budget $3): reuse a color from DESIGN.md Style reference"
}
budget site.css 12 23 "$(cat site.css)"
budget members/style.css 12 28 "$(cat members/style.css)"

# T11 Style guide stays current (user, 2026-12-24): a commit that adds or changes CSS rules must also change DESIGN.md,
# or say in its message why no rule changed ("design: no rule change, <reason>"). Checks the last commit only.
if git rev-parse -q --verify HEAD~1 >/dev/null 2>&1; then
  changed=$(git diff --name-only HEAD~1 HEAD)
  css_added=$(git diff -U0 HEAD~1 HEAD -- site.css members/style.css | grep -E '^\+[^+].*[a-z-]+:[^;{}]+;.*\}' | head -1)
  if [ -n "$css_added" ] && ! grep -qx 'DESIGN.md' <<<"$changed" && ! git log -1 --format=%B | grep -qi 'design: no rule change'; then
    flag "last commit changes CSS but not DESIGN.md: update the Style reference, or add 'design: no rule change, <reason>' to the commit message"
  fi
fi

# T14 Lean code (user, 2026-12-25: "impressively lean in code"): one shared stylesheet, no page-level styles, and size limits
# that may only go down. Sizes on 2026-12-25: site.css 17.8 KB, largest page 18.0 KB (influences).
MAX_CSS=18500; MAX_PAGE=19000
[ "$(wc -c < site.css)" -gt "$MAX_CSS" ] && flag "site.css is $(wc -c < site.css) bytes (limit $MAX_CSS): remove a rule before adding one"
for f in $PAGES; do
  [ "$(wc -c < "$f")" -gt "$MAX_PAGE" ] && flag "$f is $(wc -c < "$f") bytes (limit $MAX_PAGE)"
  grep -qi '<style' "$f" && flag "$f has its own <style>: put the rule in site.css so every page shares it"
  grep -q 'href="/site.css"' "$f" || flag "$f does not link /site.css"
done

# T13 Spacing (DESIGN.md "Spacing"): renders every public page and measures each gap. Needs playwright-core and Chromium.
if node -e "require.resolve('playwright-core')" 2>/dev/null || node -e "require.resolve('playwright')" 2>/dev/null; then
  node scripts/spacing-check.mjs || fail=1
else
  echo "note: spacing check (T13) not run here: playwright-core is not installed"
fi

[ "$fail" -eq 0 ] && echo "Design check passed."
exit "$fail"
