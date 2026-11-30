import { betaHref } from '../access/decision';
import {
  idle,
  unacknowledged,
  type Idle,
  type Moved,
  type Refused,
  type Unacknowledged,
} from '../forms/form-state';

/**
 * What Accept on /beta answers (LAUNCH-13.3): nothing yet, moved on to the
 * arrival, refused in words, or unacknowledged when the answer was lost and
 * the admission may already have committed.
 */
export type AcceptFormState = Idle | Moved | Refused | Unacknowledged;

export const initialAcceptForm: AcceptFormState = idle();

/**
 * `/beta?invitation=ended`: an Accept was refused and the offer, read again,
 * held nothing, so the card that said it went away (ISSUE-1585).
 */
export const INVITATION_ENDED = 'ended';

/** Where a refused Accept with nothing left to offer goes: /beta, keeping the page's own `next`. */
export const invitationEndedHref = (destination: string): string =>
  `${betaHref(destination)}&invitation=${INVITATION_ENDED}`;

/** The call itself never arrived, or its answer was lost. */
export const acceptUnacknowledged = (form: FormData): AcceptFormState =>
  unacknowledged(form);

/** The words the form shows for an answer, if any. */
export const acceptNotice = (answer: AcceptFormState): string | null => {
  switch (answer.kind) {
    case 'idle':
    case 'moved':
      return null;
    case 'refused':
      return answer.error;
    case 'unacknowledged':
      return 'We could not confirm that. Reload this page: if you joined, it takes you on.';
  }
};
