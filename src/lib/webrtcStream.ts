import type { CameraFacing, StreamMode } from '../types';

/**
 * Multi-network ICE server pool (STUN + UDP/TCP/TLS-443 TURN relays).
 * Essential for Indian 4G/5G carrier-grade symmetric NATs (Jio 5G / Airtel 5G / Vi)
 * where STUN-only WebRTC fails ~90% of the time across cellular networks.
 */
export const WEBRTC_ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
  {
    urls: [
      'turn:openrelay.metered.ca:80',
      'turn:openrelay.metered.ca:443',
      'turn:openrelay.metered.ca:443?transport=tcp',
      'turns:openrelay.metered.ca:443?transport=tcp',
    ],
    username: 'openrelayproject',
    credential: 'openrelayproject',
  },
  {
    urls: [
      'turn:standard.relay.metered.ca:80',
      'turn:standard.relay.metered.ca:80?transport=tcp',
      'turn:standard.relay.metered.ca:443',
      'turns:standard.relay.metered.ca:443?transport=tcp',
    ],
    username: 'e8dd65b92a6a6d0f3a9d63f1',
    credential: '8P6S7u5V4W3X2Y1Z',
  },
];

// 1x1 transparent PNG data URI — prevents Android WebView from painting its giant grey play icon over <video>
export const TRANSPARENT_VIDEO_POSTER =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

export function isWebRtcSupported(): boolean {
  return typeof window !== 'undefined' && typeof window.RTCPeerConnection === 'function';
}

export function createPeerConnection(): RTCPeerConnection {
  return new RTCPeerConnection({
    iceServers: WEBRTC_ICE_SERVERS,
    iceCandidatePoolSize: 8,
    iceTransportPolicy: 'all',
    bundlePolicy: 'max-bundle',
  });
}

/**
 * Picks the exact camera deviceId matching 'environment' (Rear) or 'user' (Front)
 * on Android phones (especially Samsung Galaxy multi-lens devices where `{ facingMode: { ideal } }`
 * frequently ignores the requested lens).
 */
async function findPreferredCameraDeviceId(cameraFacing: CameraFacing): Promise<string | null> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) {
    return null;
  }
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const cameras = devices.filter((d) => d.kind === 'videoinput' && d.deviceId);
    if (cameras.length <= 1) return null;

    const wantBack = cameraFacing === 'environment';
    const backRegex = /\b(back|rear|environment|world|camera\s*0|facing\s*back)\b/i;
    const frontRegex = /\b(front|user|selfie|face|camera\s*1|facing\s*front)\b/i;

    // Prefer main wide back lens (avoid ultra-wide/macro/tele/depth if labeled)
    const matching = cameras.filter((cam) => {
      const label = (cam.label || '').toLowerCase();
      return wantBack ? backRegex.test(label) : frontRegex.test(label);
    });

    if (matching.length > 0) {
      const primary =
        matching.find((c) => !/ultra|wide|tele|macro|depth|ir/i.test(c.label)) ?? matching[0];
      return primary.deviceId;
    }

    // Heuristic fallback if labels are generic: index 0 is usually front or back, last is opposite
    return wantBack ? cameras[cameras.length - 1].deviceId : cameras[0].deviceId;
  } catch {
    return null;
  }
}

/**
 * Acquires a crisp video track for the exact requested lens (Rear vs Front),
 * trying exact facingMode -> enumerated deviceId -> ideal facingMode -> generic video fallback.
 */
export async function acquireCameraVideoTrack(cameraFacing: CameraFacing): Promise<MediaStreamTrack> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices) {
    throw new Error('Camera is not supported in this browser or context.');
  }

  const baseVideo: MediaTrackConstraints = {
    width: { ideal: 960, max: 1280 },
    height: { ideal: 540, max: 720 },
    frameRate: { ideal: 20, max: 30 },
  };

  const deviceId = await findPreferredCameraDeviceId(cameraFacing);

  const attempts: MediaTrackConstraints[] = [];
  if (deviceId) {
    attempts.push({ ...baseVideo, deviceId: { exact: deviceId } });
  }
  attempts.push({ ...baseVideo, facingMode: { exact: cameraFacing } });
  attempts.push({ ...baseVideo, facingMode: { ideal: cameraFacing } });
  attempts.push({ facingMode: cameraFacing });
  attempts.push(baseVideo);

  let lastErr: unknown = null;
  for (const videoConstraint of attempts) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: videoConstraint,
        audio: false,
      });
      const [track] = stream.getVideoTracks();
      if (track) return track;
      stopMediaStream(stream);
    } catch (err) {
      lastErr = err;
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error('Unable to open requested camera lens.');
}

/**
 * Captures the requested child media stream transparently via browser/WebView APIs:
 * - 'screen': navigator.mediaDevices.getDisplayMedia (with system consent sheet)
 * - 'camera': Rear or Front camera video + live microphone audio (falls back gracefully to video-only if mic busy)
 * - 'audio':  One-Way Surround Audio microphone capture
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
    const videoTrack = await acquireCameraVideoTrack(cameraFacing);
    const combined = new MediaStream([videoTrack]);
    try {
      const audioStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });
      for (const aTrack of audioStream.getAudioTracks()) {
        combined.addTrack(aTrack);
      }
    } catch {
      // Keep live video working even if microphone is busy on a phone call
    }
    return combined;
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
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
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
