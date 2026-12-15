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
import type { CameraFacing, LiveStreamSession, StreamMode, SyncMode } from '../types';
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

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const remoteMediaRef = useRef<MediaStream | null>(null);
  const processedOfferRef = useRef<string>('');
  const addedChildIceRef = useRef<Set<string>>(new Set());
  const localIceRef = useRef<string[]>([]);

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

  const attemptMediaPlayback = useCallback(async () => {
    const videoEl = videoRef.current;
    const audioEl = audioRef.current;

    if (videoEl && videoEl.srcObject) {
      videoEl.muted = isMuted;
      try {
        await videoEl.play();
        setNeedsUserPlayGesture(false);
      } catch {
        // Android WebView / Chrome blocks unmuted autoplay: retry muted immediately so live video starts cleanly!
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

  // Attach MediaStream to <video> / <audio>, explicitly invoke .play(), and run live FFT audio meter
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
      setAudioLevel(0);
      setHasVideoFrame(false);
      setNeedsUserPlayGesture(false);
      return;
    }

    void attemptMediaPlayback();
    const stopMeter = startAudioLevelMonitor(remoteStream, setAudioLevel);
    return () => {
      stopMeter();
    };
  }, [remoteStream, streamVersion, isMuted, attemptMediaPlayback]);

  // Clean up RTCPeerConnection when stream ends or component unmounts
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
    setNeedsUserPlayGesture(false);
    setIceState('new');
  }, []);

  useEffect(() => {
    return () => teardownPeer();
  }, [teardownPeer]);

  // WebRTC Parent Receiver: reacts to child's Offer SDP & Child ICE candidates
  useEffect(() => {
    if (!activeStream || activeStream.status === 'ended' || activeStream.status === 'idle') {
      teardownPeer();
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
              'Network relay interrupted on 4G/5G — tap Reconnect Stream below to re-establish.'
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

      // Apply any newly arrived child ICE candidates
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
  }, [activeStream, pairingId, syncMode, teardownPeer]);

  const handleRequestStream = async (mode: StreamMode, overrideFacing?: CameraFacing) => {
    const facingToUse = overrideFacing ?? cameraFacing;
    setBusyMode(mode);
    setStreamError(null);
    teardownPeer();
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
          : `${label} requested — waking ${childLabel} silently and connecting via TURN/WebRTC…`
      );
    } catch (err) {
      setStreamError(err instanceof Error ? err.message : 'Could not start stream request.');
    } finally {
      setBusyMode(null);
    }
  };

  const handleStopStream = async () => {
    teardownPeer();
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
    if (isStreamActive && activeStream?.mode === 'camera') {
      setSwitchingCamera(true);
      try {
        await updateLiveStreamSignaling(syncMode, pairingId, { cameraFacing: nextFacing });
        onStatusToast(
          `Switching ${childLabel} to ${nextFacing === 'environment' ? 'Rear' : 'Front'} camera…`
        );
      } catch {
        setStreamError('Unable to send camera switch command.');
      } finally {
        window.setTimeout(() => setSwitchingCamera(false), 2000);
      }
    } else {
      onStatusToast(
        `Camera set to ${nextFacing === 'environment' ? 'Rear (Environment)' : 'Front (Selfie)'}.`
      );
    }
  };

  const handleSnapshot = () => {
    const video = videoRef.current;
    if (!video || video.videoWidth === 0) return;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const link = document.createElement('a');
    link.download = `kinguard-snapshot-${Date.now()}.png`;
    link.href = canvas.toDataURL('image/png');
    link.click();
    onStatusToast('Live snapshot saved to device.');
  };

  const streamStatusLabel =
    !activeStream || activeStream.status === 'idle' || activeStream.status === 'ended'
      ? 'Ready'
      : hasVideoFrame || (remoteStream && activeStream.mode === 'audio')
      ? 'LIVE STREAMING'
      : activeStream.status === 'requested'
      ? activeStream.mode === 'screen'
        ? 'Waiting for Screen Tap'
        : 'Waking Child Device…'
      : 'Connecting P2P Relay…';

  const hasVideoTrack = Boolean(remoteStream && remoteStream.getVideoTracks().length > 0);
  const showVideoStage = Boolean(remoteStream && activeStream?.mode !== 'audio' && hasVideoTrack);

  return (
    <div className="space-y-4">
      {/* Header + Transparent Safety Compliance Notice */}
      <div className="bg-white rounded-2xl border border-[#E5E9F0] p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Radio
                className={`w-5 h-5 ${
                  activeStream?.status === 'live'
                    ? 'text-[#DC2626] animate-pulse'
                    : 'text-[#0D6E6E]'
                }`}
              />
              <h2 className="text-base sm:text-lg font-bold text-[#111827]">
                Live Screen Mirror, Remote Camera &amp; Surround Audio
              </h2>
            </div>
            <p className="text-xs sm:text-sm text-[#4B5563] mt-1">
              Encrypted WebRTC + 5G TURN relay stream across Wi-Fi or mobile data. Always shows a
              visible <strong className="text-[#111827]">LIVE</strong> indicator on {childLabel} for
              Play Protect safety.
            </p>
          </div>
          <span
            className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-semibold border ${
              hasVideoFrame || (remoteStream && activeStream?.mode === 'audio')
                ? 'bg-[#FEF2F2] text-[#DC2626] border-[#FECACA]'
                : isStreamActive
                ? 'bg-[#FFFBEB] text-[#B45309] border-[#FDE68A]'
                : 'bg-[#F0FDF4] text-[#15803D] border-[#BBF7D0]'
            }`}
          >
            <span
              className={`w-2 h-2 rounded-full ${
                hasVideoFrame || (remoteStream && activeStream?.mode === 'audio')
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
              Check surrounding environment via rear or front lens with audio during safety
              check-ins.
            </p>
          </button>

          <button
            type="button"
            disabled={busyMode !== null}
            onClick={() => void handleRequestStream('audio')}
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
              <span className="text-[11px] font-semibold text-[#B45309]">Low Data</span>
            </div>
            <p className="text-sm font-bold text-[#111827] mt-3">One-Way Surround Audio</p>
            <p className="text-xs text-[#6B7280] mt-1">
              Listen to surroundings with live audio meter bars when child needs quick reassurance.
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

            {hasVideoFrame && activeStream?.mode !== 'audio' && (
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
            {isStreamActive && iceState !== 'new' && (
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
          {showVideoStage ? (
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

              {/* Clean dark connecting overlay while WebRTC decodes first keyframe (NEVER Android's grey play icon!) */}
              {!hasVideoFrame && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-center px-4">
                  <Loader2 className="w-8 h-8 text-[#5EEAD4] animate-spin" />
                  <p className="text-sm font-semibold text-white">
                    Decoding live video stream from {childLabel}…
                  </p>
                  <p className="text-xs text-[#94A3B8]">
                    Negotiating encrypted 4G/5G TURN media channel
                  </p>
                </div>
              )}

              {/* Explicit Tap-to-Start button ONLY if browser/WebView strictly blocks playback */}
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
          ) : remoteStream && activeStream?.mode === 'audio' ? (
            <div className="w-full max-w-md text-center space-y-4 py-6">
              <audio
                ref={audioRef}
                autoPlay
                playsInline
                muted={isMuted}
                onPlaying={() => setNeedsUserPlayGesture(false)}
              />
              <div className="w-16 h-16 rounded-2xl bg-[#0D6E6E]/20 border border-[#14B8A6]/40 text-[#5EEAD4] flex items-center justify-center mx-auto">
                <Mic className="w-8 h-8" />
              </div>
              <div>
                <p className="text-white font-semibold text-sm">
                  One-Way Surround Audio Connected
                </p>
                <p className="text-xs text-[#94A3B8] mt-1">Live Web Audio FFT level monitor</p>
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
                  const h = Math.max(8, Math.round(audioLevel * weight * 0.6 + 8));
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
                  : `Auto-connecting ${
                      activeStream?.mode === 'camera'
                        ? `Remote Camera (${cameraFacing === 'environment' ? 'Rear' : 'Front'})`
                        : 'One-Way Surround Audio'
                    } on ${childLabel}…`}
              </p>
              <p className="text-xs text-[#94A3B8] leading-relaxed">
                {activeStream?.mode === 'screen'
                  ? 'Android requires a 1-tap system confirmation to mirror the screen. Once tapped, encrypted WebRTC video starts immediately.'
                  : 'Waking child device silently (zero ding/vibration) in 2–6 seconds even when minimized or locked, then opening encrypted 4G/5G TURN media channel.'}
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
            Play Protect Transparent Mode: child always sees LIVE indicator &amp; 1-tap Stop
          </span>
          <span className="inline-flex items-center gap-1">
            <CheckCircle2 className="w-3.5 h-3.5 text-[#38BDF8]" />
            {isNative
              ? 'Native Android 24/7 Service + TURN Relay active'
              : 'WebRTC + TURN Relay active · Android APK enables 24/7 locked-phone wake'}
          </span>
        </div>
      </div>
    </div>
  );
};
