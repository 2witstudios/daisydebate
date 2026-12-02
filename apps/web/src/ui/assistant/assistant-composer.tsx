'use client';

import { useState } from 'react';
import { assistantLimits } from '@daisy/protocol/assistant-turn';
import { Button } from '../components/button/button';
import { Icon } from '../components/icon/icon';

/**
 * Where the member writes to the Assistant. It needs script to send at all
 * (a turn is a stream), so it is a field and a button, never a form that
 * could submit natively. Enter sends and Shift+Enter
 * starts a new line; while a turn runs, Send becomes Stop. What is typed is
 * the view's own until it is sent.
 */
export function AssistantComposer({
  running,
  disabled,
  onSend,
  onStop,
}: {
  readonly running: boolean;
  readonly disabled: boolean;
  readonly onSend: (text: string) => void;
  readonly onStop: () => void;
}) {
  const [draft, setDraft] = useState('');
  const send = () => {
    if (running || disabled || draft.trim() === '') return;
    onSend(draft);
    setDraft('');
  };
  return (
    <div className="flex items-end gap-2 border-t border-border p-2">
      <textarea
        aria-label="Ask the Assistant"
        rows={2}
        value={draft}
        maxLength={assistantLimits.message}
        disabled={disabled}
        placeholder={disabled ? '' : 'Ask about your files or this round'}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (
            event.key !== 'Enter' ||
            event.shiftKey ||
            event.nativeEvent.isComposing
          )
            return;
          event.preventDefault();
          send();
        }}
        className="min-h-room-target min-w-0 flex-1 resize-none rounded-sm border border-border-strong bg-background px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-60"
      />
      {running ? (
        <Button variant="secondary" size="room" type="button" onClick={onStop}>
          Stop
        </Button>
      ) : (
        <Button
          variant="icon-ai"
          size="room"
          type="button"
          aria-label="Send"
          onClick={send}
          disabled={disabled || draft.trim() === ''}
        >
          <Icon name="send" size={17} />
        </Button>
      )}
    </div>
  );
}
