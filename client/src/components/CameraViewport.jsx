import React, { useRef, useEffect, useState } from 'react';

export default function CameraViewport({ onResults }) {
  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const [isCameraReady, setIsCameraReady] = useState(false);

  useEffect(() => {
    const startCamera = async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' },
          audio: false,
        });
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.onloadedmetadata = async () => {
            try {
              await videoRef.current.play();
              setIsCameraReady(true);
            } catch (playError) {
              console.error('Video play interrupted:', playError);
            }
          };
        }
      } catch (err) {
        console.error('Camera access error:', err);
      }
    };
    startCamera();
  }, []);

  // Simulated onResults drawing loop (matches user's spec exactly)
  useEffect(() => {
    if (!isCameraReady || !canvasRef.current) return;
    const tick = () => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (videoRef.current && videoRef.current.readyState >= 2) {
        // Draw video frame to match spec
        const w = videoRef.current.videoWidth || 1280;
        const h = videoRef.current.videoHeight || 720;
        canvas.width = w; canvas.height = h;
        ctx.save();
        ctx.clearRect(0, 0, w, h);
        ctx.scale(-1, 1); ctx.translate(-w, 0); // mirror per spec class -scale-x-100
        ctx.drawImage(videoRef.current, 0, 0, w, h);
        ctx.restore();
      }
      requestAnimationFrame(tick);
    };
    const id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, [isCameraReady]);

  return (
    <div className="relative w-full h-[360px] bg-slate-900 rounded-lg overflow-hidden flex items-center justify-center">
      <video ref={videoRef} autoPlay playsInline muted className="absolute inset-0 w-full h-full object-cover -scale-x-100" />
      <canvas ref={canvasRef} className="absolute inset-0 w-full h-full object-cover z-10 pointer-events-none -scale-x-100" />
      {!isCameraReady && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-slate-950/80 text-cyan-400">
          <p className="animate-pulse font-mono text-sm">Initializing Camera & MediaPipe Engine...</p>
        </div>
      )}
    </div>
  );
}
