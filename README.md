# AI Image Studio

A text-to-image website built for the **Generative AI & Prompt Engineering** individual mini project
(topic: *AI Image Generation Project – experiment with descriptive prompts to generate images in different styles*).

**Student:** Pravin Singh · **Roll No.:** 150096726110

## What it does
- Write a prompt, choose one of 10 styles (photorealistic, anime, oil painting, watercolor, cyberpunk, 3D render, pixel art, pencil sketch, flat vector, fantasy) and a canvas size, then generate an image.
- **Prompt coach** shows which ingredients your prompt is missing (subject, setting, lighting, composition, mood) and adds them in one tap.
- **Seed control** lets you re-run the same prompt and change only one thing, so you can compare outputs fairly.
- **Portfolio** saves images (in the browser) so you can compare styles side by side, reuse prompts and download.
- **Prompt lab** has five techniques (zero-shot, one-shot, few-shot, role-based, iterative/contextual) that load into the studio.

## Project structure
```
ai-image-studio/
├── server.js            Express backend: /api/generate, /api/styles, /api/health + serves the frontend
├── package.json         Dependencies and start script
├── render.yaml          One-click Render blueprint
├── .env.example         Environment variables (copy to .env locally)
├── public/              Frontend
│   ├── index.html
│   ├── css/style.css
│   ├── js/app.js
│   └── assets/logo.svg
└── docs/PROJECT_REPORT.md   Documentation template for the submission
```

## Run locally
Requires Node.js 18 or newer.
```bash
npm install
npm start
# open http://localhost:3000
```

## Deploy: GitHub → Render
1. Create a GitHub repository and upload everything in this folder (keep `package.json` at the repo root).
2. On [render.com](https://render.com): **New → Web Service** → connect the repo.
3. Settings: Runtime **Node**, Build command `npm install`, Start command `npm start`, Instance type **Free**.
   (Or choose **New → Blueprint** and Render will read `render.yaml`.)
4. Click **Deploy**. Your site will be live at `https://<your-service>.onrender.com`.

Notes:
- The free Render plan sleeps after inactivity, so the first load can take about 30–60 seconds.
- Do **not** open `public/index.html` directly from a folder or GitHub Pages: the page needs the Node backend for `/api/generate`.

## Image provider: Gemini API
The backend calls the Gemini image model from the server, so your API key is never exposed to the browser.

1. Create a key at [Google AI Studio](https://aistudio.google.com/apikey).
2. On Render: your service → **Environment** → add `GEMINI_API_KEY` = your key. (With `render.yaml` it is created as an empty secret; paste the value.)
3. Optional: `GEMINI_MODEL` (default `gemini-3.1-flash-image`). Google renames image models often, so if you get a "model not found" error, copy the current image model name from AI Studio and set it here.
4. Test locally: copy `.env.example` to `.env`, fill the key, run `GEMINI_API_KEY=... npm start` (or load the `.env` with your shell).

Notes:
- Image models may have limited or no free-tier quota. If you see a quota/429 error, check your usage and billing in AI Studio.
- Gemini picks the exact pixel size itself. The site only sends the aspect ratio (1:1, 16:9 or 9:16).
- The seed is sent to Gemini, but Gemini may not reproduce identical images from the same seed. Test it and write what you observe in your report.
- Without `GEMINI_API_KEY`, the site falls back to the free keyless Pollinations service (rate limited), handy as a backup demo.
- Never commit real keys to GitHub. `.env` is already in `.gitignore`.

## Responsible use
The backend rejects a small list of unsafe terms. This is a basic classroom-level filter, not a complete moderation system. Label generated images as AI-generated when sharing.
