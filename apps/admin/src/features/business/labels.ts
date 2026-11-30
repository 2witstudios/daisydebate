import type { BusinessOverview } from '@daisy/protocol/business-overview';
import { reportReasonLabels } from '@daisy/protocol/reports';

/**
 * The words the Business page shows for each closed choice it counts. The
 * onboarding ones say what the member was asked (apps/web's onboarding
 * labels), in the third person: the admin app never imports apps/web.
 */
type Demand = BusinessOverview['demand'];
type ChoiceOf<Key extends 'interests' | 'experience' | 'club' | 'topics'> =
  Demand[Key][number]['choice'];

export const interestLabels: Readonly<Record<ChoiceOf<'interests'>, string>> = {
  debate: 'Debate',
  coach: 'Coach',
  judge: 'Judge',
  watch: 'Watch',
};
export const experienceLabels: Readonly<
  Record<ChoiceOf<'experience'>, string>
> = {
  new: 'New to debate',
  class: 'Debated in class or a club',
  circuit: 'Competed on a circuit',
  veteran: 'Coached or judged for years',
};
export const clubLabels: Readonly<Record<ChoiceOf<'club'>, string>> = {
  joining: 'Has a club',
  starting: 'Starting a club',
  own: 'On their own',
};
export const topicLabels: Readonly<Record<ChoiceOf<'topics'>, string>> = {
  politics: 'Politics',
  economics: 'Economics',
  philosophy: 'Philosophy',
  ethics: 'Ethics',
  law: 'Law',
  'science-and-tech': 'Science and tech',
  environment: 'Environment',
  education: 'Education',
  health: 'Health',
  international: 'International',
  culture: 'Culture',
  sports: 'Sports',
};
export const usageLabels: Readonly<
  Record<BusinessOverview['features']['usage'][number]['kind'], string>
> = {
  ai_round: 'Bot practice Rounds',
  casual_ai_judge: 'AI judge on casual Rounds',
  round_analysis: 'Round analysis reports',
};
export const supportLabels: Readonly<
  Record<Demand['support'][number]['topic'], string>
> = {
  problem: 'Problem',
  question: 'Question',
  feedback: 'Feedback',
  account: 'Account',
  safety: 'Safety',
};
export const reasonLabels = reportReasonLabels;
