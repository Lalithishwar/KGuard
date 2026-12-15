import React, { useEffect, useRef, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  Download,
  Mic,
  Monitor,
  Radio,
  RefreshCw,
  ShieldCheck,
  Square,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { CameraFacing, LiveStreamSession, StreamMode, SyncMode } from '../types';
import {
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
  const [busyMode, setBusyMode] = useState<StreamMode | null>(null);
  const [streamError, setStreamError] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const processedOfferRef = useRef<string>('');
  const addedChildIceRef = useRef<Set<string>>(new Set());
  const localIceRef = useRef<string[]>([]);

  const isNative = isNativeAndroidApk();
  const isStreamActive =
    activeStream !== null &&
    (activeStream.status === 'requested' ||
      activeStream.status === 'connecting' ||
      activeStream.status === 'live');

  // Attach MediaStream to <video> / <audio> and live FFT audio level visualizer
  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.srcObject = remoteStream;
    }
    if (audioRef.current) {
      audioRef.current.srcObject = remoteStream;
    }
    if (!remoteStream) {
      setAudioLevel(0);
      return;
    }
    const stopMeter = startAudioLevelMonitor(remoteStream, setAudioLevel);
    return () => {
      stopMeter();
    };
  }, [remoteStream]);

  // Clean up RTCPeerConnection when stream ends or component unmounts
  const teardownPeer = () => {
    if (pcRef.current) {
      try {
        pcRef.current.ontrack = null;
        pcRef.current.onicecandidate = null;
        pcRef.current.close();
      } catch {
        // Ignore
      }
      pcRef.current = null;
    }
    processedOfferRef.current = '';
    addedChildIceRef.current.clear();
    localIceRef.current = [];
    setRemoteStream(null);
  };

  useEffect(() => {
    return () => teardownPeer();
  }, []);

  // WebRTC Parent Receiver: reacts to child's Offer SDP & Child ICE candidates
  useEffect(() => {
    if (!activeStream || activeStream.status === 'ended' || activeStream.status === 'idle') {
      teardownPeer();
      return;
    }

    if (!isWebRtcSupported()) return;

    const handleSignaling = async () => {
      if (activeStream.offerSdp && activeStream.offerSdp !== processedOfferRef.current) {
        processedOfferRef.current = activeStream.offerSdp;
        teardownPeer();
        processedOfferRef.current = activeStream.offerSdp;

        const pc = createPeerConnection();
        pcRef.current = pc;

        pc.ontrack = (event) => {
          const [firstStream] = event.streams;
          if (firstStream) {
            setRemoteStream(firstStream);
          } else {
            const fallback = new MediaStream([event.track]);
            setRemoteStream(fallback);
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

    handleSignaling();
  }, [activeStream, pairingId, syncMode]);

  const handleRequestStream = async (mode: StreamMode) => {
    setBusyMode(mode);
    setStreamError(null);
    try {
      await requestLiveStream(syncMode, pairingId, mode, cameraFacing);
      const label =
        mode === 'screen'
          ? 'Live Screen Mirror'
          : mode === 'camera'
          ? `Remote Camera (${cameraFacing === 'environment' ? 'Rear' : 'Front'})`
          : 'One-Way Surround Audio';
      onStatusToast(
        mode === 'screen'
          ? `${label} requested. Waiting for ${childLabel} to tap Start Screen Mirror.`
          : `${label} requested — waking ${childLabel} and connecting automatically via one-time permission…`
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
      await updateLiveStreamSignaling(syncMode, pairingId, { cameraFacing: nextFacing }).catch(
        () => {}
      );
      onStatusToast(`Switched camera preference to ${nextFacing === 'environment' ? 'Rear' : 'Front'}.`);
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

  const streamStatusLabel = !activeStream || activeStream.status === 'idle' || activeStream.status === 'ended'
    ? 'Ready'
    : activeStream.status === 'requested'
    ? activeStream.mode === 'screen'
      ? 'Waiting for Screen Tap'
      : 'Auto-Connecting Child…'
    : activeStream.status === 'connecting'
    ? 'Connecting WebRTC P2P...'
    : 'LIVE STREAMING';

  return (
    <div className="space-y-4">
      {/* Header + Transparent Safety Compliance Notice */}
      <div className="bg-white rounded-2xl border border-[#E5E9F0] p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Radio className={`w-5 h-5 ${activeStream?.status === 'live' ? 'text-[#DC2626] animate-pulse' : 'text-[#0D6E6E]'}`} />
              <h2 className="text-base sm:text-lg font-bold text-[#111827]">
                Live Screen Mirror, Remote Camera &amp; Surround Audio
              </h2>
            </div>
            <p className="text-xs sm:text-sm text-[#4B5563] mt-1">
              Encrypted WebRTC peer-to-peer stream across Wi-Fi or 4G/5G networks. Always shows a visible
              <strong className="text-[#111827]"> LIVE</strong> indicator on {childLabel} for Play Protect safety.
            </p>
          </div>
          <span
            className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-semibold border ${
              activeStream?.status === 'live'
                ? 'bg-[#FEF2F2] text-[#DC2626] border-[#FECACA]'
                : isStreamActive
                ? 'bg-[#FFFBEB] text-[#B45309] border-[#FDE68A]'
                : 'bg-[#F0FDF4] text-[#15803D] border-[#BBF7D0]'
            }`}
          >
            <span
              className={`w-2 h-2 rounded-full ${
                activeStream?.status === 'live'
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
            onClick={() => handleRequestStream('screen')}
            className={`text-left p-4 rounded-xl border transition-all ${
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
              View child&apos;s screen live in real time to assist with homework or verify safe browsing.
            </p>
          </button>

          <button
            type="button"
            disabled={busyMode !== null}
            onClick={() => handleRequestStream('camera')}
            className={`text-left p-4 rounded-xl border transition-all ${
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
              Check surrounding environment via rear or front lens with audio during safety check-ins.
            </p>
          </button>

          <button
            type="button"
            disabled={busyMode !== null}
            onClick={() => handleRequestStream('audio')}
            className={`text-left p-4 rounded-xl border transition-all ${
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
              onClick={handleSwitchCamera}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#D1D5DB] bg-white text-xs font-semibold text-[#374151] hover:bg-[#F9FAFB]"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Camera: {cameraFacing === 'environment' ? 'Rear (Environment)' : 'Front (Selfie)'}
            </button>

            <button
              type="button"
              onClick={() => setIsMuted((m) => !m)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#D1D5DB] bg-white text-xs font-semibold text-[#374151] hover:bg-[#F9FAFB]"
            >
              {isMuted ? <VolumeX className="w-3.5 h-3.5 text-[#DC2626]" /> : <Volume2 className="w-3.5 h-3.5 text-[#0D6E6E]" />}
              {isMuted ? 'Audio Muted' : 'Audio On'}
            </button>

            {remoteStream && activeStream?.mode !== 'audio' && (
              <button
                type="button"
                onClick={handleSnapshot}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#D1D5DB] bg-white text-xs font-semibold text-[#374151] hover:bg-[#F9FAFB]"
              >
                <Download className="w-3.5 h-3.5" />
                Save Snapshot
              </button>
            )}
          </div>

          {isStreamActive && (
            <button
              type="button"
              onClick={handleStopStream}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#DC2626] text-white text-xs font-semibold hover:bg-[#B91C1C]"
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
              ? `${activeStream.mode === 'screen' ? 'Screen Mirror' : activeStream.mode === 'camera' ? 'Remote Camera' : 'One-Way Audio'} · ${childLabel}`
              : 'Live Safety Viewer'}
          </span>
          {activeStream?.updatedAtMs ? (
            <span className="text-[#94A3B8]">
              Updated {formatRelativeTime(activeStream.updatedAtMs)}
            </span>
          ) : null}
        </div>

        <div className="relative min-h-[260px] sm:min-h-[320px] flex flex-col items-center justify-center p-4">
          {remoteStream && activeStream?.mode !== 'audio' ? (
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted={isMuted}
              className="w-full max-h-[420px] rounded-xl bg-black object-contain"
            />
          ) : remoteStream && activeStream?.mode === 'audio' ? (
            <div className="w-full max-w-md text-center space-y-4 py-6">
              <audio ref={audioRef} autoPlay muted={isMuted} />
              <div className="w-16 h-16 rounded-2xl bg-[#0D6E6E]/20 border border-[#14B8A6]/40 text-[#5EEAD4] flex items-center justify-center mx-auto">
                <Mic className="w-8 h-8" />
              </div>
              <div>
                <p className="text-white font-semibold text-sm">One-Way Surround Audio Connected</p>
                <p className="text-xs text-[#94A3B8] mt-1">Live Web Audio FFT level monitor</p>
              </div>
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
                  : `Auto-connecting ${activeStream?.mode === 'camera' ? 'Remote Camera' : 'One-Way Surround Audio'} on ${childLabel}…`}
              </p>
              <p className="text-xs text-[#94A3B8] leading-relaxed">
                {activeStream?.mode === 'screen'
                  ? 'Android requires a 1-tap system confirmation to mirror the screen. Once tapped, encrypted WebRTC video starts immediately.'
                  : 'Using one-time Camera & Microphone permission (no child approval tap needed). KinGuard Android APK wakes in 2–6 seconds even when minimized or locked, with a visible LIVE safety banner.'}
              </p>
              {syncMode === 'local' && (
                <p className="text-[11px] text-[#5EEAD4] bg-[#0D6E6E]/20 border border-[#14B8A6]/30 rounded-lg px-3 py-2">
                  Tip: Switch to <strong>Child View</strong> in the header to test auto-connecting and stopping the live stream!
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
                <strong>One-Way Surround Audio</strong> above to send a transparent request to {childLabel}.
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
              ? 'Native Android MediaProjection active'
              : 'WebRTC active now · Android APK enables whole-phone screen mirror'}
          </span>
        </div>
      </div>
    </div>
  );
};
