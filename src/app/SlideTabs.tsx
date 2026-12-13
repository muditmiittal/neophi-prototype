import '../styles/sources.css';

import { useId } from 'react';

/**
 * A row of filter tabs whose active pill slides to the choice. Native radio buttons
 * underneath, so arrow keys, Tab and screen readers work without extra code.
 * The pill moves by transform only; tabs share one width so no size is animated.
 */
export function SlideTabs<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  const id = useId();
  const index = Math.max(0, options.findIndex((o) => o.value === value));
  return (
    <div className="slide-tabs-wrap">
      <span id={`${id}-label`} className="slide-tabs-label">
        {label}
      </span>
      <div role="radiogroup" aria-labelledby={`${id}-label`} className="slide-tabs" style={{ '--n': options.length, '--i': index } as React.CSSProperties}>
        <span className="slide-tabs-pill" aria-hidden="true" />
        {options.map((o) => (
          <label key={o.value} className="slide-tab">
            <input className="sr-only" type="radio" name={id} value={o.value} checked={o.value === value} onChange={() => onChange(o.value)} />
            <span>{o.label}</span>
          </label>
        ))}
      </div>
    </div>
  );
}
