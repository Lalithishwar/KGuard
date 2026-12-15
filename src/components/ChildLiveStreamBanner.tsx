import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, Mic, Monitor, Radio, ShieldCheck, Square, X } from 'lucide-react';
import type { LiveStreamSession, SyncMode } from '../types';
import {
  acquireChildMediaStream,
  createPeerConnection,
  isWebRtcSupported,
  parseIceCandidate,
  serializeIceCandidate,
  stopMediaStream,
} from '../lib/webrtcStream';
import { endLiveStream, updateLiveStreamSignaling } from '../lib/syncService';

interface ChildLiveStreamBannerProps {
  syncMode: SyncMode;
  pairingId: string;
  parentLabel: string;
  activeStream: LiveStreamSession | null;
  onStatusToast: (msg: string) => void;
}

export const ChildLiveStreamBanner: React.FC<ChildLiveStreamBannerProps> = ({
  syncMode,
  pairingId,
  parentLabel,
  activeStream,
  onStatusToast,
}) => {
  const [starting, setStarting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isStreamingLocally, setIsStreamingLocally] = useState(false);

  const pcRef = useRef<RTCPeerConnection | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const processedAnswerRef = useRef<string>('');
  const addedParentIceRef = useRef<Set<string>>(new Set());
  const localIceRef = useRef<string[]>([]);
  const autoAttemptedKeyRef = useRef<string>('');

  const cleanup = useCallback(() => {
    stopMediaStream(streamRef.current);
    streamRef.current = null;
    if (pcRef.current) {
      try {
        pcRef.current.onicecandidate = null;
        pcRef.current.close();
      } catch {
        // Ignore
      }
      pcRef.current = null;
    }
    processedAnswerRef.current = '';
    addedParentIceRef.current.clear();
    localIceRef.current = [];
    setIsStreamingLocally(false);
  }, []);

  useEffect(() => {
    return () => cleanup();
  }, [cleanup]);

  const startLiveStream = useCallback(
    async (streamReq: LiveStreamSession, isAutoConnect: boolean) => {
      setStarting(true);
      setErrorMsg(null);
      try {
        if (!isWebRtcSupported()) {
          throw new Error('WebRTC live streaming is not supported in this browser.');
        }

        const media = await acquireChildMediaStream(streamReq.mode, streamReq.cameraFacing);
        streamRef.current = media;

        // Automatically stop stream if user clicks OS/browser "Stop sharing" button
        media.getTracks().forEach((track) => {
          track.onended = () => {
            cleanup();
            endLiveStream(syncMode, pairingId).catch(() => {});
          };
        });

        const pc = createPeerConnection();
        pcRef.current = pc;
        media.getTracks().forEach((track) => pc.addTrack(track, media));

        pc.onicecandidate = (event) => {
          if (!event.candidate) return;
          const serialized = serializeIceCandidate(event.candidate);
          if (localIceRef.current.length < 38) {
            localIceRef.current = [...localIceRef.current, serialized];
            updateLiveStreamSignaling(syncMode, pairingId, {
              childIceCandidates: localIceRef.current,
            }).catch(() => {});
          }
        };

        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);

        await updateLiveStreamSignaling(syncMode, pairingId, {
          status: 'live',
          offerSdp: offer.sdp ?? '',
          childIceCandidates: localIceRef.current,
        });

        setIsStreamingLocally(true);
        const label =
          streamReq.mode === 'screen'
            ? 'Live Screen Mirror'
            : streamReq.mode === 'camera'
            ? `Remote Camera (${streamReq.cameraFacing === 'environment' ? 'Rear' : 'Front'})`
            : 'One-Way Surround Audio';
        onStatusToast(`${label} is now LIVE and visible to ${parentLabel}.`);
      } catch (err) {
        cleanup();
        const rawMsg = err instanceof Error ? err.message : 'Unable to start live stream.';
        setErrorMsg(
          isAutoConnect
            ? `One-time camera/mic permission needed on this device (${rawMsg}). Tap "Start Live" to allow once.`
            : rawMsg
        );
      } finally {
        setStarting(false);
      }
    },
    [cleanup, onStatusToast, pairingId, parentLabel, syncMode]
  );

  const activeStreamRef = useRef<LiveStreamSession | null>(activeStream);
  activeStreamRef.current = activeStream;
  const activeCameraFacingRef = useRef<string>('');

  // Re-trigger immediate auto-connect whenever KinGuardForegroundService wakes MainActivity
  useEffect(() => {
    const onNativeWake = () => {
      const current = activeStreamRef.current;
      if (
        current &&
        current.status === 'requested' &&
        (current.mode === 'camera' || current.mode === 'audio') &&
        !pcRef.current
      ) {
        autoAttemptedKeyRef.current = `${current.updatedAtMs}:${current.mode}:${current.cameraFacing}:wake`;
        void startLiveStream(current, true);
      }
    };
    window.addEventListener('kinguard-auto-stream-wake', onNativeWake);
    return () => window.removeEventListener('kinguard-auto-stream-wake', onNativeWake);
  }, [startLiveStream]);

  // Tear down if parent stopped the stream, auto-connect camera/audio on one-time setup, or apply Answer SDP & ICE
  useEffect(() => {
    if (!activeStream || activeStream.status === 'ended' || activeStream.status === 'idle') {
      autoAttemptedKeyRef.current = '';
      activeCameraFacingRef.current = '';
      cleanup();
      return;
    }

    // Auto-connect Remote Camera & One-Way Audio immediately once one-time Android/browser permission is granted!
    // (Screen Mirror still requires a 1-tap OS consent dialog per Android MediaProjection / getDisplayMedia security.)
    const attemptKey = `${activeStream.updatedAtMs}:${activeStream.mode}:${activeStream.cameraFacing}`;
    if (
      activeStream.status === 'requested' &&
      (activeStream.mode === 'camera' || activeStream.mode === 'audio') &&
      !pcRef.current &&
      autoAttemptedKeyRef.current !== attemptKey
    ) {
      autoAttemptedKeyRef.current = attemptKey;
      activeCameraFacingRef.current = activeStream.cameraFacing;
      void startLiveStream(activeStream, true);
      return;
    }

    // If parent flipped Rear <-> Front camera while live, seamlessly reconnect with the new lens
    if (
      activeStream.mode === 'camera' &&
      activeStream.status === 'live' &&
      pcRef.current &&
      activeCameraFacingRef.current &&
      activeCameraFacingRef.current !== activeStream.cameraFacing
    ) {
      activeCameraFacingRef.current = activeStream.cameraFacing;
      cleanup();
      void startLiveStream(activeStream, true);
      return;
    }

    const pc = pcRef.current;
    if (!pc) return;

    const applyRemote = async () => {
      if (activeStream.answerSdp && activeStream.answerSdp !== processedAnswerRef.current) {
        processedAnswerRef.current = activeStream.answerSdp;
        try {
          await pc.setRemoteDescription({
            type: 'answer',
            sdp: activeStream.answerSdp,
          });
          await updateLiveStreamSignaling(syncMode, pairingId, { status: 'live' });
        } catch {
          // Ignore duplicate remote description errors
        }
      }

      if (pc.remoteDescription && activeStream.parentIceCandidates.length > 0) {
        for (const raw of activeStream.parentIceCandidates) {
          if (addedParentIceRef.current.has(raw)) continue;
          const parsed = parseIceCandidate(raw);
          if (parsed) {
            addedParentIceRef.current.add(raw);
            pc.addIceCandidate(parsed).catch(() => {});
          }
        }
      }
    };

    void applyRemote();
  }, [activeStream, cleanup, pairingId, startLiveStream, syncMode]);

  if (!activeStream || activeStream.status === 'idle' || activeStream.status === 'ended') {
    return null;
  }

  const modeLabel =
    activeStream.mode === 'screen'
      ? 'Live Screen Mirror'
      : activeStream.mode === 'camera'
      ? `Remote Camera (${activeStream.cameraFacing === 'environment' ? 'Rear' : 'Front'})`
      : 'One-Way Surround Audio';

  const ModeIcon =
    activeStream.mode === 'screen' ? Monitor : activeStream.mode === 'camera' ? Camera : Mic;

  const handleDeclineOrStop = async () => {
    cleanup();
    await endLiveStream(syncMode, pairingId).catch(() => {});
    onStatusToast('Live stream stopped.');
  };

  const isLive = isStreamingLocally || activeStream.status === 'live';

  return (
    <div
      data-testid="child-live-stream-banner"
      className={`rounded-2xl border p-4 space-y-3 ${
        isLive ? 'bg-[#FEF2F2] border-[#FECACA]' : 'bg-[#FFFBEB] border-[#FDE68A]'
      }`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div
            className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
              isLive ? 'bg-[#DC2626] text-white' : 'bg-[#D97706] text-white'
            }`}
          >
            {isLive ? <Radio className="w-5 h-5 animate-pulse" /> : <ModeIcon className="w-5 h-5" />}
          </div>
          <div>
            <p className={`text-sm font-bold ${isLive ? 'text-[#991B1B]' : 'text-[#92400E]'}`}>
              {isLive
                ? `LIVE: Sharing ${modeLabel} with ${parentLabel}`
                : starting
                ? `Connecting ${modeLabel} to ${parentLabel}…`
                : `${parentLabel} requested ${modeLabel}`}
            </p>
            <p className={`text-xs mt-0.5 ${isLive ? 'text-[#B91C1C]' : 'text-[#B45309]'}`}>
              {isLive
                ? 'Transparent Play Protect banner is always visible while live. Tap Stop anytime.'
                : activeStream.mode === 'screen'
                ? 'Android requires a quick tap to start encrypted screen mirroring.'
                : 'Auto-connecting using one-time family camera/mic permission with visible LIVE indicator.'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {!isLive ? (
            <>
              <button
                type="button"
                disabled={starting}
                onClick={() => void startLiveStream(activeStream, false)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#0D6E6E] text-white text-xs font-semibold hover:bg-[#0A5757] disabled:opacity-50 cursor-pointer"
              >
                <ShieldCheck className="w-4 h-4" />
                {starting ? 'Connecting…' : 'Start Live'}
              </button>
              <button
                type="button"
                onClick={() => void handleDeclineOrStop()}
                className="inline-flex items-center gap-1 px-3 py-2 rounded-xl border border-[#D1D5DB] bg-white text-xs font-semibold text-[#374151] hover:bg-[#F9FAFB] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
                Dismiss
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => void handleDeclineOrStop()}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#DC2626] text-white text-xs font-bold hover:bg-[#B91C1C] cursor-pointer"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
              Stop Live Stream
            </button>
          )}
        </div>
      </div>

      {errorMsg && (
        <p className="text-xs text-[#B91C1C] bg-white/80 rounded-lg px-3 py-2 border border-[#FECACA]">
          {errorMsg}
        </p>
      )}
    </div>
  );
};
