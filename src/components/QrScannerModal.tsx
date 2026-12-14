import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import jsQR from 'jsqr';
import { Camera, ImageUp, QrCode, X } from 'lucide-react';
import { parsePairingQrPayload, type ParsedQrPairing } from '../utils/qrPairing';

interface QrScannerModalProps {
  onScanned: (payload: ParsedQrPairing) => void;
  onClose: () => void;
}

export const QrScannerModal: React.FC<QrScannerModalProps> = ({ onScanned, onClose }) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scannedOnceRef = useRef(false);

  const [cameraStatus, setCameraStatus] = useState<'starting' | 'active' | 'error'>('starting');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    const stopStream = () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
      }
    };

    const scanFrame = () => {
      if (cancelled || scannedOnceRef.current) return;
      const video = videoRef.current;
      const canvas = canvasRef.current;
      if (video && canvas && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (ctx) {
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const code = jsQR(imageData.data, imageData.width, imageData.height, {
            inversionAttempts: 'attemptBoth',
          });
          if (code?.data) {
            const parsed = parsePairingQrPayload(code.data);
            if (parsed) {
              scannedOnceRef.current = true;
              stopStream();
              onScanned(parsed);
              return;
            }
            setErrorMsg('QR detected, but it is not a KinGuard Parent pairing QR code.');
          }
        }
      }
      rafRef.current = requestAnimationFrame(scanFrame);
    };

    const startCamera = async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraStatus('error');
        setErrorMsg(
          'Live camera is unavailable in this browser. Use "Scan from Screenshot / Photo" below instead.'
        );
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
        setCameraStatus('active');
        rafRef.current = requestAnimationFrame(scanFrame);
      } catch (err) {
        if (cancelled) return;
        setCameraStatus('error');
        const name = (err as { name?: string })?.name ?? '';
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
          setErrorMsg(
            'Camera permission was denied. Allow camera access or upload a photo/screenshot of the Parent QR code below.'
          );
        } else {
          setErrorMsg(
            'Could not access the rear camera on this device. You can upload a photo/screenshot of the Parent QR code below.'
          );
        }
      }
    };

    void startCamera();

    return () => {
      cancelled = true;
      stopStream();
    };
  }, [onScanned]);

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg(null);
    try {
      const bitmap = await createImageBitmap(file);
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        setErrorMsg('Could not read the selected image.');
        return;
      }
      ctx.drawImage(bitmap, 0, 0);
      const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const decoded = jsQR(imgData.data, imgData.width, imgData.height);
      if (!decoded?.data) {
        setErrorMsg('No QR code found in that image. Make sure the full QR square is clearly visible.');
        return;
      }
      const parsed = parsePairingQrPayload(decoded.data);
      if (!parsed) {
        setErrorMsg('That QR code is not a valid KinGuard Parent pairing QR code.');
        return;
      }
      onScanned(parsed);
    } catch {
      setErrorMsg('Unable to decode that image file. Try taking a clearer photo of the QR code.');
    } finally {
      e.target.value = '';
    }
  };

  if (typeof document === 'undefined') return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="qr-scanner-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 overflow-y-auto"
    >
      <div className="w-full max-w-md rounded-2xl bg-white border border-[#E5E9F0] p-5 sm:p-6 shadow-2xl space-y-4 my-auto">
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-0.5">
            <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0D6E6E]">
              <QrCode className="w-4 h-4" />
              <span>Instant QR Pairing</span>
            </div>
            <h2 id="qr-scanner-modal-title" className="text-lg font-bold text-[#111827]">
              Scan Parent QR Code
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close QR scanner"
            className="min-h-[36px] min-w-[36px] rounded-lg border border-[#E5E9F0] flex items-center justify-center text-[#4B5563] hover:bg-[#F3F4F6] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Camera viewfinder */}
        <div className="relative rounded-xl overflow-hidden bg-[#111827] aspect-square flex items-center justify-center">
          <video
            ref={videoRef}
            playsInline
            muted
            className={`w-full h-full object-cover ${cameraStatus === 'active' ? 'opacity-100' : 'opacity-0'}`}
          />
          <canvas ref={canvasRef} className="hidden" />

          {cameraStatus === 'active' && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <div className="w-56 h-56 rounded-2xl border-2 border-white/90 shadow-[0_0_0_9999px_rgba(0,0,0,0.35)]" />
            </div>
          )}

          {cameraStatus === 'starting' && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-white/90 text-xs px-6 text-center">
              <Camera className="w-7 h-7 animate-pulse" />
              <span>Starting rear camera…</span>
            </div>
          )}

          {cameraStatus === 'error' && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-white/90 text-xs px-6 text-center">
              <Camera className="w-7 h-7 text-amber-300" />
              <span>Camera unavailable — upload a QR photo or screenshot below</span>
            </div>
          )}
        </div>

        {errorMsg && (
          <div
            role="alert"
            className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900"
          >
            {errorMsg}
          </div>
        )}

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            onChange={(e) => void handleImageUpload(e)}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="flex-1 min-h-[42px] px-4 py-2 rounded-xl border border-[#D1D5DB] bg-white text-xs font-semibold text-[#111827] hover:bg-[#F3F4F6] inline-flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <ImageUp className="w-4 h-4 text-[#0D6E6E]" />
            Scan from Screenshot / Photo
          </button>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[42px] px-4 py-2 rounded-xl bg-[#F3F4F6] text-xs font-semibold text-[#374151] hover:bg-[#E5E7EB] cursor-pointer"
          >
            Enter Manually
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
};
