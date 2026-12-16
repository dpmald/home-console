'use client';

import { useRef, useState } from 'react';
import { fmtShortDate, fmtTime, todayISO } from '@/lib/time';
import type { KitchenState } from '@/lib/types';
import styles from './ScheduleDialog.module.css';

function shortcutText(origin: string) {
  return `Create a shortcut named Sync Work Hours using built-in actions only. Save Current Date as Now. Find Calendar Events matching ALL of these filters. Calendar is “Calendar” under my work account. Start Date is between the start of yesterday and the start of today plus 7 days. End Date is after Now. Is All Day is false. Turn Limit off. Stop on any error.

If there are zero events, set Busy to the text EMPTY. Otherwise repeat with each event. Format its Start Date and End Date separately as ISO 8601 with Include Time on. End each repeat with a Text action containing the formatted start, a literal | and the formatted end, all on one line. Combine Repeat Results with New Lines and save as Busy.

After the If, use Get Contents of URL to POST once to ${origin}/api/logistics/availability with the Authorization header set to Bearer REPLACE_ME. Use a JSON request body with exactly two Text fields. Set capturedAt to Now formatted as ISO 8601 with Include Time on. Set busy to the Busy text. Never send calendar objects, titles or other details. Return the response.`;
}

export function WorkCalendar({ status }: { status: NonNullable<KitchenState['workSync']> }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [message, setMessage] = useState('');
  const [manual, setManual] = useState('');
  const [key, setKey] = useState('');
  const [creating, setCreating] = useState(false);
  const [confirm, setConfirm] = useState(false);

  async function copy(text: string, success: string) {
    try {
      await navigator.clipboard.writeText(text);
      setManual('');
      setMessage(success);
    } catch {
      setManual(text);
      setMessage('Select and copy the text below.');
    }
  }

  async function createKey() {
    setCreating(true);
    setMessage('');
    setManual('');
    try {
      const response = await fetch('/api/kiosk/work-key', { method: 'POST', signal: AbortSignal.timeout(10_000) });
      if (response.status === 401 || response.status === 403) {
        setMessage('Unlock Home Console and try again.');
        return;
      }
      if (!response.ok) throw new Error();
      const { key } = await response.json();
      if (!key) throw new Error();
      setKey(key);
    } catch {
      setMessage('Key creation unconfirmed. Try again before running your shortcut.');
    } finally {
      setCreating(false);
    }
  }

  return <>
    <button type="button" className={`hw-btn pill ${styles.trigger}`} data-stale={status.stale}
      aria-haspopup="dialog" onClick={() => dialog.current?.showModal()}>
      <svg width="18" height="18" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <rect x="3" y="7" width="18" height="14" rx="3" /><path d="M8 7V4h8v3M3 12h18M12 12v2" />
      </svg>
      {status.stale ? 'Work calendar overdue' : 'Work calendar'}
    </button>
    <dialog ref={dialog} className={styles.dialog} aria-labelledby="work-calendar-title"
      onCancel={event => { if (creating) event.preventDefault(); }}
      onClose={() => { setKey(''); setManual(''); setMessage(''); setConfirm(false); }}>
      <h2 id="work-calendar-title">Warren’s work calendar</h2>
      <p data-tone={status.stale ? 'warning' : status.syncedAt ? 'success' : ''}>
        {status.syncedAt
          ? `Last sync ${fmtShortDate(todayISO(new Date(status.syncedAt)))} at ${fmtTime(status.syncedAt)}.`
          : 'No iPhone sync yet.'}
        {status.stale && ' Over 16 hours old. Busy times are hidden until you run Sync Work Hours again.'}
      </p>
      <div className={styles.setup}>
        {!key && !confirm && <>
          <p>Only share work times if your employer allows it. Your family can see “Warren — Busy” and conflicts. No meeting details are needed.</p>
          <button type="button" className="hw-btn terracotta pill"
            onClick={() => copy(shortcutText(window.location.origin), 'Paste into Shortcuts. Check the work account and time fields in Edit before adding a key.')}>
            Copy shortcut instructions
          </button>
          <button type="button" className="hw-btn pill" onClick={() => { setConfirm(true); setManual(''); setMessage(''); }}>
            Set up iPhone key
          </button>
        </>}
        {confirm && !key && <>
          <p>Creating a key disables the previous shortcut key. Only this iPhone shortcut needs it. The key can replace Warren’s busy times and cannot read the family calendar.</p>
          <button type="button" className="hw-btn terracotta pill" disabled={creating} onClick={createKey}>
            {creating ? 'Creating…' : 'Create new key'}
          </button>
        </>}
        {key && <>
          <p>In Shortcuts, tap Edit and replace only REPLACE_ME in the Authorization header. Keep “Bearer ” and the space. Never paste the key into a chat or shortcut description.</p>
          <button type="button" className="hw-btn terracotta pill"
            onClick={() => copy(key, 'Key copied. Paste it in the header before closing this window.')}>Copy key</button>
        </>}
        <p role="status">{message}</p>
        {manual && <textarea aria-label="Copy manually" readOnly rows={4} value={manual} onFocus={e => e.target.select()} />}
      </div>
      <div className={styles.actions}>
        <button type="button" className="hw-btn pill" disabled={creating} onClick={() => dialog.current?.close()}>Done</button>
      </div>
    </dialog>
  </>;
}
