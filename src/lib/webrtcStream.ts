import type { CameraFacing, StreamMode } from '../types';

export const WEBRTC_ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
];

export function isWebRtcSupported(): boolean {
  return typeof window !== 'undefined' && typeof window.RTCPeerConnection === 'function';
}

export function createPeerConnection(): RTCPeerConnection {
  return new RTCPeerConnection({
    iceServers: WEBRTC_ICE_SERVERS,
    iceCandidatePoolSize: 4,
  });
}

/**
 * Captures the requested child media stream transparently via browser/WebView APIs:
 * - 'screen': navigator.mediaDevices.getDisplayMedia (with system consent sheet)
 * - 'camera': navigator.mediaDevices.getUserMedia({ video: { facingMode }, audio: true })
 * - 'audio':  navigator.mediaDevices.getUserMedia({ audio: true, video: false })
 */
export async function acquireChildMediaStream(
  mode: StreamMode,
  cameraFacing: CameraFacing = 'environment'
): Promise<MediaStream> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices) {
    throw new Error('Media capture is not supported in this browser or context (HTTPS required).');
  }

  if (mode === 'screen') {
    if (typeof navigator.mediaDevices.getDisplayMedia !== 'function') {
      throw new Error(
        'Screen mirroring requires Chrome/Edge desktop or the native KinGuard Android APK (MediaProjection).'
      );
    }
    return navigator.mediaDevices.getDisplayMedia({
      video: {
        frameRate: { ideal: 15, max: 24 },
      },
      audio: false,
    });
  }

  if (mode === 'camera') {
    return navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: cameraFacing },
        width: { ideal: 960 },
        height: { ideal: 540 },
        frameRate: { ideal: 20, max: 30 },
      },
      audio: true,
    });
  }

  // 'audio' (One-Way Surround Audio)
  return navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
    video: false,
  });
}

export function stopMediaStream(stream: MediaStream | null): void {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Ignore already stopped tracks
    }
  }
}

export function serializeIceCandidate(candidate: RTCIceCandidate): string {
  return JSON.stringify(candidate.toJSON());
}

export function parseIceCandidate(raw: string): RTCIceCandidateInit | null {
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.candidate === 'string') {
      return parsed as RTCIceCandidateInit;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Attaches a lightweight Web Audio API AnalyserNode to a MediaStream
 * and calls `onLevel(0..100)` at ~15fps for a live audio level meter.
 */
export function startAudioLevelMonitor(
  stream: MediaStream,
  onLevel: (level: number) => void
): () => void {
  const AudioCtx =
    typeof window !== 'undefined'
      ? window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      : undefined;

  if (!AudioCtx || stream.getAudioTracks().length === 0) {
    onLevel(0);
    return () => {};
  }

  let stopped = false;
  let rafId = 0;
  let ctx: AudioContext | null = null;

  try {
    ctx = new AudioCtx();
    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    source.connect(analyser);

    const data = new Uint8Array(analyser.frequencyBinCount);
    let lastEmit = 0;

    const tick = (ts: number) => {
      if (stopped) return;
      if (ts - lastEmit >= 65) {
        lastEmit = ts;
        analyser.getByteFrequencyData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) {
          sum += data[i];
        }
        const avg = data.length > 0 ? sum / data.length : 0;
        onLevel(Math.min(100, Math.round((avg / 128) * 100)));
      }
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
  } catch {
    onLevel(0);
  }

  return () => {
    stopped = true;
    if (rafId) window.cancelAnimationFrame(rafId);
    if (ctx) {
      ctx.close().catch(() => {});
    }
  };
}
