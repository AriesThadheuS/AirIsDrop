export const onResults = (results, canvasRef) => {
  const canvas = canvasRef?.current;
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!results?.image) return;

  canvas.width = results.image.width || 1280;
  canvas.height = results.image.height || 720;
  ctx.save();
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(results.image, 0, 0, canvas.width, canvas.height);

  if (results.multiHandLandmarks && results.multiHandLandmarks.length > 0) {
    import('./mediapipeDraw').then(({ drawConnectors, drawLandmarks, HAND_CONNECTIONS }) => {
      for (const landmarks of results.multiHandLandmarks) {
        drawConnectors(ctx, landmarks, HAND_CONNECTIONS, { color: '#00FFC8', lineWidth: 3 });
        drawLandmarks(ctx, landmarks, { color: '#FF0055', lineWidth: 1, radius: 4 });
      }
    });
  }
  ctx.restore();
};
