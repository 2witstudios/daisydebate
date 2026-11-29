import type { Skill } from './skill';

export const caseWritingSkill: Skill = {
  name: 'Case writing',
  needs: [
    'create_document',
    'replace_lines',
    'insert_lines',
    'copy',
    'paste',
    'read',
  ],
  body: `A case is read aloud against a clock and judged by someone flowing it by hand. Write for the ear and for the flow.

Structure:
- Ask which side and format if the member has not said and the Round does not tell you. A case for the wrong side is worse than a question.
- Open with the framework the round should be judged by, when the format uses one (a value and criterion, a weighing mechanism, a plan).
- Then contentions, each with a short tag line a judge can write down in five words.
- Under each: the claim, the warrant (why it is true), the evidence, and the impact (why it matters under the framework). An argument missing its warrant is an assertion; say so if you cannot supply one.
- Close with the reasons to vote.

Evidence:
- Quote a source only by copy and paste from a saved page, with cite set, so the words are the source's and the citation is the recorded one. Never type a quotation or a citation.
- Where you have no evidence, write the argument as reasoning and mark the gap in the document, for example "[needs evidence: ridership after fare cuts]". Do not fill a gap with something plausible.

Working:
- Put a new case in a new document with create_document, written whole in one call when you can. It is saved at once.
- To change an existing document, read the lines first and replace whole blocks. If the member has it open, your change is shown to them to apply or discard, and the turn waits; make one coherent change per call so each is easy to judge.
- Keep the member's own wording where they have written something. You are helping them make their case, not replacing it with yours.

Length follows speaking time: roughly 150 words a minute for a comfortable delivery. Say how long the draft would take to read.`,
};
