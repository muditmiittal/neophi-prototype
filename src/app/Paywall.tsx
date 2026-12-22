import { Link, Navigate } from 'react-router-dom';
import { effectivePlan, hasFeature, localEntitlements } from '../lib/entitlements';
import { APP_NAME } from '../meta';

export function Paywall() {
  const entitlement = localEntitlements.current();
  if (!hasFeature('paywall', entitlement)) return <Navigate replace to="/app/settings" />;
  return (
    <section className="settings">
      <p><Link to="/app/settings">Back to Settings</Link></p>
      <header className="page-top">
        <h1>{APP_NAME} Pro</h1>
        <p>Subscriptions are coming later.</p>
      </header>
      <section className="set-sec">
        <h2>Free {effectivePlan(entitlement) === 'free' && <small>Current plan</small>}</h2>
        <p>Save, search, organize and export your library on this device.</p>
      </section>
      <section className="set-sec">
        <h2>Pro {effectivePlan(entitlement) === 'pro' && <small>Current plan</small>}</h2>
        <p>Planned: sync your library across devices.</p>
      </section>
    </section>
  );
}
