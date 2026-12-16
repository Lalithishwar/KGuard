import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  Download,
  Loader2,
  Mic,
  Monitor,
  Play,
  Radio,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Square,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type {
  CameraFacing,
  LiveStreamSession,
  StreamMediaPacket,
  StreamMode,
  SyncMode,
} from '../types';
import {
  TRANSPARENT_VIDEO_POSTER,
  createPeerConnection,
  isWebRtcSupported,
  parseIceCandidate,
  serializeIceCandidate,
  startAudioLevelMonitor,
} from '../lib/webrtcStream';
import {
  endLiveStream,
  requestLiveStream,
  subscribeToStreamMedia,
  updateLiveStreamSignaling,
} from '../lib/syncService';
import { isNativeAndroidApk } from '../lib/nativeAndroidBridge';
import { formatRelativeTime } from '../utils/pairing';

interface ParentLiveMonitorPanelProps {
  syncMode: SyncMode;
  pairingId: string;
  childLabel: string;
  activeStream: LiveStreamSession | null;
  onStatusToast: (msg: string) => void;
}

function base64ToArrayBuffer(b64: string): ArrayBuffer {
  const clean = b64.replace(/\s+/g, '');
  const bin = window.atob(clean);
  const len = bin.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes.buffer;
}

export const ParentLiveMonitorPanel: React.FC<ParentLiveMonitorPanelProps> = ({
  syncMode,
  pairingId,
  childLabel,
  activeStream,
  onStatusToast,
}) => {
  const [cameraFacing, setCameraFacing] = useState<CameraFacing>('environment');
  const [isMuted, setIsMuted] = useState(false);
  const [audioLevel, setAudioLevel] = useState(0);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [streamVersion, setStreamVersion] = useState(0);
  const [hasVideoFrame, setHasVideoFrame] = useState(false);
  const [needsUserPlayGesture, setNeedsUserPlayGesture] = useState(false);
  const [iceState, setIceState] = useState<string>('new');
  const [busyMode, setBusyMode] = useState<StreamMode | null>(null);
  const [switchingCamera, setSwitchingCamera] = useState(false);
  const [streamError, setStreamError] = useState<string | null>(null);

  // Rolling native background media relay (Camera2 JPEG frames + 16kHz WAV audio chunks)
  const [nativeMedia, setNativeMedia] = useState<
    Partial<Record<'video' | 'audio', StreamMediaPacket>>
  >({});

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const nativeImgRef = useRef<HTMLImageElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const remoteMediaRef = useRef<MediaStream | null>(null);
  const processedOfferRef = useRef<string>('');
  const addedChildIceRef = useRef<Set<string>>(new Set());
  const localIceRef = useRef<string[]>([]);

  // Web Audio playback queue for native background WAV chunks
  const nativeAudioCtxRef = useRef<AudioContext | null>(null);
  const nativeGainRef = useRef<GainNode | null>(null);
  const nativeAnalyserRef = useRef<AnalyserNode | null>(null);
  const nextAudioTimeRef = useRef<number>(0);
  const lastAudioSeqRef = useRef<number>(0);
  const audioMeterRafRef = useRef<number | null>(null);

  const isNative = isNativeAndroidApk();
  const isStreamActive =
    activeStream !== null &&
    (activeStream.status === 'requested' ||
      activeStream.status === 'connecting' ||
      activeStream.status === 'live');

  // Keep cameraFacing button synced with active session lens
  useEffect(() => {
    if (activeStream?.cameraFacing && isStreamActive) {
      setCameraFacing(activeStream.cameraFacing);
    }
  }, [activeStream?.cameraFacing, isStreamActive]);

  // Subscribe to rolling native background Camera/Audio packets
  useEffect(() => {
    if (!pairingId) return;
    return subscribeToStreamMedia(syncMode, pairingId, setNativeMedia);
  }, [syncMode, pairingId]);

  const stopNativeAudioEngine = useCallback(() => {
    if (audioMeterRafRef.current !== null) {
      window.cancelAnimationFrame(audioMeterRafRef.current);
      audioMeterRafRef.current = null;
    }
    nextAudioTimeRef.current = 0;
    lastAudioSeqRef.current = 0;
    if (nativeAudioCtxRef.current) {
      nativeAudioCtxRef.current.close().catch(() => {});
      nativeAudioCtxRef.current = null;
    }
    nativeGainRef.current = null;
    nativeAnalyserRef.current = null;
  }, []);

  const ensureNativeAudioEngine = useCallback((): AudioContext | null => {
    if (typeof window === 'undefined') return null;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;

    let ctx = nativeAudioCtxRef.current;
    if (!ctx || ctx.state === 'closed') {
      ctx = new AudioCtx();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 64;
      const gain = ctx.createGain();
      gain.gain.value = isMuted ? 0 : 1.35;
      analyser.connect(gain);
      gain.connect(ctx.destination);

      nativeAudioCtxRef.current = ctx;
      nativeAnalyserRef.current = analyser;
      nativeGainRef.current = gain;

      const bins = new Uint8Array(analyser.frequencyBinCount);
      const tick = () => {
        if (!nativeAnalyserRef.current) return;
        nativeAnalyserRef.current.getByteFrequencyData(bins);
        const avg = bins.reduce((sum, v) => sum + v, 0) / Math.max(1, bins.length);
        setAudioLevel(Math.min(100, Math.round((avg / 140) * 100)));
        audioMeterRafRef.current = window.requestAnimationFrame(tick);
      };
      audioMeterRafRef.current = window.requestAnimationFrame(tick);
    } else if (nativeGainRef.current) {
      nativeGainRef.current.gain.value = isMuted ? 0 : 1.35;
    }
    return ctx;
  }, [isMuted]);

  const attemptMediaPlayback = useCallback(async () => {
    const videoEl = videoRef.current;
    const audioEl = audioRef.current;

    if (nativeAudioCtxRef.current && nativeAudioCtxRef.current.state === 'suspended') {
      try {
        await nativeAudioCtxRef.current.resume();
        setNeedsUserPlayGesture(false);
      } catch {
        setNeedsUserPlayGesture(true);
      }
    }

    if (videoEl && videoEl.srcObject) {
      videoEl.muted = isMuted;
      try {
        await videoEl.play();
        setNeedsUserPlayGesture(false);
      } catch {
        try {
          videoEl.muted = true;
          await videoEl.play();
          setIsMuted(true);
          setNeedsUserPlayGesture(false);
        } catch {
          setNeedsUserPlayGesture(true);
        }
      }
    }

    if (audioEl && audioEl.srcObject) {
      audioEl.muted = isMuted;
      try {
        await audioEl.play();
        setNeedsUserPlayGesture(false);
      } catch {
        setNeedsUserPlayGesture(true);
      }
    }
  }, [isMuted]);

  // Play incoming native WAV chunks seamlessly through AudioContext + live FFT meter
  useEffect(() => {
    if (!isStreamActive) {
      stopNativeAudioEngine();
      return;
    }
    const packet = nativeMedia.audio;
    if (!packet || !packet.dataBase64 || packet.sequence <= lastAudioSeqRef.current) {
      return;
    }
    if (activeStream?.mode !== 'audio' && activeStream?.mode !== 'camera') {
      return;
    }

    lastAudioSeqRef.current = packet.sequence;
    const ctx = ensureNativeAudioEngine();
    if (!ctx || !nativeAnalyserRef.current) return;

    if (ctx.state !== 'running') {
      setNeedsUserPlayGesture(true);
      void ctx
        .resume()
        .then(() => {
          if (ctx.state === 'running') {
            setNeedsUserPlayGesture(false);
          }
        })
        .catch(() => {
          setNeedsUserPlayGesture(true);
        });
    }

    let cancelled = false;
    const playChunk = async () => {
      try {
        const buf = base64ToArrayBuffer(packet.dataBase64);
        const audioBuf = await ctx.decodeAudioData(buf);
        if (cancelled || ctx.state === 'closed' || !nativeAnalyserRef.current) return;

        const src = ctx.createBufferSource();
        src.buffer = audioBuf;
        src.connect(nativeAnalyserRef.current);

        const now = ctx.currentTime;
        if (nextAudioTimeRef.current < now - 0.05 || nextAudioTimeRef.current > now + 2.5) {
          nextAudioTimeRef.current = now + 0.05;
        }
        src.start(nextAudioTimeRef.current);
        nextAudioTimeRef.current += audioBuf.duration;
        if (ctx.state === 'running') {
          setNeedsUserPlayGesture(false);
        }
      } catch {
        // Ignore single malformed packet
      }
    };
    void playChunk();

    return () => {
      cancelled = true;
    };
  }, [
    isStreamActive,
    activeStream?.mode,
    nativeMedia.audio,
    ensureNativeAudioEngine,
    stopNativeAudioEngine,
  ]);

  // Auto-resume suspended AudioContext on any tap while a live stream is active
  useEffect(() => {
    if (!isStreamActive || !needsUserPlayGesture) return;
    const unlock = () => {
      void attemptMediaPlayback();
    };
    window.addEventListener('pointerdown', unlock, { passive: true });
    window.addEventListener('touchstart', unlock, { passive: true });
    window.addEventListener('keydown', unlock, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('touchstart', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }, [isStreamActive, needsUserPlayGesture, attemptMediaPlayback]);

  // Update GainNode mute state immediately
  useEffect(() => {
    if (nativeGainRef.current) {
      nativeGainRef.current.gain.value = isMuted ? 0 : 1.35;
    }
  }, [isMuted]);

  // Stop switching spinner cleanly once native video reflects new facing
  useEffect(() => {
    if (nativeMedia.video && nativeMedia.video.cameraFacing === cameraFacing) {
      setSwitchingCamera(false);
    }
  }, [nativeMedia.video, cameraFacing]);

  // Attach WebRTC MediaStream to <video> / <audio>
  useEffect(() => {
    if (videoRef.current) {
      if (videoRef.current.srcObject !== remoteStream) {
        videoRef.current.srcObject = remoteStream;
      }
      videoRef.current.muted = isMuted;
    }
    if (audioRef.current) {
      if (audioRef.current.srcObject !== remoteStream) {
        audioRef.current.srcObject = remoteStream;
      }
      audioRef.current.muted = isMuted;
    }

    if (!remoteStream) {
      setHasVideoFrame(false);
      return;
    }

    void attemptMediaPlayback();
    const stopMeter = startAudioLevelMonitor(remoteStream, setAudioLevel);
    return () => {
      stopMeter();
    };
  }, [remoteStream, streamVersion, isMuted, attemptMediaPlayback]);

  // Clean up RTCPeerConnection + native audio when stream ends or component unmounts
  const teardownPeer = useCallback(() => {
    if (pcRef.current) {
      try {
        pcRef.current.ontrack = null;
        pcRef.current.onicecandidate = null;
        pcRef.current.oniceconnectionstatechange = null;
        pcRef.current.onconnectionstatechange = null;
        pcRef.current.close();
      } catch {
        // Ignore
      }
      pcRef.current = null;
    }
    remoteMediaRef.current = null;
    processedOfferRef.current = '';
    addedChildIceRef.current.clear();
    localIceRef.current = [];
    setRemoteStream(null);
    setHasVideoFrame(false);
    setIceState('new');
  }, []);

  useEffect(() => {
    return () => {
      teardownPeer();
      stopNativeAudioEngine();
    };
  }, [teardownPeer, stopNativeAudioEngine]);

  // WebRTC Parent Receiver (used for Live Screen Mirror & browser-based children)
  useEffect(() => {
    if (!activeStream || activeStream.status === 'ended' || activeStream.status === 'idle') {
      teardownPeer();
      stopNativeAudioEngine();
      setAudioLevel(0);
      setNeedsUserPlayGesture(false);
      return;
    }

    if (!isWebRtcSupported()) return;

    const handleSignaling = async () => {
      if (activeStream.offerSdp && activeStream.offerSdp !== processedOfferRef.current) {
        teardownPeer();
        processedOfferRef.current = activeStream.offerSdp;

        const pc = createPeerConnection();
        pcRef.current = pc;
        const combinedStream = new MediaStream();
        remoteMediaRef.current = combinedStream;

        pc.ontrack = (event) => {
          const targetStream = remoteMediaRef.current ?? new MediaStream();
          remoteMediaRef.current = targetStream;

          if (event.streams && event.streams[0]) {
            for (const t of event.streams[0].getTracks()) {
              if (!targetStream.getTracks().some((existing) => existing.id === t.id)) {
                targetStream.addTrack(t);
              }
            }
          } else if (event.track) {
            if (!targetStream.getTracks().some((existing) => existing.id === event.track.id)) {
              targetStream.addTrack(event.track);
            }
          }

          setRemoteStream(targetStream);
          setStreamVersion((v) => v + 1);
          setSwitchingCamera(false);
        };

        pc.oniceconnectionstatechange = () => {
          setIceState(pc.iceConnectionState);
          if (pc.iceConnectionState === 'failed') {
            setStreamError(
              'WebRTC relay interrupted on 4G/5G — tap Reconnect below to re-establish.'
            );
          } else if (
            pc.iceConnectionState === 'connected' ||
            pc.iceConnectionState === 'completed'
          ) {
            setStreamError(null);
          }
        };

        pc.onicecandidate = (event) => {
          if (!event.candidate) return;
          const serialized = serializeIceCandidate(event.candidate);
          if (localIceRef.current.length < 38) {
            localIceRef.current = [...localIceRef.current, serialized];
            updateLiveStreamSignaling(syncMode, pairingId, {
              parentIceCandidates: localIceRef.current,
            }).catch(() => {});
          }
        };

        try {
          await pc.setRemoteDescription({
            type: 'offer',
            sdp: activeStream.offerSdp,
          });
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          await updateLiveStreamSignaling(syncMode, pairingId, {
            answerSdp: answer.sdp ?? '',
            status: 'connecting',
          });
        } catch (err) {
          setStreamError(
            err instanceof Error ? err.message : 'Unable to negotiate live WebRTC stream.'
          );
        }
      }

      const pc = pcRef.current;
      if (pc && pc.remoteDescription && activeStream.childIceCandidates.length > 0) {
        for (const raw of activeStream.childIceCandidates) {
          if (addedChildIceRef.current.has(raw)) continue;
          const parsed = parseIceCandidate(raw);
          if (parsed) {
            addedChildIceRef.current.add(raw);
            pc.addIceCandidate(parsed).catch(() => {});
          }
        }
      }
    };

    void handleSignaling();
  }, [activeStream, pairingId, syncMode, teardownPeer, stopNativeAudioEngine]);

  const handleRequestStream = async (mode: StreamMode, overrideFacing?: CameraFacing) => {
    const facingToUse = overrideFacing ?? cameraFacing;
    setBusyMode(mode);
    setStreamError(null);
    teardownPeer();
    stopNativeAudioEngine();
    setNativeMedia({});

    // Prime AudioContext synchronously during user tap so Chrome/Android WebView speaker playback is NEVER blocked!
    if (mode === 'audio' || mode === 'camera') {
      const ctx = ensureNativeAudioEngine();
      ctx?.resume().catch(() => {});
    }

    try {
      await requestLiveStream(syncMode, pairingId, mode, facingToUse);
      const label =
        mode === 'screen'
          ? 'Live Screen Mirror'
          : mode === 'camera'
          ? `Remote Camera (${facingToUse === 'environment' ? 'Rear' : 'Front'})`
          : 'One-Way Surround Audio';
      onStatusToast(
        mode === 'screen'
          ? `${label} requested. Waiting for ${childLabel} to tap Start Screen Mirror.`
          : `${label} starting silently in background on ${childLabel}…`
      );
    } catch (err) {
      setStreamError(err instanceof Error ? err.message : 'Could not start stream request.');
    } finally {
      setBusyMode(null);
    }
  };

  const handleStopStream = async () => {
    teardownPeer();
    stopNativeAudioEngine();
    setNativeMedia({});
    try {
      await endLiveStream(syncMode, pairingId);
      onStatusToast('Live safety stream ended.');
    } catch (err) {
      setStreamError(err instanceof Error ? err.message : 'Could not stop stream.');
    }
  };

  const handleSwitchCamera = async () => {
    const nextFacing: CameraFacing = cameraFacing === 'environment' ? 'user' : 'environment';
    setCameraFacing(nextFacing);
    setStreamError(null);
    if (isStreamActive && activeStream?.mode === 'camera') {
      setSwitchingCamera(true);
      try {
        await updateLiveStreamSignaling(syncMode, pairingId, { cameraFacing: nextFacing });
        onStatusToast(
          `Switching ${childLabel} to ${nextFacing === 'environment' ? 'Rear' : 'Front'} camera…`
        );
      } catch (err) {
        setSwitchingCamera(false);
        setStreamError(
          err instanceof Error && err.message
            ? err.message
            : 'Unable to send camera switch command.'
        );
      } finally {
        window.setTimeout(() => setSwitchingCamera(false), 2600);
      }
    } else {
      onStatusToast(
        `Camera set to ${nextFacing === 'environment' ? 'Rear (Environment)' : 'Front (Selfie)'}.`
      );
    }
  };

  const handleSnapshot = () => {
    const canvas = document.createElement('canvas');
    const video = videoRef.current;
    const img = nativeImgRef.current;

    if (video && video.videoWidth > 0) {
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    } else if (img && img.naturalWidth > 0) {
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    } else {
      return;
    }

    const link = document.createElement('a');
    link.download = `kinguard-snapshot-${Date.now()}.png`;
    link.href = canvas.toDataURL('image/png');
    link.click();
    onStatusToast('Live snapshot saved to device.');
  };

  const nativeVideoPacket =
    isStreamActive && activeStream?.mode === 'camera' && nativeMedia.video?.dataBase64
      ? nativeMedia.video
      : undefined;
  const nativeAudioPacket =
    isStreamActive &&
    (activeStream?.mode === 'audio' || activeStream?.mode === 'camera') &&
    nativeMedia.audio?.dataBase64
      ? nativeMedia.audio
      : undefined;

  const isWebRtcConnected = iceState === 'connected' || iceState === 'completed';
  const hasNativeVideo = Boolean(nativeVideoPacket);
  const hasNativeAudio = Boolean(nativeAudioPacket);
  const hasAudioStreamConnected = Boolean(
    hasNativeAudio || (remoteStream && activeStream?.mode === 'audio' && isWebRtcConnected)
  );
  const isActuallyLive = Boolean(hasVideoFrame || hasNativeVideo || hasAudioStreamConnected);

  const streamStatusLabel =
    !activeStream || activeStream.status === 'idle' || activeStream.status === 'ended'
      ? 'Ready'
      : isActuallyLive
      ? 'LIVE STREAMING'
      : activeStream.status === 'requested'
      ? activeStream.mode === 'screen'
        ? 'Waiting for Screen Tap'
        : 'Connecting Silently…'
      : 'Connecting Background Feed…';

  const hasVideoTrack = Boolean(remoteStream && remoteStream.getVideoTracks().length > 0);
  const showWebRtcVideoStage = Boolean(
    remoteStream && activeStream?.mode !== 'audio' && hasVideoTrack
  );
  const showNativeVideoStage = Boolean(
    isStreamActive && activeStream?.mode === 'camera' && nativeVideoPacket && !hasVideoFrame
  );
  const showAudioStage = Boolean(
    isStreamActive &&
      activeStream?.mode === 'audio' &&
      (hasNativeAudio || remoteStream)
  );

  return (
    <div className="space-y-4">
      {/* Header + Transparent Safety Compliance Notice */}
      <div className="bg-white rounded-2xl border border-[#E5E9F0] p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Radio
                className={`w-5 h-5 ${
                  isActuallyLive ? 'text-[#DC2626] animate-pulse' : 'text-[#0D6E6E]'
                }`}
              />
              <h2 className="text-base sm:text-lg font-bold text-[#111827]">
                Live Screen Mirror, Remote Camera &amp; Surround Audio
              </h2>
            </div>
            <p className="text-xs sm:text-sm text-[#4B5563] mt-1">
              Remote Camera &amp; Surround Audio run 100% silently in {childLabel}&rsquo;s background
              without disturbing open apps or locked screens. Shows a quiet{' '}
              <strong className="text-[#111827]">LIVE</strong> notification indicator for Play Protect
              safety.
            </p>
          </div>
          <span
            data-testid="live-stream-status-pill"
            className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-semibold border ${
              isActuallyLive
                ? 'bg-[#FEF2F2] text-[#DC2626] border-[#FECACA]'
                : isStreamActive
                ? 'bg-[#FFFBEB] text-[#B45309] border-[#FDE68A]'
                : 'bg-[#F0FDF4] text-[#15803D] border-[#BBF7D0]'
            }`}
          >
            <span
              className={`w-2 h-2 rounded-full ${
                isActuallyLive
                  ? 'bg-[#DC2626] animate-ping'
                  : isStreamActive
                  ? 'bg-[#D97706]'
                  : 'bg-[#16A34A]'
              }`}
            />
            {streamStatusLabel}
          </span>
        </div>

        {/* 3 Mode Launch Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mt-4">
          <button
            type="button"
            disabled={busyMode !== null}
            onClick={() => void handleRequestStream('screen')}
            className={`text-left p-4 rounded-xl border transition-all cursor-pointer ${
              isStreamActive && activeStream?.mode === 'screen'
                ? 'border-[#0D6E6E] bg-[#F2FAFA] ring-1 ring-[#0D6E6E]'
                : 'border-[#E5E9F0] bg-[#F9FAFB] hover:border-[#0D6E6E]/50 hover:bg-white'
            }`}
          >
            <div className="flex items-center justify-between">
              <div className="w-9 h-9 rounded-lg bg-[#E6F4F4] text-[#0D6E6E] flex items-center justify-center">
                <Monitor className="w-5 h-5" />
              </div>
              <span className="text-[11px] font-semibold text-[#0D6E6E]">WebRTC HD</span>
            </div>
            <p className="text-sm font-bold text-[#111827] mt-3">Live Screen Mirror</p>
            <p className="text-xs text-[#6B7280] mt-1">
              View child&apos;s screen live in real time to assist with homework or verify safe
              browsing.
            </p>
          </button>

          <button
            type="button"
            disabled={busyMode !== null}
            onClick={() => void handleRequestStream('camera')}
            data-testid="start-remote-camera-btn"
            className={`text-left p-4 rounded-xl border transition-all cursor-pointer ${
              isStreamActive && activeStream?.mode === 'camera'
                ? 'border-[#0D6E6E] bg-[#F2FAFA] ring-1 ring-[#0D6E6E]'
                : 'border-[#E5E9F0] bg-[#F9FAFB] hover:border-[#0D6E6E]/50 hover:bg-white'
            }`}
          >
            <div className="flex items-center justify-between">
              <div className="w-9 h-9 rounded-lg bg-[#EFF6FF] text-[#1D4ED8] flex items-center justify-center">
                <Camera className="w-5 h-5" />
              </div>
              <span className="text-[11px] font-semibold text-[#1D4ED8]">
                {cameraFacing === 'environment' ? 'Rear Cam' : 'Front Cam'}
              </span>
            </div>
            <p className="text-sm font-bold text-[#111827] mt-3">Remote Camera Check</p>
            <p className="text-xs text-[#6B7280] mt-1">
              Silent background rear or front lens view with live surround sound even when screen is
              locked.
            </p>
          </button>

          <button
            type="button"
            disabled={busyMode !== null}
            onClick={() => void handleRequestStream('audio')}
            data-testid="start-remote-audio-btn"
            className={`text-left p-4 rounded-xl border transition-all cursor-pointer ${
              isStreamActive && activeStream?.mode === 'audio'
                ? 'border-[#0D6E6E] bg-[#F2FAFA] ring-1 ring-[#0D6E6E]'
                : 'border-[#E5E9F0] bg-[#F9FAFB] hover:border-[#0D6E6E]/50 hover:bg-white'
            }`}
          >
            <div className="flex items-center justify-between">
              <div className="w-9 h-9 rounded-lg bg-[#FEF3C7] text-[#B45309] flex items-center justify-center">
                <Mic className="w-5 h-5" />
              </div>
              <span className="text-[11px] font-semibold text-[#B45309]">Silent Background</span>
            </div>
            <p className="text-sm font-bold text-[#111827] mt-3">One-Way Surround Audio</p>
            <p className="text-xs text-[#6B7280] mt-1">
              Listen to surroundings live over encrypted HTTPS + Web Audio even when phone is asleep.
            </p>
          </button>
        </div>

        {/* Camera Facing + Action Controls */}
        <div className="flex flex-wrap items-center justify-between gap-2 mt-4 pt-3 border-t border-[#F1F5F9]">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={switchingCamera}
              onClick={() => void handleSwitchCamera()}
              data-testid="switch-camera-btn"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#D1D5DB] bg-white text-xs font-semibold text-[#374151] hover:bg-[#F9FAFB] disabled:opacity-60 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${switchingCamera ? 'animate-spin' : ''}`} />
              {switchingCamera
                ? 'Switching Lens…'
                : `Switch Camera · ${cameraFacing === 'environment' ? 'Rear' : 'Front'}`}
            </button>

            <button
              type="button"
              onClick={() => {
                setIsMuted((m) => !m);
                void attemptMediaPlayback();
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#D1D5DB] bg-white text-xs font-semibold text-[#374151] hover:bg-[#F9FAFB] cursor-pointer"
            >
              {isMuted ? (
                <VolumeX className="w-3.5 h-3.5 text-[#DC2626]" />
              ) : (
                <Volume2 className="w-3.5 h-3.5 text-[#0D6E6E]" />
              )}
              {isMuted ? 'Tap to Unmute' : 'Audio On'}
            </button>

            {isStreamActive && activeStream && (
              <button
                type="button"
                disabled={busyMode !== null}
                onClick={() => void handleRequestStream(activeStream.mode, cameraFacing)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#D1D5DB] bg-white text-xs font-semibold text-[#374151] hover:bg-[#F9FAFB] cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Reconnect
              </button>
            )}

            {(hasVideoFrame || hasNativeVideo) && activeStream?.mode !== 'audio' && (
              <button
                type="button"
                onClick={handleSnapshot}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#D1D5DB] bg-white text-xs font-semibold text-[#374151] hover:bg-[#F9FAFB] cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                Save Snapshot
              </button>
            )}
          </div>

          {isStreamActive && (
            <button
              type="button"
              onClick={() => void handleStopStream()}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#DC2626] text-white text-xs font-semibold hover:bg-[#B91C1C] cursor-pointer"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
              Stop Live Stream
            </button>
          )}
        </div>

        {streamError && (
          <div className="mt-3 p-3 rounded-xl bg-[#FEF2F2] border border-[#FECACA] text-xs text-[#B91C1C]">
            {streamError}
          </div>
        )}
      </div>

      {/* Live Video / Audio Stage */}
      <div className="bg-[#0F172A] rounded-2xl border border-[#1E293B] overflow-hidden">
        <div className="px-4 py-2.5 bg-[#1E293B] flex items-center justify-between text-xs text-[#CBD5E1]">
          <span className="font-semibold">
            {activeStream && isStreamActive
              ? `${
                  activeStream.mode === 'screen'
                    ? 'Screen Mirror'
                    : activeStream.mode === 'camera'
                    ? `Remote Camera (${cameraFacing === 'environment' ? 'Rear' : 'Front'})`
                    : 'One-Way Audio'
                } · ${childLabel}`
              : 'Live Safety Viewer'}
          </span>
          <div className="flex items-center gap-2 text-[#94A3B8]">
            {isStreamActive && (hasNativeVideo || hasNativeAudio) && (
              <span className="font-mono text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-[#0F172A] text-[#5EEAD4]">
                BG-RELAY
              </span>
            )}
            {isStreamActive && !hasNativeVideo && !hasNativeAudio && iceState !== 'new' && (
              <span className="font-mono text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-[#0F172A] text-[#5EEAD4]">
                {iceState}
              </span>
            )}
            {activeStream?.updatedAtMs ? (
              <span>Updated {formatRelativeTime(activeStream.updatedAtMs)}</span>
            ) : null}
          </div>
        </div>

        <div className="relative min-h-[260px] sm:min-h-[340px] flex flex-col items-center justify-center p-4">
          {showNativeVideoStage && nativeVideoPacket ? (
            <div className="relative w-full flex flex-col items-center justify-center gap-2">
              <img
                ref={nativeImgRef}
                src={`data:${nativeVideoPacket.mimeType};base64,${nativeVideoPacket.dataBase64}`}
                alt={`Live ${nativeVideoPacket.cameraFacing} camera from ${childLabel}`}
                className="w-full max-h-[440px] rounded-xl bg-black object-contain"
              />
              {needsUserPlayGesture && (
                <button
                  type="button"
                  onClick={() => void attemptMediaPlayback()}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#0D6E6E] text-white text-xs font-bold hover:bg-[#0B5A5A] cursor-pointer"
                >
                  <Volume2 className="w-4 h-4" />
                  Tap to Enable Speaker Audio
                </button>
              )}
            </div>
          ) : showWebRtcVideoStage ? (
            <div className="relative w-full flex items-center justify-center">
              <video
                ref={videoRef}
                autoPlay
                playsInline
                muted={isMuted}
                poster={TRANSPARENT_VIDEO_POSTER}
                onLoadedData={() => setHasVideoFrame(true)}
                onPlaying={() => {
                  setHasVideoFrame(true);
                  setNeedsUserPlayGesture(false);
                }}
                onResize={() => {
                  if ((videoRef.current?.videoWidth ?? 0) > 0) {
                    setHasVideoFrame(true);
                  }
                }}
                className={`w-full max-h-[440px] rounded-xl bg-black object-contain transition-opacity duration-200 ${
                  hasVideoFrame ? 'opacity-100' : 'opacity-0'
                }`}
              />

              {!hasVideoFrame && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-center px-4">
                  <Loader2 className="w-8 h-8 text-[#5EEAD4] animate-spin" />
                  <p className="text-sm font-semibold text-white">
                    Connecting live video stream from {childLabel}…
                  </p>
                  <p className="text-xs text-[#94A3B8]">
                    Negotiating encrypted media channel
                  </p>
                </div>
              )}

              {needsUserPlayGesture && (
                <button
                  type="button"
                  onClick={() => void attemptMediaPlayback()}
                  className="absolute inset-0 m-auto h-12 w-fit px-5 rounded-xl bg-[#0D6E6E] text-white text-sm font-bold shadow-lg flex items-center gap-2 hover:bg-[#0B5A5A] cursor-pointer"
                >
                  <Play className="w-4 h-4 fill-current" />
                  Tap to Play Live Video
                </button>
              )}
            </div>
          ) : showAudioStage ? (
            <div className="w-full max-w-md text-center space-y-4 py-6">
              {remoteStream && (
                <audio
                  ref={audioRef}
                  autoPlay
                  playsInline
                  muted={isMuted}
                  onPlaying={() => setNeedsUserPlayGesture(false)}
                />
              )}
              <div className="w-16 h-16 rounded-2xl bg-[#0D6E6E]/20 border border-[#14B8A6]/40 text-[#5EEAD4] flex items-center justify-center mx-auto">
                <Mic className="w-8 h-8" />
              </div>
              <div>
                <p className="text-white font-semibold text-sm">
                  {hasAudioStreamConnected
                    ? 'One-Way Surround Audio Connected'
                    : 'Connecting One-Way Audio in Background…'}
                </p>
                <p className="text-xs text-[#94A3B8] mt-1">
                  {hasAudioStreamConnected
                    ? isMuted
                      ? 'Audio muted — tap Unmute above to listen'
                      : 'Live Web Audio FFT level monitor active'
                    : 'Waiting for first live audio packet from child microphone…'}
                </p>
              </div>
              {needsUserPlayGesture && (
                <button
                  type="button"
                  onClick={() => void attemptMediaPlayback()}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#0D6E6E] text-white text-xs font-bold hover:bg-[#0B5A5A] cursor-pointer"
                >
                  <Volume2 className="w-4 h-4" />
                  Tap to Enable Speaker Audio
                </button>
              )}
              <div className="flex items-end justify-center gap-1.5 h-16 px-4">
                {Array.from({ length: 16 }).map((_, idx) => {
                  const weight = Math.sin(((idx + 1) / 16) * Math.PI);
                  const h = hasAudioStreamConnected
                    ? Math.max(8, Math.round(audioLevel * weight * 0.65 + 8))
                    : 8;
                  return (
                    <div
                      key={idx}
                      style={{ height: `${h}px` }}
                      className="w-2.5 rounded-full bg-gradient-to-t from-[#0D6E6E] to-[#5EEAD4] transition-all duration-75"
                    />
                  );
                })}
              </div>
            </div>
          ) : isStreamActive ? (
            <div className="text-center max-w-md space-y-3 py-6">
              <div className="w-12 h-12 rounded-2xl bg-[#F59E0B]/15 border border-[#F59E0B]/40 text-[#FBBF24] flex items-center justify-center mx-auto">
                <Radio className="w-6 h-6 animate-pulse" />
              </div>
              <p className="text-white font-semibold text-sm">
                {activeStream?.mode === 'screen'
                  ? `Waiting for ${childLabel} to confirm Android Screen Mirror`
                  : `Connecting ${
                      activeStream?.mode === 'camera'
                        ? `Remote Camera (${cameraFacing === 'environment' ? 'Rear' : 'Front'})`
                        : 'One-Way Surround Audio'
                    } silently in background…`}
              </p>
              <p className="text-xs text-[#94A3B8] leading-relaxed">
                {activeStream?.mode === 'screen'
                  ? 'Android requires a 1-tap system confirmation to mirror the screen. Once tapped, encrypted WebRTC video starts immediately.'
                  : 'Running Camera2 / AudioRecord inside the 24/7 background service in 2–5 seconds without turning on the child screen or interrupting open apps.'}
              </p>
              {syncMode === 'local' && (
                <p className="text-[11px] text-[#5EEAD4] bg-[#0D6E6E]/20 border border-[#14B8A6]/30 rounded-lg px-3 py-2">
                  Tip: Switch to <strong>Child View</strong> in the header to test auto-connecting
                  and stopping the live stream!
                </p>
              )}
            </div>
          ) : (
            <div className="text-center max-w-md space-y-3 py-6">
              <div className="w-12 h-12 rounded-2xl bg-[#1E293B] border border-[#334155] text-[#94A3B8] flex items-center justify-center mx-auto">
                <Monitor className="w-6 h-6" />
              </div>
              <p className="text-white font-semibold text-sm">No Active Live Stream</p>
              <p className="text-xs text-[#94A3B8]">
                Select <strong>Live Screen Mirror</strong>, <strong>Remote Camera Check</strong>, or{' '}
                <strong>One-Way Surround Audio</strong> above to send a transparent request to{' '}
                {childLabel}.
              </p>
            </div>
          )}
        </div>

        {/* Bottom Play Protect & Native APK bar */}
        <div className="px-4 py-2.5 bg-[#0B1120] border-t border-[#1E293B] flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#94A3B8]">
          <span className="inline-flex items-center gap-1.5 text-[#5EEAD4]">
            <ShieldCheck className="w-3.5 h-3.5" />
            Play Protect Transparent Mode: child sees quiet LIVE notification &amp; 1-tap Stop
          </span>
          <span className="inline-flex items-center gap-1">
            <CheckCircle2 className="w-3.5 h-3.5 text-[#38BDF8]" />
            {isNative
              ? 'Native Android Silent Background Media + TURN Relay active'
              : 'Silent Background Media + TURN Relay active'}
          </span>
        </div>
      </div>
    </div>
  );
};
