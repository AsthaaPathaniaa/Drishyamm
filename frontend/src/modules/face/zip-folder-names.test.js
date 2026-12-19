/**
 * Reading who is inside a ZIP, from real archive bytes.
 *
 * The archives here are hand-built rather than mocked, because the thing that
 * can go wrong is the byte offsets: a parser that agrees with a fake is worth
 * nothing. Each test builds a genuine (uncompressed) ZIP the same way a zip
 * program would and asks who the preview says is in it.
 *
 * The rule being pinned is that the preview AGREES WITH THE SERVER. A preview
 * that lists people the face service will skip, or omits people it will
 * create, is worse than no preview: the operator checks it, it looks right,
 * and the gallery ends up holding something else.
 *
 *   node --test src/modules/face/zip-folder-names.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { peopleInZip, personForPath, readZipPaths } from './zip-folder-names.js';

/* ── a real ZIP, assembled by hand ─────────────────────────────────────── */

/** @param entries array of path strings (a trailing "/" makes it a folder) */
function buildZip(entries, { comment = '' } = {}) {
  const locals = [];
  const central = [];
  let offset = 0;

  for (const path of entries) {
    const name = Buffer.from(path, 'utf8');
    const data = Buffer.from(path.endsWith('/') ? '' : `bytes:${path}`, 'utf8');

    const local = Buffer.alloc(30 + name.length + data.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);           // UTF-8 names
    local.writeUInt16LE(0, 8);                // stored, no compression
    local.writeUInt32LE(0, 14);               // crc, irrelevant to the index
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    name.copy(local, 30);
    data.copy(local, 30 + name.length);
    locals.push(local);

    const entry = Buffer.alloc(46 + name.length);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(0x0800, 8);
    entry.writeUInt16LE(0, 10);
    entry.writeUInt32LE(0, 16);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    name.copy(entry, 46);
    central.push(entry);

    offset += local.length;
  }

  const body = Buffer.concat(locals);
  const directory = Buffer.concat(central);
  const commentBytes = Buffer.from(comment, 'utf8');
  const footer = Buffer.alloc(22 + commentBytes.length);
  footer.writeUInt32LE(0x06054b50, 0);
  footer.writeUInt16LE(entries.length, 8);
  footer.writeUInt16LE(entries.length, 10);
  footer.writeUInt32LE(directory.length, 12);
  footer.writeUInt32LE(body.length, 16);
  footer.writeUInt16LE(commentBytes.length, 20);
  commentBytes.copy(footer, 22);

  const whole = Buffer.concat([body, directory, footer]);
  const buffer = new ArrayBuffer(whole.length);
  new Uint8Array(buffer).set(whole);
  return buffer;
}

/* ── which file belongs to whom ────────────────────────────────────────── */

test('a photo inside a folder belongs to the folder', () => {
  assert.equal(personForPath('Rahul_Sharma/photo1.jpg'), 'Rahul_Sharma');
});

test('a loose photo at the root belongs to its own filename', () => {
  assert.equal(personForPath('Priya Mehta.jpg'), 'Priya Mehta');
});

test('a nested wrapper folder does not become the person', () => {
  // faces.zip/batch/Rahul/one.jpg — the server takes the LAST folder, so a
  // wrapper directory someone zipped by accident does not turn a whole class
  // into one person called "batch".
  assert.equal(personForPath('batch/Rahul/one.jpg'), 'Rahul');
});

test('macOS resource junk is not a person', () => {
  assert.equal(personForPath('__MACOSX/Rahul/._one.jpg'), null);
  assert.equal(personForPath('.DS_Store'), null);
});

test('a file that is not a photo is not counted', () => {
  // The face service skips these, so listing them would promise people it is
  // not going to create.
  assert.equal(personForPath('Rahul/notes.pdf'), null);
  assert.equal(personForPath('Rahul/thumbs.db'), null);
});

test('every extension the service accepts is accepted here', () => {
  for (const ext of ['.jpg', '.jpeg', '.png', '.webp', '.bmp', '.JPG', '.PNG']) {
    assert.equal(personForPath(`Rahul/a${ext}`), 'Rahul', ext);
  }
});

test('a windows path separator reads the same as a slash', () => {
  assert.equal(personForPath('Rahul\\photo1.jpg'), 'Rahul');
});

/* ── reading the archive ───────────────────────────────────────────────── */

test('the people in an ordinary archive, with their photo counts', () => {
  const zip = buildZip([
    'Rahul_Sharma/',
    'Rahul_Sharma/photo1.jpg',
    'Rahul_Sharma/photo2.jpg',
    'Priya_Mehta/',
    'Priya_Mehta/front.png',
  ]);

  const result = peopleInZip(zip);
  assert.deepEqual(result.names, [
    { name: 'Priya_Mehta', photos: 1 },
    { name: 'Rahul_Sharma', photos: 2 },
  ]);
  assert.equal(result.photos, 3);
});

test('names are listed in alphabetical order, not archive order', () => {
  const zip = buildZip(['Zoya/a.jpg', 'Amit/a.jpg', 'Meera/a.jpg']);
  assert.deepEqual(peopleInZip(zip).names.map((n) => n.name), ['Amit', 'Meera', 'Zoya']);
});

test('non-photos are reported as skipped rather than hidden', () => {
  // The count matters: "12 people, 3 files ignored" is the sentence that makes
  // somebody look at the archive again before pressing Upload.
  const zip = buildZip(['Rahul/a.jpg', 'Rahul/notes.pdf', '__MACOSX/Rahul/._a.jpg']);
  const result = peopleInZip(zip);
  assert.equal(result.names.length, 1);
  assert.equal(result.skipped, 2);
});

test('a unicode name survives the read', () => {
  const zip = buildZip(['अनिल कुमार/a.jpg']);
  assert.deepEqual(peopleInZip(zip).names, [{ name: 'अनिल कुमार', photos: 1 }]);
});

test('an archive with a trailing comment is still read', () => {
  // The footer is not the last thing in the file when a comment follows it,
  // which is why it is searched for backwards rather than read from the end.
  const zip = buildZip(['Rahul/a.jpg'], { comment: 'made by some zip tool' });
  assert.deepEqual(peopleInZip(zip).names, [{ name: 'Rahul', photos: 1 }]);
});

test('an empty archive reads as nobody, not as unreadable', () => {
  const result = peopleInZip(buildZip([]));
  assert.deepEqual(result.names, []);
  assert.equal(result.photos, 0);
});

/* ── when it cannot be read ────────────────────────────────────────────── */

test('something that is not a ZIP returns null, never an empty list', () => {
  const notAZip = new ArrayBuffer(400);
  assert.equal(readZipPaths(notAZip), null);
  assert.equal(peopleInZip(notAZip), null);
  // An empty list would read on screen as "this ZIP contains nobody" and stop
  // an upload that would have worked.
});

test('a slice that starts after the index returns null', () => {
  const zip = buildZip(['Rahul/a.jpg', 'Priya/b.jpg']);
  // Pretend we only read the last 40 bytes: the footer is there, the index is
  // not. Guessing from a truncated index would drop people silently.
  const tail = zip.slice(zip.byteLength - 40);
  assert.equal(peopleInZip(tail, zip.byteLength - 40 + 1000), null);
});

test('reading only the tail of a large archive still finds everyone', () => {
  const zip = buildZip(['Rahul/a.jpg', 'Rahul/b.jpg', 'Priya/c.jpg']);
  // The real form reads the last few megabytes of the file; simulate that by
  // handing over a slice plus where it started.
  const start = 10;
  const tail = zip.slice(start);
  assert.deepEqual(
    peopleInZip(tail, start).names,
    [{ name: 'Priya', photos: 1 }, { name: 'Rahul', photos: 2 }],
  );
});

test('a tiny buffer is unreadable rather than a crash', () => {
  assert.equal(peopleInZip(new ArrayBuffer(4)), null);
  assert.equal(peopleInZip(null), null);
});
