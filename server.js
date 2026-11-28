/**
 * AI Image Studio - backend
 * Express server that (1) serves the static frontend from /public and
 * (2) exposes a small API that turns a prompt + style into an image.
 *
 * Routes
 *   GET  /api/health    -> { ok: true }
 *   GET  /api/styles    -> style presets + canvas sizes (single source of truth)
 *   POST /api/generate  -> { prompt, style, size, seed, negative } => { image (data URL), ... }
 */
const express = require('express');
const path = require('path');

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '20kb' }));

const PORT = process.env.PORT || 3000;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || '';
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.1-flash-image';
// Gemini is the default whenever a key is present; otherwise fall back to the free keyless service.
const PROVIDER = (process.env.PROVIDER || (GEMINI_API_KEY ? 'gemini' : 'pollinations')).toLowerCase();
const POLLINATIONS_KEY = process.env.POLLINATIONS_KEY || '';
const HF_TOKEN = process.env.HF_TOKEN || '';

/* ---------- Style presets (prompt-engineering building blocks) ---------- */
const STYLES = {
  photorealistic: { label: 'Photorealistic', swatch: ['#6b7a8f', '#d9c9a8'], suffix: 'ultra-detailed photograph, 35mm lens, natural lighting, sharp focus, realistic textures' },
  anime:          { label: 'Anime',          swatch: ['#ff8fb1', '#7cc7ff'], suffix: 'anime style, clean line art, vibrant cel shading, expressive, studio quality key visual' },
  oil:            { label: 'Oil painting',   swatch: ['#8a4b2a', '#e0b45a'], suffix: 'classical oil painting, visible brush strokes, rich impasto texture, museum quality' },
  watercolor:     { label: 'Watercolor',     swatch: ['#8fd3e8', '#f4b6c2'], suffix: 'soft watercolor illustration, wet-on-wet washes, paper texture, delicate edges' },
  cyberpunk:      { label: 'Cyberpunk',      swatch: ['#ff2fb3', '#18e0ff'], suffix: 'cyberpunk, neon lights, rain-slick streets, futuristic, high contrast, cinematic' },
  render3d:       { label: '3D render',      swatch: ['#9d7bff', '#5de0c8'], suffix: 'stylised 3D render, soft global illumination, smooth materials, octane render' },
  pixel:          { label: 'Pixel art',      swatch: ['#3ddc84', '#1b1f3b'], suffix: '16-bit pixel art, limited palette, crisp pixels, retro game scene' },
  sketch:         { label: 'Pencil sketch',  swatch: ['#c9c9c9', '#4a4a4a'], suffix: 'detailed graphite pencil sketch, cross-hatching, paper grain, hand drawn' },
  vector:         { label: 'Flat vector',    swatch: ['#ff7a45', '#2f3fe0'], suffix: 'flat vector illustration, bold shapes, limited colour palette, clean geometric design' },
  fantasy:        { label: 'Fantasy art',    swatch: ['#6a3fb5', '#f2c14e'], suffix: 'epic fantasy concept art, dramatic lighting, intricate detail, painterly' }
};

const SIZES = {
  square:    { label: 'Square',    width: 1024, height: 1024, ratio: '1:1' },
  landscape: { label: 'Landscape', width: 1344, height: 768,  ratio: '16:9' },
  portrait:  { label: 'Portrait',  width: 768,  height: 1344, ratio: '9:16' }
};

/* ---------- Basic responsible-use filter (educational, not exhaustive) ---------- */
const BLOCKED = ['nsfw', 'nude', 'naked', 'porn', 'explicit', 'gore', 'beheading', 'child abuse', 'terrorist attack'];
const isBlocked = (text) => BLOCKED.some((w) => text.toLowerCase().includes(w));

/* ---------- Tiny in-memory rate limiter (per IP) ---------- */
const hits = new Map();
function rateLimit(req, res, next) {
  const now = Date.now();
  const windowMs = 60_000;
  const max = 12;
  const list = (hits.get(req.ip) || []).filter((t) => now - t < windowMs);
  if (list.length >= max) {
    return res.status(429).json({ error: 'Too many requests. Please wait a minute.', retryAfter: 30 });
  }
  list.push(now);
  hits.set(req.ip, list);
  next();
}
setInterval(() => hits.clear(), 10 * 60_000).unref();

/* ---------- Providers ---------- */
function withTimeout(ms) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  return { signal: ctrl.signal, done: () => clearTimeout(timer) };
}

async function viaPollinations({ prompt, width, height, seed }) {
  const params = new URLSearchParams({
    width: String(width), height: String(height), seed: String(seed),
    model: 'flux', nologo: 'true', referrer: 'ai-image-studio'
  });
  if (POLLINATIONS_KEY) params.set('key', POLLINATIONS_KEY);
  const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?${params}`;
  const t = withTimeout(85_000);
  try {
    const r = await fetch(url, { signal: t.signal, headers: POLLINATIONS_KEY ? { Authorization: `Bearer ${POLLINATIONS_KEY}` } : {} });
    if (r.status === 429) { const e = new Error('The free image service is busy.'); e.status = 429; throw e; }
    const type = r.headers.get('content-type') || '';
    if (!r.ok || !type.startsWith('image/')) throw new Error(`Image service returned ${r.status}.`);
    return { buffer: Buffer.from(await r.arrayBuffer()), type };
  } finally { t.done(); }
}

async function viaHuggingFace({ prompt, width, height, seed }) {
  if (!HF_TOKEN) throw new Error('HF_TOKEN is not set on the server.');
  const t = withTimeout(85_000);
  try {
    const r = await fetch('https://router.huggingface.co/hf-inference/models/black-forest-labs/FLUX.1-schnell', {
      method: 'POST', signal: t.signal,
      headers: { Authorization: `Bearer ${HF_TOKEN}`, 'Content-Type': 'application/json', Accept: 'image/png' },
      body: JSON.stringify({ inputs: prompt, parameters: { width, height, seed } })
    });
    const type = r.headers.get('content-type') || '';
    if (r.status === 429) { const e = new Error('Hugging Face rate limit reached.'); e.status = 429; throw e; }
    if (!r.ok || !type.startsWith('image/')) throw new Error(`Hugging Face returned ${r.status}.`);
    return { buffer: Buffer.from(await r.arrayBuffer()), type };
  } finally { t.done(); }
}

async function viaGemini({ prompt, ratio, seed }) {
  if (!GEMINI_API_KEY) throw new Error('GEMINI_API_KEY is not set on the server.');
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent`;

  const call = async (withSeed) => {
    const t = withTimeout(85_000);
    try {
      return await fetch(url, {
        method: 'POST', signal: t.signal,
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_API_KEY },
        body: JSON.stringify({
          contents: [{ parts: [{ text: `Generate an image: ${prompt}` }] }],
          generationConfig: {
            responseModalities: ['IMAGE'],
            imageConfig: { aspectRatio: ratio },
            ...(withSeed ? { seed } : {})
          }
        })
      });
    } finally { t.done(); }
  };

  let r = await call(true);
  if (r.status === 400) r = await call(false); // some image models reject "seed": retry without it
  const data = await r.json().catch(() => ({}));

  if (r.status === 429) { const e = new Error(`Gemini quota reached: ${data?.error?.message || 'rate limit'}`); e.status = 429; throw e; }
  if (!r.ok) {
    const msg = data?.error?.message || `Gemini returned ${r.status}.`;
    throw new Error(r.status === 400 || r.status === 403 || r.status === 404 ? `Gemini error: ${msg}` : msg);
  }
  const parts = data?.candidates?.[0]?.content?.parts || [];
  const img = parts.find((p) => (p.inlineData || p.inline_data)?.data);
  if (!img) {
    const why = data?.promptFeedback?.blockReason || data?.candidates?.[0]?.finishReason;
    throw new Error(why ? `Gemini did not return an image (${why}). Try rephrasing the prompt.` : 'Gemini did not return an image.');
  }
  const inline = img.inlineData || img.inline_data;
  return { buffer: Buffer.from(inline.data, 'base64'), type: inline.mimeType || inline.mime_type || 'image/png' };
}

async function makeImage(args) {
  if (PROVIDER === 'gemini') {
    try { return { ...(await viaGemini(args)), provider: 'gemini' }; }
    catch (err) {
      console.error('[gemini failed]', err.status || '', err.message);
      if (process.env.FALLBACK === 'off') throw err;
      try { return { ...(await viaPollinations(args)), provider: 'pollinations', fallbackReason: err.message }; }
      catch (err2) { console.error('[pollinations failed]', err2.message); throw err; } // report Gemini's reason
    }
  }
  if (PROVIDER === 'huggingface') return viaHuggingFace(args);
  try { return await viaPollinations(args); }
  catch (err) {
    if (HF_TOKEN && err.status !== 429) return viaHuggingFace(args); // automatic fallback
    throw err;
  }
}

/* ---------- API ---------- */
app.get('/api/health', (_req, res) => res.json({ ok: true, provider: PROVIDER, model: PROVIDER === 'gemini' ? GEMINI_MODEL : undefined }));

app.get('/api/styles', (_req, res) => {
  res.json({
    styles: Object.entries(STYLES).map(([id, s]) => ({ id, label: s.label, swatch: s.swatch })),
    sizes: Object.entries(SIZES).map(([id, s]) => ({ id, label: s.label, width: s.width, height: s.height }))
  });
});

app.post('/api/generate', rateLimit, async (req, res) => {
  const { prompt = '', style = 'photorealistic', size = 'square', negative = '' } = req.body || {};
  const text = String(prompt).trim();
  if (text.length < 3) return res.status(400).json({ error: 'Please describe the image in at least a few words.' });
  if (text.length > 500) return res.status(400).json({ error: 'Prompt is too long (500 characters max).' });
  if (isBlocked(text)) {
    return res.status(400).json({ error: 'That prompt isn\'t allowed. Try a different, safe description.' });
  }
  const s = STYLES[style] || STYLES.photorealistic;
  const sz = SIZES[size] || SIZES.square;
  const seed = Number.isInteger(req.body.seed) ? req.body.seed : Math.floor(Math.random() * 1_000_000);
  const neg = String(negative).trim().slice(0, 150);

  // Final prompt = user's description + style preset (+ things to avoid)
  const finalPrompt = `${text}, ${s.suffix}${neg ? `. Avoid: ${neg}` : ''}`;

  const started = Date.now();
  try {
    const { buffer, type, provider, fallbackReason } = await makeImage({ prompt: finalPrompt, width: sz.width, height: sz.height, ratio: sz.ratio, seed });
    res.json({
      image: `data:${type};base64,${buffer.toString('base64')}`,
      prompt: text, style, styleLabel: s.label, size, width: sz.width, height: sz.height,
      seed, finalPrompt, ms: Date.now() - started, provider: provider || PROVIDER, fallbackReason
    });
  } catch (err) {
    const rate = err.status === 429;
    res.status(rate ? 429 : err.name === 'AbortError' ? 504 : 502).json({
      error: rate ? `${err.message || 'The image service is busy or over quota.'} Retrying shortly…`
        : err.name === 'AbortError' ? 'The image took too long to generate. Please try again.'
        : err.message || 'Image generation failed.',
      retryAfter: rate ? (PROVIDER === 'gemini' ? 20 : 16) : undefined
    });
  }
});

app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

/* ---------- Frontend ---------- */
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'], maxAge: '1h' }));
app.get('*', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.listen(PORT, () => console.log(`AI Image Studio running on port ${PORT} (provider: ${PROVIDER})`));
