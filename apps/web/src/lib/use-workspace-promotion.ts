import { useLayoutEffect, useRef, useState } from 'react';
import type { Doc } from 'yjs';
import { completeLocalWorkspacePromotion, publishLocalWorkspace } from './local-workspace';
import { createRoom, getRoomPromotionPath, type PromotionPurpose } from './room-access-api';

type Promotion = { status: 'idle' } | { status: 'publishing' } | { status: 'error'; message: string };

export function useWorkspacePromotion(
  localDoc: Doc | null,
  openRoom: ((path: string) => void) | undefined,
  hasPendingEdits: () => boolean,
) {
  const activeRequest = useRef<AbortController | null>(null);
  const [state, setState] = useState<Promotion>({ status: 'idle' });

  useLayoutEffect(() => {
    setState({ status: 'idle' });
    return () => {
      activeRequest.current?.abort();
      activeRequest.current = null;
    };
  }, [localDoc]);

  const promote = async (purpose: PromotionPurpose) => {
    if (!localDoc || !openRoom || activeRequest.current) return;
    const request = new AbortController();
    activeRequest.current = request;
    setState({ status: 'publishing' });
    try {
      const result = await publishLocalWorkspace(localDoc, (bundle) => createRoom(bundle, request.signal), hasPendingEdits);
      if (request.signal.aborted) return;
      if (result.status === 'published') {
        completeLocalWorkspacePromotion(result.room, (room) => openRoom(getRoomPromotionPath(room, purpose)));
        return;
      }
      setState({ status: 'error', message: result.status === 'changed-before-request'
        ? 'Finish editing, then try going online again.'
        : 'Your workspace changed while publishing. The private room has an earlier copy. Try again to share your latest edits.' });
    } catch {
      if (request.signal.aborted) return;
      setState({ status: 'error', message: 'Publishing could not finish. Your work is still on this device. Try again.' });
    }
    activeRequest.current = null;
  };

  return { promote, publishing: state.status === 'publishing', promotionError: state.status === 'error' ? state.message : null };
}
