export const nowMs = () => performance.now();
export const nextPaint = (callback: FrameRequestCallback) => requestAnimationFrame(callback);
export const cancelPaint = (id: number) => cancelAnimationFrame(id);
