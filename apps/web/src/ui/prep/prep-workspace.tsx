'use client';

import { AssistantPanel } from '../assistant/assistant-panel';
import {
  DocumentManager,
  type InitialDrive,
} from '../documents/document-manager';

/**
 * Prep: the member's documents with the Assistant beside them. The document
 * manager fills the frame and draws the Assistant's column; Prep decides what
 * goes in it. Without the Assistant, Prep is the manager alone.
 */
export function PrepWorkspace({
  principalId,
  initial,
  notice,
  openId,
  assistant,
}: {
  readonly principalId: string;
  readonly initial: InitialDrive;
  readonly notice: string | null;
  readonly openId: string | null;
  /** Whether the Assistant answers this member. */
  readonly assistant: boolean;
}) {
  return (
    <DocumentManager
      principalId={principalId}
      initial={initial}
      notice={notice}
      openId={openId}
      {...(assistant
        ? {
            aside: (desk) => (
              <AssistantPanel place={{ kind: 'prep' }} desk={desk} />
            ),
          }
        : {})}
    />
  );
}
