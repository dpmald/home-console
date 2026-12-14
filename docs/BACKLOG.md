# Home Console — Shared Backlog

Single source of truth for open work on `dpmald/home-console`, readable and updatable by both **Gemini (Daniela)** and **Codex (Warren)**.

Last updated: December 13, 2026 (against `main` at `4f7f8f5`).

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
| **HC-01** | Verify hands-free Kitchen Voice and reply playback on the Cozyla | Any | `Needs Device/Manual Check` | `components/VoiceOrb.tsx`, `lib/voice/conversation.ts`, `lib/voice/wake.ts`, `lib/voice/wake-phrase.ts`, `app/api/voice/session/route.ts` | The one-breath handoff and return to standby have automated coverage with recorded speech and browser WebRTC. On the Cozyla, say “Hey Kitchen, set a ten-minute timer” without pausing, confirm one timer, ask “How much time is left?”, then end the conversation and wake it again. Record wake-to-ready and reply timing. Also [check for skipped words](TESTING.md#checking-voice) with Talk and compare output and packet counters. Coordinate any provider change with **HC-02**. |
| **HC-02** | Consolidate all in-app LLM & voice calls onto a single Gemini source | Any | `Ready` | `app/api/voice/session/route.ts`, `app/api/voice/tool/route.ts`, `components/VoiceOrb.tsx`, `app/api/dinner-tips/route.ts`, `app/api/slack/dotty/route.ts`, `.env.example` | Kitchen Voice currently connects to OpenAI Realtime (`OPENAI_API_KEY` / GPT), while other app features use Gemini. Use the **HC-01** diagnosis as a baseline. Verify wake handoff and parity for calendar, dinner, timers, shared groceries, and Slack feedback in an isolated prototype before switching the live provider. |

---

## P2 — Important (Ready for Pickup)

| ID | Task | Suggested Owner | Status | Primary Files | Details & Acceptance |
| --- | --- | --- | --- | --- | --- |
| **HC-03** | Remove false primary emphasis on "Takeout / Delivery" in Dinner Hub claim banner | Any | `Ready` | `components/KioskBoard.tsx` (~L3320) | In *State C ("Nobody has claimed dinner tonight")*, give all 4 dinner choice buttons uniform resting surface styling (`background: var(--surface)`, `border: 1.5px solid var(--border)`), differentiated by colored icon badges; reserve tinted fills exclusively for the selected state. |
| **HC-04** | Make empty states in "Chores & Schedule" actionable and reclaim dead vertical space | Any | `Ready` | `components/KioskBoard.tsx` (~L4494, ~L4882) | Distinguish an empty schedule from a filter with no matches. Offer `Reset Filter` for the latter. Offer calendar refresh or chore loading where an existing authorized action supports it, with confirmation if loading creates records. Show a status for a confirmed load failure. Let the lower strips use available vertical space when the upper lists are empty. |
| **HC-05** | Fix truncated right-rail headings and sub-12px micro-badges in Dinner Hub | Any | `Ready` | `components/KioskBoard.tsx` (Dinner Hub right rail: `FAMILY PICKUPS`, `TAKEOUT`, `MEAL PLAN`) | Allow right-rail card titles such as long pickup names to wrap up to 2 lines and raise metadata/badge font sizes from `10–11px` to `12–13px` (`0.75rem–0.8125rem`) for 24" 1080p readability. |
| **HC-06** | Show the next three days in the Dinner Hub meal plan | Any | `Ready` | `components/KioskBoard.tsx`, `lib/domain.ts`, `lib/types.ts`, `lib/time.ts` | The former placeholder schedule now shows open pickups. The meal plan shows tonight only. Read the dinner schedule for the next three family-local days and use those rows for the date range, next planned meal or cook, and count. Show an explicit empty state when the window has no plans. Check month rollover, zero plans, and a long meal name with **HC-05**. |

> **Coordination note:** `HC-03` through `HC-06` (and `HC-09`) all touch `components/KioskBoard.tsx`. Bundle related `KioskBoard.tsx` fixes into one PR or coordinate branches to avoid merge conflicts. Source audit: [critique/UI_CRITIQUE_BACKLOG.md](../critique/UI_CRITIQUE_BACKLOG.md).

---

## P3 — Polish (Ready for Pickup)

| ID | Task | Suggested Owner | Status | Primary Files | Details & Acceptance |
| --- | --- | --- | --- | --- | --- |
| **HC-07** | Hide Next.js DevTools floating `N` badge overlapping bottom-left dock tab | Any | `Ready` | `next.config.ts` | Set `devIndicators: false` so the dev indicator does not overlap the `Ambient` dock tab in local development. |
| **HC-08** | Widen `/guide` container at 1920×1080 so all 6 section pills fit on one row | Any | `Ready` | `app/guide/page.tsx` | Increase `maxWidth` from `1080px` to `1360px` on widescreen viewports so `5. Cozyla 24" Kiosk Setup` does not wrap onto an orphaned second row. |
| **HC-09** | Clean up `FRIDGE BACKLOG (0):` dangling colon when backlog is empty | Any | `Ready` | `components/KioskBoard.tsx` (~L4685) | Render `No perishable kits waiting in fridge` (or omit the sub-line) instead of a trailing colon when `state.backlog.length === 0`. |

## Reliability & Access

| ID | Task | Suggested Owner | Status | Primary Files | Details & Acceptance |
| --- | --- | --- | --- | --- | --- |
| **HC-13** | Pick up new app releases on the Cozyla and installed iPhone app | Warren (Codex) | `Ready` | `components/KioskBoard.tsx`, `lib/cozyla.ts`, `app/api/` | The open screen refreshes household data while its loaded app version stays in memory. Detect a newer release on wake or focus and periodically while the board stays open. Reload when idle or offer a clear update control. Preserve active timers and unfinished dinner, voice, or grocery work. Check both a version change and an unchanged or unreachable version check. |
| **HC-14** | Restrict hosted Beta to the household with persistent access on the Cozyla | Daniela / Warren | `Design Only` | `middleware.ts`, `app/unlock/route.ts`, `docs/BETA-DEVELOPMENT.md` | Agree on first-time access on the actual kiosk, including whether one-time Google sign-in fits the installed browser. After setup, household devices should reopen Beta without routine logins or depending on a fixed home IP. Verify that an unrecognized browser cannot read or change private Beta data, that access can be revoked, and that Claude keeps separate authentication. Reconcile [PR #5](https://github.com/dpmald/home-console/pull/5) and the settings currently deployed before changing access. |
| **HC-15** | Verify what reaches the wall from the shared family calendar | Daniela / Warren | `Needs Device/Manual Check` | `lib/gcal.ts`, `app/api/logistics/sync/route.ts`, `README.md` | Confirm the actual sources used by the live sync. Trace a household-approved example event and an update through the source calendar, the sync, and Family Schedule, preserving any manual assignee. Document which events also appear in Outlook and what setup Outlook requires. |
| **HC-16** | Verify Dotty can merge and deploy after a Slack approval | Warren (Codex) + Daniela | `Needs Device/Manual Check` | `.github/workflows/dotty-pr-review.yml`, `.github/workflows/deploy.yml`, `docs/DOTTY-PR-APPROVAL.md` | Check the live reaction subscription with the next genuine, review-ready PR. Follow Daniela’s reaction on the current approval message through dispatch, the quality gate, merge and Vercel deployment. Record the event and run links. PR #7 was merged manually before the Slack approval round completed. |
| **HC-17** | Distinguish Saturday meal-task health from household cart-worker health | Warren (Codex) | `Needs Investigation` | `scripts/check-shared-groceries.mjs`, `scripts/grocery-cart-poller/`, `docs/BETA-DEVELOPMENT.md` | The installed Saturday check reported a missing snapshot on Dec 5 while connector authentication passed. Compare its expectation with the current Claude task and the separate Windows worker. Distinguish a missing or blocked meal run, an idle or offline worker, and a queued request that needs attention. Use current receipts, avoid alerts for an expected empty queue, and verify diagnostics with read-only checks. |

---

## Verification & Rollout Gates

| ID | Task | Suggested Owner | Status | Reference | Details & Acceptance |
| --- | --- | --- | --- | --- | --- |
| **HC-10** | Physical Cozyla and installed iPhone smoke check | Daniela / Warren | `Needs Device/Manual Check` | [TESTING.md](TESTING.md), [GROCERY-FLOW-PLAN.md](GROCERY-FLOW-PLAN.md) | On the Cozyla, verify wake, mic permissions, a follow-up voice command, spoken grocery quantities, the live Slack receipt for one agreed feedback test, Dinner Hub outer and inner touch scrolling, and dock navigation. Run the voice check after **HC-01** and repeat it if **HC-02** changes the provider. On iPhone, open the installed web app and check portrait navigation, scrolling, and fresh data after reopening. Use isolated fixtures where possible and only authorized actions on the live paths. |
| **HC-11** | Decide the production grocery data path and update the private-data refresher | Warren (Codex) + Daniela review | `Needs Investigation` | [BETA-DEVELOPMENT.md](BETA-DEVELOPMENT.md), [GROCERY-FLOW-PLAN.md](GROCERY-FLOW-PLAN.md), [GROCERY-CONNECTOR-CONTRACT.md](GROCERY-CONNECTOR-CONTRACT.md) | Confirm which stable controls forward to the hosted household queue and which still use legacy grocery state. Decide whether the stable kitchen should keep forwarding or adopt the grocery schema directly. Audit migration history and RPC grants before any schema rollout, and explicitly exclude or safely copy execution-backed tables in the private refresher. Verify one authorized request end to end on each affected entry point. The Saturday meal task and the household cart worker have separate roles. |

---

## Future / Design Only

| ID | Task | Suggested Owner | Status | Reference | Details & Acceptance |
| --- | --- | --- | --- | --- | --- |
| **HC-12** | On-demand "Delivery Today" grocery checkout (Phase 2) | Unassigned | `Design Only` | [ON-DEMAND-GROCERY-CHECKOUT.md](ON-DEMAND-GROCERY-CHECKOUT.md) | Keep checkout visible until explicit order confirmation or **Close and keep cart**. Accept voice or touch approval of the verified total and delivery window, and require fresh approval if either changes. Build against simulated responses first. Verify provider quote, slot and checkout access before enabling purchases. |
| **HC-18** | Keep the child’s chore checklist in one place and simplify Greenlight reconciliation | Daniela / Warren | `Design Only` | `lib/domain.ts`, `app/api/cron/greenlight-audit/route.ts`, `lib/slack/blocks.ts` | Keep the Cozyla checklist as the child's daily interaction. Confirm whether the household can use an official Greenlight integration before designing automatic sync. The Friday parent review now summarizes recorded chores and requires a fresh review if the checklist changes. Keep any Greenlight writes or money movement behind an explicit parent action. |

---

## Household reminder rollout

| ID | Task | Suggested Owner | Status | Reference | Details & Acceptance |
| --- | --- | --- | --- | --- | --- |
| **HC-19** | P1 · Confirm scheduled reminders reach the family | Warren / Daniela | `Needs Device/Manual Check` | [Delivery checks](TESTING.md#household-reminders), [setup](../README.md#2-slack-app) | With permission, use **Send test notification** and **Confirm test** to check the briefing channel and signed actions. Verify the other private destinations and both parent mappings. Confirm the standup, conditional dinner and pickup checks, one pickup follow-up and the Friday audit against Slack and the recorded receipts. Confirm a parent button updates the board and that the optional reply poller works. Keep secrets and family messages out of the repository. |

---

## Slack `#home-console` Intake

Items captured on the wall display via Kitchen Voice (`Bug` / `Feature request` for `Gemini (Daniela)` or `Codex (Warren)`) live in Slack `#home-console` until triaged here. When pulling an item from Slack into this file, assign the next `HC-` ID and include acceptance criteria and target files.

---

## Recently Completed

- **24" Kiosk P1 visual critique fixes** ([UI_CRITIQUE_BACKLOG.md](../critique/UI_CRITIQUE_BACKLOG.md)): distinct Sleep icon + 48×48px utility buttons, tactile 2×2 Ambient dinner tiles, stationary bottom dock across modes.
- **Shared board improvements** ([#6](https://github.com/dpmald/home-console/pull/6), [#10](https://github.com/dpmald/home-console/pull/10), [#13](https://github.com/dpmald/home-console/pull/13)): Dinner Hub pane scrolling, iPhone portrait layout, and compact wall dock. Physical-device follow-up is **HC-10**.
- **Hosted Beta kitchen & grocery MCP flow** ([BETA-DEVELOPMENT.md](BETA-DEVELOPMENT.md)): shared grocery list on Beta, `/api/mcp` connector (`list_pending`, `record_request_progress`), Legion cart worker.
- **Kitchen Voice & hands-free wake (initial rollout)** (`warren/kitchen-voice`, merged Dec 2): initial OpenAI Realtime voice assistant, local `"Hey Kitchen"` wake word, voice grocery forwarding, and `#home-console` Slack backlog logging (follow-up fixes tracked in **HC-01** and **HC-02**).
- **Automated pull request quality gate** ([#7](https://github.com/dpmald/home-console/pull/7), [TESTING.md](TESTING.md)): unit, type, documentation, database, and browser checks.
- **Dotty PR approval workflow** ([DOTTY-PR-APPROVAL.md](DOTTY-PR-APPROVAL.md)): Slack-assisted PR review/merge flow into `main`.
