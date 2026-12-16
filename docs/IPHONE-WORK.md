# Share work hours from an iPhone

Use this only if your employer allows sharing busy times outside work. Keep the shortcut private. The key can replace Warren’s phone availability. It cannot read Home Console or write to Outlook.

1. On your iPhone open the production Home Console and tap **Family → Work calendar → Copy shortcut instructions**. On the wall the tab is **Chores & Schedule**. Setup requires an unlocked kitchen and is hidden in demo and Beta.
2. Paste the text into [Shortcuts](https://support.apple.com/guide/shortcuts/create-a-custom-shortcut-apd84c576f8c/ios). Tap **Edit** before running it. Check that **Calendar** belongs to the work account. If two calendars have that name, open a known work event on the phone and check its account and color. Choose the calendar in the filter itself.
3. Inspect the generated actions. The search includes ongoing events that began yesterday and upcoming events through the next seven calendar days including today. Turn off Limit and exclude all-day events. The loop must return just the two formatted times. Check that [ISO 8601](https://support.apple.com/guide/shortcuts/technical-standards-apdfd459e13d/ios) includes the time and UTC offset. If a timed entry is marked Free or declined but is still returned by the search, Home Console treats it as busy.
4. Verify the only network action is [Get Contents of URL](https://support.apple.com/guide/shortcuts/request-your-first-api-apd58d46713f/ios) after the loop. Use POST to the production kitchen’s HTTPS address ending in `/api/logistics/availability`. Set the request body to JSON. Both `capturedAt` and `busy` must be Text. Never pass a calendar event or the raw search results to this action.
5. In Home Console tap **Set up iPhone key → Create new key → Copy key**. In the shortcut editor replace just `REPLACE_ME` in the Authorization header, keeping `Bearer ` and its space. Do this manually after generation. Do not include the key in a prompt, URL, screenshot or shared shortcut. Creating a new key revokes the previous one. No Vercel setting or migration is needed.
6. Run manually and check the response for `ok` and `blocks`. Check the last sync time and a known block today or tomorrow on the Family screen. Overlapping or adjacent busy times can become one block. It can take up to 45 seconds for an open display to refresh. If the count looks wrong, verify the selected account and filters before enabling automation.
7. Add [daily Time of Day automations](https://support.apple.com/guide/shortcuts/add-automations-apdfbdbd7123/ios) to run **Sync Work Hours** at 7 AM, noon, 4 PM and 8 PM. Select **Run Immediately** where available. Check the last sync after a scheduled run with the phone locked.

## What is stored

The phone posts one complete snapshot per run. This is the format for a single time interval, with synthetic timestamps. Each additional pair starts on a new line in the same text field.

```json
{"capturedAt":"2026-03-09T07:00:00-04:00","busy":"2026-03-09T14:00:00-04:00|2026-03-09T15:00:00-04:00"}
```

Only use the literal `EMPTY` after a successful search with zero matches. It clears all previous iPhone blocks. Stop on calendar access errors. The receiver rejects extra fields, blank input, invalid time pairs, captures over 15 minutes old, more than 400 input pairs and bodies over 32 KiB. Completed events and events lasting at least 20 hours are skipped. The seven-day window uses Home Console’s family timezone.

The server writes generic **Warren — Busy** entries to `family_logistics` with the reserved `iphone-work:` prefix. It stores a key fingerprint and sync receipts in `bot_runs`. Only the latest published snapshot is used. The next successful upload replaces moved or cancelled blocks and removes older phone rows. After 16 hours without a sync the board warns and excludes those blocks from conflict checks. Stale hours do not mean Warren is free.

Busy times can be surfaced by the existing family schedule, Kitchen Voice and Slack conflict briefings. Syncing does not post a Slack message. To stop, disable the automations and generate a replacement key without saving it. To clear stored blocks first, send a final valid snapshot with `busy` set to `EMPTY` before rotating the key.
