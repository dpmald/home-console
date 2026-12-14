'use client';

import { useRef, useState } from 'react';
import styles from './SlackNotificationTest.module.css';

const messages = {
  ready: 'Send one real message to the Slack channel for morning briefings. It won’t include family details or change your plans.',
  sending: 'Sending the test to Slack…',
  sent: 'Slack accepted the message. Tap “Confirm test” in Slack to check that Home Console receives your tap.',
  outbound: 'Slack accepted the message. Set up the signing secret and both parent accounts to test buttons too.',
  unavailable: 'Open the production family kitchen to send a test.',
  locked: 'Unlock this device and reopen the family kitchen to send a test.',
  configuration: 'Check the Slack bot token and morning briefing channel ID in Vercel.',
  rejected: 'Slack declined the test. Check the bot token and invite the app to the morning briefing channel.',
  recent: 'A test was just requested. Check Slack and wait 30 seconds before trying again.',
  unconfirmed: 'Delivery is uncertain. Check Slack before trying again to avoid a duplicate.',
};
type Status = keyof typeof messages;

async function sendTest(): Promise<Status> {
  try {
    const response = await fetch('/api/kiosk/slack-test', { method: 'POST', signal: AbortSignal.timeout(15_000) });
    if (response.status === 401 || response.status === 403) return 'locked';
    if (response.status === 404) return 'unavailable';
    const result = await response.json();
    if (response.ok && result.ok === true) return result.interactive ? 'sent' : 'outbound';
    if (['configuration', 'rejected', 'recent'].includes(result.error)) return result.error;
  } catch { /* A lost response may follow a successful send. */ }
  return 'unconfirmed';
}

export function SlackNotificationTest() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [status, setStatus] = useState<Status>('ready');
  const sending = status === 'sending';
  const sent = status === 'sent' || status === 'outbound';

  return <>
    <button type="button" className={`hw-btn pill ${styles.trigger}`} aria-haspopup="dialog"
      aria-label="Slack notifications" onClick={() => dialog.current?.showModal()}>
      <svg width="18" height="18" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M18 9a6 6 0 0 0-12 0c0 6-2 6-2 8h16c0-2-2-2-2-8ZM10 21h4" />
      </svg>
      Slack
    </button>
    <dialog ref={dialog} className={styles.dialog} aria-labelledby="slack-test-title" aria-describedby="slack-test-detail"
      onCancel={event => { if (sending) event.preventDefault(); }} onClose={() => setStatus('ready')}>
      <h2 id="slack-test-title">{sent ? 'Test sent to Slack' : 'Slack notifications'}</h2>
      <p id="slack-test-detail" role="status" data-tone={sent ? 'success' : status === 'ready' || sending ? '' : 'warning'}>
        {messages[status]}
      </p>
      <div className={styles.actions}>
        <button type="button" className="hw-btn pill" disabled={sending} onClick={() => dialog.current?.close()}>
          {status === 'ready' || sending ? 'Cancel' : 'Done'}
        </button>
        {(status === 'ready' || sending) && (
          <button type="button" className="hw-btn terracotta pill" disabled={sending} onClick={async () => {
            setStatus('sending');
            setStatus(await sendTest());
          }}>
            {sending ? 'Sending…' : 'Send test notification'}
          </button>
        )}
      </div>
    </dialog>
  </>;
}
