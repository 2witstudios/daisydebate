'use client';

import { useCallback } from 'react';
import type { AssistantPlace } from '@daisy/protocol/assistant-turn';
import { initialPanelState } from '../../features/assistant/panel/panel-state';
import type { DocumentDesk } from '../documents/document-desk';
import { browserTransport } from '../edge/browser-request';
import { useDriver } from '../edge/use-driver';
import { useLatest } from '../edge/use-latest';
import { createAssistantDriver } from './assistant-driver';

/**
 * One place's conversation with the Assistant: the panel's state and the
 * driver its controls send to. The conversation starts again when the place
 * changes; the desk is read at its latest, so a manager that starts later is
 * still the one the Assistant meets.
 */
export function useAssistant(place: AssistantPlace, desk: DocumentDesk | null) {
  const latestDesk = useLatest(desk);
  const roundId = place.kind === 'round' ? place.roundId : null;
  const start = useCallback(
    () =>
      createAssistantDriver({
        place: roundId === null ? { kind: 'prep' } : { kind: 'round', roundId },
        transport: browserTransport,
        desk: latestDesk,
      }),
    [roundId, latestDesk],
  );
  return useDriver(() => initialPanelState, start);
}
