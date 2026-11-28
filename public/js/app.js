/* AI Image Studio - frontend logic (no frameworks) */
(() => {
  const $ = (s) => document.querySelector(s);
  const STORE_KEY = 'aiImageStudio.portfolio.v1';
  const MAX_SAVED = 24;

  const el = {
    prompt: $('#prompt'), charCount: $('#charCount'), coach: $('#coachChips'),
    styleGrid: $('#styleGrid'), size: $('#size'), seed: $('#seed'), negative: $('#negative'),
    gen: $('#generateBtn'), status: $('#status'), canvas: $('#canvas'), placeholder: $('#placeholder'),
    loader: $('#loader'), loaderText: $('#loaderText'), result: $('#result'), meta: $('#meta'),
    save: $('#saveBtn'), download: $('#downloadBtn'), copy: $('#copyBtn'),
    gallery: $('#gallery'), empty: $('#emptyGallery'), filter: $('#filter'), clear: $('#clearBtn'),
    count: $('#portfolioCount'), lab: $('#labGrid')
  };

  let styles = [];
  let selectedStyle = 'photorealistic';
  let current = null; // last generated image (full resolution, in memory)
  let busy = false;

  /* ---------- Prompt lab content: five techniques, one idea ---------- */
  const LAB = [
    { name: 'Zero-shot', why: 'Only the task, no examples. Fast, but the model fills every gap itself.',
      prompt: 'A lighthouse on a cliff', style: 'photorealistic' },
    { name: 'One-shot', why: 'One reference example of the look you want, then the subject.',
      prompt: 'A lighthouse on a cliff, in the style of a vintage travel poster with flat colours and bold sky gradient', style: 'vector' },
    { name: 'Few-shot', why: 'Several style references blended together to steer the result.',
      prompt: 'A lighthouse on a cliff, combining the dramatic seas of Hokusai, the glowing skies of Turner and the calm of Studio Ghibli backgrounds', style: 'oil' },
    { name: 'Role-based', why: 'Assign a role so the model adopts that professional’s vocabulary and framing.',
      prompt: 'As a National Geographic photographer on assignment, a lighthouse on a cliff at dawn, long exposure of the waves, golden light', style: 'photorealistic' },
    { name: 'Iterative + contextual', why: 'Start simple, then add subject, setting, light, composition and mood one pass at a time.',
      prompt: 'A weathered white lighthouse on a rocky cliff during a storm, waves crashing below, dramatic backlit clouds, wide-angle low shot, moody and epic', style: 'fantasy' }
  ];

  /* ---------- Prompt coach: detect which prompt ingredients are missing ---------- */
  const COACH = [
    { key: 'Setting',     test: /\b(in|on|at|inside|beside|near|under|over|forest|city|street|beach|room|mountain|desert|space|market|kitchen|field|island|cliff|village)\b/i, add: 'set in a misty pine forest' },
    { key: 'Lighting',    test: /\b(light|lit|sunset|sunrise|golden hour|neon|glow|glowing|shadow|backlit|moonlight|dawn|dusk|candle|sunlight)\b/i, add: 'soft golden-hour light' },
    { key: 'Composition', test: /\b(close-up|wide|aerial|portrait|macro|top-down|low angle|symmetr\w*|centered|panorama|bird'?s?-eye|shot|angle)\b/i, add: 'wide-angle shot' },
    { key: 'Mood',        test: /\b(calm|moody|dramatic|cozy|serene|whimsical|eerie|joyful|melancholic|vibrant|peaceful|epic|nostalgic|mysterious)\b/i, add: 'serene, dreamy mood' }
  ];

  function renderCoach() {
    const text = el.prompt.value;
    el.charCount.textContent = `${text.length} / 500`;
    el.coach.replaceChildren();
    const words = text.trim().split(/\s+/).filter(Boolean).length;
    const items = [{ key: 'Subject', done: words >= 3, add: '' }, ...COACH.map((c) => ({ key: c.key, done: c.test.test(text), add: c.add }))];
    items.forEach((it) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `chip ${it.done ? 'done' : 'todo'}`;
      b.textContent = it.done ? `✓ ${it.key}` : `+ ${it.key}`;
      b.disabled = it.done;
      if (!it.done && it.add) {
        b.addEventListener('click', () => {
          const sep = el.prompt.value.trim() ? ', ' : '';
          el.prompt.value = (el.prompt.value.trim() + sep + it.add).slice(0, 500);
          renderCoach();
          el.prompt.focus();
        });
      } else if (!it.done) {
        b.title = 'Describe the main subject in at least three words';
      }
      el.coach.appendChild(b);
    });
  }

  /* ---------- Styles & sizes (from backend) ---------- */
  async function loadOptions() {
    try {
      const res = await fetch('/api/styles');
      const data = await res.json();
      styles = data.styles;
      el.size.replaceChildren(...data.sizes.map((s) => new Option(`${s.label} (${s.width}×${s.height})`, s.id)));
    } catch {
      // Offline fallback so the page still renders if the API is unreachable
      styles = [{ id: 'photorealistic', label: 'Photorealistic', swatch: ['#6b7a8f', '#d9c9a8'] }];
      el.size.replaceChildren(new Option('Square (1024×1024)', 'square'));
      setStatus('Could not reach the server. Check that the backend is running.', true);
    }
    el.styleGrid.replaceChildren(...styles.map((s, i) => {
      const wrap = document.createElement('label');
      wrap.className = 'style-opt';
      const input = Object.assign(document.createElement('input'), { type: 'radio', name: 'style', value: s.id, checked: i === 0 });
      const face = document.createElement('span');
      const sw = document.createElement('i');
      sw.style.background = `linear-gradient(135deg, ${s.swatch[0]}, ${s.swatch[1]})`;
      face.append(sw, s.label);
      wrap.append(input, face);
      input.addEventListener('change', () => (selectedStyle = s.id));
      return wrap;
    }));
    selectedStyle = styles[0]?.id || 'photorealistic';
    el.filter.replaceChildren(new Option('All styles', 'all'), ...styles.map((s) => new Option(s.label, s.id)));
  }

  function setStyle(id) {
    const input = el.styleGrid.querySelector(`input[value="${id}"]`);
    if (input) { input.checked = true; selectedStyle = id; }
  }

  /* ---------- Status helpers ---------- */
  function setStatus(msg, isError = false) {
    el.status.textContent = msg;
    el.status.classList.toggle('error', isError);
  }
  function setBusy(on, text) {
    busy = on;
    el.gen.disabled = on;
    el.loader.hidden = !on;
    if (text) el.loaderText.textContent = text;
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /* ---------- Generate ---------- */
  async function generate() {
    if (busy) return;
    const prompt = el.prompt.value.trim();
    if (prompt.length < 3) { setStatus('Describe the image in at least a few words.', true); el.prompt.focus(); return; }
    setStatus('');
    setBusy(true, 'Painting your image…');
    el.placeholder.hidden = true;

    const body = {
      prompt, style: selectedStyle, size: el.size.value, negative: el.negative.value.trim(),
      seed: el.seed.value !== '' ? parseInt(el.seed.value, 10) : undefined
    };

    try {
      let data;
      for (let attempt = 0; attempt < 3; attempt++) {
        const res = await fetch('/api/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        data = await res.json().catch(() => ({ error: 'Unexpected server response.' }));
        if (res.ok) break;
        if (res.status === 429 && attempt < 2) {
          // The free image service allows roughly one request every 15s: wait, then retry automatically.
          const wait = data.retryAfter || 16;
          for (let s = wait; s > 0; s--) { el.loaderText.textContent = `Service is busy – retrying in ${s}s…`; await sleep(1000); }
          el.loaderText.textContent = 'Painting your image…';
          continue;
        }
        throw new Error(data.error || 'Image generation failed.');
      }
      showResult(data);
      if (!data.fallbackReason) setStatus('Done. Save it to your portfolio or tweak the prompt and run again.');
    } catch (err) {
      setStatus(err.message || 'Something went wrong. Please try again.', true);
      if (!current) el.placeholder.hidden = false;
    } finally {
      setBusy(false);
    }
  }

  function showResult(data) {
    current = data;
    el.canvas.dataset.ratio = data.size;
    el.result.src = data.image;
    el.result.alt = `AI-generated image: ${data.prompt}`;
    el.result.hidden = false;
    el.placeholder.hidden = true;
    const via = data.provider === 'gemini' ? 'Gemini' : data.provider === 'pollinations' ? 'Pollinations' : data.provider;
    el.meta.textContent = `${data.styleLabel} · ${data.width}×${data.height} · seed ${data.seed} · ${(data.ms / 1000).toFixed(1)}s · via ${via}`;
    if (data.fallbackReason) setStatus('Gemini was unavailable (' + data.fallbackReason.slice(0, 110) + '), so the backup image service was used.');
    el.seed.placeholder = `Last seed: ${data.seed}`;
    [el.save, el.download, el.copy].forEach((b) => (b.disabled = false));
  }

  /* ---------- Portfolio (localStorage, thumbnails only) ---------- */
  const readStore = () => { try { return JSON.parse(localStorage.getItem(STORE_KEY)) || []; } catch { return []; } };
  function writeStore(items) {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(items)); return true; }
    catch { return false; }
  }
  function makeThumb(dataUrl, max = 512) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const k = Math.min(1, max / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        resolve(c.toDataURL('image/jpeg', 0.78));
      };
      img.onerror = () => resolve(dataUrl);
      img.src = dataUrl;
    });
  }

  async function saveCurrent() {
    if (!current) return;
    const items = readStore();
    if (items.some((i) => i.seed === current.seed && i.prompt === current.prompt && i.style === current.style && i.size === current.size)) {
      setStatus('This image is already in your portfolio.'); return;
    }
    const thumb = await makeThumb(current.image);
    items.unshift({ id: Date.now().toString(36), prompt: current.prompt, style: current.style, styleLabel: current.styleLabel, size: current.size, seed: current.seed, thumb });
    if (!writeStore(items.slice(0, MAX_SAVED))) { setStatus('Browser storage is full. Delete some images and try again.', true); return; }
    renderGallery();
    setStatus('Saved to your portfolio.');
  }

  function renderGallery() {
    const items = readStore();
    el.count.textContent = items.length;
    const f = el.filter.value;
    const shown = f === 'all' ? items : items.filter((i) => i.style === f);
    el.empty.hidden = shown.length > 0;
    el.empty.textContent = items.length ? 'No saved images in this style.' : 'No images yet. Generate one and choose “Save to portfolio”.';
    el.gallery.replaceChildren(...shown.map((it) => {
      const card = document.createElement('article'); card.className = 'card';
      const img = new Image(); img.src = it.thumb; img.alt = `Saved image: ${it.prompt}`; img.loading = 'lazy';
      const body = document.createElement('div'); body.className = 'card-body';
      const st = document.createElement('div'); st.className = 'card-style'; st.textContent = `${it.styleLabel} · seed ${it.seed}`;
      const p = document.createElement('p'); p.className = 'card-prompt'; p.textContent = it.prompt;
      const acts = document.createElement('div'); acts.className = 'card-actions';
      const reuse = btn('Reuse', () => { loadIntoStudio(it.prompt, it.style, it.size, it.seed); });
      const dl = btn('Download', () => download(it.thumb, `${slug(it.prompt)}-${it.style}.jpg`));
      const del = btn('Delete', () => { writeStore(readStore().filter((x) => x.id !== it.id)); renderGallery(); });
      acts.append(reuse, dl, del);
      body.append(st, p, acts); card.append(img, body);
      return card;
    }));
  }
  function btn(label, fn) { const b = document.createElement('button'); b.type = 'button'; b.className = 'btn'; b.textContent = label; b.addEventListener('click', fn); return b; }

  /* ---------- Utilities ---------- */
  const slug = (t) => t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'image';
  function download(url, name) { const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove(); }
  function loadIntoStudio(prompt, style, size, seed) {
    el.prompt.value = prompt; setStyle(style);
    if (size) el.size.value = size;
    el.seed.value = seed ?? '';
    renderCoach();
    document.getElementById('studio').scrollIntoView({ behavior: 'smooth' });
    el.prompt.focus();
  }

  function renderLab() {
    el.lab.replaceChildren(...LAB.map((l) => {
      const card = document.createElement('article'); card.className = 'lab-card';
      const h = document.createElement('h3'); h.textContent = l.name;
      const why = document.createElement('p'); why.className = 'why'; why.textContent = l.why;
      const q = document.createElement('blockquote'); q.textContent = l.prompt;
      card.append(h, why, q, btn('Try in studio', () => loadIntoStudio(l.prompt, l.style, 'square', '')));
      return card;
    }));
  }

  /* ---------- Events ---------- */
  el.prompt.addEventListener('input', renderCoach);
  el.prompt.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') generate(); });
  el.gen.addEventListener('click', generate);
  el.save.addEventListener('click', saveCurrent);
  el.download.addEventListener('click', () => current && download(current.image, `${slug(current.prompt)}-${current.style}-${current.seed}.jpg`));
  el.copy.addEventListener('click', async () => {
    if (!current) return;
    try { await navigator.clipboard.writeText(current.finalPrompt); setStatus('Final prompt copied.'); }
    catch { setStatus('Copy is not available in this browser.', true); }
  });
  el.filter.addEventListener('change', renderGallery);
  el.clear.addEventListener('click', () => { if (readStore().length && confirm('Remove all saved images from this browser?')) { writeStore([]); renderGallery(); } });

  (async function init() {
    renderCoach(); renderLab();
    await loadOptions();
    renderGallery();
  })();
})();
