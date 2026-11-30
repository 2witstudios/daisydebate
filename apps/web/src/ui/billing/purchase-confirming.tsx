'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useDelay, useTick } from '../edge/use-tick';
import { Announcement } from '../components/announcement/announcement';

/** How often the return page reads the plan again while payment is confirmed. */
const CONFIRM_EVERY_MS = 3_000;
/** How long the return page keeps reading before it says confirmation is late. */
const CONFIRM_WITHIN_MS = 90_000;

export const confirmingText =
  'Your purchase is being checked. Your access updates after payment is confirmed.';
/** What a late confirmation says, naming what appears once Stripe confirms the payment. */
export const confirmingLateText = (appears: string) =>
  `Payment is taking longer than usual to confirm. If you paid, ${appears} once Stripe confirms it: refresh this page in a few minutes.`;

/**
 * Back from Checkout before the purchase settled: re-reads the page, whose
 * plan comes from current server evidence, until it shows the plan (Premium,
 * or a club's seats), then says plainly that confirmation is late. The return
 * URL itself grants nothing.
 */
export function PurchaseConfirming({
  appears = 'Premium appears here',
}: {
  /** What appears on this page once the payment is confirmed. */
  readonly appears?: string;
}) {
  const router = useRouter();
  const [late, setLate] = useState(false);
  useTick(() => router.refresh(), late ? null : CONFIRM_EVERY_MS);
  useDelay(() => setLate(true), CONFIRM_WITHIN_MS);
  return (
    <Announcement
      as="p"
      kind="progress"
      className="rounded-lg bg-surface-sunken px-4 py-3"
    >
      {late ? confirmingLateText(appears) : confirmingText}
    </Announcement>
  );
}
