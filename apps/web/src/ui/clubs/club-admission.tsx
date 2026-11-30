import { Button } from '../components/button/button';
import { Panel } from '../components/panel/panel';

/**
 * A paid club's manager who is still waiting at the invite gate lets
 * themselves in (ADR 0974): the club's payment is what admits them.
 */
export function ClubAdmission({ club }: { readonly club: string }) {
  return (
    <Panel title="Your club is paid">
      <form
        action={`/api/clubs/${club}/admission`}
        method="post"
        className="flex flex-col items-start gap-3"
      >
        <p>Your club&rsquo;s seats let you into Daisy now.</p>
        <Button type="submit">Enter Daisy</Button>
      </form>
    </Panel>
  );
}
