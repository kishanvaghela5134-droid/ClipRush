import { findFacecam, sampleFrames, tightenRect, tightenWidth } from './detect.js';
import { parseTime, formatTime, defaultLook, outputSize, upscaleFactor, drawFrame, panes, place, colorFilter, keptRanges, totalLength } from './compose.js';
import { analyze, exportInBackground, exportRealtime } from './export.js';
import { setupQuickEdit } from './edit.js';

const $ = id => document.getElementById(id);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const MAX_LINK_BYTES = 500e6, MAX_CLIP_SECONDS = 600;
const DEFAULTS = { duration: '30', format: '9:16', quality: '1080', captions: false };

function loadSettings() {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem('cliprush.settings') || '{}') }; } catch { return { ...DEFAULTS }; }
}
let settings = loadSettings();

const state = {
  file: null, url: null, duration: 0, engine: null, busy: false, abort: null, loadId: 0,
  durationChoice: settings.duration, format: settings.format, quality: settings.quality,
  look: defaultLook(), result: null, resultUrl: null, previewEnd: null, cropKey: null
};
state.look.captions.on = settings.captions;

const player = $('player'), preview = $('preview');
let quickEdit; // set up right away, below

function say(el, text, kind = '') {
  el.hidden = !text;
  el.textContent = text || '';
  el.className = 'msg' + (kind ? ' ' + kind : '');
}
const mb = n => n >= 1e6 ? (n / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1e3)) + ' KB';

quickEdit = setupQuickEdit({
  state, player, preview, selection: () => selection(), refresh: () => refresh(), requestDraw: () => requestDraw(),
  openCrop: key => openCrop(key), findCam: el => findCam(el), camKnown: () => state.camSet,
  openCrop2: key => openCrop(key), closeCrop: () => closeCrop(), create: () => createClip(false), maxSeconds: MAX_CLIP_SECONDS
});

/* ---------- navigation ---------- */
document.querySelectorAll('nav button').forEach(b => b.onclick = () => {
  document.querySelectorAll('nav button').forEach(x => x.toggleAttribute('aria-current', false));
  b.setAttribute('aria-current', 'page');
  document.querySelectorAll('.view').forEach(v => v.hidden = v.id !== 'view-' + b.dataset.view);
  if (b.dataset.view !== 'create') { player.pause(); ytPlayer?.pauseVideo?.(); }
  if (b.dataset.view === 'clips') showClips();
  window.scrollTo(0, 0);
});

/* ---------- loading a video ---------- */
$('fileInput').onchange = e => { const f = e.target.files[0]; if (f) openVideo(f, f.name); e.target.value = ''; };

function waitFor(el, ok, ms = 20000) {
  return new Promise((resolve, reject) => {
    const done = fn => { clearTimeout(t); el.removeEventListener(ok, a); el.removeEventListener('error', b); fn(); };
    const a = () => done(resolve), b = () => done(() => reject(new Error('error')));
    const t = setTimeout(() => done(() => reject(new Error('timeout'))), ms);
    el.addEventListener(ok, a); el.addEventListener('error', b);
  });
}

// Some recordings report an unknown length until the player has jumped to the end.
async function realDuration(video) {
  if (Number.isFinite(video.duration)) return video.duration;
  await new Promise(resolve => {
    const check = () => { if (Number.isFinite(video.duration)) { video.removeEventListener('durationchange', check); resolve(); } };
    video.addEventListener('durationchange', check);
    video.currentTime = 1e8;
    setTimeout(resolve, 10000);
  });
  video.currentTime = 0;
  return video.duration;
}

async function openVideo(blob, name) {
  if (state.busy) return;
  quickEdit.close();
  closeYouTube();
  batch = []; say($('batchMsg'), '');
  const id = ++state.loadId;
  say($('sourceMsg'), 'Opening video…');
  $('editor').hidden = true;
  player.pause();
  if (state.url) URL.revokeObjectURL(state.url);
  state.file = blob; state.url = URL.createObjectURL(blob); state.engine = null;
  try {
    const ready = waitFor(player, 'loadeddata');
    player.src = state.url; player.load();
    await ready;
    if (!player.videoWidth) throw new Error('novideo');
    state.duration = await realDuration(player);
    if (!Number.isFinite(state.duration) || state.duration <= 0) throw new Error('noduration');
  } catch (e) {
    if (id !== state.loadId) return;
    player.removeAttribute('src'); player.load();
    URL.revokeObjectURL(state.url); state.url = state.file = null;
    say($('sourceMsg'), e.message === 'novideo'
      ? 'No picture could be read from this file. It may be audio only, or use a video type this phone cannot play.'
      : 'This browser can\'t play that video. Try an MP4 (H.264) or WebM file.', 'error');
    return;
  }
  if (id !== state.loadId) return;
  // keep captions, reset framing for the new video
  const captions = state.look.captions;
  state.look = defaultLook(); state.look.captions = captions; captions.items = []; renderCaptions();
  state.cropKey = null; $('cropper').hidden = true; state.previewEnd = null;
  loadSavedCam();
  say($('sourceMsg'), '');
  say($('createMsg'), ''); $('fallbackBtn').hidden = true; $('result').hidden = true;
  $('editor').hidden = false;
  $('fileName').textContent = `${name} · ${player.videoWidth}×${player.videoHeight} · ${mb(blob.size)}`;
  $('totTime').textContent = formatTime(state.duration);
  $('startInput').value = '00:00:00';
  $('engineNote').textContent = 'Checking the fastest way to clip this video…';
  syncLook(); refresh();
  let engine;
  try { engine = await analyze(blob); } catch (e) { engine = { mode: 'realtime', reason: e.message }; }
  if (id !== state.loadId) return;
  state.engine = engine;
  $('engineNote').textContent = engine.mode === 'fast'
    ? 'Fast mode ready: frame-accurate MP4 export, original audio copied.'
    : `Real-time mode: export takes as long as the clip and the screen must stay on (${engine.reason}).`;
  refresh();
}

/* ---------- links ---------- */
function linkProblem(url) {
  const host = url.hostname.replace(/^www\.|^m\./, '');
  if (isYouTube(url))
    return 'This YouTube link doesn\'t point to one video. Paste the link of a single video, Short or stream.';
  if (/(^|\.)(twitch\.tv|kick\.com|instagram\.com|facebook\.com|fb\.watch|tiktok\.com|x\.com|twitter\.com|drive\.google\.com)$/.test(host))
    return 'This is a web page link, not a video file, so it can\'t be clipped. Save the video to your phone (if you have the right to), then use Upload video.';
  if (/\.(m3u8|mpd)$/i.test(url.pathname))
    return 'Live and streaming playlists (.m3u8 / .mpd) aren\'t supported. Upload a recorded video file instead.';
  return null;
}

let linkAbort = null;
$('linkBtn').onclick = async () => {
  const text = $('linkInput').value.trim();
  let url;
  try { url = new URL(text); } catch { return say($('sourceMsg'), 'Paste a full link that starts with https://', 'error'); }
  if (!/^https?:$/.test(url.protocol)) return say($('sourceMsg'), 'Only web links (https://) are supported.', 'error');
  const video = youTubeId(url);
  if (video) {
    linkAbort?.abort();
    say($('sourceMsg'), '');
    return openYouTube(video, youTubeStart(url));
  }
  const problem = linkProblem(url);
  if (problem) return say($('sourceMsg'), problem, 'warn');
  if (linkAbort) linkAbort.abort();
  const ctrl = linkAbort = new AbortController();
  const startId = state.loadId;
  say($('sourceMsg'), '');
  $('linkProgress').hidden = false; $('linkBar').removeAttribute('value'); $('linkText').textContent = 'Connecting…'; $('linkBtn').disabled = true;
  try {
    const res = await fetch(url, { signal: ctrl.signal, credentials: 'omit' });
    if (!res.ok) throw new Error(`The server refused the request (error ${res.status}). Upload the video file instead.`);
    const type = (res.headers.get('content-type') || '').toLowerCase();
    const looksVideo = type.startsWith('video/') || (/octet-stream|^$/.test(type) && /\.(mp4|mov|m4v|webm|mkv)$/i.test(url.pathname));
    if (!looksVideo) throw new Error('That link is not a direct video file (it looks like a web page or another file type). Upload the video file instead.');
    const total = Number(res.headers.get('content-length')) || 0;
    const tooBig = 'That video is over 500 MB, too large to load from a link. Download it to your phone, then use Upload video.';
    if (total > MAX_LINK_BYTES) throw new Error(tooBig);
    const reader = res.body.getReader(), parts = [];
    let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      got += value.length;
      if (got > MAX_LINK_BYTES) throw new Error(tooBig);
      parts.push(value);
      if (total) $('linkBar').value = got / total;
      $('linkText').textContent = `Downloading ${mb(got)}${total ? ' of ' + mb(total) : ''}`;
    }
    if (state.loadId !== startId) return; // another video was chosen meanwhile
    const name = decodeURIComponent(url.pathname.split('/').pop() || 'video');
    await openVideo(new Blob(parts, { type: type.startsWith('video/') ? type : 'video/mp4' }), name);
  } catch (e) {
    if (e.name === 'AbortError') say($('sourceMsg'), 'Link loading cancelled.');
    else if (e instanceof TypeError || e instanceof URIError) say($('sourceMsg'), 'This link can\'t be read. The website blocks other apps from accessing it, or the connection failed. Download the file to your phone, then use Upload video.', 'error');
    else say($('sourceMsg'), e.message, 'error');
  } finally {
    ctrl.abort();
    if (linkAbort === ctrl) { linkAbort = null; $('linkProgress').hidden = true; $('linkBtn').disabled = false; }
  }
};
$('linkCancel').onclick = () => linkAbort?.abort();
$('linkInput').onkeydown = e => { if (e.key === 'Enter' && !$('linkBtn').disabled) $('linkBtn').click(); };

/* ---------- YouTube: play and mark times only (the video itself is never read) ---------- */
const MARKS_KEY = 'cliprush.marks';
let marks = loadMarks(), ytPlayer = null, ytApi = null, ytLoad = 0;

function loadMarks() {
  try {
    const m = JSON.parse(localStorage.getItem(MARKS_KEY));
    if (m && typeof m.videos === 'object') return m;
  } catch { /* start empty */ }
  return { current: null, videos: {} };
}
function saveMarks() {
  try { localStorage.setItem(MARKS_KEY, JSON.stringify(marks)); return true; } catch { return false; }
}
function isYouTube(url) {
  return /(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)$/.test(url.hostname);
}
function youTubeId(url) {
  if (!isYouTube(url)) return null;
  const parts = url.pathname.split('/').filter(Boolean);
  const id = url.hostname.endsWith('youtu.be') ? parts[0]
    : url.searchParams.get('v') || (['shorts', 'live', 'embed'].includes(parts[0]) ? parts[1] : null);
  return /^[\w-]{11}$/.test(id || '') ? id : null;
}
// "?t=932", "?t=15m32s", "?t=1h2m3s"
function youTubeStart(url) {
  const t = url.searchParams.get('t') || url.searchParams.get('start') || '';
  const m = t.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/);
  return m ? (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0) : 0;
}
function loadYouTubeApi() {
  return ytApi ||= new Promise((resolve, reject) => {
    if (window.YT?.Player) return resolve();
    const script = document.createElement('script');
    const fail = () => { clearTimeout(timer); script.remove(); ytApi = null; reject(new Error('load')); };
    const timer = setTimeout(fail, 15000);
    window.onYouTubeIframeAPIReady = () => { clearTimeout(timer); resolve(); };
    script.src = 'https://www.youtube.com/iframe_api';
    script.onerror = fail;
    document.head.append(script);
  });
}
function closeYouTube() {
  ytLoad++;
  try { ytPlayer?.destroy(); } catch { /* already gone */ }
  ytPlayer = null;
  $('ytFrame').replaceChildren();
  $('yt').hidden = true;
}
async function openYouTube(id, startAt) {
  closeYouTube();
  const load = ytLoad;
  marks.current = id;
  marks.videos[id] ||= { title: '', times: [] };
  // remember only the five most recently added videos
  for (const old of Object.keys(marks.videos).filter(k => k !== id).slice(0, -4)) delete marks.videos[old];
  saveMarks();
  $('yt').hidden = false;
  $('ytMark').disabled = true;
  $('ytStudio').href = `https://studio.youtube.com/video/${id}/edit`;
  say($('ytMsg'), 'Loading the YouTube player…');
  refresh();
  $('yt').scrollIntoView({ behavior: 'smooth', block: 'start' });
  try { await loadYouTubeApi(); } catch {
    if (load === ytLoad) say($('ytMsg'), 'The YouTube player couldn\'t load. Check your internet connection (or content blocker) and tap Load again.', 'error');
    return;
  }
  if (load !== ytLoad) return;
  const slot = document.createElement('div');
  $('ytFrame').replaceChildren(slot);
  ytPlayer = new window.YT.Player(slot, {
    videoId: id, width: '100%', height: '100%',
    playerVars: { playsinline: 1, rel: 0, start: startAt, origin: location.origin },
    events: {
      onReady: () => {
        if (load !== ytLoad) return;
        say($('ytMsg'), '');
        $('ytMark').disabled = false;
      },
      onError: e => {
        if (load !== ytLoad) return;
        $('ytMark').disabled = true;
        say($('ytMsg'), e.data === 101 || e.data === 150
          ? 'The owner doesn\'t allow this video to play outside YouTube. Note the time in YouTube, then type it in after uploading the file.'
          : e.data === 100 ? 'This video is private, removed or doesn\'t exist.'
          : `YouTube couldn't play this video here (error ${e.data}).`, 'error');
      }
    }
  });
}
function markChip(time, onPick, onRemove, disabled) {
  const chip = document.createElement('span'); chip.className = 'chip';
  const pick = document.createElement('button'); pick.textContent = formatTime(time); pick.disabled = disabled;
  pick.onclick = onPick; chip.append(pick);
  if (onRemove) {
    const del = document.createElement('button'); del.textContent = '✕';
    del.setAttribute('aria-label', 'Remove mark ' + formatTime(time)); del.onclick = onRemove; chip.append(del);
  }
  return chip;
}
let paintedMarks = '';
function paintMarks() {
  const video = marks.videos[marks.current], times = video?.times || [];
  const key = JSON.stringify([marks.current, video, state.duration, !!state.file]);
  if (key === paintedMarks) return;
  paintedMarks = key;
  $('ytMarks').replaceChildren(...times.map(t => markChip(t,
    () => ytPlayer?.seekTo?.(t, true),
    () => { video.times = video.times.filter(x => x !== t); saveMarks(); paintMarks(); })));
  $('markBox').hidden = !times.length;
  if (!times.length) return;
  $('markTitle').textContent = `Marked on YouTube: ${video.title || 'video ' + marks.current}. Tap a time to use it.`;
  $('markList').replaceChildren(...times.map(t => markChip(t, () => {
    $('startInput').value = formatTime(t); state.previewEnd = null; refresh(); jumpToStart();
  }, null, !!state.file && t >= state.duration)));
}
$('ytMark').onclick = () => {
  const video = marks.videos[marks.current], now = ytPlayer?.getCurrentTime?.();
  if (!video || !Number.isFinite(now)) return;
  const t = Math.floor(now * 10) / 10;
  video.title = ytPlayer.getVideoData?.().title || video.title;
  video.times = [...new Set([...video.times, t])].sort((a, b) => a - b);
  say($('ytMsg'), saveMarks() ? `Marked ${formatTime(t)}.` : `Marked ${formatTime(t)}. This browser blocked saving, so keep ClipRush open.`, 'ok');
  paintMarks();
};
$('ytClose').onclick = closeYouTube;
$('markClear').onclick = () => { delete marks.videos[marks.current]; marks.current = null; saveMarks(); paintMarks(); };

/* ---------- timing ---------- */
// "duration" is what will really be exported; it is shortened when the video ends sooner.
function selection() {
  const start = parseTime($('startInput').value);
  const requested = state.durationChoice === 'custom' ? Number($('customInput').value) : Number(state.durationChoice);
  const total = state.duration;
  let duration = requested, error = '', note = '';
  if (start === null) error = 'Enter the start time as HH:MM:SS, MM:SS or seconds (minutes and seconds must be below 60).';
  else if (!Number.isFinite(requested) || requested < 1) error = 'Duration must be at least 1 second.';
  else if (requested > MAX_CLIP_SECONDS) error = `The longest clip is ${MAX_CLIP_SECONDS} seconds.`;
  else if (total && start >= total - 0.1) error = `The start is past the end of the video (${formatTime(total)}).`;
  else if (total && start + requested > total + 0.05) {
    duration = total - start;
    note = `The video ends at ${formatTime(total)}, so this clip will be ${+duration.toFixed(1)} sec (cut automatically to the end).`;
  }
  return { start, duration, requested, error, note };
}

function setSeg(id, value) {
  $(id).querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === value)));
}
function onSeg(id, fn) {
  $(id).onclick = e => { const b = e.target.closest('button'); if (b) { fn(b.dataset.v); setSeg(id, b.dataset.v); refresh(); } };
}
onSeg('durationSeg', v => state.durationChoice = v);
onSeg('formatSeg', v => state.format = v);
onSeg('qualitySeg', v => state.quality = v);
onSeg('framingSeg', v => state.look.framing = v);

function refresh() {
  paintMarks();
  if (batch) paintBatch();
  const { start, duration, error, note: endNote } = selection();
  let note = endNote, length = duration;
  if (!error) {
    length = totalLength(keptRanges(start, duration, state.look.cuts));
    if (duration - length > 0.05) note = (note ? note + ' ' : '') + `Split removes ${(duration - length).toFixed(1)} sec, so the finished clip will be ${+length.toFixed(1)} sec.`;
  }
  $('customBox').hidden = state.durationChoice !== 'custom';
  setSeg('durationSeg', state.durationChoice); setSeg('formatSeg', state.format);
  setSeg('qualitySeg', state.quality); setSeg('framingSeg', state.look.framing);
  const okStart = start !== null, okDur = Number.isFinite(duration) && duration > 0;
  $('sumStart').textContent = okStart ? formatTime(start) : '–';
  $('sumDur').textContent = okDur ? `${+length.toFixed(1)} sec` : '–';
  $('sumEnd').textContent = okStart && okDur ? formatTime(start + duration) : '–';
  say($('timeError'), state.file ? error : '', 'error');
  say($('timeNote'), state.file ? note : '', 'ok');
  $('editBtn').disabled = !!error || state.busy;
  paintEditSummary();
  $('previewBtn').disabled = !!error;
  $('createBtn').disabled = !!error || !state.engine || state.busy;
  const bar = $('selBar');
  if (okStart && okDur && state.duration) {
    bar.style.left = clamp(start / state.duration, 0, 1) * 100 + '%';
    bar.style.width = clamp(duration / state.duration, 0, 1 - clamp(start / state.duration, 0, 1)) * 100 + '%';
  } else bar.style.width = '0';
  if (player.videoWidth) {
    const sw = player.videoWidth, sh = player.videoHeight;
    const size = outputSize(state.format, state.quality, state.look, sw, sh);
    $('sizeInfo').textContent = `Export size: ${size.w} × ${size.h} pixels` + (state.quality === 'original' ? ' (keeps source pixel size)' : state.quality === '1080' ? ' (Full HD)' : '');
    const up = upscaleFactor(state.look, size, sw, sh);
    say($('upscaleWarn'), up > 1.02 ? `The selected video area will be enlarged about ${up.toFixed(1)}×. Upscaling adds pixels but cannot restore detail that isn't in your source.` : '', 'warn');
  }
  paintPosition();
  requestDraw();
}

$('startInput').addEventListener('input', () => { state.previewEnd = null; refresh(); });
$('startInput').addEventListener('change', () => { jumpToStart(); });
$('customInput').addEventListener('input', refresh);
function jumpToStart() {
  const { start } = selection();
  if (start !== null && start < state.duration) player.currentTime = start;
}
$('goStart').onclick = () => { player.pause(); jumpToStart(); };
$('useCurrent').onclick = () => {
  $('startInput').value = formatTime(Math.floor(player.currentTime * 10) / 10);
  refresh();
};
document.querySelectorAll('[data-seek]').forEach(b => b.onclick = () => {
  state.previewEnd = null;
  player.currentTime = clamp(player.currentTime + Number(b.dataset.seek), 0, state.duration);
});
$('previewBtn').onclick = async () => {
  const { start, duration, error } = selection();
  if (error) return;
  player.pause();
  state.previewEnd = null;
  player.currentTime = start;
  state.previewEnd = start + duration;
  preview.scrollIntoView({ behavior: 'smooth', block: 'center' });
  try { await player.play(); } catch { /* user can press play */ }
};

/* ---------- preview drawing ---------- */
// One redraw loop at most, 30 times a second, and only for what is on screen.
const PREVIEW_PIXELS = 480, previewCtx = preview.getContext('2d', { alpha: false });
let drawQueued = false, loop = 0, lastDraw = 0, previewVisible = true, textHits = [];
if (window.IntersectionObserver) new IntersectionObserver(entries => {
  previewVisible = entries[entries.length - 1].isIntersecting;
  if (previewVisible) requestDraw();
}).observe(preview);

function requestDraw() {
  if (!drawQueued) { drawQueued = true; requestAnimationFrame(() => { drawQueued = false; draw(); }); }
}
function draw() {
  if (state.busy || !player.videoWidth || $('editor').hidden) return;
  const sw = player.videoWidth, sh = player.videoHeight;
  if (previewVisible) {
    const size = outputSize(state.format, state.quality, state.look, sw, sh);
    const k = PREVIEW_PIXELS / Math.max(size.w, size.h);
    const w = Math.round(size.w * k), h = Math.round(size.h * k);
    if (preview.width !== w || preview.height !== h) { preview.width = w; preview.height = h; }
    const { start, duration } = selection();
    let t = player.currentTime - (start || 0);
    t = t > -0.05 && t < duration ? Math.max(0, t) : -1;
    textHits = [];
    drawFrame(previewCtx, player, sw, sh, w, h, state.look, t, { start: start || 0, quality: 'low', hits: textHits });
  }
  if (state.cropKey) {
    const c = $('cropCanvas'), cw = Math.min(640, sw), ch = Math.round(cw * sh / sw);
    if (c.width !== cw || c.height !== ch) { c.width = cw; c.height = ch; }
    c.getContext('2d').drawImage(player, 0, 0, cw, ch);
  }
}
function updateClock() {
  $('curTime').textContent = formatTime(Math.floor(player.currentTime * 10) / 10);
  $('headBar').style.left = (state.duration ? player.currentTime / state.duration * 100 : 0) + '%';
  quickEdit.tick();
}
function stopAtPreviewEnd() {
  if (state.previewEnd === null || player.seeking) return;
  let end = state.previewEnd;
  const t = player.currentTime;
  // while previewing the clip, jump over parts removed with Split
  const cut = !player.paused && state.look.cuts.find(([a, b]) => t >= a - 0.02 && t < b - 0.03);
  if (cut) {
    // removed parts can sit back to back
    let to = cut[1];
    for (let next; (next = state.look.cuts.find(([a, b]) => to >= a - 0.02 && to < b - 0.03));) to = next[1];
    if (to < end - 0.05) { player.currentTime = to; return; }
    end = cut[0];
  } else if (t < end - 0.02) return;
  state.previewEnd = null; player.pause(); player.currentTime = Math.min(end, state.duration);
}
function playing(now) {
  stopAtPreviewEnd();
  if (now - lastDraw >= 31) { lastDraw = now; updateClock(); draw(); }
  loop = player.paused || player.ended ? 0 : requestAnimationFrame(playing);
}
player.addEventListener('play', () => { if (!loop) loop = requestAnimationFrame(playing); quickEdit.tick(); });
['seeked', 'timeupdate', 'loadeddata', 'pause', 'ended'].forEach(ev => player.addEventListener(ev, () => {
  stopAtPreviewEnd();
  if (!loop || player.paused) { updateClock(); requestDraw(); }
}));

/* ---------- crop, zoom, layout ---------- */
function syncLook() {
  const l = state.look;
  $('layoutSel').value = l.layout; $('zoom').value = l.zoom; $('posX').value = l.posX; $('posY').value = l.posY;
  $('camShare').value = l.camShare; $('pipSize').value = l.pip.size;
  $('zoomOut').textContent = Math.round(l.zoom * 100) + '%';
  $('camShareOut').textContent = Math.round(l.camShare * 100) + '%';
  $('pipSizeOut').textContent = Math.round(l.pip.size * 100) + '%';
  const split = l.layout.startsWith('split'), cam = l.layout !== 'full';
  $('splitBox').hidden = !split; $('pipBox').hidden = l.layout !== 'pip'; $('cropCam').hidden = !cam;
  $('dragHint').textContent = l.layout === 'pip' ? 'Drag the facecam or the video on the preview to move it.' : 'Drag on the preview to move the video.';
  setSeg('framingSeg', l.framing); paintCam(); setSeg('pipCornerSeg', l.pip.corner || '');
  $('camBox').hidden = !cam;
  paintPosition();
}
// Percentages for the position sliders. A direction with no spare room can't be moved.
function paintPosition() {
  if (!player.videoWidth) return;
  const l = state.look, sw = player.videoWidth, sh = player.videoHeight;
  const size = outputSize(state.format, state.quality, l, sw, sh);
  const { game } = panes(l, size.w, size.h, sw, sh);
  const video = place({ w: l.gameRect.w * sw, h: l.gameRect.h * sh }, game, l.framing, l.zoom);
  const stuck = [];
  for (const [key, spare, words] of [['posX', game.w - video.w, 'left or right'], ['posY', game.h - video.h, 'up or down']]) {
    const free = Math.abs(spare) > Math.max(game.w, game.h) * 0.004;
    if (!free) stuck.push(words);
    $(key).disabled = !free;
    document.querySelectorAll(`[data-pos="${key}"]`).forEach(b => b.disabled = !free);
    $(key).value = l[key];
    $(key + 'Out').textContent = free ? Math.round(l[key] * 100) + '%' : '(no room)';
  }
  say($('posHint'), stuck.length ? `The video already fits exactly, so it can't move ${stuck.join(' or ')}. Make the video size bigger than 100% (or smaller) to move it.` : '', 'warn');
}
// the facecam area is remembered, so the next video from the same recorder needs no selecting
const CAM_KEY = 'cliprush.cam';
function saveCam() {
  if (!player.videoWidth || !state.camSet || state.camSet === 'guess') return;
  try { localStorage.setItem(CAM_KEY, JSON.stringify({ rect: state.look.camRect, ratio: player.videoWidth / player.videoHeight, corner: camCorner })); } catch {}
}
let camCorner = 'auto';
function loadSavedCam() {
  state.camSet = false; camCorner = 'auto';
  try {
    const s = JSON.parse(localStorage.getItem(CAM_KEY));
    if (s && Math.abs(s.ratio - player.videoWidth / player.videoHeight) < 0.02) {
      state.look.camRect = s.rect; state.camSet = 'saved'; camCorner = s.corner || 'auto';
    }
  } catch {}
}
async function findCam(msgEl) {
  if (state.busy || !player.videoWidth) return;
  const msg = msgEl instanceof Element ? msgEl : $('camMsg'), btn = $('camFind'), was = player.currentTime;
  btn.disabled = true; say(msg, 'Looking for the facecam…', '');
  player.pause();
  try {
    const found = findFacecam(await sampleFrames(player), camCorner);
    player.currentTime = was;
    if (!found) {
      say(msg, 'No facecam was found. Tap "Select facecam area" and draw it yourself. If you know the corner, pick it above and try again.', 'warn');
    } else {
      if (!found.guess) { // fit the box to the inside of the facecam's border
        try { found.rect = tightenRect(await sampleFrames(player, 7, tightenWidth), found.rect); } catch {}
        player.currentTime = was;
      }
      state.look.camRect = found.rect; state.camSet = found.guess ? 'guess' : 'found';
      if (camCorner === 'auto') camCorner = found.corner;
      say(msg, found.guess ? 'No clear facecam border was seen, so this box is a rough guess from face colours. Please drag it to fit your facecam.'
        : found.confidence >= 0.8 && found.skin > 0.03 ? 'Facecam found. Check the box on the picture and adjust it if needed.' : 'A possible facecam was found. Please check the box on the picture and adjust it.', found.confidence >= 0.8 && !found.guess ? '' : 'warn');
      saveCam(); syncLook(); refresh(); openCrop('camRect');
    }
  } catch (e) { say(msg, 'The facecam could not be searched for on this video. Select it manually.', 'error'); }
  btn.disabled = false;
}
$('camFind').onclick = () => findCam();
$('camCornerSeg').onclick = e => { const b = e.target.closest('button'); if (b) { camCorner = b.dataset.v; paintCam(); } };
function paintCam() { setSeg('camCornerSeg', camCorner); }
$('pipCornerSeg').onclick = e => { const b = e.target.closest('button'); if (b) { state.look.pip.corner = b.dataset.v; syncLook(); refresh(); } };
$('layoutSel').onchange = e => {
  state.look.layout = e.target.value;
  if (e.target.value === 'full' && state.cropKey === 'camRect') closeCrop();
  syncLook(); refresh();
  if (e.target.value !== 'full') {
    // use the saved area, or look for the facecam; the person can always adjust it
    if (state.camSet) { say($('camMsg'), state.camSet === 'saved' ? 'Using your saved facecam area. Adjust it if it is not right.' : '', ''); openCrop('camRect'); }
    else findCam();
  }
};
const slider = (id, fn) => $(id).addEventListener('input', e => { fn(Number(e.target.value)); syncLook(); refresh(); });
slider('zoom', v => state.look.zoom = v);
slider('posX', v => state.look.posX = v);
slider('posY', v => state.look.posY = v);
document.querySelectorAll('[data-pos]').forEach(b => b.onclick = () => {
  const key = b.dataset.pos;
  state.look[key] = clamp(Math.round(state.look[key] * 100 + Number(b.dataset.d) * 100) / 100, 0, 1);
  syncLook(); refresh();
});
$('posCentre').onclick = () => { state.look.posX = state.look.posY = 0.5; syncLook(); refresh(); };
slider('camShare', v => state.look.camShare = v);
slider('pipSize', v => state.look.pip.size = v);
const zoomBy = d => { state.look.zoom = clamp(Math.round((state.look.zoom + d) * 20) / 20, 0.5, 4); syncLook(); refresh(); };
$('zoomMinus').onclick = () => zoomBy(-0.1);
$('zoomPlus').onclick = () => zoomBy(0.1);
$('lookReset').onclick = () => {
  const { captions, color, texts, zooms, splits, cuts, mute } = state.look;
  state.look = Object.assign(defaultLook(), { captions, color, texts, zooms, splits, cuts, mute });
  closeCrop(); syncLook(); refresh();
};

// drag on the output preview
let drag = null;
preview.addEventListener('pointerdown', e => {
  if (state.busy || !player.videoWidth) return;
  const r = preview.getBoundingClientRect();
  const x = (e.clientX - r.left) * preview.width / r.width, y = (e.clientY - r.top) * preview.height / r.height;
  const l = state.look, sw = player.videoWidth, sh = player.videoHeight;
  const p = panes(l, preview.width, preview.height, sw, sh);
  const onCam = l.layout === 'pip' && x >= p.cam.x && x <= p.cam.x + p.cam.w && y >= p.cam.y && y <= p.cam.y + p.cam.h;
  drag = { x: e.clientX, y: e.clientY, k: preview.width / r.width };
  const hit = quickEdit.isOpen() && [...textHits].reverse().find(b => x >= b.x - 8 && x <= b.x + b.w + 8 && y >= b.y - 8 && y <= b.y + b.h + 8);
  // inside Quick Edit the video only moves on the Position tab, so it isn't nudged by accident
  if (!hit && quickEdit.isOpen() && quickEdit.tab() !== 'move') { drag = null; return; }
  if (hit) {
    Object.assign(drag, { text: hit.item, tx: hit.item.x, ty: hit.item.y });
    return preview.setPointerCapture(e.pointerId);
  }
  if (onCam) Object.assign(drag, { cam: true, cx: (p.cam.x + p.cam.w / 2) / preview.width, cy: (p.cam.y + p.cam.h / 2) / preview.height });
  else {
    const d = place({ w: l.gameRect.w * sw, h: l.gameRect.h * sh }, p.game, l.framing, l.zoom);
    Object.assign(drag, { px: l.posX, py: l.posY, fx: p.game.w - d.w, fy: p.game.h - d.h });
  }
  preview.setPointerCapture(e.pointerId);
});
preview.addEventListener('pointermove', e => {
  if (!drag) return;
  const dx = (e.clientX - drag.x) * drag.k, dy = (e.clientY - drag.y) * drag.k, l = state.look;
  if (drag.text) {
    drag.text.x = clamp(drag.tx + dx / preview.width, 0.05, 0.95);
    drag.text.y = clamp(drag.ty + dy / preview.height, 0.05, 0.95);
  } else if (drag.cam) {
    l.pip.corner = null;
    l.pip.x = clamp(drag.cx + dx / preview.width, 0, 1);
    l.pip.y = clamp(drag.cy + dy / preview.height, 0, 1);
  } else {
    if (Math.abs(drag.fx) > 1) l.posX = clamp(drag.px + dx / drag.fx, 0, 1);
    if (Math.abs(drag.fy) > 1) l.posY = clamp(drag.py + dy / drag.fy, 0, 1);
  }
  syncLook(); requestDraw();
});
['pointerup', 'pointercancel'].forEach(ev => preview.addEventListener(ev, () => drag = null));

// region selector
function openCrop(key) {
  state.cropKey = key;
  quickEdit.placeCropper();
  $('cropper').hidden = false;
  $('cropTitle').textContent = key === 'camRect' ? 'Selecting: FACECAM area' : 'Selecting: main VIDEO / gameplay area';
  player.pause(); paintCrop(); requestDraw();
}
function closeCrop() { state.cropKey = null; $('cropper').hidden = true; }
function paintCrop() {
  const r = state.look[state.cropKey]; if (!r) return;
  Object.assign($('cropRect').style, { left: r.x * 100 + '%', top: r.y * 100 + '%', width: r.w * 100 + '%', height: r.h * 100 + '%' });
}
$('cropGame').onclick = () => openCrop('gameRect');
$('cropCam').onclick = () => openCrop('camRect');
$('cropDone').onclick = () => { if (state.cropKey === 'camRect') { state.camSet = 'set'; saveCam(); } closeCrop(); };
$('cropReset').onclick = () => { if (state.cropKey === 'camRect') state.camSet = false; state.look[state.cropKey] = { ...defaultLook()[state.cropKey] }; paintCrop(); refresh(); };
let cdrag = null;
$('cropRect').addEventListener('pointerdown', e => {
  if (state.busy) return;
  e.preventDefault();
  const box = $('cropCanvas').getBoundingClientRect();
  cdrag = { h: e.target.dataset.h || 'move', x: e.clientX, y: e.clientY, box, r: { ...state.look[state.cropKey] } };
  $('cropRect').setPointerCapture(e.pointerId);
});
$('cropRect').addEventListener('pointermove', e => {
  if (!cdrag) return;
  const dx = (e.clientX - cdrag.x) / cdrag.box.width, dy = (e.clientY - cdrag.y) / cdrag.box.height, o = cdrag.r, MIN = 0.08;
  let { x, y, w, h } = o;
  if (cdrag.h === 'move') { x = clamp(o.x + dx, 0, 1 - o.w); y = clamp(o.y + dy, 0, 1 - o.h); }
  else {
    if (cdrag.h.includes('w')) { x = clamp(o.x + dx, 0, o.x + o.w - MIN); w = o.x + o.w - x; } else w = clamp(o.w + dx, MIN, 1 - o.x);
    if (cdrag.h.includes('n')) { y = clamp(o.y + dy, 0, o.y + o.h - MIN); h = o.y + o.h - y; } else h = clamp(o.h + dy, MIN, 1 - o.y);
  }
  state.look[state.cropKey] = { x, y, w, h };
  paintCrop(); refresh();
});
['pointerup', 'pointercancel'].forEach(ev => $('cropRect').addEventListener(ev, () => { if (cdrag && state.cropKey === 'camRect') { state.camSet = 'set'; saveCam(); } cdrag = null; }));

/* ---------- captions ---------- */
function renderCaptions() {
  const cap = state.look.captions;
  $('capPos').value = cap.position; $('capSize').value = cap.size;
  $('capToggle').checked = cap.on; $('capState').textContent = cap.on ? 'ON' : 'OFF'; $('capBox').hidden = !cap.on;
  $('capList').replaceChildren(...cap.items.map((item, i) => {
    const row = document.createElement('div'); row.className = 'cap';
    const text = document.createElement('textarea');
    text.placeholder = 'Caption text'; text.value = item.text; text.setAttribute('aria-label', `Caption ${i + 1} text`);
    text.oninput = () => { item.text = text.value; requestDraw(); };
    const times = document.createElement('div'); times.className = 'row';
    for (const [key, title] of [['start', 'From (sec)'], ['end', 'To (sec)']]) {
      const label = document.createElement('label'); label.textContent = title;
      const input = document.createElement('input');
      input.type = 'number'; input.min = '0'; input.step = '0.1'; input.inputMode = 'decimal'; input.value = item[key];
      input.oninput = () => { item[key] = Number(input.value); requestDraw(); };
      label.append(input); times.append(label);
    }
    const del = document.createElement('button'); del.textContent = '✕'; del.setAttribute('aria-label', 'Delete caption');
    del.onclick = () => { cap.items.splice(i, 1); renderCaptions(); requestDraw(); };
    times.append(del); row.append(text, times); return row;
  }));
}
$('capToggle').onchange = e => { state.look.captions.on = e.target.checked; if (e.target.checked && !state.look.captions.items.length) addCaption(); renderCaptions(); requestDraw(); };
function addCaption() {
  const items = state.look.captions.items, { start, duration } = selection();
  const here = player.currentTime - (start || 0);
  const last = items.length ? items[items.length - 1].end : 0;
  const from = Math.round(clamp(here > last && here < duration ? here : last, 0, Math.max(0, duration - 1)) * 10) / 10 || 0;
  items.push({ text: '', start: from, end: Math.round(Math.min(from + 3, duration || from + 3) * 10) / 10 });
}
$('capAdd').onclick = () => { addCaption(); renderCaptions(); };
$('capPos').onchange = e => { state.look.captions.position = e.target.value; requestDraw(); };
$('capSize').oninput = e => { state.look.captions.size = Number(e.target.value); requestDraw(); };

/* ---------- creating a clip ---------- */
function setBusy(busy) {
  state.busy = busy;
  $('controls').disabled = busy; $('sourceBox').disabled = busy;
  $('progressBox').hidden = !busy;
  $('createBtn').textContent = busy ? 'Working…' : 'Create Clip';
  refresh();
}

function probe(blob) {
  return new Promise(resolve => {
    const v = document.createElement('video'), url = URL.createObjectURL(blob);
    const done = r => { clearTimeout(t); v.removeAttribute('src'); v.load(); URL.revokeObjectURL(url); resolve(r); };
    const t = setTimeout(() => done(null), 15000);
    v.preload = 'auto'; v.muted = true;
    v.onerror = () => done(null);
    v.onloadeddata = async () => { const d = await realDuration(v); done(v.videoWidth ? { w: v.videoWidth, h: v.videoHeight, duration: d } : null); };
    v.src = url;
  });
}

async function createClip(forceRealtime = false) {
  if (state.look.layout !== 'full' && state.camSet) saveCam();
  const { start, duration, requested, error } = selection();
  if (state.busy || error || !state.engine) return refresh(), false;
  const look = structuredClone(state.look);
  look.clipStart = start;
  if (look.captions.on) {
    const written = look.captions.items.filter(c => c.text.trim());
    if (!written.length) return say($('createMsg'), 'Captions are ON but empty. Type a caption or turn captions OFF.', 'error');
    if (written.some(c => !(c.start >= 0 && c.end > c.start))) return say($('createMsg'), 'Each caption needs a "To" time later than its "From" time.', 'error');
    if (written.some(c => c.start >= duration)) return say($('createMsg'), `A caption starts after the clip ends. Caption times count from the clip start (0 to ${duration}).`, 'error');
  }
  const length = totalLength(keptRanges(start, duration, look.cuts));
  if (length < 0.2) return say($('createMsg'), 'Every part of this clip is removed. Open Quick Edit and restore a part.', 'error');
  const mode = forceRealtime ? 'realtime' : state.engine.mode;
  // must be created during the tap, otherwise the browser keeps it muted
  const audioContext = mode === 'realtime' ? new AudioContext() : null;
  audioContext?.resume();
  const size = outputSize(state.format, state.quality, look, player.videoWidth, player.videoHeight);
  const format = state.format;
  player.pause(); closeCrop(); state.previewEnd = null;
  document.querySelectorAll('video').forEach(v => v.pause()); ytPlayer?.pauseVideo?.();
  state.abort = new AbortController();
  say($('createMsg'), ''); $('fallbackBtn').hidden = true; $('result').hidden = true;
  $('bar').value = 0; $('progressText').textContent = 'Starting…';
  setBusy(true);
  let lock = null;
  try { lock = await navigator.wakeLock?.request('screen'); } catch { /* optional */ }
  const began = performance.now();
  let ok = false;
  const onProgress = f => {
    f = clamp(f, 0, 1); $('bar').value = f;
    const spent = (performance.now() - began) / 1000, left = f > 0.05 && f < 0.995 ? spent * (1 - f) / f : null;
    const eta = left === null ? '' : left < 60 ? ` · about ${Math.max(1, Math.round(left))} sec left` : ` · about ${Math.round(left / 60)} min left`;
    $('progressText').textContent = `${Math.round(f * 100)}% · ${mode === 'fast' ? 'processing' : 'recording in real time'}${eta} — keep this screen open`;
  };
  try {
    const args = { start, duration, look, size, onProgress, signal: state.abort.signal };
    const out = mode === 'fast'
      ? await exportInBackground({ ...args, blob: state.file, info: state.engine.info })
      : await exportRealtime({ ...args, url: state.url, audioContext });
    $('progressText').textContent = 'Checking the finished file…';
    const check = await probe(out.blob);
    if (!check) throw new Error('The finished file could not be opened, so it was discarded.');
    if (check.w !== size.w || check.h !== size.h) throw new Error(`The file came out as ${check.w}×${check.h} instead of ${size.w}×${size.h}, so it was discarded.`);
    const made = Number.isFinite(check.duration) ? check.duration : out.duration;
    const stamp = formatTime(start, false).replaceAll(':', '-');
    const clip = {
      id: Date.now(), name: `ClipRush_${stamp}_${+length.toFixed(1)}s.${out.ext}`, blob: out.blob,
      duration: made, format, w: check.w, h: check.h, size: out.blob.size, created: Date.now(),
      start, requested, hasAudio: out.hasAudio, muted: look.mute
    };
    showResult(clip, (performance.now() - began) / 1000);
    triggerDownload();
    const saved = await saveClip(clip);
    if (!saved) $('dlNote').textContent += ' There wasn\'t room to keep it in My Clips, so download it before leaving this page.';
    ok = true;
  } catch (e) {
    if (e.name === 'AbortError') say($('createMsg'), 'Cancelled. No file was created.');
    else {
      console.error(e);
      const memory = e.name === 'RangeError' || /memory|allocation/i.test(e.message);
      say($('createMsg'), (memory ? 'Your phone ran out of memory. Try a shorter clip or 720p, and close other apps. ' : '') + (e.message || 'Export failed.'), 'error');
      $('fallbackBtn').hidden = mode !== 'fast';
    }
  } finally {
    lock?.release().catch(() => {});
    audioContext?.close().catch(() => {});
    state.abort = null;
    setBusy(false);
  }
  return ok;
}
$('createBtn').onclick = () => createClip(false);
$('fallbackBtn').onclick = () => createClip(true);
$('cancelBtn').onclick = () => state.abort?.abort();
window.addEventListener('beforeunload', e => { if (state.busy) { e.preventDefault(); e.returnValue = ''; } });

function showResult(clip, seconds) {
  if (state.resultUrl) URL.revokeObjectURL(state.resultUrl);
  state.result = clip; state.resultUrl = URL.createObjectURL(clip.blob);
  $('result').hidden = false;
  $('resultVideo').src = state.resultUrl;
  const rows = [
    ['File name', clip.name],
    ['Video format', clip.name.endsWith('.mp4') ? 'MP4' : 'WebM'],
    ['Shape', clip.format],
    ['Resolution', `${clip.w} × ${clip.h}`],
    ['Duration', `${clip.duration.toFixed(2)} sec`],
    ['File size', mb(clip.size)]
  ];
  if (clip.hasAudio !== null) rows.push(['Audio', clip.hasAudio ? 'Included' : clip.muted ? 'Muted in Quick Edit' : 'None in this part of the source']);
  rows.push(['Made in', `${seconds.toFixed(1)} sec`]);
  $('facts').replaceChildren(...rows.flatMap(([k, v]) => {
    const dt = document.createElement('dt'), dd = document.createElement('dd');
    dt.textContent = k; dd.textContent = v; return [dt, dd];
  }));
  const a = $('dlBtn'); a.href = state.resultUrl; a.download = clip.name;
  const file = new File([clip.blob], clip.name, { type: clip.blob.type });
  let canShare = false;
  try { canShare = !!navigator.canShare?.({ files: [file] }); } catch { /* unsupported */ }
  $('shareBtn').hidden = !canShare;
  $('shareBtn').onclick = () => navigator.share({ files: [file] }).catch(e => { if (e.name !== 'AbortError') $('dlNote').textContent = 'Sharing isn\'t available. Use Download.'; });
  $('result').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function triggerDownload() {
  $('dlBtn').click();
  $('dlNote').textContent = 'A download was requested. Check your Downloads folder; if nothing appeared, tap Download.';
}
$('nextBtn').onclick = () => {
  const c = state.result; if (!c) return;
  const next = c.start + c.requested;
  if (next < state.duration - 1) { $('startInput').value = formatTime(next); jumpToStart(); }
  refresh();
  $('startInput').scrollIntoView({ behavior: 'smooth', block: 'center' });
};

/* ---------- presets ---------- */
const PRESET_KEY = 'cliprush.presets';
let presets = [];
try { presets = JSON.parse(localStorage.getItem(PRESET_KEY)) || []; if (!Array.isArray(presets)) presets = []; } catch { presets = []; }
const savePresets = () => { try { localStorage.setItem(PRESET_KEY, JSON.stringify(presets)); return true; } catch { return false; } };
function paintPresets() {
  $('presetEmpty').hidden = presets.length > 0;
  $('presetList').replaceChildren(...presets.map((p, i) => {
    const wrap = document.createElement('span'); wrap.className = 'chip';
    const use = document.createElement('button'); use.className = 'small'; use.textContent = p.name;
    use.onclick = () => applyPreset(p);
    const del = document.createElement('button'); del.className = 'small ghost'; del.textContent = '✕'; del.setAttribute('aria-label', `Delete preset ${p.name}`);
    del.onclick = () => { presets.splice(i, 1); savePresets(); paintPresets(); };
    wrap.append(use, del); return wrap;
  }));
}
$('presetSave').onclick = () => {
  const name = $('presetName').value.trim();
  if (!name) return say($('presetMsg'), 'Type a name for the preset first.', 'warn');
  const l = state.look;
  const preset = {
    name, format: state.format, quality: state.quality, duration: state.durationChoice, custom: $('customInput').value,
    look: structuredClone({ layout: l.layout, framing: l.framing, zoom: l.zoom, posX: l.posX, posY: l.posY, camShare: l.camShare, pip: l.pip, color: l.color })
  };
  const at = presets.findIndex(p => p.name.toLowerCase() === name.toLowerCase());
  if (at >= 0) presets[at] = preset; else presets.push(preset);
  if (presets.length > 12) presets.shift();
  say($('presetMsg'), savePresets() ? `Saved "${name}".` : 'This browser blocked saving, so the preset lasts until you close the app.', savePresets() ? '' : 'warn');
  $('presetName').value = ''; paintPresets();
};
function applyPreset(p) {
  if (state.busy) return;
  const click = (seg, v) => document.querySelector(`#${seg} [data-v="${v}"]`)?.click();
  click('formatSeg', p.format); click('qualitySeg', p.quality); click('durationSeg', p.duration);
  if (p.duration === 'custom') { $('customInput').value = p.custom; }
  Object.assign(state.look, structuredClone(p.look));
  syncLook(); refresh();
  if (p.look.layout !== 'full' && !state.camSet && player.videoWidth) findCam();
  else if (p.look.layout !== 'full') openCrop('camRect');
  say($('presetMsg'), `Using "${p.name}".`);
}
paintPresets();

/* ---------- batch ---------- */
var batch = [];
function paintBatch() {
  const ready = !!state.engine;
  $('batchList').replaceChildren(...batch.map((t, i) => {
    const wrap = document.createElement('span'); wrap.className = 'chip';
    const go = document.createElement('button'); go.className = 'small'; go.textContent = formatTime(t);
    go.onclick = () => { $('startInput').value = formatTime(t); jumpToStart(); refresh(); };
    const del = document.createElement('button'); del.className = 'small ghost'; del.textContent = '✕'; del.setAttribute('aria-label', `Remove ${formatTime(t)}`);
    del.onclick = () => { batch.splice(i, 1); paintBatch(); };
    wrap.append(go, del); return wrap;
  }));
  $('batchRun').textContent = batch.length ? `Create all (${batch.length} clips)` : 'Create all';
  $('batchRun').disabled = !batch.length || !ready || state.busy;
  $('batchAdd').disabled = state.busy;
  const marked = marks.videos[marks.current]?.times || [];
  $('batchMarks').hidden = !marked.length;
}
function addBatch(t) {
  if (!(t >= 0) || batch.some(x => Math.abs(x - t) < 0.5)) return false;
  batch.push(t); batch.sort((a, b) => a - b); return true;
}
$('batchAdd').onclick = () => {
  const { start, error } = selection();
  if (error) return say($('batchMsg'), 'Set a valid start time first.', 'warn');
  say($('batchMsg'), addBatch(start) ? '' : 'That start time is already in the list.', 'warn'); paintBatch();
};
$('batchMarks').onclick = () => {
  let n = 0; for (const t of marks.videos[marks.current]?.times || []) if (addBatch(t)) n++;
  say($('batchMsg'), n ? `Added ${n} marked times.` : 'These times are already in the list.'); paintBatch();
};
$('batchRun').onclick = async () => {
  if (state.busy || !batch.length) return;
  const kept = { zooms: state.look.zooms, splits: state.look.splits, cuts: state.look.cuts };
  state.look.zooms = []; state.look.splits = []; state.look.cuts = [];
  const list = [...batch], keepStart = $('startInput').value;
  let done = 0;
  try {
    for (const t of list) {
      say($('batchMsg'), `Making clip ${done + 1} of ${list.length}…`);
      $('startInput').value = formatTime(t);
      if (!await createClip(false)) { say($('batchMsg'), `Stopped at clip ${done + 1} of ${list.length}. ${done} clip${done === 1 ? ' is' : 's are'} done and saved in My Clips.`, 'warn'); return; }
      done++; batch = batch.filter(x => x !== t); paintBatch();
    }
    say($('batchMsg'), `All ${done} clips are done. They are in your Downloads and My Clips. If some are missing, allow multiple downloads when Chrome asks.`);
  } finally {
    Object.assign(state.look, kept); $('startInput').value = keepStart; refresh(); paintBatch();
  }
};

/* ---------- My Clips (IndexedDB) ---------- */
function db() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open('cliprush', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('clips', { keyPath: 'id' });
    r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error);
  });
}
async function tx(mode, fn) {
  const d = await db();
  try {
    return await new Promise((resolve, reject) => {
      const t = d.transaction('clips', mode); const req = fn(t.objectStore('clips'));
      t.oncomplete = () => resolve(req?.result); t.onerror = t.onabort = () => reject(t.error);
    });
  } finally { d.close(); }
}
const allClips = async () => (await tx('readonly', s => s.getAll())).sort((a, b) => b.created - a.created);

async function saveClip(clip) {
  try {
    if (clip.size > 600e6) return false;
    await tx('readwrite', s => s.put(clip));
    let total = 0, count = 0;
    for (const c of await allClips()) {
      total += c.size; count++;
      if (c.id !== clip.id && (count > 12 || total > 600e6)) await tx('readwrite', s => s.delete(c.id));
    }
    return true;
  } catch { return false; }
}

let listUrls = [];
async function showClips() {
  const list = $('clipList');
  listUrls.forEach(URL.revokeObjectURL); listUrls = [];
  let clips;
  try { clips = await allClips(); } catch { list.replaceChildren(); return say($('clipsMsg'), 'This browser is not allowing storage (for example in a private tab), so clips can\'t be kept.', 'warn'); }
  say($('clipsMsg'), clips.length ? '' : 'No saved clips yet.');
  list.replaceChildren(...clips.map(c => {
    const card = document.createElement('div'); card.className = 'card clip';
    const name = document.createElement('strong'); name.textContent = c.name;
    const info = document.createElement('p'); info.className = 'hint';
    info.textContent = `${c.duration.toFixed(1)} sec · ${c.format} · ${c.w}×${c.h} · ${mb(c.size)} · ${new Date(c.created).toLocaleString()}`;
    const url = URL.createObjectURL(c.blob); listUrls.push(url);
    const row = document.createElement('div'); row.className = 'row';
    const dl = document.createElement('a'); dl.className = 'btn accent'; dl.textContent = 'Download'; dl.href = url; dl.download = c.name;
    const play = document.createElement('button'); play.textContent = 'Play';
    play.onclick = () => { const v = document.createElement('video'); v.controls = true; v.playsInline = true; v.src = url; card.append(v); v.play().catch(() => {}); play.disabled = true; };
    const del = document.createElement('button'); del.textContent = 'Delete'; del.className = 'danger';
    del.onclick = async () => { if (confirm('Delete this clip from ClipRush? Downloaded copies stay on your phone.')) { await tx('readwrite', s => s.delete(c.id)); showClips(); } };
    row.append(dl, play, del); card.append(name, info, row); return card;
  }));
}

/* ---------- settings ---------- */
function paintSettings() {
  $('setDuration').value = settings.duration; $('setFormat').value = settings.format;
  $('setQuality').value = settings.quality; $('setCaptions').checked = settings.captions;
}
for (const [id, key] of [['setDuration', 'duration'], ['setFormat', 'format'], ['setQuality', 'quality'], ['setCaptions', 'captions']]) {
  $(id).onchange = e => {
    if (state.busy) { paintSettings(); return; }
    settings[key] = key === 'captions' ? e.target.checked : e.target.value;
    try { localStorage.setItem('cliprush.settings', JSON.stringify(settings)); $('setMsg').textContent = 'Saved.'; }
    catch { $('setMsg').textContent = 'This browser blocked saving; the choice lasts until you close the app.'; }
    if (key === 'duration') state.durationChoice = settings.duration;
    if (key === 'format') state.format = settings.format;
    if (key === 'quality') state.quality = settings.quality;
    if (key === 'captions') { state.look.captions.on = settings.captions; renderCaptions(); }
    refresh();
  };
}
$('clearBtn').onclick = async () => {
  if (state.busy || !confirm('Delete all saved clips and settings from this browser?')) return;
  let ok = true;
  try { await tx('readwrite', s => s.clear()); } catch { ok = false; }
  try { localStorage.removeItem('cliprush.settings'); localStorage.removeItem(MARKS_KEY); } catch { ok = false; }
  closeYouTube(); marks = { current: null, videos: {} };
  settings = { ...DEFAULTS };
  state.durationChoice = settings.duration; state.format = settings.format; state.quality = settings.quality;
  state.look.captions = defaultLook().captions;
  paintSettings(); renderCaptions(); refresh();
  $('setMsg').textContent = ok ? 'Local data cleared.' : 'Some data could not be cleared. Clear this site\'s data in Chrome settings.';
};

/* ---------- install / offline ---------- */
let installEvent = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvent = e; $('installBtn').hidden = false; });
$('installBtn').onclick = async () => { if (!installEvent) return; installEvent.prompt(); await installEvent.userChoice; installEvent = null; $('installBtn').hidden = true; };
window.addEventListener('appinstalled', () => $('installBtn').hidden = true);
/* ---------- app updates ---------- */
const APP_VERSION = '8';
$('versionText').textContent = $('aboutVersion').textContent = `ClipRush version ${APP_VERSION}`;
let swReg = null;
const updateReady = () => !$('updateBar').hidden;
if ('serviceWorker' in navigator) {
  // a new copy taking over a page that was already open means an update arrived
  const controlled = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (controlled) $('updateBar').hidden = false; });
  navigator.serviceWorker.register('sw.js').then(reg => {
    swReg = reg; reg.update().catch(() => {});
    document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); });
  }).catch(() => {});
}
$('updateBtn').onclick = () => {
  if (state.busy) { $('updateText').textContent = 'Finish or cancel the clip first, then tap Reload.'; return; }
  location.reload();
};
$('updateCheck').onclick = async () => {
  const msg = $('updateMsg');
  if (!swReg) return say(msg, 'Update checks need the installed web app. Open ClipRush from its https:// address.', 'warn');
  say(msg, 'Checking…');
  try { await swReg.update(); } catch { return say(msg, 'Could not check. Are you online?', 'warn'); }
  await new Promise(r => setTimeout(r, 3000));
  say(msg, updateReady() ? 'A new version is ready. Tap Reload at the top.' : `You have the latest version (${APP_VERSION}).`, updateReady() ? '' : '');
};

/* ---------- Quick Edit ---------- */
function editSummary() {
  const l = state.look, { start, duration } = selection(), parts = [];
  const texts = l.texts.filter(t => t.text.trim()).length;
  const zooms = l.zooms.filter(z => z.at + z.len > start && z.at < start + duration).length;
  if (texts) parts.push(texts === 1 ? '1 text' : texts + ' texts');
  if (colorFilter(l.color) !== 'none') parts.push('colour');
  if (zooms) parts.push(zooms === 1 ? '1 zoom' : zooms + ' zooms');
  if (!selection().error && duration - totalLength(keptRanges(start, duration, l.cuts)) > 0.05) parts.push('removed parts');
  if (l.mute) parts.push('muted');
  return parts.join(', ');
}
function paintEditSummary() {
  const text = editSummary(), l = state.look;
  $('editSummary').textContent = text ? 'This clip includes: ' + text + '.' : '';
  $('editClear').hidden = !(l.texts.length || l.zooms.length || l.splits.length || l.cuts.length || l.mute || colorFilter(l.color) !== 'none');
}
$('editClear').onclick = () => {
  const { color, texts, zooms, splits, cuts, mute } = defaultLook();
  Object.assign(state.look, { color, texts, zooms, splits, cuts, mute }); refresh();
};
$('editBtn').onclick = () => quickEdit.open();
$('editResultBtn').onclick = () => {
  const c = state.result; if (!c) return;
  $('startInput').value = formatTime(c.start);
  if ([15, 30, 45, 60].includes(c.requested)) state.durationChoice = String(c.requested);
  else { state.durationChoice = 'custom'; $('customInput').value = +c.requested.toFixed(2); }
  refresh(); quickEdit.open();
};

// the editor's address can't be reopened without a video, so a reload starts on the main page
if (location.hash === '#edit') history.replaceState(null, '', location.pathname + location.search);
history.scrollRestoration = 'manual';

paintSettings(); renderCaptions(); syncLook(); refresh();
