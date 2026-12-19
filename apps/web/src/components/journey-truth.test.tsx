import React from 'react';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import * as roomAccess from '../lib/room-access-api';
import { getLocalWorkspaceLoadingCopy } from '../lib/local-workspace';
import { WorkspaceOnboarding } from './workspace-onboarding';
import { WorkspaceAgentDialog } from './workspace-agent-dialog';
import { WorkspaceFooter } from './workspace-footer';

describe('journey status truth', () => {
  it('keeps online share action states in sentence case', () => {
    const source = readFileSync(new URL('./session-workspace.tsx', import.meta.url), 'utf8');
    const labels = source.slice(source.indexOf('const shareButtonLabel ='), source.indexOf('const saveDisplayName ='));
    for (const label of ['Reset key to share', 'Copied', 'Copy failed', 'Share']) {
      expect(labels).toContain(`'${label}'`);
    }
  });
  it('does not call preparation ready', () => {
    expect(getLocalWorkspaceLoadingCopy('preparing').detail).not.toMatch(/ready|saved/i);
  });
  it('describes shared notes without a privacy promise', () => {
    const html = renderToStaticMarkup(<WorkspaceOnboarding onAddStickyNote={() => {}} onBrowseTemplates={() => {}} onClose={() => {}} onDraw={() => {}} onStartTemplate={() => {}} />);
    expect(html).not.toContain('private');
    expect(html).toContain('Start a diagram');
  });
  it.each([
    ['connected', 0, 'Connected'], ['connected', 1, 'Connected'], ['connected', 2, 'Connected'],
    ['connecting', 0, 'Connecting…'], ['reconnecting', 0, 'Reconnecting…'],
    ['disconnected', 0, 'Offline'], ['disconnected', 2, 'Offline'],
  ] as const)('keeps transport %s separate from %i members without building credentials', (connectionState, agentCount, label) => {
    const bearer = vi.spyOn(roomAccess, 'getMcpRoomBearer');
    try {
      const html = renderToStaticMarkup(<WorkspaceAgentDialog triggerRef={{ current: null }} onClose={() => {}} setup={{
        mode: 'online', sessionId: 'abc123de', roomKey: 'not-for-display', agentCount, connectionState, onSettings: () => {},
      }} />);
      expect(bearer.mock.calls.length).toBe(0);
      expect(html).toContain(`${agentCount} MCP ${agentCount === 1 ? 'agent' : 'agents'} in this workspace`);
      expect(html).toContain(label);
      expect(html).toContain('Copy prompt');
      expect(html).not.toMatch(/working|not-for-display|Bearer|First call getSession/i);
    } finally { bearer.mockRestore(); }
  });
  it('shows the device statement once', () => {
    const html = renderToStaticMarkup(<WorkspaceFooter activityCount={0} activityOpen={false} connectionState="connected" getParticipantName={({ name }) => name} isLocalWorkspace onActivityToggle={() => {}} participants={[]} saveStatusLabel="Saved on this device" />);
    expect(html.match(/>Saved on this device</g)?.length).toBe(1);
    expect(html).not.toContain('workspace-live-label');
    expect(html).not.toContain('Session presence');
  });
  it('describes room members and the exact compact overflow in a single presence group', () => {
    const participants = ['Ada', 'Ben', 'Cam', 'Dee'].map((name) => ({ name, color: '#444444', type: 'human' as const }));
    const html = renderToStaticMarkup(<WorkspaceFooter activityCount={0} activityOpen={false} connectionState="connected" getParticipantName={({ name }) => name} onActivityToggle={() => {}} participants={participants} saveStatusLabel="Connected" />);
    expect(html.match(/aria-label="Session presence"/g)).toHaveLength(1);
    expect(html).toContain('aria-label="Ada, human"');
    expect(html).toContain('aria-label="1 more collaborator"');
  });
});
