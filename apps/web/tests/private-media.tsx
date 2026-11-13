// Explicit synthetic fixture: actual WebRTC and platform adapters, isolated from
// authentication and all user sessions. Canvas video stands in for camera/screen.
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { PrivateCallAudio } from '@discordia/shared';
import { webCallAudio } from '../src/features/privateCalls/audio';
import {
  PrivateVideo,
  PrivateVideoContext,
} from '../src/features/privateCalls/PrivateVideo';
import { ExpandedCall } from '../src/features/privateCalls/ExpandedCall';
import '../src/features/privateCalls/private-calls.css';
import type { VoiceVideo } from '../src/features/voice/VoiceVideo';
const audioContexts: AudioContext[] = [];
const timers: ReturnType<typeof setInterval>[] = [];
Object.defineProperty(navigator, 'mediaDevices', {
  configurable: true,
  value: {
    async getUserMedia(c: { audio?: boolean }) {
      if (c.audio) {
        const ctx = new AudioContext();
        audioContexts.push(ctx);
        const osc = ctx.createOscillator();
        const dest = ctx.createMediaStreamDestination();
        osc.connect(dest);
        osc.start();
        return dest.stream;
      }
      return canvasVideo();
    },
    async getDisplayMedia() {
      return canvasVideo();
    },
  },
});
function canvasVideo() {
  const c = document.createElement('canvas');
  c.width = 640;
  c.height = 480;
  const x = c.getContext('2d')!;
  let n = 0;
  timers.push(
    setInterval(() => {
      x.fillStyle = n++ % 2 ? '#474' : '#447';
      x.fillRect(0, 0, 640, 480);
      x.fillStyle = 'white';
      x.fillText('SYNTHETIC QA ' + n, 50, 50);
    }, 80),
  );
  return c.captureStream(12);
}
function Probe() {
  const [a, setA] = useState<VoiceVideo | null>(null),
    [b, setB] = useState<VoiceVideo | null>(null),
    [status, setStatus] = useState('Idle'),
    [, redraw] = useState(0);
  const [calls, setCalls] = useState<PrivateCallAudio[]>([]);
  const update = (setter: typeof setA) => (v: VoiceVideo | null) => {
    setter(v);
    redraw((n) => n + 1);
  };
  function start() {
    let left: PrivateCallAudio, right: PrivateCallAudio;
    left = new PrivateCallAudio(
      webCallAudio(() => {}, update(setA)),
      (s) => right.receive(s),
      (s) => setStatus('A:' + s),
      () => setStatus('A failed'),
    );
    right = new PrivateCallAudio(
      webCallAudio(() => {}, update(setB)),
      (s) => left.receive(s),
      (s) => setStatus('B:' + s),
      () => setStatus('B failed'),
    );
    setCalls([left, right]);
    right.start(false);
    left.start(true);
  }
  return (
    <>
      <h1>Synthetic private media verification</h1>
      <p>
        Two real WebRTC peers; synthetic microphone, camera and screen. No
        backend/session mutations.
      </p>
      <button disabled={calls.length > 0} onClick={start}>
        Start peers
      </button>
      <button
        onClick={() => {
          calls.forEach((c) => c.close());
          audioContexts.forEach((c) => void c.close());
          timers.forEach(clearInterval);
          setCalls([]);
          setStatus('Closed');
        }}
      >
        Close peers
      </button>
      <p role="status">{status}</p>
      <section aria-label="Peer A">
        <h2>Peer A</h2>
        <PreviewCall video={a} name="B" />
      </section>
      <section aria-label="Peer B">
        <h2>Peer B</h2>
        <PreviewCall video={b} name="A" />
      </section>
    </>
  );
}
createRoot(document.getElementById('root')!).render(<Probe />);

function PreviewCall({
  video,
  name,
}: {
  video: VoiceVideo | null;
  name: string;
}) {
  const [expanded, setExpanded] = useState(false),
    [focus, setFocus] = useState<string | null>(null);
  const minimize = () => {
    setExpanded(false);
    setFocus(null);
  };
  const body = (
    <section
      className={'private-call-panel ' + (expanded ? 'is-expanded' : '')}
      style={
        expanded ? undefined : { position: 'relative', right: 0, bottom: 0 }
      }
    >
      <h2>Private call — {name}</h2>
      <button onClick={expanded ? minimize : () => setExpanded(true)}>
        {expanded ? 'Minimizar' : 'Ampliar llamada'}
      </button>
      <PrivateVideoContext.Provider value={{ video }}>
        <PrivateVideo
          name={name}
          expanded={expanded}
          focus={focus}
          onFocus={(id) => {
            setFocus(id);
            setExpanded(true);
          }}
        />
      </PrivateVideoContext.Provider>
    </section>
  );
  return expanded ? (
    <ExpandedCall onBack={focus ? () => setFocus(null) : minimize}>
      {body}
    </ExpandedCall>
  ) : (
    body
  );
}
