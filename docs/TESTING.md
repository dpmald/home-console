# Testing Home Console

Every pull request runs [Kitchen PR checks](../.github/workflows/pr-checks.yml) on its proposed merge with the target branch. The parallel jobs feed one GitHub status check named **Kitchen quality gate**. A Windows runner exercises the encrypted queue journal, the cart worker's product and quantity handling, and lost-response recovery using a simulated retailer.

| Command | What it verifies |
| --- | --- |
| `npm test` | Fast Node tests for the grocery connector, Beta navigation and access, family scheduling, and Dotty approval. Put new TypeScript unit tests in `tests/*.test.ts`. |
| `npm run typecheck` | TypeScript contracts across the app and tests. |
| `npm run test:context` | Documented npm commands, application environment settings, local guide links and Beta's documented API routes. On a PR it also checks that changes affecting a guide have a guide update or a reason in the PR description. |
| `npm run build:grocery-check` followed by `node --test tests/*.test.mjs` | Offline Next production build and JavaScript regressions, including browser tests that use the built app. |
| `npm run test:integration` | Fresh PostgreSQL migrations, broadcast trigger behavior, grocery database tests, proposal decisions and retries, Beta HTTP routes, and a Chrome dinner claim and reload. |

## Running locally

Use a separate checkout, install dependencies with `npm ci`, and run the commands above. The browser tests use installed Google Chrome. The integration job also needs Docker Compose and a local Linux Docker engine. Its randomly named Compose project binds only loopback ports 55442 and 55443. Each run creates an empty database, generates credentials, starts PostgREST and Next, and removes its containers and volumes in teardown. Use a separate checkout from an active preview because both Next processes write to `.next`.

The grocery test adds a synthetic item through the device API, retries the same save, exercises the connector, then reads the result back. The dinner test submits an actual touchscreen claim and checks the owner and meal after a browser reload. The broadcast regression records calls made by real PostgreSQL triggers to a test implementation of the Realtime transport. Physical Cozyla input, hosted Realtime delivery and provider actions require separate verification.

## Checking voice

The voice checks use synthetic speech and household examples. The browser regression runs the local acoustic model and sends a wake phrase immediately followed by a timer request through a local WebRTC peer. A delayed connection tests delivery of the opening words. It also verifies that standby wake requests unprocessed microphone capture (keeping Android out of Call audio mode), closes the standby mic before opening an echo-cancelled mic for the active conversation, and returns to unprocessed standby capture after the call ends. The checks also cover follow-up tools, release of the microphone, recovery from a brief disconnect and shutdown after a sustained disconnect. On the Cozyla, verify that system Media volume still controls NPR while **Hands-free wake** is armed, and that saying “Hey Kitchen” still wakes cleanly while NPR or music is playing.

For reply playback, the browser test measures the signal going to the Web Audio output, adjusts and mutes it, pauses the muted WebRTC element and suspends the audio context. It checks for fresh audio in the same call after recovery and tests the media player fallback separately. To check the physical speaker on the Cozyla, tap **Talk**, ask Kitchen to count slowly from one to twenty, and listen for missing numbers. Check **Reply output**, **Output underruns**, **Audio suspensions**, **Speech interruptions** and packet counts before ending the call. Repeat with a follow-up in that conversation. These counters cover the conversation, so compare their changes across the two replies.

The fixed-window timing test replays the voiced and quiet frames of a synthesized timer command with 300, 600 and 900 ms pauses. It compares the configured 500 and 700 ms silence windows. OpenAI runs its own speech classifier and semantic turn detector. To compare them on a wall display, select a **Turn timing** under **Next conversation**, start a new session, and ask “Hey Kitchen, what time is it?” Repeat with a hesitation in “Hey Kitchen, what time is it … in New York?” Compare cutoffs, first-word capture and **Voice diagnostics** at normal kitchen distance, in quiet and with music playing. Fixed-window timings estimate speech end. Adaptive timings begin when OpenAI reports the end of the turn. Use the same external audio reference when comparing total time from the last spoken word across modes.

## Checking the hosted grocery list

Use `node scripts/check-shared-groceries.mjs` after a hosted release to check the family kitchen link and the Beta grocery display and unlock link. Add `--item "item name"` to check the latest matching household request and its recorded product and quantity. This command only reads the live Console. Use a genuinely requested item for a provider test. Re-running the check never changes the cart. Keep household item results out of public CI logs.

## Merge requirements

Dotty rechecks the successful PR workflow before dispatch and again before merging an approved commit. If the target branch has moved, update the PR branch to get a fresh run. An administrator can also require **Kitchen quality gate** from GitHub Actions in the rules for `main`, with up-to-date branches, to enforce the same requirement for manual merges. After the workflow lands, older open PRs need an update or reopen to trigger their first run.

## Keeping guides current

The context check covers the README, assistant instructions, collaboration, Beta, local development, testing and Dotty guides. For changes to documented behavior, edit the owning guide in the same PR. If an internal change leaves the guides accurate, explain why on a line beginning `Context unchanged:` in the PR description. The automated comparisons catch verifiable facts. Reviewers still assess whether the prose accurately explains the change.

## Household reminders

`tests/work-availability.test.ts` exercises device pairing, strict time-only uploads, retries, failed writes, stale data and schedule conflicts offline. `tests/work-calendar.test.mjs` checks setup on the wall and phone. The disposable PostgreSQL test grants its local test role access to sync receipts and cleanup, then verifies replacement and clearing while an unrelated pickup survives. Production and shared Beta permissions are unchanged. Only the on-device check in the [iPhone guide](./IPHONE-WORK.md) can confirm that Shortcuts selected the correct account and can run while locked.

`tests/slack-test-notification.test.ts` covers the protected test route. `tests/slack-notification.test.mjs` uses the built kitchen and a simulated Slack server response to check a single send, signed parent confirmation and a lost response. Both run offline.

For an authorized live check on the production family display, follow [Send test notification](../README.md#household-reminders). Use an explicit channel ID in `SLACK_CHANNEL_LOGISTICS` and invite the family bot. The display reports success only when Slack returns that destination and a timestamp. The confirmation button requires the signing secret and two distinct parent IDs. Check the edited message in Slack to verify the return path. This test leaves `bot_runs` untouched. Verify the scheduler, other channels and device alerts separately.

`node --import tsx --test tests/coordination.test.ts tests/family-schedule.test.ts` exercises real route handlers with a synthetic clock, Supabase responses and Slack responses. The offline browser tests also cover a failed claim, a successful claim and a parent backing out without losing the recipe.

For a read-only check, run `npm run check:coordination` in a trusted server environment with the family variables already supplied. It defaults to yesterday. Pass one family date with `npm run check:coordination -- YYYY-MM-DD`. It checks bot authentication and reported scopes, then reads only `bot_runs`. It never loads a kitchen, runs a job, posts a message or prints secrets. Keep production credentials out of previews, tests and source control.

- A receipt means Slack returned a channel and timestamp. Compare with the actual message in the intended channel and check parent interactivity separately. Device delivery and the n8n schedule require independent verification.
- A covered record means the job checked and no alert was due. A later call can still send an alert if coverage changes.
- A reservation without a receipt could be in flight or Slack might already have accepted the message. Inspect the destination and logs before considering a retry. An explicit Slack rejection releases the reservation.
- A missing check after its hour warrants looking at production cron logs, including authentication errors. Older deployments did not record covered checks. Check the last Friday for the weekly audit. A separate reminder from another bot is not a Home Console receipt.

The command exits nonzero for missing configuration, failed authentication, unavailable receipts or checks that are overdue. Never use `?force=1` as a health check. It can post a real household message.
