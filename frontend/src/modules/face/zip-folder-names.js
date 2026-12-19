/**
 * Who is in this ZIP, read in the browser before anything is uploaded.
 *
 * WHY THIS EXISTS
 * A bulk upload creates people. Until now the operator pressed Upload on a
 * 300 MB archive and found out who it had enrolled twelve hours later, from
 * the list -- by which time a ZIP with a stray `__MACOSX` folder, a nested
 * `photos/` wrapper, or one person's name misspelt had already produced people
 * nobody asked for. A name typed into the single-add form gets a confirmation
 * box because a name cannot be corrected afterwards; a hundred names out of a
 * folder tree had nothing at all.
 *
 * It reads the archive's own index (its "central directory", the table of
 * contents every ZIP keeps at the end) rather than unpacking anything, so a
 * 300 MB file costs one small read off the end of it and no decompression.
 *
 * WHAT IT IS NOT
 * It is a preview, not a validator. It cannot say whether a photo contains a
 * usable face -- only the face service can, and it does. Every failure here
 * returns null and the form says it could not read the list, because a preview
 * that silently shows nothing would read as "this ZIP is empty" and stop an
 * upload that would have worked.
 *
 * Pure: it takes bytes and returns names, so it runs under `node --test`
 * against hand-built archives.
 */

/* ZIP's two signatures, little-endian, as they appear in the bytes. */
const END_OF_DIRECTORY = 0x06054b50;   // "PK\x05\x06" — the archive's footer
const DIRECTORY_ENTRY  = 0x02014b50;   // "PK\x01\x02" — one file's index entry

// A ZIP footer may be followed by up to 65535 bytes of comment, so the footer
// can sit that far from the end of the file. 22 is the footer's own length.
const MAX_FOOTER_SEARCH = 0xffff + 22;

// What the face service treats as a photo. Kept identical to IMG_EXT in
// vms_face/api/routes/legacy.py: a preview that counted files the server will
// skip (a stray .pdf, a .DS_Store) would promise people it is not going to
// create.
const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp']);

/**
 * The person a path inside the archive belongs to.
 *
 * Mirrors the server's rule exactly (legacy.py, the loop over `zf.infolist()`):
 * segments that are empty, hidden, or macOS resource junk are dropped; a file
 * inside a folder belongs to the folder, and a loose file at the root belongs
 * to its own filename. Any drift between these two readings would make the
 * preview a lie, which is worse than no preview.
 *
 * @returns the person's name, or null when the server would skip this entry
 */
export function personForPath(path) {
  const segments = String(path ?? '')
    .replace(/\\/g, '/')
    .split('/')
    .filter((seg) => seg && !seg.startsWith('.') && seg !== '__MACOSX');
  if (!segments.length) return null;

  const base = segments[segments.length - 1];
  const dot = base.lastIndexOf('.');
  const ext = dot > 0 ? base.slice(dot).toLowerCase() : '';
  if (!IMAGE_EXTENSIONS.has(ext)) return null;

  return segments.length >= 2 ? segments[segments.length - 2] : base.slice(0, dot);
}

/** One UTF-8 name out of the archive's bytes, without throwing on odd ones. */
function decodeName(bytes) {
  try {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  } catch {
    return '';
  }
}

/**
 * Every file path listed in the archive's index.
 *
 * @param tail        the last bytes of the file, as an ArrayBuffer
 * @param tailOffset  where those bytes start within the whole file
 * @returns the paths, or null when the index is not inside `tail`
 */
export function readZipPaths(tail, tailOffset = 0) {
  if (!tail || typeof tail.byteLength !== 'number' || tail.byteLength < 22) return null;
  const view = new DataView(tail);

  // Find the footer by scanning backwards: it is the last thing in the file
  // apart from an optional comment.
  let footer = -1;
  for (let i = view.byteLength - 22; i >= 0; i -= 1) {
    if (view.getUint32(i, true) === END_OF_DIRECTORY) { footer = i; break; }
  }
  if (footer < 0) return null;

  const entries = view.getUint16(footer + 10, true);
  const directoryAt = view.getUint32(footer + 16, true);
  // 0xffffffff in either field means the real value lives in a ZIP64 record.
  // Those archives are rare here (they start at 4 GB, well past the 500 MB
  // ceiling this form accepts) and reading them properly is a second format;
  // saying "could not read the list" is honest, and the upload still works.
  if (directoryAt === 0xffffffff || entries === 0xffff) return null;

  let at = directoryAt - tailOffset;
  if (at < 0 || at >= view.byteLength) return null;   // index is before our slice

  const paths = [];
  for (let n = 0; n < entries; n += 1) {
    if (at + 46 > view.byteLength) return null;
    if (view.getUint32(at, true) !== DIRECTORY_ENTRY) return null;
    const nameLength    = view.getUint16(at + 28, true);
    const extraLength   = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    const nameAt = at + 46;
    if (nameAt + nameLength > view.byteLength) return null;
    paths.push(decodeName(new Uint8Array(tail, nameAt, nameLength)));
    at = nameAt + nameLength + extraLength + commentLength;
  }
  return paths;
}

/**
 * The people this archive would create, with how many photos each brings.
 *
 * @returns { names: [{ name, photos }], photos, skipped } or null if unreadable
 */
export function peopleInZip(tail, tailOffset = 0) {
  const paths = readZipPaths(tail, tailOffset);
  if (paths === null) return null;

  const counts = new Map();
  let photos = 0;
  let skipped = 0;
  for (const path of paths) {
    if (path.endsWith('/')) continue;            // a folder entry is not a file
    const person = personForPath(path);
    if (!person) { skipped += 1; continue; }
    counts.set(person, (counts.get(person) || 0) + 1);
    photos += 1;
  }

  const names = [...counts.entries()]
    .map(([name, count]) => ({ name, photos: count }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return { names, photos, skipped };
}

/**
 * Read just enough of the end of a File to hold its index.
 *
 * One small read, however large the archive: the index of a thousand photos is
 * a few tens of kilobytes, and 4 MB is far past any realistic batch. If the
 * index turns out to start before the slice, `peopleInZip` returns null rather
 * than guessing.
 */
export const ZIP_TAIL_BYTES = 4 * 1024 * 1024;

export async function readZipTail(file, readSlice) {
  if (!file || typeof file.size !== 'number') return null;
  const start = Math.max(0, file.size - Math.max(ZIP_TAIL_BYTES, MAX_FOOTER_SEARCH));
  const slice = readSlice
    ? await readSlice(file, start)
    : await file.slice(start).arrayBuffer();
  return { tail: slice, tailOffset: start };
}
