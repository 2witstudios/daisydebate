import {
  AppRouterContext,
  type AppRouterInstance,
} from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PurchaseConfirming } from './purchase-confirming';

export { act, createElement } from 'react';
export { createRoot } from 'react-dom/client';

const noop = () => {};

/** The confirming notice under a router that reports each refresh it is asked for. */
export function Confirming({ refreshed }: { readonly refreshed: () => void }) {
  const router: AppRouterInstance = {
    bfcacheId: 'test',
    back: noop,
    forward: noop,
    refresh: refreshed,
    push: noop,
    replace: noop,
    prefetch: noop,
  };
  return (
    <AppRouterContext value={router}>
      <PurchaseConfirming />
    </AppRouterContext>
  );
}
