import React from 'react';
import type { Participant } from '@arielcharts/shared';
import { Activity, ChevronDown } from 'lucide-react';

const COMPACT_COLLABORATOR_LIMIT = 3;

export function getCompactCollaboratorOverflowCount(participantCount: number): number {
  return Math.max(0, participantCount - COMPACT_COLLABORATOR_LIMIT);
}

function initials(displayName: string): string {
  const [first, second] = displayName.split(/[^a-zA-Z0-9]+/).filter(Boolean);
  if (!first) return '??';
  return (second ? first.charAt(0) + second.charAt(0) : first.slice(0, 2)).toUpperCase();
}

interface WorkspaceFooterProps {
  activityCount: number;
  activityOpen: boolean;
  connectionState: 'connecting' | 'connected' | 'reconnecting' | 'disconnected';
  getParticipantName: (participant: Participant) => string;
  isLocalWorkspace?: boolean;
  onActivityToggle: (origin: HTMLButtonElement) => void;
  participants: readonly Participant[];
  saveStatusLabel: string;
}

export function WorkspaceFooter({
  activityCount,
  activityOpen,
  connectionState,
  getParticipantName,
  isLocalWorkspace = false,
  onActivityToggle,
  participants,
  saveStatusLabel,
}: WorkspaceFooterProps) {
  const overflowCollaboratorCount = getCompactCollaboratorOverflowCount(participants.length);

  return (
    <footer className="workspace-footer" data-testid="workspace-footer">
      <div className="workspace-footer-left">
        <button
          aria-controls="activity-flyout"
          aria-expanded={activityOpen}
          aria-label={isLocalWorkspace ? 'Activity' : 'Activity and history'}
          className={`workspace-footer-toggle workspace-touch-label${activityOpen ? ' is-active' : ''}`}
          data-touch-label={isLocalWorkspace ? 'Activity' : 'Activity and history'}
          data-testid="activity-flyout-toggle"
          onClick={(event) => { onActivityToggle(event.currentTarget); }}
          type="button"
        ><Activity aria-hidden="true" size={15} /><span>{isLocalWorkspace ? 'Activity' : 'Activity and history'}</span><b>{activityCount}</b><ChevronDown aria-hidden="true" size={14} /></button>
        {!isLocalWorkspace ? <div aria-label="Session presence" className="workspace-footer-avatars" data-testid="presence-bar" role="group">
          {participants.map((participant) => {
            const name = getParticipantName(participant);
            return (
              <span
                aria-label={`${name}, ${participant.type}`}
                className={`workspace-footer-avatar workspace-footer-avatar-${participant.type}`}
                key={`${participant.name}-${participant.type}`}
                role="img"
                style={participant.type === 'human' ? { backgroundColor: participant.color } : undefined}
                title={name}
              >{participant.type === 'agent' ? 'AI' : initials(name)}</span>
            );
          })}
          {overflowCollaboratorCount > 0 ? (
            <span aria-label={`${overflowCollaboratorCount} more collaborator${overflowCollaboratorCount === 1 ? '' : 's'}`} className="workspace-collaborator-overflow" data-testid="footer-collaborator-overflow" role="note">+{overflowCollaboratorCount}</span>
          ) : null}
          <span className="workspace-collaborator-count">{participants.length} collaborator{participants.length === 1 ? '' : 's'}</span>
        </div> : null}
      </div>
      <div aria-label={saveStatusLabel} aria-live="polite" className="workspace-save-status" data-testid="live-save-status">
        <span aria-hidden="true" className={`workspace-save-dot workspace-save-dot-${connectionState}`} />
        <span className="workspace-save-status-label">{saveStatusLabel}</span>
      </div>
    </footer>
  );
}
