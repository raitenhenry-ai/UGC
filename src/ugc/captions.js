import fs from "node:fs";
import config from "../config.js";

// Caption timing for the built-in renderer. Real UGC videos put one or two
// words on screen at a time, popping in exactly as they are spoken - that
// sync is most of what makes an edit feel professional rather than like a
// slideshow with a subtitle.
//
// Word timings come from OpenAI's word-level transcription of the voiceover
// we just generated. When there is no key (or the call fails) we fall back
// to estimating each word from its length, which still tracks the speech
// closely enough to read as synced.

const norm = (word) => String(word).toLowerCase().replace(/[^a-z0-9]/g, "");

// The renderer's font only covers Latin text; emoji and other exotica would
// come out as tofu boxes burned into the video.
export function cleanCaptionText(text) {
  return String(text || "")
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{2190}-\u{21FF}]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function splitWords(text) {
  return cleanCaptionText(text).split(" ").filter(Boolean);
}

// How long a word takes to say: a fixed cost for opening the mouth plus a
// per-character cost, with a beat added for the punctuation after it.
function wordCost(word) {
  const letters = word.replace(/[^A-Za-z0-9']/g, "").length;
  let cost = 0.17 + letters * 0.048;
  if (/[.!?]$/.test(word)) cost += 0.34;
  else if (/[,;:-]$/.test(word)) cost += 0.2;
  return cost;
}

// Seconds this line will take to speak - used to size scenes when there is
// no voiceover audio to measure.
export function estimateLineSeconds(text) {
  const words = splitWords(text);
  if (!words.length) return 1.2;
  return Math.max(1.4, words.reduce((sum, w) => sum + wordCost(w), 0));
}

// Spreads words across `duration` proportionally to how long each takes to
// say. Used on its own as the fallback, and to fill the gaps between words
// the transcript did manage to anchor.
function estimateTimings(words, duration) {
  const costs = words.map(wordCost);
  const total = costs.reduce((a, b) => a + b, 0) || 1;
  // Leave a little air at the end so the last word is not clipped off.
  const usable = Math.max(0.4, duration - 0.08);
  let at = 0;
  return words.map((word, i) => {
    const span = (costs[i] / total) * usable;
    const timing = { word, start: at, end: at + span * 0.94 };
    at += span;
    return timing;
  });
}

// Matches our known script words against the transcript's words. The
// transcript is accurate about *when* things were said but normalises text
// ("$29.99" comes back as "29.99 dollars"), so we keep our own wording and
// borrow only the timings. Words that fail to match are interpolated
// between their neighbours afterwards.
function anchorToTranscript(words, transcript) {
  const anchors = new Array(words.length).fill(null);
  let matched = 0;
  let cursor = 0;
  for (let i = 0; i < words.length; i++) {
    const target = norm(words[i]);
    if (!target) continue;
    for (let k = cursor; k < Math.min(transcript.length, cursor + 4); k++) {
      if (norm(transcript[k].word) !== target) continue;
      anchors[i] = { start: Number(transcript[k].start), end: Number(transcript[k].end) };
      cursor = k + 1;
      matched++;
      break;
    }
  }
  return { anchors, matched };
}

// Fills unanchored runs by sharing the gap between the surrounding anchors
// out by word cost.
function fillGaps(words, anchors, duration) {
  const timings = estimateTimings(words, duration);
  const out = words.map((word, i) => (anchors[i]
    ? { word, start: anchors[i].start, end: anchors[i].end }
    : { word, start: null, end: null }));

  let i = 0;
  while (i < out.length) {
    if (out[i].start !== null) { i++; continue; }
    const runStart = i;
    while (i < out.length && out[i].start === null) i++;
    const runEnd = i - 1;

    const from = runStart > 0 ? out[runStart - 1].end : 0;
    const to = runEnd < out.length - 1 ? out[runEnd + 1].start : duration;
    const span = Math.max(0.12, to - from);
    const costs = [];
    for (let k = runStart; k <= runEnd; k++) costs.push(wordCost(out[k].word));
    const totalCost = costs.reduce((a, b) => a + b, 0) || 1;

    let at = from;
    for (let k = runStart; k <= runEnd; k++) {
      const slice = (costs[k - runStart] / totalCost) * span;
      out[k].start = at;
      out[k].end = at + slice * 0.94;
      at += slice;
    }
  }

  // A transcript that disagrees wildly with the script is worse than no
  // transcript at all.
  return out.every((w) => Number.isFinite(w.start) && Number.isFinite(w.end))
    ? out
    : timings;
}

// Asks OpenAI for word-level timestamps on the rendered voiceover clip.
// Returns null whenever that is not possible - the caller falls back to
// estimated timings and the render carries on.
async function transcribeWords(audioPath) {
  if (!config.openaiApiKey || !config.ugc.wordTimings) return null;
  try {
    const form = new FormData();
    form.append("file", new Blob([fs.readFileSync(audioPath)]), "line.mp3");
    form.append("model", config.ugc.transcribeModel);
    form.append("response_format", "verbose_json");
    form.append("timestamp_granularities[]", "word");

    const res = await fetch("https://api.openai.com/v1/audio/transcriptions", {
      method: "POST",
      headers: { Authorization: `Bearer ${config.openaiApiKey}` },
      body: form,
    });
    if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 160)}`);
    const data = await res.json();
    const words = Array.isArray(data.words) ? data.words : [];
    return words.length ? words : null;
  } catch (err) {
    console.warn("[ugc] word timings unavailable, estimating:", err.message || err);
    return null;
  }
}

// Word timings for one spoken line. `audioPath` is optional - without it
// everything is estimated from the text.
export async function timeLine(text, duration, audioPath) {
  const words = splitWords(text);
  if (!words.length) return [];
  if (!audioPath) return estimateTimings(words, duration);

  const transcript = await transcribeWords(audioPath);
  if (!transcript) return estimateTimings(words, duration);

  const { anchors, matched } = anchorToTranscript(words, transcript);
  if (matched / words.length < 0.4) return estimateTimings(words, duration);
  return fillGaps(words, anchors, duration);
}

// Words that earn the accent colour - numbers, money and the punchy
// claim words are what the eye should catch while scrolling.
const POWER_WORDS = new Set([
  "best", "free", "only", "now", "never", "every", "instantly", "instant",
  "obsessed", "viral", "actually", "seriously", "literally", "insane",
  "favorite", "favourite", "perfect", "worth", "game", "changer", "secret",
  "love", "need", "must", "hooked", "finally", "everywhere", "sold",
]);

function isPowerChunk(words) {
  return words.some((w) => {
    const bare = w.replace(/[^A-Za-z0-9]/g, "");
    return /\d/.test(bare) || /[$£€%]/.test(w) || POWER_WORDS.has(bare.toLowerCase());
  });
}

const MAX_CHUNK_WORDS = 3;
const MAX_CHUNK_CHARS = 18;

// Groups timed words into the 1-3 word cards that go on screen together,
// breaking on sentence punctuation so a card never straddles a full stop.
export function chunkCaptions(timedWords) {
  const chunks = [];
  let current = [];

  const flush = () => {
    if (!current.length) return;
    const words = current.map((w) => w.word);
    chunks.push({
      text: words.join(" ").replace(/[,.;:]+$/, ""),
      start: current[0].start,
      end: current[current.length - 1].end,
      emphasis: isPowerChunk(words),
    });
    current = [];
  };

  for (const word of timedWords) {
    const wouldBe = [...current, word];
    const chars = wouldBe.reduce((n, w) => n + w.word.length + 1, -1);
    if (current.length && (wouldBe.length > MAX_CHUNK_WORDS || chars > MAX_CHUNK_CHARS)) {
      flush();
      current = [word];
    } else {
      current = wouldBe;
    }
    if (/[.!?]$/.test(word.word)) flush();
  }
  flush();

  // Hold each card until the next one starts so the screen is never blank
  // mid-sentence, which reads as a dropped frame.
  for (let i = 0; i < chunks.length; i++) {
    const next = chunks[i + 1];
    chunks[i].end = next ? Math.max(chunks[i].end, next.start) : chunks[i].end + 0.22;
  }
  return chunks;
}
