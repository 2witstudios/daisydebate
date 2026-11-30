'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useDelay, useTick } from '../edge/use-tick';
import { Announcement } from '../components/announcement/announcement';

/** How often the return page reads the plan again while payment is confirmed. */
export const CONFIRM_EVERY_MS = 3_000;
/** How long the return page keeps reading before it says confirmation is late. */
export const CONFIRM_WITHIN_MS = 90_000;

export const confirmingText =
  'Your purchase is being checked. Your access updates after payment is confirmed.';
export const confirmingLateText =
  'Payment is taking longer than usual to confirm. If you paid, Premium appears here once Stripe confirms it: refresh this page in a few minutes.';

/**
 * Back from Checkout before the purchase settled: re-reads the page, whose
 * plan comes from current server evidence, until it shows Premium, then says
 * plainly that confirmation is late. The return URL itself grants nothing.
 */
export function PurchaseConfirming() {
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
      {late ? confirmingLateText : confirmingText}
    </Announcement>
  );
}
