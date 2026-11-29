import type { ToolName } from '../tools/registry';

/**
 * Instructions for one kind of work. A skill is text: it holds no logic and
 * decides nothing. It names the tools it relies on, so a profile that lists a
 * skill without those tools fails its test rather than a member's turn.
 */
export type Skill = {
  readonly name: string;
  readonly needs: readonly ToolName[];
  readonly body: string;
};
