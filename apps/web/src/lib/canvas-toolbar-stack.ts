import type { ViewportRect } from './canvas-viewport';

export interface CanvasToolbarStackGeometry {
  bottom: number;
  right: number;
}

/** Hides bottom controls instead of letting a short unobscured viewport push them outside the canvas. */
export function canShowCanvasControls(
  viewportHeight: number,
  controlsHeight: number,
  inset = 12,
  viewportMeasured = true,
): boolean {
  return !viewportMeasured || viewportHeight >= controlsHeight + (inset * 2);
}

/** Positions a dynamic bottom-control stack inside the currently unobscured canvas viewport. */
export function getCanvasToolbarStackGeometry(
  canvas: { height: number; width: number },
  viewport: ViewportRect,
  inset = 12,
): CanvasToolbarStackGeometry {
  return {
    bottom: Math.max(inset, canvas.height - (viewport.y + viewport.height) + inset),
    right: Math.max(inset, canvas.width - (viewport.x + viewport.width) + inset),
  };
}
