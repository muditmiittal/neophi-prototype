import '../styles/sources.css';

import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Icon } from '../components/Icon';

/**
 * Phones only: a big rounded search bar in thumb reach, sitting just above the bottom
 * navigation. It replaces the top bar's search while it is on screen (sources.css).
 * The count in the placeholder is the library's own length.
 */
export function SearchDock({ count }: { count: number }) {
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [lift, setLift] = useState(0);

  // Sit on top of the fixed bottom nav, whatever height it renders at.
  useEffect(() => {
    const nav = document.querySelector<HTMLElement>('.app-nav');
    if (!nav || typeof ResizeObserver === 'undefined') return;
    const measure = () => setLift(getComputedStyle(nav).position === 'fixed' ? nav.getBoundingClientRect().height : 0);
    const ro = new ResizeObserver(measure);
    ro.observe(nav);
    measure();
    addEventListener('resize', measure);
    return () => {
      ro.disconnect();
      removeEventListener('resize', measure);
    };
  }, []);

  return (
    <form
      className="search-dock"
      role="search"
      style={{ '--dock-lift': `${lift}px` } as React.CSSProperties}
      onSubmit={(e) => {
        e.preventDefault();
        navigate(q.trim() ? `/app/search?q=${encodeURIComponent(q.trim())}` : '/app/search');
      }}
    >
      <Icon name="search" />
      <input className="search-dock-input" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${count} ${count === 1 ? 'save' : 'saves'}`} aria-label="Search your library" enterKeyHint="search" />
    </form>
  );
}
