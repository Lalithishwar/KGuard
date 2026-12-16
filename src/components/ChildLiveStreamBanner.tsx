import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, Mic, Monitor, Radio, ShieldCheck, Square, X } from 'lucide-react';
import type { CameraFacing, LiveStreamSession, SyncMode } from '../types';
import {
  acquireCameraVideoTrack,
  acquireChildMediaStream,
  createPeerConnection,
  isWebRtcSupported,
  parseIceCandidate,
  serializeIceCandidate,
  stopMediaStream,
} from '../lib/webrtcStream';
import { endLiveStream, updateLiveStreamSignaling } from '../lib/syncService';
import {
  consumePendingAutoStreamWake,
  getNativePermissionsStatus,
  isNativeAndroidApk,
  requestNativeRuntimePermissions,
  triggerNativeStreamCheck,
} from '../lib/nativeAndroidBridge';

interface ChildLiveStreamBannerProps {
  syncMode: SyncMode;
  pairingId: string;
  parentLabel: string;
  activeStream: LiveStreamSession | null;
  onStatusToast: (msg: string) => void;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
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
  const activeCameraFacingRef = useRef<CameraFacing | ''>('');
  const isSwitchingCameraRef = useRef<boolean>(false);
  const startingRef = useRef<boolean>(false);

  const cleanup = useCallback(() => {
    isSwitchingCameraRef.current = false;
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

  const attachTrackEndGuard = useCallback(
    (track: MediaStreamTrack) => {
      track.onended = () => {
        // Never kill the live session when WE intentionally stop the old track during Rear <-> Front switch!
        if (isSwitchingCameraRef.current) return;
        cleanup();
        endLiveStream(syncMode, pairingId).catch(() => {});
      };
    },
    [cleanup, pairingId, syncMode]
  );

  const startLiveStream = useCallback(
    async (streamReq: LiveStreamSession, isAutoConnect: boolean) => {
      if (startingRef.current) return;
      startingRef.current = true;
      setStarting(true);
      setErrorMsg(null);
      try {
        if (!isWebRtcSupported()) {
          throw new Error('WebRTC live streaming is not supported in this browser.');
        }

        // Retry up to 3x on auto-connect because Samsung Camera2/Audio HAL takes ~600ms after lock-screen wake
        let media: MediaStream | null = null;
        let lastErr: unknown = null;
        const maxAttempts = isAutoConnect && streamReq.mode !== 'screen' ? 3 : 1;
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
          try {
            media = await acquireChildMediaStream(streamReq.mode, streamReq.cameraFacing);
            break;
          } catch (err) {
            lastErr = err;
            if (attempt < maxAttempts) {
              await delay(850);
            }
          }
        }
        if (!media) {
          throw lastErr instanceof Error ? lastErr : new Error('Unable to open camera or mic.');
        }

        streamRef.current = media;
        activeCameraFacingRef.current = streamReq.cameraFacing;

        media.getTracks().forEach((track) => attachTrackEndGuard(track));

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
            ? `Camera/mic temporarily busy or permission needed (${rawMsg}). Tap "Start Live" to retry.`
            : rawMsg
        );
      } finally {
        startingRef.current = false;
        setStarting(false);
      }
    },
    [attachTrackEndGuard, cleanup, onStatusToast, pairingId, parentLabel, syncMode]
  );

  /**
   * Seamless Rear <-> Front lens switch using RTCRtpSender.replaceTrack()!
   * Releases the old Camera2 lens for 250ms so Samsung Galaxy hardware never throws NotReadableError,
   * then swaps the video track live without dropping the WebRTC connection.
   */
  const switchCameraLensLive = useCallback(
    async (targetFacing: CameraFacing) => {
      const pc = pcRef.current;
      const stream = streamRef.current;
      if (!pc || !stream || isSwitchingCameraRef.current) return;

      isSwitchingCameraRef.current = true;
      activeCameraFacingRef.current = targetFacing;

      try {
        const videoSender = pc.getSenders().find((s) => s.track?.kind === 'video');
        const oldVideoTracks = stream.getVideoTracks();
        for (const t of oldVideoTracks) {
          t.onended = null;
          t.stop();
          stream.removeTrack(t);
        }

        // Give Android Camera2 HAL 250ms to release hardware before opening opposite lens
        await delay(260);

        const newVideoTrack = await acquireCameraVideoTrack(targetFacing);
        attachTrackEndGuard(newVideoTrack);
        stream.addTrack(newVideoTrack);

        if (videoSender) {
          await videoSender.replaceTrack(newVideoTrack);
          onStatusToast(
            `Switched live lens to ${targetFacing === 'environment' ? 'Rear' : 'Front'} camera.`
          );
          return;
        }
      } catch {
        // Fallback cleanly to full stream restart with the new facing
      } finally {
        isSwitchingCameraRef.current = false;
      }

      const latest = activeStreamRef.current;
      if (latest && latest.mode === 'camera') {
        cleanup();
        void startLiveStream({ ...latest, cameraFacing: targetFacing }, true);
      }
    },
    [attachTrackEndGuard, cleanup, onStatusToast, startLiveStream]
  );

  const activeStreamRef = useRef<LiveStreamSession | null>(activeStream);
  activeStreamRef.current = activeStream;

  // Consume cold-start native wake flag AND listen for warm native lock-screen wake events
  useEffect(() => {
    const triggerAutoWake = () => {
      const current = activeStreamRef.current;
      if (
        current &&
        (current.status === 'requested' || (current.status === 'connecting' && !current.offerSdp)) &&
        (current.mode === 'camera' || current.mode === 'audio') &&
        !pcRef.current &&
        !startingRef.current
      ) {
        autoAttemptedKeyRef.current = `${current.mode}:${current.requestedByUid}:wake:${Date.now()}`;
        void startLiveStream(current, true);
      }
    };

    if (consumePendingAutoStreamWake()) {
      window.setTimeout(triggerAutoWake, 400);
    }

    window.addEventListener('kinguard-auto-stream-wake', triggerAutoWake);
    return () => window.removeEventListener('kinguard-auto-stream-wake', triggerAutoWake);
  }, [startLiveStream]);

  // Tear down if parent stopped, auto-connect camera/audio, switch lens live, or apply Answer SDP & ICE
  useEffect(() => {
    if (!activeStream || activeStream.status === 'ended' || activeStream.status === 'idle') {
      autoAttemptedKeyRef.current = '';
      activeCameraFacingRef.current = '';
      cleanup();
      return;
    }

    // Inside compiled Android APK, Camera & Audio run 100% natively inside KinGuardForegroundService
    // in the background — WebView only handles WebRTC for Screen Mirror (or non-APK web browsers).
    const handledByNativeBgService =
      isNativeAndroidApk() && (activeStream.mode === 'camera' || activeStream.mode === 'audio');

    if (handledByNativeBgService) {
      cleanup();
      triggerNativeStreamCheck();
      return;
    }

    // Auto-connect Remote Camera & One-Way Audio immediately once one-time browser permission is granted!
    const needsStart =
      (activeStream.status === 'requested' ||
        (activeStream.status === 'connecting' && !activeStream.offerSdp)) &&
      (activeStream.mode === 'camera' || activeStream.mode === 'audio') &&
      !pcRef.current &&
      !startingRef.current;

    const attemptKey = `${activeStream.updatedAtMs}:${activeStream.mode}:${activeStream.cameraFacing}`;
    if (needsStart && autoAttemptedKeyRef.current !== attemptKey) {
      autoAttemptedKeyRef.current = attemptKey;
      activeCameraFacingRef.current = activeStream.cameraFacing;
      void startLiveStream(activeStream, true);
      return;
    }

    // Live Rear <-> Front lens switch (works during BOTH 'connecting' AND 'live'!)
    if (
      activeStream.mode === 'camera' &&
      (activeStream.status === 'live' || activeStream.status === 'connecting') &&
      pcRef.current &&
      !isSwitchingCameraRef.current &&
      activeCameraFacingRef.current &&
      activeCameraFacingRef.current !== activeStream.cameraFacing
    ) {
      void switchCameraLensLive(activeStream.cameraFacing);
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
  }, [activeStream, cleanup, pairingId, startLiveStream, switchCameraLensLive, syncMode]);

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

  const handledByNativeBgService =
    isNativeAndroidApk() && (activeStream.mode === 'camera' || activeStream.mode === 'audio');
  const nativePerms = handledByNativeBgService ? getNativePermissionsStatus() : null;
  const missingNativeMediaPerm = Boolean(
    handledByNativeBgService &&
      nativePerms &&
      ((activeStream.mode === 'camera' && (!nativePerms.camera || !nativePerms.audio)) ||
        (activeStream.mode === 'audio' && !nativePerms.audio))
  );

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
                : handledByNativeBgService
                ? missingNativeMediaPerm
                  ? `One-time ${activeStream.mode === 'camera' ? 'Camera & Mic' : 'Mic'} permission needed`
                  : `Auto-connecting ${modeLabel} in background…`
                : starting
                ? `Connecting ${modeLabel} to ${parentLabel}…`
                : `${parentLabel} requested ${modeLabel}`}
            </p>
            <p className={`text-xs mt-0.5 ${isLive ? 'text-[#B91C1C]' : 'text-[#B45309]'}`}>
              {isLive
                ? 'Transparent Play Protect banner is always visible while live. Tap Stop anytime.'
                : handledByNativeBgService
                ? missingNativeMediaPerm
                  ? 'Grant camera & microphone permission once so future parent safety checks connect automatically.'
                  : 'Running automatically using your one-time permission — no approval tap needed.'
                : activeStream.mode === 'screen'
                ? 'Android requires a quick tap to start encrypted screen mirroring.'
                : 'Auto-connecting using one-time family camera/mic permission with visible LIVE indicator.'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {handledByNativeBgService ? (
            <>
              {missingNativeMediaPerm && (
                <button
                  type="button"
                  onClick={() => {
                    requestNativeRuntimePermissions();
                    onStatusToast('Requested one-time Camera & Microphone permission.');
                    window.setTimeout(() => triggerNativeStreamCheck(), 1500);
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#0D6E6E] text-white text-xs font-semibold hover:bg-[#0A5757] cursor-pointer"
                >
                  <ShieldCheck className="w-4 h-4" />
                  Grant One-Time Permission
                </button>
              )}
              <button
                type="button"
                onClick={() => void handleDeclineOrStop()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#DC2626] text-white text-xs font-bold hover:bg-[#B91C1C] cursor-pointer"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
                Stop Live Stream
              </button>
            </>
          ) : !isLive ? (
            <>
              <button
                type="button"
                disabled={starting}
                onClick={() => void startLiveStream(activeStream, false)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#0D6E6E] text-white text-xs font-semibold hover:bg-[#0A5757] disabled:opacity-50 cursor-pointer"
              >
                <ShieldCheck className="w-4 h-4" />
                {starting
                  ? 'Connecting…'
                  : activeStream.mode === 'screen'
                  ? 'Start Screen Mirror'
                  : 'Start Live'}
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
