import { WebsocketProvider } from 'y-websocket';
import type * as Y from 'yjs';
import { getWebsocketServerUrl } from './session';

type AwarenessChanges = { added: number[]; updated: number[]; removed: number[] };

export function createSessionProvider(sessionId: string, doc: Y.Doc): WebsocketProvider {
  const provider = new WebsocketProvider(getWebsocketServerUrl(), sessionId, doc, {
    connect: false,
    maxBackoffTime: 2_500,
    resyncInterval: 10_000,
  });

  // y-websocket 2.1 echoes received presence, spending this socket's budget
  // before the server discards foreign entries. Keep its encoder and teardown.
  const { awareness, _awarenessUpdateHandler: publish } = provider;
  const isLocal = (id: number) => id === awareness.clientID;
  awareness.off('update', publish);
  provider._awarenessUpdateHandler = (changes: AwarenessChanges, origin: unknown) => {
    const added = changes.added.filter(isLocal);
    const updated = changes.updated.filter(isLocal);
    const removed = changes.removed.filter(isLocal);
    if (added.length || updated.length || removed.length) publish({ added, updated, removed }, origin);
  };
  awareness.on('update', provider._awarenessUpdateHandler);
  provider.connect();
  return provider;
}