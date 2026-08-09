import fs from "node:fs";
import path from "node:path";
import config from "../config.js";
import { cleanCaptionText } from "./captions.js";

// Voiceover for the built-in renderer. Each spoken line is generated as its
// own clip rather than one long take: that gives the renderer a real
// duration per scene (so cuts land on sentence boundaries instead of on an
// arbitrary average) and a short clip to pull word timings from.

// gpt-4o-mini-tts takes a plain-English delivery brief. Without one the read
// is a news anchor, which is the fastest way to make a UGC video look fake.
const DELIVERY = {
  casual:
    "Speak like a real person filming a video on their phone for friends: warm, " +
    "relaxed, conversational. Vary the pace, let some words run together, and " +
    "sound genuinely amused rather than polished.",
  excited:
    "Speak with real, unforced excitement - fast, bright and a little breathless, " +
    "like you just found something you cannot wait to show someone. Punch the key " +
    "words, but never sound like an advert.",
  professional:
    "Speak like a trusted reviewer talking straight to camera: clear, measured and " +
    "confident, with warmth. Land each point deliberately.",
  storytelling:
    "Speak like you are telling a friend a short personal story. Start low-key and " +
    "let the energy build toward the payoff. Use natural pauses.",
};

export function ttsConfigured() {
  return Boolean(config.openaiApiKey);
}

// One line of speech -> an mp3 on disk. Throws so the caller can decide
// whether to fall back to a silent render.
async function speak(text, outPath, { voice, tone, speed }) {
  const res = await fetch("https://api.openai.com/v1/audio/speech", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.openaiApiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: config.ugc.ttsModel,
      voice: voice || config.ugc.ttsVoice,
      input: text.slice(0, 2000),
      instructions: DELIVERY[tone] || DELIVERY.casual,
      speed,
      response_format: "mp3",
    }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Voiceover failed (${res.status}): ${body.slice(0, 300)}`);
  }
  fs.writeFileSync(outPath, Buffer.from(await res.arrayBuffer()));
  return outPath;
}

// Generates one clip per line. Returns null (not an error) when no key is
// configured - the renderer still produces a silent video.
export async function speakLines(lines, workDir, { voice, tone, speed } = {}) {
  if (!ttsConfigured()) return null;
  fs.mkdirSync(workDir, { recursive: true });

  const clips = [];
  for (const [i, line] of lines.entries()) {
    const text = cleanCaptionText(line);
    if (!text) continue;
    const outPath = path.join(workDir, `line${i}.mp3`);
    try {
      clips.push({
        index: i,
        text: line,
        audioPath: await speak(text, outPath, {
          voice,
          tone,
          speed: speed ?? config.ugc.ttsSpeed,
        }),
      });
    } catch (err) {
      // The first failure is almost always a bad key or an exhausted quota,
      // which is worth surfacing. Later ones are usually transient, and one
      // silent line beats losing the whole voiceover.
      if (!clips.length) throw err;
      console.warn(`[ugc] line ${i} has no voiceover:`, err.message || err);
    }
  }
  return clips;
}
