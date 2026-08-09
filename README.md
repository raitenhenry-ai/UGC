# UGC Studio

Paste a **product URL** → the studio scrapes the product (name, description,
price, images), writes a UGC-style script with AI, **generates a vertical
video**, and **auto-posts it** to every connected social account: TikTok,
Instagram (Reels), YouTube (Shorts), Facebook (Reels), X, Threads, Pinterest
and LinkedIn.

## How a video gets made

1. **Scrape** — JSON-LD / OpenGraph / meta parsing, works on most storefronts.
2. **Script** — hook, spoken scenes, CTA, caption and hashtags via OpenAI, in
   a chosen tone (casual / hyped / pro / storytelling) and style (Product POV,
   GRWM, Unboxing, Before-After, Demo). Falls back to templates without a key.
3. **Render** — either the **HeyGen avatar API** (`HEYGEN_API_KEY`) for a
   talking-creator video, or the **built-in ffmpeg renderer** (see below).
4. **Post** — to every connected account of the selected platforms, with
   per-account status, links to the live posts, and retries for failures.

## The built-in renderer

The standard (non-HeyGen) renderer builds a 1080×1920 30fps edit out of the
scraped product images, cut the way a creator's editor would cut it:

- **One scene per spoken line.** Each line is voiced separately, so a cut
  lands on the end of a sentence instead of on an arbitrary average.
- **Word-by-word captions.** The voiceover is transcribed for word-level
  timings and the script is burned in one to three words at a time, popping
  in on the beat, with numbers and claim words in the accent colour. Caption
  type is measured against the real font so it never runs off the frame.
- **Motion on every scene.** A slow Ken Burns push, alternating in/out and
  drifting side to side, so nothing reads as a slideshow.
- **Finish.** Crossfades between scenes, a drop-shadowed product shot over a
  blurred backdrop, a colour grade, a vignette, a gradient scrim that keeps
  white captions readable over white product photos, and a retention bar.
- **Audio.** Voiceover normalised to −14 LUFS for social, with an optional
  music bed ducked underneath it.

Everything degrades rather than fails: without `OPENAI_API_KEY` caption
timing is estimated from the wording and the video renders silent; without a
usable product image it falls back to a gradient background.

Tuning (all optional): `UGC_ACCENT_COLOR`, `UGC_FPS`,
`UGC_TRANSITION_SECONDS`, `UGC_TTS_VOICE`, `UGC_TTS_SPEED`,
`UGC_WORD_TIMINGS`, `VIDEO_CRF`, `VIDEO_PRESET`, `FONT_PATH`.

For a music bed, set `UGC_MUSIC_PATH` to an audio file or drop one into
`assets/music/` — and use a track you are licensed to post.

## Run it

```bash
cp .env.example .env   # fill in what you use
npm install
npm start              # http://localhost:3000
```

Requirements: Node 18+, ffmpeg + ffprobe on PATH (for the built-in renderer).

## Deploy

Needs a persistent server (disk + background jobs), not serverless. Use the
included Dockerfile on Railway/Render/Fly/VPS and attach a volume at
`/app/data`:

```bash
docker build -t ugc-studio .
docker run -d -p 3000:3000 --env-file .env -v ugc-data:/app/data ugc-studio
```

Set `BASE_URL` to the public URL — OAuth callbacks are
`BASE_URL/auth/<platform>/callback`, and platforms fetch generated videos from
`BASE_URL/ugc-media/...`, so it must be internet-reachable.

## Auth

`ADMIN_PASSWORD` gates the studio (sign in with it from the login page using
any email). Public signups land on a waitlist page and never see the studio.
