// ffmpeg output args that carry a camera's sound into anything a browser plays.
//
// Cameras and NVRs send G.711 (pcm_alaw / pcm_mulaw). MP4, HLS and MediaSource
// can't hold it, which is why playback, export and backfill used to drop audio
// with `-an` (so recordings had no sound). G.711 at 8 kHz mono costs next to
// nothing to re-encode, so re-encode it to AAC-LC instead.
//
//   • `0:a:0?`  a camera without a microphone just has no audio track; ffmpeg
//               does not fail on the missing stream.
//   • aresample=async=1  fills gaps in the NVR's audio with silence (and trims
//               overlaps), so the audio track stays continuous. MediaSource
//               only plays where EVERY track is buffered; a hole in the audio
//               would otherwise stall the picture.
//
// Callers must map video explicitly (`-map 0:v:0`): once one `-map` is given,
// ffmpeg selects only what is mapped.
const AAC_AUDIO_ARGS = Object.freeze([
  '-map', '0:a:0?',
  '-c:a', 'aac', '-ar', '48000', '-ac', '1', '-b:a', '64k',
  '-af', 'aresample=async=1',
]);

// Noise suppression, per camera (Camera.noiseSuppression).
//   • highpass  removes the rumble below speech: wind, air blast, motor hum.
//   • afftdn    lowers steady noise (fan, AC, hiss) by up to `nr` dB; sound
//               below about `nf` dB counts as noise. Do NOT add tn=1 (track
//               the noise floor): measured on speech with fan noise, it left
//               2-3 dB of reduction where the fixed floor gives 7-20 dB.
// Chosen over a speech-only AI filter on purpose: that would also remove
// breaking glass, bangs and footsteps, which a security recording must keep.
//
// Not part of AAC_AUDIO_ARGS: evidence packs, NVR exports and speech search
// use those args and must get the sound as the camera sent it.
const NOISE_LEVELS = Object.freeze(['off', 'light', 'strong']);
const NOISE_FILTERS = Object.freeze({
  light:  'highpass=f=120,afftdn=nr=12:nf=-30',
  strong: 'highpass=f=150,afftdn=nr=20:nf=-25',
});

/** ffmpeg audio filter for a level, or null for off / unset / unknown. */
function noiseFilter(level) {
  return Object.hasOwn(NOISE_FILTERS, level ?? '') ? NOISE_FILTERS[level] : null;
}

module.exports = { AAC_AUDIO_ARGS, NOISE_LEVELS, noiseFilter };
