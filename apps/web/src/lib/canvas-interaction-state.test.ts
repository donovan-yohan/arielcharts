// @vitest-environment happy-dom

import { describe, expect, it } from 'vitest';
import { CANVAS_TOOL_SHORTCUTS, coerceCanvasToolForRenderer, getCanvasToolCursor, getCanvasToolShortcut, getCanvasToolShortcutLabel, getCanvasToolShortcutSummary, getMermaidCanvasTool, isOverlayPointerTool, shouldClearCanvasSelectionForPointerTarget } from './canvas-interaction-state';

describe('canvas interaction state', () => {
  it('keeps browser-local tool intent coherent across Mermaid renderers', () => {
    expect(getMermaidCanvasTool('connect', true)).toBe('connect');
    expect(getMermaidCanvasTool('connect', false)).toBe('select');
    expect(getMermaidCanvasTool('select', false)).toBe('select');
    expect(getMermaidCanvasTool('rectangle', true)).toBe('select');
    expect(getMermaidCanvasTool('laser', false)).toBe('laser');
    expect(coerceCanvasToolForRenderer('connect', true)).toBe('connect');
    expect(coerceCanvasToolForRenderer('connect', false)).toBe('select');
  });

  it('resolves the canonical unmodified canvas tool map and rejects typing and modifiers', () => {
    const bindings = {
      v: 'select', h: 'hand', k: 'laser', c: 'connect', t: 'text', p: 'pen',
      e: 'eraser', r: 'rectangle', o: 'ellipse', d: 'diamond', a: 'arrow', l: 'line',
    } as const;
    expect(CANVAS_TOOL_SHORTCUTS).toEqual(bindings);
    for (const [key, tool] of Object.entries(bindings)) {
      expect(getCanvasToolShortcut(key, false)).toBe(tool);
      expect(getCanvasToolShortcut(key.toUpperCase(), false)).toBe(tool);
      expect(getCanvasToolShortcutLabel(tool)).toBe(key.toUpperCase());
      expect(getCanvasToolShortcut(key, true)).toBeNull();
      expect(getCanvasToolShortcut(key, false, true)).toBeNull();
    }
    expect(getCanvasToolShortcut('Escape', false)).toBe('select');
  });

  it('separates canvas, flowchart and overlay bindings without inventing toolbar-only shortcuts', () => {
    expect(getCanvasToolShortcutSummary('canvas').split(' · ').sort()).toEqual(['H Hand', 'K Laser', 'V Select']);
    expect(getCanvasToolShortcutSummary('flowchart')).toBe('C Connect');
    expect(getCanvasToolShortcutSummary('overlay').split(' · ').sort()).toEqual([
      'A Arrow', 'D Diamond', 'E Eraser', 'L Line', 'O Ellipse', 'P Pen', 'R Rectangle', 'T Text',
    ]);
    expect(getCanvasToolShortcutLabel('sticky')).toBe('');
    expect(getCanvasToolShortcutLabel('highlighter')).toBe('');
  });

  it('only places overlay pointer tools over the scene and gives each a cursor', () => {
    expect(isOverlayPointerTool('rectangle')).toBe(true);
    expect(isOverlayPointerTool('laser')).toBe(false);
    expect(isOverlayPointerTool('hand')).toBe(false);
    expect(getCanvasToolCursor('rectangle')).toBe('copy');
    expect(getCanvasToolCursor('eraser')).toBe('cell');
  });

  it('preserves selection for portalled canvas chrome while unrelated outside targets still clear it', () => {
    const canvas = document.createElement('div');
    const canvasChild = document.createElement('button'); canvas.append(canvasChild);
    const toolbar = document.createElement('div'); toolbar.dataset.canvasSelectionPreserving = 'true';
    const toolbarChild = document.createElement('button'); toolbar.append(toolbarChild);
    const outside = document.createElement('button');
    expect(shouldClearCanvasSelectionForPointerTarget(canvasChild, canvas)).toBe(false);
    expect(shouldClearCanvasSelectionForPointerTarget(toolbarChild, canvas)).toBe(false);
    expect(shouldClearCanvasSelectionForPointerTarget(outside, canvas)).toBe(true);
  });
});
