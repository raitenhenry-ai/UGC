import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import config from "../config.js";

// Sizes caption text to the frame. drawtext cannot shrink to fit, so the
// renderer has to know how wide a string will actually be before it picks a
// font size - and guessing from the character count does not work: in the
// stock font a capital W is nearly twice the width of an I, so the same
// 16-character caption can come out anywhere from 850 to 1650 pixels.
//
// So we measure. Every caption in the video is drawn once onto a single
// scratch canvas at a reference size, the frame is read back as raw
// greyscale, and each row's ink is measured. One ffmpeg call for the whole
// video, and the widths are exact for the font actually in use.

const REF_SIZE = 80;
const CANVAS_W = 1800;
const ROW_H = 120;
const BATCH = 48;

// Worst case in a bold sans: all-caps M's and W's.
const FALLBACK_EM = 0.78;

function escapeFilterPath(p) {
  return p.replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "\\'");
}

function rawFrame(args) {
  return new Promise((resolve, reject) => {
    const proc = spawn(config.ffmpegPath, args);
    const chunks = [];
    let stderr = "";
    proc.stdout.on("data", (d) => chunks.push(d));
    proc.stderr.on("data", (d) => (stderr += d));
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0) resolve(Buffer.concat(chunks));
      else reject(new Error(`ffmpeg exited with ${code}: ${stderr.slice(-600)}`));
    });
  });
}

async function measureBatch(texts, workDir, offset) {
  const height = texts.length * ROW_H;
  const font = escapeFilterPath(config.fontPath);

  const draws = texts.map((text, i) => {
    const file = path.join(workDir, `fit${offset + i}.txt`);
    fs.writeFileSync(file, text);
    return (
      `drawtext=textfile='${escapeFilterPath(file)}':fontfile='${font}':` +
      `fontsize=${REF_SIZE}:fontcolor=white:x=40:y=${i * ROW_H + 16}`
    );
  });

  const raw = await rawFrame([
    "-v", "error",
    "-f", "lavfi", "-i", `color=c=black:s=${CANVAS_W}x${height}`,
    "-vf", draws.join(","),
    "-frames:v", "1", "-pix_fmt", "gray", "-f", "rawvideo", "-",
  ]);
  if (raw.length < CANVAS_W * height) throw new Error("short frame from ffmpeg");

  return texts.map((_, i) => {
    let max = -1;
    for (let y = i * ROW_H; y < (i + 1) * ROW_H; y++) {
      const row = y * CANVAS_W;
      for (let x = CANVAS_W - 1; x > max; x--) {
        if (raw[row + x] > 40) { max = x; break; }
      }
    }
    // Text starts at x=40; anything unmeasurable falls back to an estimate.
    return max < 40 ? null : max - 40 + 1;
  });
}

// Rendered width of each string, in pixels, at REF_SIZE.
async function measureAll(texts, workDir) {
  const widths = [];
  for (let i = 0; i < texts.length; i += BATCH) {
    widths.push(...await measureBatch(texts.slice(i, i + BATCH), workDir, i));
  }
  return widths;
}

// Picks the largest font size at which each caption still fits inside
// `maxWidth`, clamped to a readable range. Falls back to a conservative
// estimate if measuring is not possible.
export async function fitCaptionSizes(texts, workDir, { maxWidth, min = 46, max = 104 }) {
  const clamp = (size) => Math.max(min, Math.min(max, Math.floor(size)));
  const estimate = (text) => clamp(maxWidth / (FALLBACK_EM * Math.max(1, text.length)));

  if (!config.fontPath || !texts.length) return texts.map(estimate);

  let widths;
  try {
    widths = await measureAll(texts, workDir);
  } catch (err) {
    console.warn("[ugc] caption measuring failed, estimating sizes:", err.message || err);
    return texts.map(estimate);
  }

  return texts.map((text, i) => {
    const width = widths[i];
    if (!width) return estimate(text);
    return clamp((maxWidth / width) * REF_SIZE);
  });
}
