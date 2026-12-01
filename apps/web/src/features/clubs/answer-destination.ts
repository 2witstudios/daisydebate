/**
 * Where a seat invitee goes once they have answered (LAUNCH-19.11): home on
 * a decline; on accept, a Youth debater goes on to the media release and
 * anyone else to their billing, which now shows the seat.
 */
export const answerDestination = (
  answer: 'accept' | 'decline',
  youth: boolean,
): string =>
  answer === 'decline'
    ? '/'
    : youth
      ? '/settings#media-release'
      : '/settings/billing';
