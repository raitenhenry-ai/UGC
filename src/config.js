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

  // UGC generation: "heygen" uses the HeyGen avatar API; anything else (or
  // no key) falls back to the built-in ffmpeg renderer with an AI voiceover.
  ugc: {
    provider: env("UGC_PROVIDER", "auto"), // auto | heygen | local
    heygenApiKey: env("HEYGEN_API_KEY"),
    heygenAvatarId: env("HEYGEN_AVATAR_ID", "Daisy-inskirt-20220818"),
    heygenVoiceId: env("HEYGEN_VOICE_ID", "2d5b0e6cf36f460aa7fc47e3eee4ba54"),
    ttsModel: env("UGC_TTS_MODEL", "gpt-4o-mini-tts"),
    ttsVoice: env("UGC_TTS_VOICE", "nova"),
    // Creators talk slightly fast; a flat read is the giveaway of AI video.
    ttsSpeed: Number(process.env.UGC_TTS_SPEED || 1.05),

    // Built-in renderer look and feel. Length is not set here: the video
    // runs exactly as long as the script takes to say.
    fps: Number(process.env.UGC_FPS || 30),
    transitionSeconds: Number(process.env.UGC_TRANSITION_SECONDS || 0.32),
    accentColor: env("UGC_ACCENT_COLOR", "0xFFD84D"),
    // Word-level caption timing transcribes the voiceover we just made;
    // set UGC_WORD_TIMINGS=false to save the (small) extra API call.
    wordTimings: (process.env.UGC_WORD_TIMINGS || "true").toLowerCase() !== "false",
    transcribeModel: env("UGC_TRANSCRIBE_MODEL", "whisper-1"),
    // Optional music bed: a file path, or drop tracks into assets/music.
    musicPath: env("UGC_MUSIC_PATH"),
    musicVolume: Number(process.env.UGC_MUSIC_VOLUME || 0.1),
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
