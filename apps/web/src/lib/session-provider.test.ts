import { afterEach, expect, it, vi } from 'vitest';
import { messageAwareness, WebsocketProvider } from 'y-websocket';
import * as Y from 'yjs';
import { createSessionProvider } from './session-provider';

afterEach(() => vi.unstubAllGlobals());

it('receives peer laser updates without echoing them on the local socket', () => {
  vi.stubGlobal('WebSocket', class {
    readonly OPEN = 1;
    readonly readyState = 1;
    send = vi.fn();
    close() {}
  });
  const local = createSessionProvider('testroom', new Y.Doc());
  const peer = new WebsocketProvider(local.serverUrl, local.roomname, new Y.Doc(), { disableBc: true });
  try {
    const sender = peer.ws!;
    const receiver = local.ws!;
    sender.onopen?.(new Event('open'));
    receiver.onopen?.(new Event('open'));
    const sent = vi.mocked(sender.send);
    const replies = vi.mocked(receiver.send);
    replies.mockClear();

    const active = { active: true, point: { x: 100, y: 80 }, sequence: 1 };
    for (const laser of [active, { active: false, sequence: 2 }]) {
      const canvas = { diagram_id: 'main', laser };
      peer.awareness.setLocalState({ canvas });
      receiver.onmessage?.(new MessageEvent('message', { data: sent.mock.lastCall?.[0] }));
      expect(local.awareness.getStates().get(peer.doc.clientID)).toEqual({ canvas });
    }
    peer.awareness.setLocalState(null);
    receiver.onmessage?.(new MessageEvent('message', { data: sent.mock.lastCall?.[0] }));
    expect(local.awareness.getStates().has(peer.doc.clientID)).toBe(false);
    expect(replies).not.toHaveBeenCalled();

    local.awareness.setLocalState({ canvas: { diagram_id: 'main', laser: active } });
    local.awareness.setLocalState(local.awareness.getLocalState());
    local.awareness.setLocalState(null);
    expect(replies.mock.calls.map(([frame]) => frame instanceof Uint8Array && frame[0]))
      .toEqual([messageAwareness, messageAwareness, messageAwareness]);
  } finally {
    for (const provider of [local, peer]) {
      provider.destroy();
      provider.doc.destroy();
    }
  }
});