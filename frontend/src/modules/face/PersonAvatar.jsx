import { useEffect, useRef, useState } from 'react';
import { aiService } from '@/core/services/ai';
import { photoFor } from './person-photo-cache';

/**
 * A person's enrolled photo, with their initials behind it.
 *
 * The photo cannot be a plain `<img src>`: the login travels as an
 * Authorization header and an image tag cannot send one, while putting the
 * token in the URL would write a working credential into the browser history
 * and every proxy log on the way. person-photo-cache.js explains the rest.
 *
 * Nothing is fetched until the row is actually on screen. A school with 600
 * enrolled people would otherwise fire 600 image requests the moment the page
 * opened, most of them for rows nobody ever scrolled to.
 */

const PALETTES = [
  ['bg-danger/20',  'text-danger',  'ring-danger/20'],
  ['bg-warning/20', 'text-warning', 'ring-warning/20'],
  ['bg-success/20', 'text-success', 'ring-success/20'],
  ['bg-info/20',    'text-info',    'ring-info/20'],
  ['bg-ai/20',      'text-ai',      'ring-ai/20'],
  ['bg-brand/20',   'text-brand',   'ring-brand/20'],
];

function paletteFor(name) {
  let h = 0;
  for (let i = 0; i < name.length; i += 1) h = (h * 31 + name.charCodeAt(i)) | 0;
  return PALETTES[Math.abs(h) % PALETTES.length];
}

function initialsOf(name) {
  return String(name || '?')
    .split(/\s+/).filter(Boolean).slice(0, 2)
    .map((part) => part[0]).join('').toUpperCase() || '?';
}

/**
 * @param personId  the person's id; no id means initials only
 * @param name      used for the initials and the colour
 * @param images    how many photos are enrolled. Zero means do not even ask
 * @param size      tailwind size classes for the circle
 * @param eager     skip the on-screen check (the dialog, which is one photo)
 */
export default function PersonAvatar({ personId, name, images = 1, size = 'h-10 w-10', eager = false, className = '' }) {
  const [bg, fg, ring] = paletteFor(String(name || ''));
  const [url, setUrl] = useState(null);
  // "Assume visible" is the fallback when IntersectionObserver is missing,
  // never "show nothing": a browser without it must still show the photo.
  const [visible, setVisible] = useState(() => eager || typeof IntersectionObserver !== 'function');
  const boxRef = useRef(null);

  useEffect(() => {
    if (visible) return undefined;
    const node = boxRef.current;
    if (!node) return undefined;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) { setVisible(true); io.disconnect(); }
    }, { rootMargin: '200px' });
    io.observe(node);
    return () => io.disconnect();
  }, [visible]);

  useEffect(() => {
    if (!visible || !personId || images <= 0) return undefined;
    let live = true;
    photoFor(personId, (id) => aiService.personPhoto(id)).then((src) => { if (live) setUrl(src); });
    // The object URL is owned by the cache, not by this component: several
    // rows and the dialog show the same person, and revoking on unmount would
    // blank the picture the other one is still displaying.
    return () => { live = false; };
  }, [visible, personId, images]);

  return (
    <div
      ref={boxRef}
      className={`${size} ${className} shrink-0 overflow-hidden rounded-full ring-1 ${ring} ${bg} ${fg} flex items-center justify-center select-none text-body font-bold`}
    >
      {url
        ? <img src={url} alt="" className="h-full w-full object-cover" />
        : initialsOf(name)}
    </div>
  );
}
