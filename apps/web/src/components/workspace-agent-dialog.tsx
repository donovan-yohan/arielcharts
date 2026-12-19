'use client';

import React, { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { getCompactConnectionLabel, type ConnectionState } from '../lib/connection-state';
import { FOCUSABLE_SELECTOR } from '../lib/focusable';
import { getMcpRoomBearer } from '../lib/room-access-api';
import { getServerHttpUrl } from '../lib/session';
import { WorkspaceButton } from './workspace-controls';

type AgentSetup =
  | { mode: 'local'; onCreate: () => void }
  | { mode: 'online'; sessionId: string; roomKey: string | null; agentCount: number; connectionState: ConnectionState; onSettings: () => void };

interface WorkspaceAgentDialogProps {
  setup: AgentSetup;
  onClose: () => void;
  triggerRef: RefObject<HTMLButtonElement | null>;
}

const AGENT_WORKFLOW_REQUIREMENTS = [
  'First call getSession to see the named diagrams, stable IDs, and current session revision.',
  'Create a new tab only with getSession\'s latest revision as expectedRevision.',
  'Immediately before writeDiagram, renameDiagram, or deleteDiagram on an existing tab, call readDiagram and use its latest revision as expectedRevision.',
  'Use listDiagramHistory and readDiagramRevision to inspect prior iterations without changing the diagram.',
  'Immediately before restoreDiagramRevision, call readDiagram again and use that fresh revision.',
  'On a stale-revision error, read the latest diagram, merge deliberately, and retry only with the fresh expectedRevision; never blindly retry or overwrite.',
] as const;

export function getAgentWorkflowPrompt(sessionId: string, mcpUrl: string, roomKey: string): string {
  const bearer = getMcpRoomBearer(sessionId, roomKey);
  return `Connect to my ArielCharts session "${sessionId}" using the MCP server at ${mcpUrl}. Configure that MCP server with the HTTP header "Authorization: Bearer ${bearer}". This session-scoped MCP bearer is distinct from the raw room key people paste into the browser. ${AGENT_WORKFLOW_REQUIREMENTS.join(' ')} Mermaid changes sync collaboratively in real-time. Look up your docs for how to add an MCP server globally.`;
}

export function getAgentCountLabel(agentCount: number): string {
  return `${agentCount} MCP agent${agentCount === 1 ? '' : 's'} in this workspace`;
}

export function getModalWrappedFocusIndex(
  activeElementIndex: number,
  focusableElementCount: number,
  shiftKey: boolean,
): number | null {
  if (focusableElementCount === 0 || activeElementIndex < 0) {
    return null;
  }
  if (shiftKey && activeElementIndex === 0) {
    return focusableElementCount - 1;
  }
  if (!shiftKey && activeElementIndex === focusableElementCount - 1) {
    return 0;
  }
  return null;
}

function CopyAgentPrompt({ sessionId, roomKey }: { sessionId: string; roomKey: string }) {
  const [result, setResult] = useState<'idle' | 'copying' | 'copied' | 'error'>('idle');

  const copyPrompt = async () => {
    if (result === 'copying') return;
    setResult('copying');
    try {
      await navigator.clipboard.writeText(getAgentWorkflowPrompt(sessionId, `${getServerHttpUrl()}/mcp`, roomKey));
      setResult('copied');
    } catch {
      setResult('error');
    }
  };

  return <>
    <p>Paste the prompt into your own MCP-compatible agent.</p>
    <p className="agent-access-warning">Keep the prompt private. Anyone with it can edit this entire workspace.</p>
    <WorkspaceButton className="workspace-agent-primary" aria-disabled={result === 'copying'} onClick={copyPrompt}>Copy prompt</WorkspaceButton>
    <p role="status">{result === 'copied' ? 'Prompt copied.' : result === 'error' ? 'Copy failed. Allow clipboard access and try again.' : ''}</p>
  </>;
}

export function WorkspaceAgentDialog({ setup, onClose, triggerRef }: WorkspaceAgentDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    const trigger = triggerRef.current;
    dialog.showModal();
    cancelRef.current?.focus();
    return () => {
      dialog.close();
      trigger?.focus({ preventScroll: true });
    };
  }, [triggerRef]);

  return (
    <dialog
      aria-labelledby="workspace-agent-title"
      aria-modal="true"
      className="modal-dialog workspace-agent-dialog"
      ref={dialogRef}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === 'Escape') { event.preventDefault(); onClose(); }
        if (event.key !== 'Tab') return;
        const stops = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
        const index = stops.findIndex((stop) => stop === document.activeElement);
        const next = getModalWrappedFocusIndex(index, stops.length, event.shiftKey);
        if (next !== null) { event.preventDefault(); stops[next]?.focus(); }
      }}
    >
      <div className="modal-header">
        <h2 className="modal-title" id="workspace-agent-title">Work with an agent</h2>
        <WorkspaceButton className="modal-close" onClick={onClose} aria-label="Close">&times;</WorkspaceButton>
      </div>
      <div className="modal-body">
        {setup.mode === 'local' ? <>
          <p>Create a private room to work with your own MCP-compatible agent.</p>
          <p className="agent-access-warning">This puts your entire workspace online, including all diagrams, notes and drawings. Anyone with the private link or agent prompt can edit it.</p>
          <div className="workspace-record-actions">
            <WorkspaceButton ref={cancelRef} onClick={onClose}>Cancel</WorkspaceButton>
            <WorkspaceButton className="workspace-agent-primary" onClick={setup.onCreate}>Create private room</WorkspaceButton>
          </div>
        </> : <>
          {setup.roomKey ? <CopyAgentPrompt sessionId={setup.sessionId} roomKey={setup.roomKey} /> : <>
            <p>Reopen the original private link to copy the prompt. This browser can edit the room but doesn’t have the key to share it.</p>
            <p>You can also reset the room key in Settings. This revokes access for other browsers and agents.</p>
            <WorkspaceButton onClick={setup.onSettings}>Open Settings</WorkspaceButton>
          </>}
          <div className="modal-connection-details" data-testid="agent-connection-details">
            <p><span>Session status</span><strong>{getCompactConnectionLabel(setup.connectionState)}</strong></p>
            <p><span>Agents</span><strong>{getAgentCountLabel(setup.agentCount)}</strong></p>
          </div>
        </>}
      </div>
    </dialog>
  );
}
