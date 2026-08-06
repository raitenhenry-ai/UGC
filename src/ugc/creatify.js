import fs from "node:fs";
import config from "../config.js";
import { spokenText } from "./script.js";

// Creatify "Link to Video" provider. Unlike HeyGen (which renders our script
// onto an avatar) Creatify takes the product URL directly: it scrapes the
// page, writes its own ad script and picks b-roll, then renders a finished
// UGC-style video. Flow:
//   1. POST /api/links/           -> turn the URL into a "link" id
//   2. POST /api/link_to_videos/  -> start the render, get a task id
//   3. GET  /api/link_to_videos/{id}/ (poll) -> status done + video_output url
// Auth is a pair of headers, X-API-ID + X-API-KEY, from the Creatify account.

const API = "https://api.creatify.ai";
const POLL_MS = 10 * 1000;
const MAX_WAIT_MS = 20 * 60 * 1000;

export function creatifyConfigured() {
  return Boolean(config.ugc.creatifyApiId && config.ugc.creatifyApiKey);
}

async function call(path, options = {}) {
  const res = await fetch(`${API}${path}`, {
    ...options,
    headers: {
      "X-API-ID": config.ugc.creatifyApiId,
      "X-API-KEY": config.ugc.creatifyApiKey,
      "Content-Type": "application/json",
      ...options.headers,
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = data.error || data.detail || data.message ||
      JSON.stringify(data).slice(0, 300);
    throw new Error(`Creatify ${path} failed (${res.status}): ${detail}`);
  }
  return data;
}

// Step 1: hand Creatify the product URL; it scrapes the page and returns a
// reusable "link" id that the video generator consumes.
async function createLink(url) {
  const data = await call("/api/links/", {
    method: "POST",
    body: JSON.stringify({ url }),
  });
  const linkId = data.id || data.link?.id;
  if (!linkId) {
    throw new Error(`Creatify link creation returned no id: ${JSON.stringify(data).slice(0, 200)}`);
  }
  return linkId;
}

// Step 2: kick off the render and resolve with Creatify's task id. Optional
// overrides (avatar/voice/script/style) come from env; anything left unset
// lets Creatify choose, which is what its "auto" defaults are tuned for.
export async function startLinkVideo({ productUrl, script, settings = {} }) {
  const linkId = await createLink(productUrl);

  const body = {
    link: linkId,
    aspect_ratio: settings.aspectRatio || config.ugc.creatifyAspectRatio,
    video_length: Number(settings.videoLength || config.ugc.creatifyVideoLength),
    language: config.ugc.creatifyLanguage,
  };
  const optional = {
    script_style: config.ugc.creatifyScriptStyle,
    visual_style: config.ugc.creatifyVisualStyle,
    override_avatar: config.ugc.creatifyAvatarId || settings.avatarId,
    override_voice: config.ugc.creatifyVoiceId || settings.voiceId,
    // When asked to, feed Creatify our own tone/style-tuned script so the
    // spoken words match the hook and caption shown in the studio; otherwise
    // Creatify writes the script itself from the scraped page.
    override_script:
      config.ugc.creatifyUseScript && script ? spokenText(script).slice(0, 1500) : undefined,
  };
  for (const [key, value] of Object.entries(optional)) {
    if (value) body[key] = value;
  }

  const data = await call("/api/link_to_videos/", {
    method: "POST",
    body: JSON.stringify(body),
  });
  const id = data.id;
  if (!id) {
    throw new Error(`Creatify returned no video id: ${JSON.stringify(data).slice(0, 300)}`);
  }
  return id;
}

// Polls the task until it renders, then streams the mp4 to outputPath.
export async function waitAndDownload(taskId, outputPath) {
  const started = Date.now();
  for (;;) {
    const data = await call(`/api/link_to_videos/${encodeURIComponent(taskId)}/`);
    const status = data.status;
    if (status === "done") {
      const url = data.video_output || data.output;
      if (!url) throw new Error("Creatify finished but returned no video_output");
      const res = await fetch(url);
      if (!res.ok) throw new Error(`Downloading the Creatify video failed (${res.status})`);
      fs.writeFileSync(outputPath, Buffer.from(await res.arrayBuffer()));
      return outputPath;
    }
    if (status === "failed" || status === "error") {
      throw new Error(`Creatify render failed: ${data.failed_reason || "unknown error"}`);
    }
    if (Date.now() - started > MAX_WAIT_MS) {
      throw new Error("Creatify render timed out after 20 minutes");
    }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}
