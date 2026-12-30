// Noise suppression of stored segments, with the real ffmpeg. Video is mpeg4 so
// it runs on builds without libx264.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { _internals: sync } = require('../src/services/recordingSync.service');

const have = spawnSync('ffmpeg', ['-version']).status === 0 && spawnSync('ffprobe', ['-version']).status === 0;
const d = have ? describe : describe.skip;

function run(bin, args) {
  const r = spawnSync(bin, args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`${bin}: ${r.stderr}`);
  return r.stdout + r.stderr;
}
const streams = (f) => JSON.parse(run('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', f])).streams;
const videoHash = (f) => run('ffmpeg', ['-v', 'error', '-i', f, '-map', '0:v:0', '-c', 'copy', '-f', 'streamhash', '-']).trim();
const level = (f, track) => parseFloat(/mean_volume: (-?[\d.]+)/.exec(
  run('ffmpeg', ['-hide_banner', '-i', f, '-map', `0:a:${track}`, '-af', 'atrim=1.5,volumedetect', '-f', 'null', '-']))[1]);

d('denoiseSegment', () => {
  let dir;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'denoise-')); });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  function clip(name, { audio = true, seconds = 4, noise = 0.005 } = {}) {
    const f = path.join(dir, name);
    run('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `testsrc=s=160x120:r=10:d=${seconds}`,
      ...(audio ? ['-f', 'lavfi', '-i', `anoisesrc=r=8000:a=${noise}:c=white:d=${seconds}`] : []),
      '-c:v', 'mpeg4', ...(audio ? ['-c:a', 'aac'] : []), '-movflags', 'frag_keyframe+empty_moov', f]);
    return f;
  }

  test('clean track first and default, original second, picture untouched, mtime kept', async () => {
    const f = clip('a.mp4');
    const old = new Date('2026-01-02T03:04:05Z');
    fs.utimesSync(f, old, old);
    const video = videoHash(f);
    const before = await sync.probeSegment(f);
    expect(before).toMatchObject({ hasAudio: true, denoised: false });

    expect(await sync.denoiseSegment(f, dir, 'light', before.durationSec)).toBe(true);

    const s = streams(f);
    expect(s.map((x) => x.codec_type)).toEqual(['video', 'audio', 'audio']);
    expect(s.slice(1).map((x) => x.disposition.default)).toEqual([1, 0]);
    expect(videoHash(f)).toBe(video);
    expect(level(f, 0)).toBeLessThan(level(f, 1) - 5);          // steady noise really drops
    const after = await sync.probeSegment(f);
    expect(after.denoised).toBe(true);                          // so the next pass skips it
    expect(Math.abs(after.durationSec - before.durationSec)).toBeLessThan(0.3);
    expect(await sync.isFragmented(f)).toBe(false);
    expect(fs.statSync(f).mtimeMs).toBe(old.getTime());
    expect(fs.readdirSync(dir)).toEqual(['a.mp4']);
  });

  // A person far from the camera: a voice-like sound at -45 dB, no noise. The first
  // version of the filter took it for noise (light -7 dB, strong -15 dB).
  test('a quiet, distant voice is not turned down', async () => {
    for (const lvl of ['light', 'strong']) {
      const f = path.join(dir, `${lvl}.mp4`);
      const voice = [150, 300, 450, 600, 900, 1200, 2400].map((hz) => `sin(2*PI*${hz}*t)`).join('+');
      run('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=s=160x120:r=10:d=6',
        '-f', 'lavfi', '-i', `aevalsrc=0.004*(${voice})*(0.5+0.5*sin(2*PI*4*t)):s=8000:d=6`,
        '-c:v', 'mpeg4', '-c:a', 'aac', f]);
      await sync.denoiseSegment(f, dir, lvl, 6);
      // A steady tone is harder on the filter than speech, hence 4 dB of room.
      expect(level(f, 0)).toBeGreaterThan(level(f, 1) - 4);
    }
  });

  test('strong removes a loud fan, which light mostly leaves', async () => {
    const a = clip('a.mp4', { noise: 0.02 });
    const b = clip('b.mp4', { noise: 0.02 });
    await sync.denoiseSegment(a, dir, 'light', 4);
    await sync.denoiseSegment(b, dir, 'strong', 4);
    expect(level(b, 0)).toBeLessThan(level(b, 1) - 10);
    expect(level(b, 0)).toBeLessThan(level(a, 0) - 5);
  });

  test('stitching keeps both tracks in order, clean one default', async () => {
    const a = clip('a.mp4');
    const b = clip('b.mp4');
    await sync.denoiseSegment(a, dir, 'light', 4);
    await sync.denoiseSegment(b, dir, 'light', 4);
    const out = path.join(dir, 'joined.mp4');
    expect(await sync.ffmpegConcat([a, b], out)).toBe(true);
    const s = streams(out);
    expect(s.map((x) => x.codec_type)).toEqual(['video', 'audio', 'audio']);
    expect(s.slice(1).map((x) => x.disposition.default)).toEqual([1, 0]);
    expect(level(out, 0)).toBeLessThan(level(out, 1) - 5);
  });

  test('stitching still works with one audio track and with none', async () => {
    for (const audio of [true, false]) {
      const a = clip('a.mp4', { audio });
      const out = path.join(dir, `out-${audio}.mp4`);
      expect(await sync.ffmpegConcat([a, a], out)).toBe(true);
      expect(streams(out)).toHaveLength(audio ? 2 : 1);
    }
  });

  test('off, a failure and a short result all leave the recording byte for byte', async () => {
    const f = clip('a.mp4');
    const silent = clip('silent.mp4', { audio: false });
    for (const [file, lvl, dur] of [[f, 'off', 4], [f, null, 4], [silent, 'light', 4], [f, 'light', 60]]) {
      const bytes = fs.readFileSync(file);
      expect(await sync.denoiseSegment(file, dir, lvl, dur)).toBe(false);
      expect(fs.readFileSync(file).equals(bytes)).toBe(true);
    }
    expect(fs.readdirSync(dir).sort()).toEqual(['a.mp4', 'silent.mp4']);
  });
});

test('planBatches never joins a denoised segment to one that is not', () => {
  const seg = (sec, denoised) => ({ start: new Date(sec * 1000), durationSec: 10, denoised });
  const plan = sync.planBatches([seg(0, false), seg(10, false), seg(20, true), seg(30, true)]);
  expect(plan.map((b) => b.map((s) => s.denoised))).toEqual([[false, false], [true, true]]);
});
