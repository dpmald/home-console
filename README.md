# Home Console — Kitchen Command Center

Unified **24" Cozyla wall console** + **Slack-first home organization** for **Daniela, Warren, and Wesley**.

On iPhone, open the family kitchen in Safari and use **Share → Add to Home Screen**. Enable **Open as Web App** if offered. The phone uses the same site and household data as the wall display. Use **Today**, **Dinner**, and **Schedule** in the bottom bar. **More** opens the other kitchen controls.

The [Beta kitchen](docs/BETA-DEVELOPMENT.md) runs the shared board and experimental grocery list against its own database. The family display links to Beta.

See the [shared backlog](docs/BACKLOG.md) for open tasks, and [testing and PR checks](docs/TESTING.md) for unit, database and browser coverage. For the grocery connector, see the [implementation plan](docs/GROCERY-FLOW-PLAN.md) and [local development guide](docs/LOCAL-DEVELOPMENT.md).

---

## Architecture Overview

| Layer | File(s) | What it does |
|---|---|---|
| **Database + Realtime** | [`supabase/migrations/0001_init.sql`](supabase/migrations/0001_init.sql), [`supabase/seed.sql`](supabase/seed.sql) | Postgres tables (`dinner_schedule`, `fridge_backlog`, `wesley_chores`, `wesley_chore_templates`, `family_logistics`, `grocery_items`, `cart_proposals`, `bot_runs`) with RLS locked down and a Postgres trigger that broadcasts instant change pings to the wall screen. |
| **Shared Domain Logic** | [`lib/domain.ts`](lib/domain.ts), [`lib/cart.ts`](lib/cart.ts), [`lib/time.ts`](lib/time.ts) | Single source of truth used by Slack, the Cozyla touchscreen, voice, and crons so every surface stays in sync. |
| **Slack Block Kit + Sync** | [`lib/slack/blocks.ts`](lib/slack/blocks.ts), [`lib/slack/sync.ts`](lib/slack/sync.ts), [`app/api/slack/interactions/route.ts`](app/api/slack/interactions/route.ts) | Signed interactions from a mapped parent. After a change, the wall, voice and Slack refresh the same saved plan. |
| **Automated Workflows (Crons)** | [`app/api/cron/daily-standup/route.ts`](app/api/cron/daily-standup/route.ts), [`app/api/cron/dinner-nudge/route.ts`](app/api/cron/dinner-nudge/route.ts), [`app/api/cron/greenlight-audit/route.ts`](app/api/cron/greenlight-audit/route.ts), [`vercel.json`](vercel.json) | 9 AM daily standup, 2 PM unclaimed-dinner nudge, and Friday 6 PM Greenlight chore audit (DST-safe + idempotent via `bot_runs`). |
| **Pickup Nudge (#calendar)** | [`app/api/cron/pickup-nudge/route.ts`](app/api/cron/pickup-nudge/route.ts), [`lib/pickups.ts`](lib/pickups.ts) | Family pickups still open at 2 PM get claim buttons. At 4 PM the console checks again and sends one follow-up if needed. Optional n8n polling can check replies more often. |
| **Warren's Recipe Agent Gate** | [`app/api/recipes/context/route.ts`](app/api/recipes/context/route.ts), [`app/api/recipes/propose-cart/route.ts`](app/api/recipes/propose-cart/route.ts), [`app/api/recipes/proposals/[id]/route.ts`](app/api/recipes/proposals/[id]/route.ts) | Reads `fridge_backlog`, prioritizes recipes that use existing perishables, scales recipe count down by uncooked meals, deduplicates ingredients, folds in household requests, and gates ordering behind a Slack **Approve / Hold** button. |
| **Outlook + Google Calendar Sync** | [`app/api/logistics/sync/route.ts`](app/api/logistics/sync/route.ts) | Webhook for n8n/Make that merges Warren's Outlook + Daniela's Google Calendar, auto-classifies `pickup` / `appointment` / `late_office`, and preserves manual parent assignments. |
| **24" Cozyla Touchscreen UI + Voice + NPR** | [`app/page.tsx`](app/page.tsx), [`components/KioskBoard.tsx`](components/KioskBoard.tsx), [`components/VoiceOrb.tsx`](components/VoiceOrb.tsx), [`app/api/voice/session/route.ts`](app/api/voice/session/route.ts), [`app/api/voice/tool/route.ts`](app/api/voice/tool/route.ts) | Landscape 1080p/QHD board with Ambient glance view, Dinner Hub (one-tap dinner claim, `"not tonight"` toggles, fridge backlog, pantry/groceries), unified Schedule view (pickup assignment buttons, work-calendar conflicts, Slack test), multi-timer chime, NPR live stream, and WebRTC OpenAI Realtime voice assistant. Chores UI is currently archived while keeping backend tables and Slack audit hooks intact. |

---

## Quick Setup

### 1. Supabase
1. Create a new Supabase project and open the **SQL Editor**.
2. Paste and run [`supabase/migrations/0001_init.sql`](supabase/migrations/0001_init.sql), then [`supabase/seed.sql`](supabase/seed.sql).
3. Copy the **Project URL**, **anon public** key, and **service_role** key into `.env.local` (from [`.env.example`](.env.example)).

### 2. Slack App
1. Go to `https://api.slack.com/apps` → **Create New App** → **From an app manifest** and paste [`slack-app-manifest.yaml`](slack-app-manifest.yaml) (replace `YOUR-VERCEL-DOMAIN`).
2. Install to your workspace and copy **Bot User OAuth Token** (`SLACK_BOT_TOKEN`) and **Signing Secret** (`SLACK_SIGNING_SECRET`).
3. Set `SLACK_CHANNEL_LOGISTICS` (standup), `SLACK_CHANNEL_FOOD` (dinner), `SLACK_CHANNEL_CALENDAR` (pickups) and `SLACK_CHANNEL_CHORES` (audit) to the intended family channel IDs. Invite the Home Console app to each. Chores default to the logistics destination. Confirm the destinations before enabling delivery.
4. Set `SLACK_USER_DANIELA` and `SLACK_USER_WARREN` to two different Slack member IDs. Only the mapped parents can act on signed Slack buttons. Enable interactivity at `/api/slack/interactions` on the family deployment.
5. Set a random server-only `CRON_SECRET` on the family deployment. Vercel sends it in the authorization header on each scheduled request. Redeploy through the [normal release workflow](docs/COLLABORATION.md) after configuration. Dotty's PR approval credentials are separate.

### Household reminders

To test Slack from an unlocked family display, open **Schedule**, tap **Slack** beside the schedule, then **Send test notification**. This sends one real message to the morning briefing channel without sharing the schedule or changing family records. Check the sender and destination in Slack. Tap **Confirm test** there to verify that Home Console receives the signed response. The same message should change to **Test confirmed**. If delivery is uncertain, look in Slack before retrying.

The two-day wall calendar stays visible. The morning briefing and voice overview use the current family day. Times below are Eastern. [Vercel Hobby](https://vercel.com/docs/cron-jobs/usage-and-pricing) runs jobs within the scheduled hour. [UTC slots](vercel.json) cover standard and daylight time. If you customize the local hours or timezone, adjust the UTC slots too.

| Local window | What happens |
|---|---|
| Daily 9 AM | Today's logistics, conflicts, fridge backlog, chores and dinner choices appear together. Pickup buttons are for unfinished, unclaimed Family Calendar pickups. |
| Daily 2 PM | Both parents get a dinner reminder if the cook is missing, even when a recipe is selected. In **Dinner Hub**, use **can’t cook tonight** to step back without losing the dish. Takeout, leftovers and cooked meals need no cook. |
| Daily 2 PM and 4 PM | A separate pickup reminder covers remaining unclaimed family pickups. The later check can send one follow-up. If the first alert is late, it counts as the follow-up. Finished pickups are excluded. |
| Friday 6 PM | Review the last seven days of recorded chores, including paid items. Reconcile in Greenlight, then confirm in Slack. A changed checklist needs fresh review. Home Console records the review without moving money or updating Greenlight. |

Tap a name for immediate pickup assignment. Thread replies take effect only after confirmation. The optional n8n workflow can call `GET /api/cron/pickup-nudge` with the cron bearer token every ten minutes from 2 PM until 7 PM. Scheduled checks alone can miss late replies. Use “I’ll get Wesley” for a specific pickup, “Warren has both” for two or “I’ve got it” on a single-pickup day. If Slack thread access fails, use the buttons.

See [read-only delivery checks](docs/TESTING.md#household-reminders) for configuration, recorded skips and Slack receipts.

### Shared household grocery requests

Open **Dinner Hub → Shared grocery list** on the family display, or **Groceries** on Beta. Unlock the browser once, then enter an item and quantity. The worker checks every two minutes while Legion is awake, signed in and online. **Pending** means the list accepted the request. **In cart** shows the product and package count Instacart confirmed at the selected store. Recipe preferences apply to meals Claude picks. Warren checks out in Instacart. See [Beta device access and configuration](docs/BETA-DEVELOPMENT.md) and [worker setup](scripts/grocery-cart-poller/README.md).

### Talk to the kitchen

Open **Kitchen voice** on the family board (under **More** on a phone). Tap **Talk** for one conversation, or enable **Hands-free wake** on that device. Allow microphone access and keep the board in the foreground. Say **“Hey Kitchen, set a ten-minute pasta timer”** in one breath. The display holds the start of the request in memory while the voice connection opens. You can interrupt, ask follow-up questions, or type in the same conversation. Say **“That’s all”** or tap **End conversation** to return to standby. To switch off standby listening, turn off **Hands-free wake**.

Use **Reply volume** to adjust or mute the assistant’s speech on this device. It starts at 25% and remembers your setting. Kitchen replies in English unless you explicitly ask it to use another language. Ask “What time is it?” to check the current time in the family timezone.

Under **Next conversation**, choose a **Voice**, adjust **Reply speed** from 0.25× to 1.5×, or change **Turn timing**. **Standard** listens for 700 ms of silence, **Quick** listens for 500 ms, and **Adaptive** uses the words and cadence to estimate when you have finished. The device saves these choices for the next conversation. **Console default** uses the voice configured on the server.

Open **Voice diagnostics** to see the wake-to-ready time, estimates for the latest spoken turn, interruptions and audio packet statistics. Measurements stay on this device for the current or most recent conversation.

**Reply buffer target** shows **120 ms** when the browser accepts the request to smooth out uneven audio delivery. **Automatic** means the browser manages buffering on its own. Actual buffering varies with the connection.

**Reply output** shows **Direct** when Kitchen sends volume-adjusted audio straight to the device through Web Audio. **Player** is the fallback when that path is unavailable. If a reply skips, check **Output underruns** (the device ran short of audio) and **Audio suspensions** (the local audio engine paused) alongside the packet counters. A dash means the measurement is unavailable.

Try “What’s on our calendar tomorrow?”, “Who can cook tonight?”, or “Set a ten-minute pasta timer.” Then ask “How much time is left?” The assistant can use the screen you’re looking at, current household records and the console’s connected controls. Grocery requests use the shared list and its existing cart workflow. Warren handles checkout.

To leave a development note, say **“Hey Kitchen, log a bug for Gemini. The Dinner button disappears when I rotate the screen.”** You can also say **“Feature request for Codex. Let me give each timer its own chime.”** Kitchen reads the note back and asks before posting. The Home Console bot adds one searchable message to the Slack backlog in **#home-console**, labeled **Bug** or **Feature request** and **Gemini (Daniela)** or **Codex (Warren)**. A successful reply confirms that Slack accepted the post for later triage.

The Cozyla uses its existing kitchen login. The family server posts with `SLACK_BOT_TOKEN`. To use a different backlog channel, set `SLACK_CHANNEL_BACKLOG` to its Slack channel ID and give the Home Console bot access there.

The wake detector runs locally while this board is visible, using unprocessed microphone capture during standby so Android stays in normal media audio mode (preserving Media volume for NPR, Spotify, and timers) and enabling echo cancellation only during active voice conversations. The first enable downloads its acoustic model and browser runtime from the console. Hiding the page releases the microphone. The voice UI saves hands-free and reply preferences on the device. Starting a conversation sends the conversation and the household information needed for requested tools to OpenAI. The authenticated family deployment needs a server-side `OPENAI_API_KEY` with Realtime access. The default model is `gpt-realtime-2.1`. `OPENAI_REALTIME_MODEL` selects the model and `OPENAI_REALTIME_VOICE` sets the default voice for devices without an explicit choice. Update or remove any older model override in Vercel Production before redeploying. Voice grocery forwarding also needs the shared grocery configuration documented in [.env.example](.env.example). The isolated Beta site keeps its existing integration restrictions.

### 3. Warren's Saturday Recipe Agent
- **Before picking recipes (optional):**
  `GET /api/recipes/context` with `Authorization: Bearer $RECIPE_AGENT_API_KEY` → returns current `fridge_backlog` + `household_requests`.
- **Instead of checking out directly:**
  `POST /api/recipes/propose-cart` with:
  ```json
  {
    "target_meal_count": 4,
    "recipes": [
      {
        "name": "Miso Glazed Salmon",
        "perishables": ["salmon", "scallions", "bok choy"],
        "ingredients": [
          { "name": "salmon fillets", "quantity": "1.5 lb" },
          { "name": "scallions", "quantity": "1 bunch" },
          { "name": "bok choy", "quantity": "2 heads" }
        ]
      }
    ]
  }
  ```
- Poll `GET /api/recipes/proposals/:id` (or set `RECIPE_AGENT_CALLBACK_URL`) to observe the meal proposal decision. Warren handles checkout.

### 4. n8n Calendar Bridge (Warren's Outlook + Daniela's Google Calendar)

For work hours from Apple Calendar, use **Schedule → Work calendar** on the iPhone. [Set up Sync Work Hours](docs/IPHONE-WORK.md) to share only timed intervals with a dedicated key. Choose one source per work calendar to avoid duplicate events. The wall shows today and tomorrow, including clashes with assigned family pickups and appointments. The separate n8n integration below accepts event details.
Create an n8n workflow running every 10 minutes:
1. **Microsoft Outlook node** → get events for the next 7 days → map each to `{ external_event_id: "outlook:" + id, source_calendar: "warren_outlook", title: subject, start_time: start.dateTime, end_time: end.dateTime }`.
2. **Google Calendar node** (work + personal) → get events for the next 7 days → map each to `{ external_event_id: "gcal:" + id, source_calendar: "daniela_google", title: summary, start_time: start.dateTime || start.date, end_time: end.dateTime || end.date }`.
3. **HTTP Request node** → `POST https://YOUR-VERCEL-DOMAIN.vercel.app/api/logistics/sync` with header `Authorization: Bearer $SYNC_API_KEY` and body `{ "events": [...] }`.

### 5. Cozyla Calendar+ 24" Wall Console (Full Kiosk Takeover)
Instead of using Cozyla's stock calendar launcher, the console runs **Fully Kiosk Browser** in single-app takeover mode so your Next.js app *is* the operating interface 24/7. The app natively integrates with Fully Kiosk's Android JavaScript bridge (`window.fully` in [`lib/cozyla.ts`](lib/cozyla.ts)):

1. **Install & Lock to Single-App Mode:**
   - Open Google Play on the Cozyla Calendar+ and install **Fully Kiosk Browser & Lockdown**.
   - Set **Web Content Settings → Start URL** to the family site's home address. On **Unlock Home Console**, paste the family device key and tap **Unlock this device**. The form also accepts a copied `KIOSK_ACCESS_TOKEN = …` line. The app remembers the device for up to one year while its login cookie and the production key remain valid. Existing private setup links still work.
   - To open the board without a key prompt at home, set `KIOSK_HOME_NETWORK_IPS` in the family Vercel project's **Production** environment and redeploy. Use the router's public IPv4 address assigned to your household or the Cozyla's exact public IPv6 address as seen by Vercel. Separate multiple exact addresses with commas. Use this only for addresses assigned to your household. Every device using a listed address can access the family board and its controls. The Cozyla uses the plain Start URL and can reload without a login cookie on this network. Update the setting and redeploy if your ISP changes the address, or remove the setting to restore key-only access.
   - **Kiosk Mode (Plus) → Enable Kiosk Mode:** `ON` (set a 4-digit PIN, e.g., `1234`, and enable **Launch on Boot** + **Disable Home/Status/Navigation Bars** so the Cozyla boots straight into your Kitchen Command Center after any power cycle).
2. **Enable Hardware Permissions (Mic, Speakers, Camera, JS Bridge):**
   - **Web Content Settings → Enable Autoplay:** `ON` and **Audio / Video Capture (Microphone):** `Allow` (lets the Cozyla's far-field mic array and dual 5W speakers stream OpenAI Realtime WebRTC voice, NPR, and timer chimes without popups).
   - **Advanced Web Settings → Enable JavaScript Interface:** `ON` (exposes `window.fully` so the web app can wake the screen and speak timer alerts via Android TTS when a timer finishes, and auto-dim the 24" panel to `25/255` brightness between 10:00 PM and 6:00 AM).
3. **Front-Camera Walk-Up Wake & Burn-In Prevention:**
   - **Motion Detection (Plus) → Enable Visual Motion Detection:** `ON` and **Turn Screen On on Motion:** `ON` (wakes the 24" display as soon as someone walks within 5–8 ft of the kitchen wall, triggering `window.onFullyMotion()` in [`lib/cozyla.ts`](lib/cozyla.ts) to refresh live state).
   - **Device Management → Keep Screen On:** `ON` (or set **Screen Off Timer** to `15 minutes` of no motion so the screen sleeps when the kitchen is empty and wakes instantly when you walk in).
