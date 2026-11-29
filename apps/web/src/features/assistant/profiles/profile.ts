import type { AssistantPlace } from '@daisy/protocol/assistant-turn';
import { caseWritingSkill } from '../skills/case-writing';
import { driveSkill } from '../skills/drive';
import { formattingSkill } from '../skills/formatting';
import { inRoundSkill } from '../skills/in-round';
import { researchSkill } from '../skills/research';
import type { Skill } from '../skills/skill';
import type { ToolName } from '../tools/registry';

/**
 * What one place gets: its skills and its tools. A place is a record, never
 * a branch: nothing else in the Assistant asks where a conversation is. The
 * place's model and budgets are deploy configuration (`ASSISTANT_POLICY`),
 * keyed by the same name.
 */
export type Profile = {
  readonly place: AssistantPlace['kind'];
  /** One sentence: where the member is and what they are doing. */
  readonly situation: string;
  readonly skills: readonly Skill[];
  readonly tools: readonly ToolName[];
};

const reading = ['list_drive', 'search_drive', 'find', 'read'] as const;
const writing = [
  'create_document',
  'create_folder',
  'replace_lines',
  'insert_lines',
  'rename',
  'move_document',
  'copy',
  'paste',
] as const;

/** Prep: the member is building and researching, with time to do it well. */
export const prepProfile: Profile = {
  place: 'prep',
  situation:
    'The member is in Prep, working on their cases and research between rounds. They have time: do the work thoroughly.',
  skills: [driveSkill, researchSkill, caseWritingSkill, formattingSkill],
  tools: [
    ...reading,
    ...writing,
    'delete_document',
    'web_search',
    'web_fetch',
    'save_page',
  ],
};

/**
 * A Round: the member is debating live. No web tools, for speed and so the
 * only outside text is what was said in the room; and nothing is deleted
 * mid-round.
 */
export const roundProfile: Profile = {
  place: 'round',
  situation:
    'The member is debating in a live Round right now. Speed matters more than polish.',
  skills: [inRoundSkill, driveSkill, formattingSkill],
  tools: [...reading, 'read_round', ...writing],
};

export const profiles: Readonly<Record<AssistantPlace['kind'], Profile>> = {
  prep: prepProfile,
  round: roundProfile,
};
