import type { MemberInvitationSummary } from '@daisy/protocol/member-invitation';

/**
 * How members are bringing people in (LAUNCH-13.6): invitations sent,
 * accepted and whose person reached a first Round. Counts only.
 */
export function InvitationSummary({
  summary,
}: {
  readonly summary: MemberInvitationSummary | null;
}) {
  return (
    <section className="section" aria-labelledby="invitations-heading">
      <h2 id="invitations-heading">Member invitations</h2>
      {summary === null ? (
        <p role="status" className="notice">
          Invitation counts are unavailable right now.
        </p>
      ) : (
        <table>
          <thead>
            <tr>
              <th scope="col">Invitations</th>
              <th scope="col">Sent</th>
              <th scope="col">Accepted</th>
              <th scope="col">Reached a first Round</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">
                Invitations sent in the last {summary.windowDays} days
              </th>
              <td>{summary.recent.sent}</td>
              <td>{summary.recent.accepted}</td>
              <td>{summary.recent.reachedFirstRound}</td>
            </tr>
            <tr>
              <th scope="row">Every invitation still kept</th>
              <td>—</td>
              <td>{summary.allTime.accepted}</td>
              <td>{summary.allTime.reachedFirstRound}</td>
            </tr>
          </tbody>
        </table>
      )}
    </section>
  );
}
