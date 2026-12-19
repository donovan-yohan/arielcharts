import { useLayoutEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { Doc } from 'yjs';
import { completeLocalWorkspacePromotion, publishLocalWorkspace } from './local-workspace';
import { createRoom, getRoomPromotionPath, type PromotionPurpose } from './room-access-api';

type Promotion = { status: 'idle' } | { status: 'publishing' } | { status: 'error'; message: string };

export function useWorkspacePromotion(localDoc: Doc | null) {
  const router = useRouter();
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
    if (!localDoc || activeRequest.current) return;
    const request = new AbortController();
    activeRequest.current = request;
    setState({ status: 'publishing' });
    try {
      const result = await publishLocalWorkspace(localDoc, (bundle) => createRoom(bundle, request.signal));
      if (request.signal.aborted) return;
      if (result.status === 'published') {
        // Keep both triggers locked until navigation retires this document.
        completeLocalWorkspacePromotion(result.room, (room) => router.replace(getRoomPromotionPath(room, purpose)));
        return;
      }
      setState({ status: 'error', message: result.status === 'changed-before-request'
        ? 'Your workspace changed before publishing started. It remains local and editable. Try again when you are ready.'
        : 'Your workspace changed while publishing. It remains local and editable. A secure room was created from the earlier snapshot, but it is not connected to this draft.' });
    } catch {
      if (request.signal.aborted) return;
      setState({ status: 'error', message: 'Publishing could not finish. Your work remains on this device. If a room was saved for this browser, reopening ArielCharts will resume it.' });
    }
    activeRequest.current = null;
  };

  return { promote, publishing: state.status === 'publishing', promotionError: state.status === 'error' ? state.message : null };
}
