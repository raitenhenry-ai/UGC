import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Credentials pasted into env panels often pick up trailing whitespace or
// newlines, which platforms reject as "incorrect secret". Always trim.
const env = (name, fallback = "") => (process.env[name] ?? fallback).trim();

function firstExisting(candidates) {
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  return null;
}

const config = {
  rootDir,
  port: Number(process.env.PORT || 3000),
  baseUrl: env("BASE_URL", `http://localhost:${process.env.PORT || 3000}`).replace(/\/+$/, ""),

  // Login; empty = no auth (local use only).
  adminPassword: env("ADMIN_PASSWORD"),
  maxAccountsPerPlatform: Number(process.env.MAX_ACCOUNTS_PER_PLATFORM || 5),

  // Script generation + TTS voiceover; disabled without a key.
  openaiApiKey: env("OPENAI_API_KEY"),
  openaiChatModel: process.env.OPENAI_CHAT_MODEL || "gpt-4o-mini",

  // Postgres/Neon connection string; empty = local SQLite in data/app.db.
  databaseUrl: env("DATABASE_URL"),

  // Meta (Instagram/Facebook/Threads) app setup demands a webhook callback
  // URL + verify token; /webhooks/meta answers the handshake with this.
  metaVerifyToken: env("META_VERIFY_TOKEN", "ugc-studio-verify"),

  // Built-in renderer encode settings.
  videoCrf: Number(process.env.VIDEO_CRF || 20),
  videoPreset: process.env.VIDEO_PRESET || "superfast",
  normalizeAudio: (process.env.NORMALIZE_AUDIO || "true").toLowerCase() !== "false",

  // UGC generation provider (UGC_PROVIDER): "creatify" uses Creatify's
  // Link-to-Video API (scrapes the URL and renders a finished ad), "heygen"
  // renders our script onto a HeyGen avatar, "local" uses the built-in ffmpeg
  // renderer with an AI voiceover. "auto" prefers Creatify, then HeyGen, then
  // the local renderer, based on which credentials are set.
  ugc: {
    provider: env("UGC_PROVIDER", "auto"), // auto | creatify | heygen | local

    // Creatify Link-to-Video.
    creatifyApiId: env("CREATIFY_API_ID"),
    creatifyApiKey: env("CREATIFY_API_KEY"),
    creatifyAspectRatio: env("CREATIFY_ASPECT_RATIO", "9x16"), // 9x16 | 1x1 | 16x9
    creatifyVideoLength: Number(process.env.CREATIFY_VIDEO_LENGTH || 30),
    creatifyLanguage: env("CREATIFY_LANGUAGE", "en"),
    creatifyScriptStyle: env("CREATIFY_SCRIPT_STYLE"), // empty = Creatify default
    creatifyVisualStyle: env("CREATIFY_VISUAL_STYLE"), // empty = Creatify default
    creatifyAvatarId: env("CREATIFY_AVATAR_ID"),
    creatifyVoiceId: env("CREATIFY_VOICE_ID"),
    creatifyUseScript: (process.env.CREATIFY_USE_SCRIPT || "false").toLowerCase() === "true",

    heygenApiKey: env("HEYGEN_API_KEY"),
    heygenAvatarId: env("HEYGEN_AVATAR_ID", "Daisy-inskirt-20220818"),
    heygenVoiceId: env("HEYGEN_VOICE_ID", "2d5b0e6cf36f460aa7fc47e3eee4ba54"),
    ttsModel: env("UGC_TTS_MODEL", "gpt-4o-mini-tts"),
    ttsVoice: env("UGC_TTS_VOICE", "nova"),
    videoSeconds: Number(process.env.UGC_VIDEO_SECONDS || 24),
  },

  dataDir: path.join(rootDir, "data"),
  ugcDir: path.join(rootDir, "data", "ugc"),
  dbPath: path.join(rootDir, "data", "app.db"),

  ffmpegPath: process.env.FFMPEG_PATH || "ffmpeg",
  ffprobePath: process.env.FFPROBE_PATH || "ffprobe",
  fontPath: firstExisting([
    process.env.FONT_PATH,
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
    "/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf",
    "/System/Library/Fonts/Helvetica.ttc",
    "C:\\Windows\\Fonts\\arialbd.ttf",
  ]),

  youtube: {
    clientId: env("YOUTUBE_CLIENT_ID"),
    clientSecret: env("YOUTUBE_CLIENT_SECRET"),
    privacyStatus: process.env.YOUTUBE_PRIVACY_STATUS || "public",
  },
  instagram: {
    clientId: env("INSTAGRAM_CLIENT_ID"),
    clientSecret: env("INSTAGRAM_CLIENT_SECRET"),
  },
  tiktok: {
    clientKey: env("TIKTOK_CLIENT_KEY"),
    clientSecret: env("TIKTOK_CLIENT_SECRET"),
    privacyLevel: process.env.TIKTOK_PRIVACY_LEVEL || "SELF_ONLY",
    scopes: env("TIKTOK_SCOPES", "user.info.basic,video.publish,video.list"),
  },
  facebook: {
    appId: env("FACEBOOK_APP_ID"),
    appSecret: env("FACEBOOK_APP_SECRET"),
    configId: env("FACEBOOK_CONFIG_ID"),
  },
  x: {
    clientId: env("X_CLIENT_ID"),
    clientSecret: env("X_CLIENT_SECRET"),
  },
  threads: {
    appId: env("THREADS_APP_ID"),
    appSecret: env("THREADS_APP_SECRET"),
  },
  pinterest: {
    appId: env("PINTEREST_APP_ID"),
    appSecret: env("PINTEREST_APP_SECRET"),
  },
  linkedin: {
    clientId: env("LINKEDIN_CLIENT_ID"),
    clientSecret: env("LINKEDIN_CLIENT_SECRET"),
    companyPages: (process.env.LINKEDIN_COMPANY_PAGES || "false").toLowerCase() === "true",
  },
};

try {
  for (const dir of [config.dataDir, config.ugcDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }
} catch (err) {
  console.error(
    `\nFATAL: cannot create the data directory (${err.code}: ${err.message}).\n` +
      "This app needs a persistent server with a writable disk and ffmpeg - " +
      "deploy the included Dockerfile to Railway, Render, Fly.io or a VPS.\n"
  );
  process.exit(1);
}

export default config;
