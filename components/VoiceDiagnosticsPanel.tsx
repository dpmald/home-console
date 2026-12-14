import type { VoiceDiagnostics } from '@/lib/voice/diagnostics';
import styles from './VoiceOrb.module.css';

const milliseconds = (value: number | undefined) => value === undefined ? '—' : `${value} ms`;

export function VoiceDiagnosticsPanel({ data }: { data: VoiceDiagnostics | null }) {
  const baseline = data?.silenceWindowMs === undefined ? 'Turn detected' : 'Speech end';
  return <details className={styles.diagnostics}>
    <summary>Voice diagnostics</summary>
    {data ? <>
      <dl>
        <dt>Wake to ready</dt><dd>{milliseconds(data.wakeToReadyMs)}</dd>
        <dt>{baseline} to reply stream</dt><dd>{milliseconds(data.replyStreamMs)}</dd>
        <dt>{baseline} to local audio</dt><dd>{milliseconds(data.localAudioMs)}</dd>
        <dt>Reply buffer target</dt>
        <dd>{data.replyBufferTargetMs === null ? 'Automatic' : milliseconds(data.replyBufferTargetMs)}</dd>
        <dt>Reply output</dt><dd>{data.playbackPath === 'direct' ? 'Direct' : data.playbackPath === 'player' ? 'Player' : '—'}</dd>
        <dt>Output underruns</dt><dd>{data.outputUnderruns ?? '—'}</dd>
        <dt>Audio suspensions</dt><dd>{data.audioSuspensions ?? '—'}</dd>
        <dt>Speech interruptions</dt><dd>{data.interruptions}</dd>
        <dt>Audio packets lost</dt><dd>{data.packetsLost ?? '—'}</dd>
        <dt>Audio packets discarded</dt><dd>{data.packetsDiscarded ?? '—'}</dd>
        <dt>Concealed audio samples</dt><dd>{data.concealedSamples ?? '—'}</dd>
      </dl>
      <p>Latest spoken turn on this device. {data.silenceWindowMs !== undefined &&
        `Speech end is estimated from the server event and its ${data.silenceWindowMs} ms silence setting. `}
        Reply timing excludes microphone upload and wake buffering. Local audio samples the playback signal before the speaker.
        An underrun means the device ran short of audio to play. A dash means a measurement is unavailable.
        Counts cover this conversation.</p>
    </> : <p>Start a conversation to see its measurements here.</p>}
  </details>;
}
