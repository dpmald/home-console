# Home Console — Shared Backlog

Single source of truth for open work on `dpmald/home-console`, readable and updatable by both **Gemini (Daniela)** and **Codex (Warren)**.

Last updated: December 4, 2026 (against `main` at `df45908`).

---

## How agents pick up & propose work

1. **Refresh `main` and check open PRs** before starting so two agents do not pick up the same item or collide on shared files (`components/KioskBoard.tsx`, `app/globals.css`, `lib/types.ts`, `lib/domain.ts`, migrations).
2. **Use one task branch per item** (`daniela/<id>-<slug>` or `warren/<id>-<slug>`) and open a PR into `main` (see [COLLABORATION.md](COLLABORATION.md) and [TESTING.md](TESTING.md)).
3. **Proposing new backlog items**: Both Gemini (Daniela) and Codex (Warren) are encouraged to add newly discovered bugs, tech debt, or follow-ups to this file via a PR (e.g., on a `backlog` branch or alongside a feature PR) with the next sequential `HC-` ID, priority, target files, and acceptance criteria.
4. **Update status in your PR**: move completed items to **Recently Completed** (or update status/notes) when the work lands.
5. **Keep private data out of this file**: this repository is public. Never include credentials, personal addresses, or private family schedules.
6. **Voice intake**: Bugs and feature requests logged via Kitchen Voice (`"Hey Kitchen, log a bug/feature request..."`) land in Slack **`#home-console`** tagged `Gemini (Daniela)` or `Codex (Warren)`. Triage accepted items into this backlog with an `HC-` ID.

**Status legend:** `Ready` · `In Progress` · `Needs Investigation` · `Needs Device/Manual Check` · `Design Only` · `Blocked`

---

## P1 — High Priority / Broken in Production

| ID | Task | Suggested Owner | Status | Primary Files | Details & Acceptance |
| --- | --- | --- | --- | --- | --- |
| **HC-01** | Debug & fix live "Hey Kitchen" wake-word failure | Any | `Needs Investigation` | `components/VoiceOrb.tsx`, `lib/voice/wake.ts`, `lib/voice/wake-phrase.ts`, `app/api/voice/session/route.ts` | Hands-free wake-word detection is live and deployed on production, but currently fails in use. Reproduce on production/Cozyla, identify root cause (local wake runtime/model loading, mic permission/lifecycle, or Realtime session handoff), fix, and verify reliable wake → listening → response → standby recovery. Coordinate with **HC-02** if changing the voice session backend. |
| **HC-02** | Consolidate all in-app LLM & voice calls onto a single Gemini source | Any | `Ready` | `app/api/voice/session/route.ts`, `app/api/voice/tool/route.ts`, `components/VoiceOrb.tsx`, `app/api/dinner-tips/route.ts`, `app/api/slack/dotty/route.ts`, `.env.example` | Kitchen Voice currently connects to OpenAI Realtime (`OPENAI_API_KEY` / GPT), while other app features use Gemini. Migrate voice/realtime and any remaining in-app LLM calls onto a single Gemini provider (e.g., Gemini Live API for voice + standard Gemini API for text/tools) so the app uses one LLM provider and key, preserving existing voice tools (calendar, dinner, timers, shared grocery list, `#home-console` backlog logging). |

---

## P2 — Important (Ready for Pickup)

| ID | Task | Suggested Owner | Status | Primary Files | Details & Acceptance |
| --- | --- | --- | --- | --- | --- |
| **HC-03** | Remove false primary emphasis on "Takeout / Delivery" in Dinner Hub claim banner | Any | `Ready` | `components/KioskBoard.tsx` (~L3320) | In *State C ("Nobody has claimed dinner tonight")*, give all 4 dinner choice buttons uniform resting surface styling (`background: var(--surface)`, `border: 1.5px solid var(--border)`), differentiated by colored icon badges; reserve tinted fills exclusively for the selected state. |
| **HC-04** | Make empty states in "Chores & Schedule" actionable and reclaim dead vertical space | Any | `Ready` | `components/KioskBoard.tsx` (~L4494, ~L4882) | When `state.events.length === 0` or `state.chores.length === 0`, add a brief status line + interactive CTA (`Reset Filter` / `Sync Calendar` on left; `+ Load Wesley's Daily Chores` on right) and allow the bottom `Tonight's Dinner` and `Pantry Cart Staging` strips to expand when upper lists are empty. |
| **HC-05** | Fix truncated right-rail headings and sub-12px micro-badges in Dinner Hub | Any | `Ready` | `components/KioskBoard.tsx` (Dinner Hub right rail: `UPCOMING`, `TAKEOUT`, `MEAL PLAN`) | Allow right-rail card titles (`Wed: Warren Coo...`) to wrap up to 2 lines and raise metadata/badge font sizes from `10–11px` to `12–13px` (`0.75rem–0.8125rem`) for 24" 1080p readability. |
| **HC-06** | Replace hardcoded `Oct 25–27` date range in Dinner Hub `UPCOMING` card | Any | `Ready` | `components/KioskBoard.tsx` (~L4077), `lib/time.ts` | Compute the upcoming 3-day date window dynamically from `now` in the configured family timezone instead of rendering a static `Oct 25–27` badge. |

> **Coordination note:** `HC-03` through `HC-06` (and `HC-09`) all touch `components/KioskBoard.tsx`. Bundle related `KioskBoard.tsx` fixes into one PR or coordinate branches to avoid merge conflicts. Source audit: [critique/UI_CRITIQUE_BACKLOG.md](../critique/UI_CRITIQUE_BACKLOG.md).

---

## P3 — Polish (Ready for Pickup)

| ID | Task | Suggested Owner | Status | Primary Files | Details & Acceptance |
| --- | --- | --- | --- | --- | --- |
| **HC-07** | Hide Next.js DevTools floating `N` badge overlapping bottom-left dock tab | Any | `Ready` | `next.config.ts` | Set `devIndicators: false` so the dev indicator does not overlap the `Ambient` dock tab in local development. |
| **HC-08** | Widen `/guide` container at 1920×1080 so all 6 section pills fit on one row | Any | `Ready` | `app/guide/page.tsx` | Increase `maxWidth` from `1080px` to `1360px` on widescreen viewports so `5. Cozyla 24" Kiosk Setup` does not wrap onto an orphaned second row. |
| **HC-09** | Clean up `FRIDGE BACKLOG (0):` dangling colon when backlog is empty | Any | `Ready` | `components/KioskBoard.tsx` (~L4685) | Render `No perishable kits waiting in fridge` (or omit the sub-line) instead of a trailing colon when `state.backlog.length === 0`. |

---

## Verification & Rollout Gates

| ID | Task | Suggested Owner | Status | Reference | Details & Acceptance |
| --- | --- | --- | --- | --- | --- |
| **HC-10** | Physical Cozyla 24" device verification (Kitchen Voice + combined dock layout) | Daniela / Warren | `Needs Device/Manual Check` | [GROCERY-FLOW-PLAN.md](GROCERY-FLOW-PLAN.md) | Verify HTTPS microphone permission, far-field `"Hey Kitchen"` wake (post-**HC-01**/**HC-02**), spoken multi-item grocery quantities, error handling, and 1920×1080 landscape rendering of the consolidated bottom dock + Groceries tab on the actual Cozyla wall display. |
| **HC-11** | Production grocery rollout & private-data refresher compatibility | Warren (Codex) + Daniela review | `Needs Device/Manual Check` | [GROCERY-FLOW-PLAN.md](GROCERY-FLOW-PLAN.md), [GROCERY-CONNECTOR-CONTRACT.md](GROCERY-CONNECTOR-CONTRACT.md) | Audit hosted Supabase migration history & RPC grants, redesign/update the private-data refresher so it safely handles execution-backed grocery tables, and run one limited unattended real-cart acceptance check before attaching the production connector to the Saturday v2 task. |

---

## Future / Design Only

| ID | Task | Suggested Owner | Status | Reference | Details & Acceptance |
| --- | --- | --- | --- | --- | --- |
| **HC-12** | On-demand "Delivery Today" grocery checkout (Phase 2) | Unassigned | `Design Only` | [ON-DEMAND-GROCERY-CHECKOUT.md](ON-DEMAND-GROCERY-CHECKOUT.md) | Persistent checkout screen with voice/touch approval of verified total & delivery window, invalidation on change, and explicit provider order confirmation. Build against simulated provider responses first; real purchasing is blocked until provider quote/slot/checkout access is verified. |

---

## Slack `#home-console` Intake

Items captured on the wall display via Kitchen Voice (`Bug` / `Feature request` for `Gemini (Daniela)` or `Codex (Warren)`) live in Slack `#home-console` until triaged here. When pulling an item from Slack into this file, assign the next `HC-` ID and include acceptance criteria and target files.

---

## Recently Completed

- **24" Kiosk P1 visual critique fixes** ([UI_CRITIQUE_BACKLOG.md](../critique/UI_CRITIQUE_BACKLOG.md)): distinct Sleep icon + 48×48px utility buttons, tactile 2×2 Ambient dinner tiles, stationary bottom dock across modes.
- **Hosted Beta kitchen & grocery MCP flow** ([BETA-DEVELOPMENT.md](BETA-DEVELOPMENT.md)): shared grocery list on Beta, `/api/mcp` connector (`list_pending`, `record_request_progress`), Legion cart worker.
- **Kitchen Voice & hands-free wake (initial rollout)** (`warren/kitchen-voice`, merged Dec 2): initial OpenAI Realtime voice assistant, local `"Hey Kitchen"` wake word, voice grocery forwarding, and `#home-console` Slack backlog logging (follow-up fixes tracked in **HC-01** and **HC-02**).
- **Dotty PR approval workflow** ([DOTTY-PR-APPROVAL.md](DOTTY-PR-APPROVAL.md)): Slack-assisted PR review/merge flow into `main`.
