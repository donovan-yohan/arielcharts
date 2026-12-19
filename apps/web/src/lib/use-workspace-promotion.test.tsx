// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { readLocalWorkspaceHandoff } from './local-workspace';
import { getOverlayScene } from './overlay-scene';
import { createRoom, hasAgentSetupHint, type CreatedRoom, type PromotionPurpose } from './room-access-api';
import { useWorkspacePromotion } from './use-workspace-promotion';

const openRoom = vi.fn();
vi.mock('./room-access-api', async (original) => ({ ...await original<typeof import('./room-access-api')>(), createRoom: vi.fn() }));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => { vi.resetAllMocks(); localStorage.clear(); });

function localDoc() {
  const doc = new Y.Doc();
  const diagram = new Y.Map<unknown>();
  diagram.set('name', 'Draft');
  diagram.set('mermaid', new Y.Text('flowchart LR\nA-->B'));
  diagram.set('nodePositions', new Y.Map());
  doc.getMap('diagrams').set('main', diagram);
  doc.getArray('diagramOrder').push(['main']);
  getOverlayScene(doc, 'main', true);
  return doc;
}

async function mount(hasPendingEdits = () => false) {
  const doc = localDoc();
  const root = createRoot(document.createElement('div'));
  let current!: ReturnType<typeof useWorkspacePromotion>;
  function Harness() { current = useWorkspacePromotion(doc, openRoom, hasPendingEdits); return null; }
  await act(async () => root.render(<Harness />));
  return {
    doc, state: () => current,
    async unmount() { await act(async () => root.unmount()); doc.destroy(); },
  };
}

function holdCreation() {
  let resolve!: (room: CreatedRoom) => void;
  const response = new Promise<CreatedRoom>((done) => { resolve = done; });
  vi.mocked(createRoom).mockReturnValueOnce(response);
  return () => resolve({ sessionId: 'abc123de', roomKey: crypto.randomUUID() });
}

it.each(['agent', 'share'] as const)('admits the first %s promotion synchronously and locks both actions through navigation', async (purpose: PromotionPurpose) => {
  const app = await mount();
  const release = holdCreation();
  try {
    await act(async () => {
      const { promote } = app.state();
      const pending = promote(purpose);
      const duplicate = promote(purpose === 'agent' ? 'share' : 'agent');
      release();
      await Promise.all([pending, duplicate]);
      await promote('share');
    });
    expect(vi.mocked(createRoom).mock.calls.length).toBe(1);
    expect(openRoom.mock.calls.length).toBe(1);
    expect(hasAgentSetupHint(new URL(openRoom.mock.calls[0]![0], 'https://charts.test').hash)).toBe(purpose === 'agent');
    expect(readLocalWorkspaceHandoff()).toBe('abc123de');
    expect(app.state().publishing).toBe(true);
  } finally { await app.unmount(); }
});

it('does not navigate or record a handoff for a retired request even if its transport ignores abort', async () => {
  const app = await mount();
  const release = holdCreation();
  let pending!: Promise<void>;
  await act(async () => { pending = app.state().promote('agent'); });
  await vi.waitFor(() => expect(vi.mocked(createRoom).mock.calls.length).toBe(1));
  await app.unmount();
  expect(vi.mocked(createRoom).mock.calls[0]![1]?.aborted).toBe(true);
  release();
  await pending;
  expect(readLocalWorkspaceHandoff()).toBeNull();
  expect(openRoom).not.toHaveBeenCalled();
});

it('keeps editing local if a layout write or composition is still pending at either boundary', async () => {
  let editing = true;
  const app = await mount(() => editing);
  try {
    await act(async () => app.state().promote('share'));
    expect(createRoom).not.toHaveBeenCalled();
    expect(app.state().publishing).toBe(false);
    editing = false;
    const release = holdCreation();
    await act(async () => {
      const promotion = app.state().promote('agent');
      await vi.waitFor(() => expect(createRoom).toHaveBeenCalledOnce());
      editing = true;
      release();
      await promotion;
    });
    expect(app.state().promotionError).toContain('changed while publishing');
    expect(readLocalWorkspaceHandoff()).toBeNull();
    expect(openRoom).not.toHaveBeenCalled();
  } finally { await app.unmount(); }
});

it('drops a failed agent purpose before an ordinary Share retry', async () => {
  const app = await mount();
  try {
    vi.mocked(createRoom).mockRejectedValueOnce(new Error('offline'));
    await act(async () => app.state().promote('agent'));
    expect(app.state().promotionError).toContain('Publishing could not finish');
    expect(app.state().publishing).toBe(false);
    expect(readLocalWorkspaceHandoff()).toBeNull();
    const release = holdCreation();
    release();
    await act(async () => app.state().promote('share'));
    expect(openRoom.mock.calls.length).toBe(1);
    expect(hasAgentSetupHint(new URL(openRoom.mock.calls[0]![0], 'https://charts.test').hash)).toBe(false);
  } finally { await app.unmount(); }
});
