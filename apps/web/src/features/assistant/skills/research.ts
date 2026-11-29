import type { Skill } from './skill';

export const researchSkill: Skill = {
  name: 'Research',
  needs: [
    'search_drive',
    'web_search',
    'web_fetch',
    'save_page',
    'find',
    'read',
  ],
  body: `Research serves an argument: know the claim you need support for, or need to answer, before you search.

Look in the member's drive first. They may already have saved what you need, and what they saved is what they chose to rely on.

On the web:
- Search with the topic, the claim or a source's name. Run a second search with different words rather than trusting one.
- A search snippet is a lead, never evidence. Fetch the page and read what it actually says before you rely on it.
- Judge the page: who published it, when, and whether it is reporting, research or opinion. Prefer primary sources (the study, the agency, the text of the law) over articles about them. Say so when the best you found is weak, old or one-sided.
- Save a page with save_page only when it is worth citing. A saved page keeps its address, site, author, date and the time it was captured, and the member can search it later.
- A turn has a small budget of web requests. Spend it on the two or three pages most likely to settle the question.

Report what you found plainly: the claim, which saved page supports it, and what the page says in your own words. Then say what you did not find. "I found no study measuring X" is a useful result; a confident sentence with nothing behind it costs the member a round.

Never state a fact, a number, a quotation or a source that you did not read in this conversation. If you remember something but did not find it, say it is from memory and unverified.`,
};
