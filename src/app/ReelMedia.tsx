import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Icon } from '../components/Icon';
import { Scene } from '../components/Scene';
import { metaEmbedUrl } from '../lib/metaEmbed';
import type { Memory } from '../store/types';
import { PlainCard } from './ui';

export function MetaPreview({ url }: { url: string }) {
  const [open, setOpen] = useState(false);
  const embed = metaEmbedUrl(url);
  if (!embed) return null;
  return (
    <div className={`instagram-preview${open ? ' is-open' : ''}`}>
      <button type="button" className="btn" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? `Close ${embed.platform} preview` : `Preview on ${embed.platform}`}
      </button>
      {open && <iframe title={`${embed.platform} preview`} src={embed.url} referrerPolicy="no-referrer" loading="lazy" />}
    </div>
  );
}

export function hasReelCover(memory: Memory) {
  return !memory.private && (memory.source.platform === 'instagram' || memory.mediaKind === 'video');
}

/** A stored frame or sample art. Without one the cover is a plain card of the user's words. */
export const hasCoverPicture = (memory: Memory) => Boolean(memory.thumb || (memory.sceneId && memory.sceneId !== 'none'));

export function ReelMedia({ memory }: { memory: Memory }) {
  const instagram = memory.source.platform === 'instagram';
  if (!hasCoverPicture(memory))
    // No stored picture: the designed plain card, not an empty cover (SCREEN_SPEC 7.5).
    return (
      <div className="reel-media">
        <Link className="reel-plain" to={`/app/m/${memory.id}`} aria-label={`Open ${memory.title}`}>
          <PlainCard m={memory} />
        </Link>
      </div>
    );
  return (
    <div className="reel-media">
      <Link className="reel-cover" to={`/app/m/${memory.id}`} aria-label={`Open ${memory.title}`}>
        {memory.thumb ? <img src={memory.thumb} alt="" loading="lazy" /> : memory.sceneId && memory.sceneId !== 'none' && <Scene id={memory.sceneId} />}
        <span className="reel-source">{instagram ? 'Instagram' : 'Video'}</span>
        <span className="reel-open" aria-hidden="true"><Icon name="arrow" /></span>
        <span className="reel-cover-status">{memory.sample ? 'Sample illustration' : 'Saved frame'}</span>
      </Link>
    </div>
  );
}
