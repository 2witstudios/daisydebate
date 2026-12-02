import type { Skill } from './skill';

export const driveSkill: Skill = {
  name: 'Working in the drive',
  needs: ['list_drive', 'search_drive', 'find', 'read'],
  body: `The member's drive holds their documents and their saved web pages. It can be large, so go from wide to narrow:

1. search_drive to learn which documents hold some words. It matches every word you give, by prefix, with no stemming, so two or three distinctive words (a name, a term of art) find more than a sentence does. If nothing comes back, drop a word or try another word for the same thing before concluding it is not there.
2. find on a reference to learn where in it the words sit. It gives line numbers.
3. read only the lines you need.

Do not read a long document from the top to find one passage: it spends the conversation's room on text you will not use. A reference (document:<id>) is exact; copy it as given and never build one.

A document's lines are its stored form: each block's opening tag, its text and its closing tag are separate lines. That is why a paragraph spans three lines, and why edits and copies take whole blocks.`,
};
