#!/usr/bin/env bash
# Automated half of DESIGN.md: scans the visible text and CSS of public pages
# for the cheap-to-catch smells. Exit 1 if anything is found.
# Run locally:  bash scripts/design-check.sh
set -u
cd "$(dirname "$0")/.."
PAGES="index.html free-access/index.html"   # public pages; brand/ is an internal reference page
fail=0
flag() { echo "DESIGN: $1"; fail=1; }

for f in $PAGES; do
  [ -f "$f" ] || continue
  text=$(perl -0pe 's/<(style|script)\b.*?<\/\1>//gis; s/<[^>]+>/ /g' "$f")
  css=$(perl -0ne 'print $1 while /<style\b[^>]*>(.*?)<\/style>/gis' "$f")

  # T5 Copy voice: hype verbs; T5b project voice: no we/us, say "your plan"
  m=$(grep -oiwE 'elevate|supercharge|unlock|unleash|seamless(ly)?|empower(ing)?|revolutioni[sz]e|game-?changer|effortless(ly)?|leverage|transformative|cutting-edge|next-level' <<<"$text" | sort -u | tr '\n' ' ')
  [ -n "$m" ] && flag "$f hype words: $m"
  m=$(grep -owE '\b([Ww]e|[Oo]ur|[Oo]urs)\b' <<<"$text" | sort -u | tr '\n' ' ')
  [ -n "$m" ] && flag "$f uses we/our (one person runs this, say I/you): $m"
  m=$(grep -oiwE 'board|shared plan' <<<"$text" | sort -u | tr '\n' ' ')
  [ -n "$m" ] && flag "$f uses insider terms (say \"your plan\"): $m"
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

[ "$fail" -eq 0 ] && echo "Design check passed."
exit "$fail"
