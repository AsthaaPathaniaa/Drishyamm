const path = require('node:path');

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
//
//   light   highpass (rumble: wind, air blast) + afftdn (steady fan / AC / hiss).
//           Sound below about `nf` dB counts as noise, so nf must stay BELOW a
//           quiet voice: people far from a camera sit at -35 to -45 dB, and
//           nf=-30 cut them by 2-7 dB along with the fan. Keeps bangs and glass.
//           Do NOT add tn=1 (track the noise floor): it nearly cancels the filter.
//   strong  Clearest voice. dynaudnorm first brings a quiet voice up to normal
//           (at most 10x), because the voice model only recognises speech at a
//           normal level; then arnndn keeps speech and removes the rest. 15% of the
//           sound from BEFORE levelling is mixed back in, so bangs and glass stay
//           audible, though fainter (about 6-11 dB). Do not use arnndn's own `mix`
//           for that: it mixes in the levelled sound, where the fan is louder.
//           dynaudnorm looks ahead about f x g ms. Live uses a shorter one: about
//           0.8 s of extra delay instead of 1.1 s. Below that, a loud fan is let
//           through (about 5 dB removed instead of 17).
//
// Not part of AAC_AUDIO_ARGS: evidence packs, NVR exports and speech search
// use those args and must get the sound as the camera sent it.
const NOISE_LEVELS = Object.freeze(['off', 'light', 'strong']);
const VOICE_MODEL = path.join(__dirname, '../../assets/noise/beguiling-drafter.rnnn');
const voiceFilter = (levelling) => 'highpass=f=120,asplit[nsVoice][nsOrig];'
  + `[nsVoice]dynaudnorm=${levelling}:p=0.7:m=10,aresample=48000,arnndn=m='${VOICE_MODEL}'[nsClean];`
  + '[nsOrig]volume=0.15,aresample=48000[nsQuiet];'
  + '[nsClean][nsQuiet]amix=inputs=2:duration=longest:normalize=0';

/**
 * ffmpeg audio filter for a level, or null for off / unset / unknown.
 * live: someone is listening now, so keep the delay short.
 */
function noiseFilter(level, { live = false } = {}) {
  if (level === 'light') return 'highpass=f=120,afftdn=nr=12:nf=-45';
  if (level === 'strong') return voiceFilter(live ? 'f=150:g=5' : 'f=200:g=5');
  return null;
}

module.exports = { AAC_AUDIO_ARGS, NOISE_LEVELS, noiseFilter };
