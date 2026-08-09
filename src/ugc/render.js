import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import config from "../config.js";
import { speakLines, ttsConfigured } from "./voice.js";
import { timeLine, chunkCaptions, cleanCaptionText, estimateLineSeconds } from "./captions.js";
import { fitCaptionSizes } from "./textfit.js";

// Built-in UGC renderer: no external video API needed. Builds a vertical
// 1080x1920 video from the scraped product images, cut the way a real
// creator's editor would cut it:
//
//   - one scene per spoken line, lasting exactly as long as the line takes
//     to say, so cuts land on sentence boundaries
//   - a slow Ken Burns push on every scene (alternating in/out) - static
//     stills are what make generated video read as a slideshow
//   - word-by-word captions popping in on the beat of the voiceover, with
//     numbers and claim words in the accent colour
//   - crossfades between scenes, a retention progress bar, a graded look
//     and a scrim so captions stay readable over any product photo
//   - voiceover mixed to broadcast loudness, with an optional music bed
//     ducked underneath it

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const proc = spawn(cmd, args);
    let stderr = "";
    proc.stderr.on("data", (d) => (stderr += d));
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${cmd} exited with ${code}: ${stderr.slice(-1500)}`));
    });
  });
}

async function probeDuration(filePath) {
  return new Promise((resolve, reject) => {
    const proc = spawn(config.ffprobePath, [
      "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", filePath,
    ]);
    let out = "";
    proc.stdout.on("data", (d) => (out += d));
    proc.on("error", reject);
    proc.on("close", () => resolve(Number(out.trim()) || 0));
  });
}

function escapeFilterPath(p) {
  return p.replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "\\'");
}

// Output frame.
const W = 1080;
const H = 1920;

// Scenes are composited at 1.5x and zoomed back down, so the Ken Burns
// push is a crop of a larger image rather than an upscale of a small one.
const SUPER = 1.5;
const SW = Math.round(W * SUPER);
const SH = Math.round(H * SUPER);

const ZOOM_MAX = 1.12;
const CAPTION_Y = 1286;      // above the platform UI, below the product shot
const CAPTION_MAX_W = 920;   // keeps captions clear of the frame edges
const GAP = 0.16;            // breath between spoken lines
const TAIL = 0.7;            // hold at the end so the CTA can land

// ---------------------------------------------------------------- visuals

// Builds the still that a scene zooms across: the product shot, with a soft
// drop shadow, over a blurred and darkened copy of itself. Rendered once as
// a PNG - the blur is far too expensive to run on every frame of the zoom.
const FG_W = SW - 150;
const FG_H = SH - 980;
const FG_LIFT = 230;   // sit the product above the caption band
const SHADOW_PAD = 60;

async function buildComposite(image, outPath) {
  const filter = image
    ? `[0:v]split=2[bg][fg];` +
      // Blur small and scale up - visually identical, ~40x cheaper.
      `[bg]scale=${Math.round(SW / 6)}:${Math.round(SH / 6)}:force_original_aspect_ratio=increase,` +
      `crop=${Math.round(SW / 6)}:${Math.round(SH / 6)},gblur=sigma=9,` +
      `scale=${SW}:${SH},eq=brightness=-0.10:saturation=1.10:contrast=1.02[bgb];` +
      `[fg]scale=${FG_W}:${FG_H}:force_original_aspect_ratio=decrease:flags=lanczos,` +
      `eq=saturation=1.10:contrast=1.06[fgs];` +
      `[fgs]split=2[fgA][fgB];` +
      // A blurred black silhouette of the product shot, offset down: it is
      // what stops the photo looking pasted onto the background.
      `[fgA]format=rgba,colorchannelmixer=rr=0:rg=0:rb=0:gr=0:gg=0:gb=0:br=0:bg=0:bb=0:aa=0.5,` +
      `pad=iw+${SHADOW_PAD * 2}:ih+${SHADOW_PAD * 2}:${SHADOW_PAD}:${SHADOW_PAD}:color=black@0,` +
      `gblur=sigma=20[sh];` +
      `[bgb][sh]overlay=(W-w)/2:(H-h)/2-${FG_LIFT - 18}[shaded];` +
      `[shaded][fgB]overlay=(W-w)/2:(H-h)/2-${FG_LIFT}[out]`
    : `[0:v]null[out]`;

  const args = ["-y"];
  if (image) {
    args.push("-i", image);
  } else {
    // Pages with no usable imagery still need a background that looks
    // deliberate rather than like a failed render.
    args.push("-f", "lavfi", "-i",
      `gradients=s=${SW}x${SH}:c0=0x2b3470:c1=0x0b0e1c:x0=0:y0=0:x1=${SW}:y1=${SH}:nb_colors=2`);
  }
  args.push("-filter_complex", filter, "-map", "[out]", "-frames:v", "1", outPath);

  await run(config.ffmpegPath, args);
  return outPath;
}

// The scrim: a smooth black-to-transparent gradient laid over the bottom of
// every frame so white captions stay readable over a white product photo.
// Built once per render as an RGBA still - stacking translucent boxes
// instead leaves visible banding across the picture.
const SCRIM_TOP = 900;

async function buildScrim(outPath) {
  await run(config.ffmpegPath, [
    "-y", "-f", "lavfi", "-i", `color=c=black:s=${W}x${H}`,
    "-vf",
    `format=rgba,geq=r=0:g=0:b=0:` +
    `a='if(lt(Y,${SCRIM_TOP}),0,255*0.66*pow((Y-${SCRIM_TOP})/(${H - SCRIM_TOP}),1.5))'`,
    "-frames:v", "1", outPath,
  ]);
  return outPath;
}

// The Ken Burns move. Even scenes push in, odd scenes pull out, and each
// drifts sideways so no two consecutive scenes move the same way.
function zoompanFilter(index, frames) {
  const step = ((ZOOM_MAX - 1) / frames).toFixed(6);
  const pushIn = index % 2 === 0;
  const z = pushIn
    ? `'min(zoom+${step},${ZOOM_MAX})'`
    : `'if(eq(on,0),${ZOOM_MAX},max(zoom-${step},1.0))'`;
  const drift = index % 4 < 2 ? 0.18 : -0.18;
  return (
    `zoompan=z=${z}:` +
    `x='(iw-iw/zoom)/2+${drift}*(iw-iw/zoom)*(on/${frames})':` +
    `y='(ih-ih/zoom)/2':` +
    `d=${frames}:s=${W}x${H}:fps=${config.ugc.fps}`
  );
}

// Caption cards. Each is its own drawtext with an `enable` window, the text
// held in a file so nothing has to survive filter-string escaping. Cards
// rise the last few pixels into place as they appear, which is what makes
// them read as animated rather than as subtitles.
function captionFilters(chunks, workDir) {
  if (!config.fontPath) return [];
  const font = escapeFilterPath(config.fontPath);
  const filters = [];

  for (const [i, chunk] of chunks.entries()) {
    const text = chunk.text;
    if (!text) continue;

    const file = path.join(workDir, `cap${i}.txt`);
    fs.writeFileSync(file, text);

    const size = chunk.fontSize;
    const color = chunk.emphasis ? config.ugc.accentColor : "white";
    const start = chunk.start.toFixed(3);
    const end = chunk.end.toFixed(3);

    filters.push(
      `drawtext=textfile='${escapeFilterPath(file)}':fontfile='${font}':` +
      `fontsize=${size}:fontcolor=${color}:` +
      `borderw=9:bordercolor=black@0.92:` +
      `shadowcolor=black@0.45:shadowx=0:shadowy=8:` +
      `x=(w-text_w)/2:` +
      `y='${CAPTION_Y}+26*max(0,1-(t-${start})/0.11)':` +
      `enable='between(t,${start},${end})'`
    );
  }
  return filters;
}

// Small persistent chip naming the product, so a scroller who never hears
// the audio still knows what they are looking at.
function brandChipFilter(label, workDir) {
  if (!config.fontPath || !label) return null;
  const file = path.join(workDir, "chip.txt");
  fs.writeFileSync(file, label.toUpperCase().slice(0, 34));
  return (
    `drawtext=textfile='${escapeFilterPath(file)}':` +
    `fontfile='${escapeFilterPath(config.fontPath)}':` +
    `fontsize=32:fontcolor=white@0.94:` +
    `box=1:boxcolor=black@0.42:boxborderw=20:x=60:y=104`
  );
}

// Retention bar across the bottom.
function progressFilter(total) {
  return (
    `drawbox=x=0:y=${H - 9}:w=${W}:h=9:color=white@0.16:t=fill,` +
    `drawbox=x=0:y=${H - 9}:w='(t/${total.toFixed(3)})*iw':` +
    `h=9:color=${config.ugc.accentColor}@0.95:t=fill`
  );
}

// Renders one scene to its own mp4: zoom, grade, scrim. Text and audio are
// layered on afterwards, over the assembled timeline - burning captions in
// here instead would cross-dissolve them at every transition.
async function renderScene({ composite, scrim, seconds, index, workDir }) {
  const out = path.join(workDir, `scene${index}.mp4`);
  const frames = Math.ceil(seconds * config.ugc.fps) + 2;

  await run(config.ffmpegPath, [
    "-y", "-loop", "1", "-i", composite, "-loop", "1", "-i", scrim,
    "-filter_complex",
    `[0:v]${zoompanFilter(index, frames)},vignette=PI/4.5[kb];` +
    `[kb][1:v]overlay=0:0,format=yuv420p[v]`,
    "-map", "[v]",
    "-t", seconds.toFixed(3),
    "-r", String(config.ugc.fps),
    // Intermediate: near-lossless, fast - the final pass does the real encode.
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "16",
    "-pix_fmt", "yuv420p",
    out,
  ]);
  return out;
}

// ------------------------------------------------------------------ audio

// Glues the per-line clips into one voice track, padding each to the exact
// scene length so speech and picture cannot drift apart over the video. A
// line whose clip is missing becomes silence of the right length rather
// than shunting every later line out of sync.
async function buildVoiceTrack(spoken, durations, outPath) {
  const args = ["-y"];
  const parts = [];

  for (const [i, entry] of spoken.entries()) {
    const seconds = durations[i].toFixed(3);
    if (entry.clip) args.push("-i", entry.clip.audioPath);
    else args.push("-f", "lavfi", "-t", seconds, "-i", "anullsrc=channel_layout=stereo:sample_rate=48000");
    parts.push(
      `[${i}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,` +
      `apad=whole_dur=${seconds},atrim=end=${seconds},asetpts=N/SR/TB[a${i}]`
    );
  }

  const inputs = spoken.map((_, i) => `[a${i}]`).join("");
  const filter = `${parts.join(";")};${inputs}concat=n=${spoken.length}:v=0:a=1[out]`;

  args.push("-filter_complex", filter, "-map", "[out]", "-c:a", "pcm_s16le", outPath);
  await run(config.ffmpegPath, args);
  return outPath;
}

function musicTrack(settings) {
  if (settings.music === false) return null;
  const wanted = settings.musicPath || config.ugc.musicPath;
  if (wanted && fs.existsSync(wanted)) return wanted;
  // Drop any track into assets/music and every render picks it up.
  const dir = path.join(config.rootDir, "assets", "music");
  if (!fs.existsSync(dir)) return null;
  const found = fs.readdirSync(dir).filter((f) => /\.(mp3|m4a|aac|wav|ogg)$/i.test(f)).sort();
  return found.length ? path.join(dir, found[0]) : null;
}

// ------------------------------------------------------------------ mixdown

// Crossfades the scenes into one timeline and mixes the audio under it.
async function assemble({
  scenes, durations, chunks, brandLabel, workDir, voicePath, musicPath, total, outputPath,
}) {
  const T = config.ugc.transitionSeconds;
  const args = ["-y"];
  for (const scene of scenes) args.push("-i", scene);

  const voiceIndex = voicePath ? scenes.length : -1;
  if (voicePath) args.push("-i", voicePath);
  const musicIndex = musicPath ? scenes.length + (voicePath ? 1 : 0) : -1;
  if (musicPath) args.push("-stream_loop", "-1", "-i", musicPath);

  // Video: chain xfades. Each scene was rendered T seconds longer than its
  // slot, and the transition eats exactly that overlap, so the audio stays
  // aligned no matter how many scenes there are.
  const chain = [];
  const TRANSITIONS = ["fade", "smoothleft", "fade", "smoothup", "fade", "smoothright"];
  let last = "[0:v]";
  let offset = 0;
  for (let i = 1; i < scenes.length; i++) {
    offset += durations[i - 1];
    const label = `[x${i}]`;
    chain.push(
      `${last}[${i}:v]xfade=transition=${TRANSITIONS[(i - 1) % TRANSITIONS.length]}:` +
      `duration=${T}:offset=${offset.toFixed(3)}${label}`
    );
    last = label;
  }

  // Text layer, on top of the finished cut so nothing fades with a scene.
  const chip = brandChipFilter(brandLabel, workDir);
  chain.push(`${last}${[
    ...(chip ? [chip] : []),
    ...captionFilters(chunks, workDir),
    progressFilter(total),
    "format=yuv420p",
  ].join(",")}[vout]`);

  // Audio: speech lands mid-transition, so nudge it by half a crossfade.
  const lead = Math.round((T / 2) * 1000);
  const norm = config.normalizeAudio ? ",loudnorm=I=-14:TP=-1.5:LRA=11" : "";

  if (voiceIndex >= 0 && musicIndex >= 0) {
    chain.push(
      `[${voiceIndex}:a]adelay=${lead}|${lead},aresample=48000,` +
      `aformat=sample_fmts=fltp:channel_layouts=stereo,apad[vpad]`,
      `[vpad]asplit=2[voA][voB]`,
      `[${musicIndex}:a]volume=${config.ugc.musicVolume},aresample=48000,` +
      `aformat=sample_fmts=fltp:channel_layouts=stereo,afade=t=in:st=0:d=1.2[mu]`,
      // Music ducks out of the way whenever the creator is talking.
      `[mu][voA]sidechaincompress=threshold=0.03:ratio=14:attack=6:release=380[duck]`,
      `[voB][duck]amix=inputs=2:normalize=0:duration=longest${norm}[aout]`
    );
  } else if (voiceIndex >= 0) {
    chain.push(
      `[${voiceIndex}:a]adelay=${lead}|${lead},aresample=48000,` +
      `aformat=sample_fmts=fltp:channel_layouts=stereo,apad${norm}[aout]`
    );
  } else if (musicIndex >= 0) {
    chain.push(
      `[${musicIndex}:a]volume=${Math.min(0.5, config.ugc.musicVolume * 2.5)},` +
      `aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,` +
      `afade=t=in:st=0:d=1.2${norm}[aout]`
    );
  } else {
    // Some platforms reject a video with no audio stream at all.
    args.push("-f", "lavfi", "-i", "anullsrc=channel_layout=stereo:sample_rate=48000");
    chain.push(`[${scenes.length}:a]anull[aout]`);
  }

  args.push(
    "-filter_complex", chain.join(";"),
    "-map", "[vout]", "-map", "[aout]",
    "-t", total.toFixed(3),
    "-r", String(config.ugc.fps),
    "-c:v", "libx264", "-preset", config.videoPreset, "-crf", String(config.videoCrf),
    "-profile:v", "high", "-level", "4.1", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "192k", "-ar", "48000",
    "-movflags", "+faststart",
    outputPath
  );
  await run(config.ffmpegPath, args);
}

// -------------------------------------------------------------- entrypoint

// Full local render. Returns { outputPath, durationSeconds }.
export async function renderLocalVideo({
  script, images = [], product = null, workDir, outputPath, settings = {},
}) {
  fs.mkdirSync(workDir, { recursive: true });

  const lines = [script.hook, ...script.scenes, script.cta]
    .map(cleanCaptionText)
    .filter(Boolean);
  if (!lines.length) throw new Error("Script has no lines to render");

  // 1. Voice each line separately so scenes can be cut to the speech.
  let clips = null;
  if (ttsConfigured()) {
    try {
      clips = await speakLines(lines, path.join(workDir, "voice"), {
        voice: settings.voice,
        tone: script.tone || settings.tone,
      });
    } catch (err) {
      console.warn("[ugc] voiceover skipped:", err.message || err);
      clips = null;
    }
  }

  // 2. Scene lengths: measured from the audio when we have it, estimated
  //    from the wording when we do not.
  const spoken = [];
  for (const [i, line] of lines.entries()) {
    const clip = clips?.find((c) => c.index === i) || null;
    const seconds = clip ? await probeDuration(clip.audioPath) : estimateLineSeconds(line);
    spoken.push({ line, clip, seconds: Math.max(seconds, 0.8) });
  }
  const durations = spoken.map((s) => Math.max(1.5, s.seconds + GAP));
  const total = durations.reduce((a, b) => a + b, 0) + TAIL;

  // 3. Word timings -> caption cards on the video's own timeline, offset by
  //    the half-crossfade the voice track is delayed by so text and speech
  //    land together. Each line's cards are held back from the next line's
  //    slot so two captions are never up at once.
  const T = config.ugc.transitionSeconds;
  const allChunks = [];
  let cursor = 0;
  for (const [i, entry] of spoken.entries()) {
    const timed = await timeLine(entry.line, entry.seconds, entry.clip?.audioPath);
    const base = cursor + T / 2;
    for (const chunk of chunkCaptions(timed)) {
      const start = base + chunk.start;
      const end = Math.min(base + Math.min(chunk.end, durations[i]), total);
      if (end > start) {
        allChunks.push({ ...chunk, text: chunk.text.toUpperCase(), start, end });
      }
    }
    cursor += durations[i];
  }

  // Size every caption in one pass so none of them overrun the safe width.
  const sizes = await fitCaptionSizes(
    allChunks.map((c) => c.text), workDir, { maxWidth: CAPTION_MAX_W }
  );
  allChunks.forEach((chunk, i) => { chunk.fontSize = sizes[i]; });

  // 4. Render the scenes. Every scene runs one crossfade longer than its
  //    slot (the last one holds instead) so the fades have frames to eat.
  const brandLabel = settings.brandChip === false
    ? null
    : (product?.brand || product?.name || null);

  const scrim = await buildScrim(path.join(workDir, "scrim.png"));
  const scenes = [];
  for (let i = 0; i < spoken.length; i++) {
    const image = images.length ? images[i % images.length] : null;
    const composite = await buildComposite(image, path.join(workDir, `comp${i}.png`));
    const isLast = i === spoken.length - 1;
    scenes.push(await renderScene({
      composite,
      scrim,
      seconds: durations[i] + (isLast ? TAIL : T),
      index: i,
      workDir,
    }));
  }

  // 5. Voice track, then the mixdown.
  let voicePath = null;
  if (spoken.some((entry) => entry.clip)) {
    try {
      voicePath = await buildVoiceTrack(spoken, durations, path.join(workDir, "voice.wav"));
    } catch (err) {
      console.warn("[ugc] voice track failed, rendering silent:", err.message || err);
    }
  }

  await assemble({
    scenes,
    durations,
    chunks: allChunks,
    brandLabel,
    workDir,
    voicePath,
    musicPath: musicTrack(settings),
    total,
    outputPath,
  });

  return { outputPath, durationSeconds: await probeDuration(outputPath) };
}
