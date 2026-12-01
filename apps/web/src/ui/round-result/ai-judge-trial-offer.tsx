import {
  UpgradeLine,
  UpgradePanel,
} from '../components/upgrade-panel/upgrade-panel';

/**
 * Beside the result of the casual Round its host's free AI judge decided,
 * the moment that trial is used up (DEC-515). The ballot above it is never
 * behind it. A screen shows one panel (ADR 0933): when the analysis card
 * already shows one, this is a line.
 */
export function AiJudgeTrialOffer({
  panelShown,
}: {
  /** Another Premium panel is already on this screen. */
  readonly panelShown: boolean;
}) {
  return panelShown ? (
    <UpgradeLine>
      That was your free AI-judged Round. AI judging on casual Rounds is
      Premium.
    </UpgradeLine>
  ) : (
    <UpgradePanel
      title="That was your free AI-judged Round"
      alternative={{ kind: 'dismiss', label: 'Not now' }}
    >
      Premium gives you unlimited AI judging on the casual Rounds you host.
      Ranked Rounds include an AI judge free.
    </UpgradePanel>
  );
}
