# UGC Studio

> This backend also powers **Postfin**, where it is wired to the Postfin
> dashboard, content calendar and analytics UI, with scheduled publishing and
> a metrics collector layered on top. See the `NEW-Postfin` repository.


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
   talking-creator video, or the **built-in ffmpeg renderer**: 1080×1920 from
   the product images with burned-in captions and an OpenAI TTS voiceover.
4. **Post** — to every connected account of the selected platforms, with
   per-account status, links to the live posts, and retries for failures.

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
