'use client';

import { WorkspaceButton } from './workspace-controls';

import { Settings } from 'lucide-react';
import React, { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { FOCUSABLE_SELECTOR } from '../lib/focusable';
import type { ResolvedTheme, ThemePreference } from '../lib/theme';
import { useTheme } from './theme-provider';

const THEME_OPTIONS: ReadonlyArray<{
  description: string;
  label: string;
  value: ThemePreference;
}> = [
  { description: 'Follow this device', label: 'System', value: 'system' },
  { description: 'Whiteboard', label: 'Light', value: 'light' },
  { description: 'Chalkboard', label: 'Dark', value: 'dark' },
];

export interface WorkspaceSettingsProps {
  isOpen: boolean;
  displayName: string;
  onDisplayNameSave: (displayName: string) => void;
  onOpenChange: (open: boolean) => void;
  onResetRoomKey: () => Promise<void>;
  roomKey: string | null;
  workspaceMode?: 'local' | 'online';
}

export function getSettingsDisplayName(displayName: string): string {
  return displayName.trim() || 'Human';
}

export function shouldCloseWorkspaceSettings(key: string): boolean {
  return key === 'Escape';
}

export function shouldInterceptWorkspaceSettingsEscape(key: string, isOpen: boolean): boolean {
  return isOpen && shouldCloseWorkspaceSettings(key);
}

export function getResolvedAppearanceLabel(theme: ResolvedTheme): 'Whiteboard' | 'Chalkboard' {
  return theme === 'light' ? 'Whiteboard' : 'Chalkboard';
}

export function shouldCloseOnSettingsTab(
  activeElementIndex: number,
  tabStopCount: number,
  shiftKey: boolean,
): boolean {
  if (activeElementIndex < 0 || tabStopCount === 0) {
    return false;
  }

  return shiftKey ? activeElementIndex === 0 : activeElementIndex === tabStopCount - 1;
}

export function shouldReturnFocusAfterOutsidePointer(isInteractiveTarget: boolean): boolean {
  return !isInteractiveTarget;
}

const INTERACTIVE_TARGET_SELECTOR = [
  'a[href]',
  'button',
  'input',
  'select',
  'textarea',
  'summary',
  '[contenteditable="true"]',
  '[role="button"]',
  '[role="link"]',
  '[role="application"]',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

function isInteractiveTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(INTERACTIVE_TARGET_SELECTOR) !== null;
}

export function WorkspaceSettings({
  isOpen,
  displayName,
  onDisplayNameSave,
  onOpenChange,
  onResetRoomKey,
  roomKey,
  workspaceMode = 'online',
}: WorkspaceSettingsProps) {
  const { preference, resolvedTheme, setPreference } = useTheme();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const displayNameInputRef = useRef<HTMLInputElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const [draftName, setDraftName] = useState(displayName);
  const [confirmKeyReset, setConfirmKeyReset] = useState(false);
  const [keyResetPending, setKeyResetPending] = useState(false);
  const [keyResetMessage, setKeyResetMessage] = useState<string | null>(null);
  const [keyCopyState, setKeyCopyState] = useState<'idle' | 'copied' | 'error'>('idle');

  const close = useCallback((returnFocus = true) => {
    onOpenChange(false);
    setConfirmKeyReset(false);
    setKeyResetMessage(null);
    setKeyCopyState('idle');
    if (returnFocus) {
      window.requestAnimationFrame(() => { triggerRef.current?.focus({ preventScroll: true }); });
    }
  }, [onOpenChange]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    setDraftName(displayName);
    window.requestAnimationFrame(() => { displayNameInputRef.current?.focus({ preventScroll: true }); });
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (shouldInterceptWorkspaceSettingsEscape(event.key, isOpen)) {
        event.preventDefault();
        event.stopPropagation();
        close();
        return;
      }

      if (event.key !== 'Tab' || !dialogRef.current?.contains(document.activeElement)) {
        return;
      }

      const tabStops = [...dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)];
      const activeElementIndex = tabStops.indexOf(document.activeElement as HTMLElement);
      if (shouldCloseOnSettingsTab(activeElementIndex, tabStops.length, event.shiftKey)) {
        close(false);
      }
    };
    const handlePointerDown = (event: PointerEvent) => {
      if (
        event.target instanceof Node
        && !dialogRef.current?.contains(event.target)
        && !triggerRef.current?.contains(event.target)
      ) {
        close(shouldReturnFocusAfterOutsidePointer(isInteractiveTarget(event.target)));
      }
    };

    document.addEventListener('keydown', handleKeyDown, true);
    document.addEventListener('pointerdown', handlePointerDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown, true);
      document.removeEventListener('pointerdown', handlePointerDown);
    };
  }, [close, isOpen]);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    onDisplayNameSave(getSettingsDisplayName(draftName));
    close();
  };

  const handleCopyRoomKey = async () => {
    if (!roomKey) {
      return;
    }
    try {
      await navigator.clipboard.writeText(roomKey);
      setKeyCopyState('copied');
    } catch {
      setKeyCopyState('error');
    }
  };

  const handleResetRoomKey = async () => {
    if (keyResetPending) {
      return;
    }
    setKeyResetPending(true);
    setKeyResetMessage(null);
    try {
      await onResetRoomKey();
      setConfirmKeyReset(false);
      setKeyCopyState('idle');
      setKeyResetMessage('Room key reset. All previously authorized browsers and agents were revoked.');
    } catch {
      setKeyResetMessage('The room key could not be reset. Try again.');
    } finally {
      setKeyResetPending(false);
    }
  };

  return (
    <div className="workspace-settings">
      <WorkspaceButton
        aria-controls="workspace-settings-dialog"
        aria-expanded={isOpen}
        aria-haspopup="dialog"
        aria-label={`Open workspace settings, ${getResolvedAppearanceLabel(resolvedTheme)}`}
        className="workspace-settings-trigger workspace-touch-label"
        data-resolved-theme={resolvedTheme}
        data-theme-preference={preference}
        data-touch-label="Settings"
        data-testid="workspace-settings-trigger"
        onClick={() => { if (isOpen) close(); else onOpenChange(true); }}
        ref={triggerRef}
        title="Settings"
        type="button"
      >
        <Settings aria-hidden="true" size={18} />
      </WorkspaceButton>

      {isOpen ? (
        <div
          aria-labelledby="workspace-settings-title"
          className="workspace-settings-dialog"
          data-testid="workspace-settings-dialog"
          id="workspace-settings-dialog"
          ref={dialogRef}
          role="dialog"
          tabIndex={-1}
        >
          <div className="workspace-settings-heading">
            <h2 id="workspace-settings-title">Settings</h2>
            <WorkspaceButton className="workspace-settings-close" onClick={() => { close(); }} type="button">Close</WorkspaceButton>
          </div>

          <form className="workspace-settings-section" onSubmit={handleSubmit}>
            <h3>You</h3>
            <label className="workspace-settings-label" htmlFor="workspace-display-name">Display name</label>
            <input
              className="workspace-settings-name-input workspace-control-input"
              id="workspace-display-name"
              onChange={(event) => { setDraftName(event.target.value); }}
              ref={displayNameInputRef}
              value={draftName}
            />
            <div className="workspace-settings-actions">
              <WorkspaceButton onClick={() => { setDraftName(displayName); close(); }} type="button">Cancel</WorkspaceButton>
              <WorkspaceButton type="submit">Save name</WorkspaceButton>
            </div>
          </form>

          {workspaceMode === 'local' ? (
            <section aria-labelledby="workspace-local-storage-heading" className="workspace-settings-section">
              <h3 id="workspace-local-storage-heading">Workspace storage</h3>
              <p className="workspace-settings-status">This workspace uses this device’s storage. Go online to share or use revision history.</p>
            </section>
          ) : (
          <section aria-labelledby="workspace-room-access-heading" className="workspace-settings-section">
            <h3 id="workspace-room-access-heading">Room access</h3>
            {roomKey ? (
              <div className="workspace-room-key">
                <span>Keep your room key private. Anyone with it can edit this workspace.</span>
                <WorkspaceButton onClick={() => { void handleCopyRoomKey(); }} type="button">
                  {keyCopyState === 'copied' ? 'Copied' : keyCopyState === 'error' ? 'Copy failed' : 'Copy key'}
                </WorkspaceButton>
              </div>
            ) : (
              <p className="workspace-settings-status">Reopen the original private link to share this room again, or reset the room key.</p>
            )}
            {confirmKeyReset ? (
              <div className="workspace-key-reset-confirm" role="alert">
                <p>Resetting immediately revokes every other browser and MCP agent. They will need the replacement key.</p>
                <div className="workspace-settings-actions">
                  <WorkspaceButton disabled={keyResetPending} onClick={() => { setConfirmKeyReset(false); }} type="button">Cancel</WorkspaceButton>
                  <WorkspaceButton disabled={keyResetPending} onClick={() => { void handleResetRoomKey(); }} type="button">
                    {keyResetPending ? 'Resetting…' : 'Reset and revoke'}
                  </WorkspaceButton>
                </div>
              </div>
            ) : (
              <WorkspaceButton className="workspace-settings-reset-key" onClick={() => { setConfirmKeyReset(true); setKeyResetMessage(null); }} type="button">
                Reset room key
              </WorkspaceButton>
            )}
            <p aria-live="polite" className="workspace-settings-status">{keyResetMessage ?? ''}</p>
          </section>
          )}

          <fieldset className="workspace-settings-section workspace-settings-appearance">
            <legend>Appearance</legend>
            {THEME_OPTIONS.map((option) => (
              <label className="workspace-settings-theme-option" key={option.value}>
                <input
                  className="workspace-control-input"
                  checked={preference === option.value}
                  name="workspace-theme-preference"
                  onChange={() => { setPreference(option.value); }}
                  type="radio"
                  value={option.value}
                />
                <span>{option.label}</span>
                <small>{option.description}</small>
              </label>
            ))}
          </fieldset>
        </div>
      ) : null}
    </div>
  );
}
