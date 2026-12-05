// Quick Edit page: trim, split, text, colour, sound, manual zoom moments and position.
// It only changes state.look and the start/duration fields; export reads those.
import { formatTime, keptRanges, totalLength } from './compose.js';

const $ = id => document.getElementById(id);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const tenth = v => Math.round(v * 10) / 10;
const COLORS = [['#ffffff', 'White'], ['#ffe14d', 'Yellow'], ['#ff4d5e', 'Red'], ['#4de8ff', 'Blue'], ['#000000', 'Black']];

export function setupQuickEdit(app) {
  const { state, player, preview } = app;
  const root = $('qe'), previewHome = preview.parentElement, cropper = $('cropper'), cropHome = cropper.parentElement, cropNext = cropper.nextSibling;
  const posBox = $('posBox'), posHome = posBox.parentElement, posNext = posBox.nextElementSibling, page = document.querySelector('main');
  let mainScroll = 0;
  let open = false, view = { lo: 0, hi: 1 }, drag = null, tab = 'trim';
  const choice = { target: 'face', strength: 1.6, len: 1.5 };

  const clip = () => {
    const { start, duration, error } = app.selection();
    return error ? null : { start, end: start + duration, duration };
  };

  /* ----- trim ----- */
  // The bar shows the clip with some room on both sides, so it stays precise on long videos.
  function frameView() {
    const c = clip(); if (!c) return;
    const pad = Math.max(8, c.duration * 0.4);
    view = { lo: Math.max(0, c.start - pad), hi: Math.min(state.duration, c.end + pad) };
  }
  function setClip(start, end) {
    start = clamp(start, 0, Math.max(0, state.duration - 0.2));
    end = clamp(end, start + Math.min(1, state.duration - start), Math.min(state.duration, start + app.maxSeconds));
    const length = end - start;
    $('startInput').value = formatTime(start);
    state.durationChoice = 'custom';
    // when less than 1 s is left, ask for 1 s and let the automatic end cut shorten it
    $('customInput').value = String(Math.max(1, Math.round(length * 1000) / 1000));
    state.previewEnd = null;
    app.refresh();
    paint();
  }
  function moveEdge(which, value) {
    const c = clip(); if (!c) return;
    const snapped = value >= state.duration - 0.1 ? state.duration : tenth(value);
    if (which === 'start') setClip(Math.min(snapped, c.end - 1), c.end);
    else setClip(c.start, Math.max(snapped, c.start + 1));
  }
  function seek(t) {
    state.previewEnd = null;
    player.currentTime = clamp(t, 0, Math.max(0, state.duration - 0.01));
  }

  const track = $('qeTrack');
  const timeAt = x => {
    const r = track.getBoundingClientRect();
    return view.lo + clamp((x - r.left) / r.width, 0, 1) * (view.hi - view.lo);
  };
  track.addEventListener('pointerdown', e => {
    if (!clip()) return;
    e.preventDefault();
    const which = e.target.id === 'qeStartH' ? 'start' : e.target.id === 'qeEndH' ? 'end' : 'head';
    player.pause();
    drag = { which, offset: 0 };
    if (which !== 'head') { const c = clip(); drag.offset = (which === 'start' ? c.start : c.end) - timeAt(e.clientX); }
    track.setPointerCapture(e.pointerId);
    if (which === 'head') seek(timeAt(e.clientX));
  });
  track.addEventListener('pointermove', e => {
    if (!drag) return;
    if (drag.which === 'head') { if (!player.seeking) seek(timeAt(e.clientX)); return; }
    moveEdge(drag.which, timeAt(e.clientX) + drag.offset);
    // seeking is slow on phones, so never queue a second seek
    const c = clip();
    if (c && !player.seeking) seek(drag.which === 'start' ? c.start : c.end - 0.05);
  });
  const release = e => {
    if (!drag) return;
    const c = clip(), which = drag.which;
    drag = null;
    if (which === 'head') { if (e.type === 'pointerup') seek(timeAt(e.clientX)); return; }
    if (c) seek(which === 'start' ? c.start : c.end - 0.05);
    frameView(); paint();
  };
  track.addEventListener('pointerup', release);
  track.addEventListener('pointercancel', release);
  for (const [id, which] of [['qeStartH', 'start'], ['qeEndH', 'end']]) {
    $(id).addEventListener('keydown', e => {
      const d = e.key === 'ArrowLeft' ? -0.1 : e.key === 'ArrowRight' ? 0.1 : 0;
      const c = clip();
      if (d && c) { e.preventDefault(); moveEdge(which, c[which] + d); frameView(); paint(); }
    });
  }
  root.querySelectorAll('[data-nudge]').forEach(b => b.onclick = () => {
    const c = clip(); if (!c) return;
    const which = b.dataset.nudge;
    player.pause(); moveEdge(which, c[which] + Number(b.dataset.d)); frameView(); paint();
    const n = clip(); if (n) seek(which === 'start' ? n.start : n.end - 0.05);
  });
  $('qeSetStart').onclick = () => {
    const c = clip(), t = tenth(player.currentTime); if (!c) return;
    player.pause();
    // keep the end where it is; if "here" is after it, move the whole clip
    if (t < c.end - 1) setClip(t, c.end); else setClip(t, t + c.duration);
    frameView(); paint();
  };
  $('qeSetEnd').onclick = () => {
    const c = clip(), t = player.currentTime; if (!c) return;
    player.pause();
    if (t > c.start + 1) moveEdge('end', t); else setClip(Math.max(0, t - c.duration), t);
    frameView(); paint();
  };
  $('qeMute').onchange = e => { state.look.mute = e.target.checked; player.muted = e.target.checked; app.refresh(); };

  $('qePlay').onclick = async () => {
    const c = clip(); if (!c) return;
    if (!player.paused) return player.pause();
    const t = player.currentTime;
    state.previewEnd = null;
    const kept = keptRanges(c.start, c.duration, state.look.cuts);
    if (!kept.length) return;
    const end = kept.at(-1)[1];
    if (t < c.start - 0.05 || t >= end - 0.1) player.currentTime = kept[0][0];
    state.previewEnd = end;
    try { await player.play(); } catch { /* the browser refused; tapping again works */ }
  };

  /* ----- split ----- */
  const near = (a, b) => Math.abs(a - b) < 0.05;
  // the clip divided at every split point and removed-range edge
  function parts() {
    const c = clip(); if (!c) return [];
    const marks = [c.start];
    for (const t of [...state.look.splits, ...state.look.cuts.flat()].sort((a, b) => a - b))
      if (t > c.start + 0.05 && t < c.end - 0.05 && !near(t, marks.at(-1))) marks.push(t);
    marks.push(c.end);
    return marks.slice(1).map((b, i) => {
      const a = marks[i], mid = (a + b) / 2;
      return { a, b, removed: state.look.cuts.some(([x, y]) => mid >= x && mid < y) };
    });
  }
  function setRemoved(a, b, removed) {
    // take [a, b] out of the removed ranges, then add it back if wanted
    const cuts = [];
    for (const [x, y] of state.look.cuts) {
      if (Math.min(y, a) - x > 0.05) cuts.push([x, Math.min(y, a)]);
      if (y - Math.max(x, b) > 0.05) cuts.push([Math.max(x, b), y]);
    }
    if (removed) cuts.push([a, b]);
    state.look.cuts = cuts.sort((p, q) => p[0] - q[0]);
  }
  const splitSay = text => { $('qeSplitMsg').textContent = text; $('qeSplitMsg').hidden = !text; };
  function changed() { state.previewEnd = null; app.refresh(); paint(); }

  $('qeSplit').onclick = () => {
    const c = clip(); if (!c) return;
    player.pause();
    const t = Math.round(player.currentTime * 100) / 100;
    if (t <= c.start || t >= c.end) return splitSay('Move to a moment inside the clip first: play and pause, or tap the bar.');
    if (parts().some(p => Math.abs(t - p.a) < 0.2 || Math.abs(t - p.b) < 0.2)) return splitSay('That is too close to an edge or another split. Move at least 0.2 seconds away.');
    state.look.splits.push(t);
    splitSay(''); changed();
  };
  // the newest split that is inside the current clip
  const lastSplit = () => {
    const c = clip(); if (!c) return -1;
    for (let i = state.look.splits.length - 1; i >= 0; i--) {
      const t = state.look.splits[i];
      if (t > c.start + 0.05 && t < c.end - 0.05) return i;
    }
    return -1;
  };
  $('qeSplitUndo').onclick = () => {
    const i = lastSplit(); if (i < 0) return;
    const t = state.look.splits[i], list = parts();
    const left = list.find(p => near(p.b, t)), right = list.find(p => near(p.a, t));
    // two parts become one again; it stays removed only if both halves were removed
    if (left && right && !(left.removed && right.removed)) setRemoved(left.a, right.b, false);
    else if (left && right) setRemoved(left.a, right.b, true);
    state.look.splits.splice(i, 1);
    splitSay(''); changed();
  };
  $('qeSplitReset').onclick = () => { state.look.splits = []; state.look.cuts = []; splitSay(''); changed(); };

  function paintSplit() {
    const c = clip(); if (!c) return;
    const list = parts(), kept = list.filter(p => !p.removed).length;
    const rel = t => (t - c.start).toFixed(1);
    $('qeParts').replaceChildren(...(list.length < 2 && !list[0]?.removed ? [] : list.map((p, i) => {
      const row = document.createElement('div'); row.className = 'part' + (p.removed ? ' removed' : '');
      const name = document.createElement('button');
      const title = document.createElement('span'); title.textContent = `Part ${i + 1}${p.removed ? ' · removed' : ''}`;
      const range = document.createElement('small'); range.textContent = `${rel(p.a)}s → ${rel(p.b)}s (${(p.b - p.a).toFixed(1)} sec)`;
      name.append(title, range);
      name.onclick = () => { player.pause(); state.previewEnd = null; seek(p.a + 0.01); };
      row.append(name);
      if (!p.removed) {
        const play = document.createElement('button'); play.textContent = '▶'; play.setAttribute('aria-label', `Play part ${i + 1}`);
        play.onclick = () => { state.previewEnd = null; player.currentTime = p.a; state.previewEnd = p.b; player.play().catch(() => {}); };
        row.append(play);
      }
      const toggle = document.createElement('button');
      toggle.textContent = p.removed ? 'Restore' : 'Remove';
      toggle.setAttribute('aria-label', `${toggle.textContent} part ${i + 1}`);
      toggle.className = p.removed ? 'accent' : 'danger';
      toggle.disabled = !p.removed && kept < 2; // something has to be left
      toggle.onclick = () => { player.pause(); setRemoved(p.a, p.b, !p.removed); splitSay(''); changed(); };
      row.append(toggle);
      return row;
    })));
    const length = totalLength(keptRanges(c.start, c.duration, state.look.cuts));
    $('qeFinal').textContent = length < 0.2 ? 'Every part is removed. Restore one before creating the clip.' : `Finished clip: ${length.toFixed(1)} sec`;
    $('qeSplitUndo').disabled = lastSplit() < 0;
    $('qeSplitReset').disabled = !state.look.splits.length && !state.look.cuts.length;
  }
  function paintMarks() {
    const span = view.hi - view.lo || 1, pct = t => clamp((t - view.lo) / span, 0, 1) * 100;
    const items = [];
    for (const p of parts()) {
      if (p.removed) {
        const i = document.createElement('i'); i.className = 'cut';
        i.style.left = pct(p.a) + '%'; i.style.width = pct(p.b) - pct(p.a) + '%'; items.push(i);
      }
    }
    for (const p of parts().slice(1)) {
      const i = document.createElement('i'); i.className = 'mark'; i.style.left = pct(p.a) + '%'; items.push(i);
    }
    $('qeMarks').replaceChildren(...items);
  }

  /* ----- text ----- */
  function renderTexts() {
    $('qeTexts').replaceChildren(...state.look.texts.map((item, i) => {
      const card = document.createElement('div'); card.className = 'cap';
      const text = document.createElement('textarea');
      text.placeholder = 'Your text'; text.value = item.text; text.setAttribute('aria-label', `Text ${i + 1}`);
      // show the moment this text appears while it is being typed
      text.onfocus = () => {
        const c = clip(); if (!c) return;
        const t = player.currentTime - c.start;
        if (t < item.start || t >= (item.end ?? c.duration)) { player.pause(); seek(c.start + Math.min(item.start, c.duration - 0.1)); }
      };
      text.oninput = () => { item.text = text.value; app.refresh(); };
      const times = document.createElement('div'); times.className = 'row';
      for (const [key, title] of [['start', 'From (sec)'], ['end', 'To (sec)']]) {
        const label = document.createElement('label'); label.textContent = title;
        const input = document.createElement('input');
        input.type = 'number'; input.min = '0'; input.step = '0.1'; input.inputMode = 'decimal';
        input.value = item[key] ?? ''; if (key === 'end') input.placeholder = 'end';
        input.oninput = () => {
          const v = input.value === '' ? null : Math.max(0, Number(input.value));
          item[key] = key === 'start' ? v || 0 : v; app.requestDraw();
        };
        label.append(input); times.append(label);
      }
      const colors = document.createElement('div'); colors.className = 'swatches';
      for (const [value, name] of COLORS) {
        const b = document.createElement('button'); b.style.background = value; b.setAttribute('aria-label', name + ' text');
        b.setAttribute('aria-pressed', String(item.color === value));
        b.onclick = () => { item.color = value; renderTexts(); app.requestDraw(); };
        colors.append(b);
      }
      const sizeLabel = document.createElement('label'); sizeLabel.textContent = 'Size';
      const size = document.createElement('input'); size.type = 'range'; size.min = '0.5'; size.max = '2.5'; size.step = '0.05'; size.value = item.size;
      size.oninput = () => { item.size = Number(size.value); app.requestDraw(); };
      sizeLabel.append(size);
      const row = document.createElement('div'); row.className = 'row';
      const box = document.createElement('button'); box.textContent = item.box ? 'Background: ON' : 'Background: OFF';
      box.onclick = () => { item.box = !item.box; renderTexts(); app.requestDraw(); };
      const del = document.createElement('button'); del.textContent = 'Delete'; del.className = 'danger';
      del.onclick = () => { state.look.texts.splice(i, 1); renderTexts(); app.refresh(); };
      row.append(box, del);
      card.append(text, times, colors, sizeLabel, row);
      return card;
    }));
  }
  $('qeAddText').onclick = () => {
    const n = state.look.texts.length;
    state.look.texts.push({ text: '', start: 0, end: null, x: 0.5, y: Math.min(0.8, 0.2 + n * 0.12), size: 1, color: '#ffffff', box: false });
    renderTexts(); app.refresh();
    $('qeTexts').lastElementChild.querySelector('textarea').focus();
  };

  /* ----- colour ----- */
  const sliders = [...root.querySelectorAll('[data-c]')];
  function paintColor() {
    for (const s of sliders) {
      const v = state.look.color[s.dataset.c];
      s.value = v; s.previousElementSibling.querySelector('output').textContent = Math.round(v * 100) + '%';
    }
    const now = ['brightness', 'contrast', 'saturation'].map(k => state.look.color[k]).join();
    $('qePresets').querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === now)));
  }
  sliders.forEach(s => s.oninput = () => { state.look.color[s.dataset.c] = Number(s.value); paintColor(); app.refresh(); });
  $('qePresets').onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    const [brightness, contrast, saturation] = b.dataset.v.split(',').map(Number);
    state.look.color = { brightness, contrast, saturation };
    paintColor(); app.refresh();
  };
  if (!('filter' in CanvasRenderingContext2D.prototype)) {
    $('qeNoColor').hidden = false;
    sliders.forEach(s => s.disabled = true);
    $('qePresets').querySelectorAll('button').forEach(b => b.disabled = true);
  }

  /* ----- zoom moments ----- */
  function paintZoom() {
    for (const [id, key] of [['qeTarget', 'target'], ['qeStrength', 'strength'], ['qeLength', 'len']])
      $(id).querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === String(choice[key]))));
    $('qeFace').hidden = choice.target !== 'face';
    $('qeFaceHint').textContent = state.look.layout === 'full'
      ? 'With the Full gameplay layout, your facecam area fills the screen during the zoom. Select it first. A small facecam will look soft when enlarged.'
      : 'The facecam zooms in inside its own box. Make sure the facecam area is correct.';
    const c = clip();
    $('qeZooms').replaceChildren(...state.look.zooms.map((z, i) => {
      const chip = document.createElement('span'); chip.className = 'chip';
      const pick = document.createElement('button');
      const inside = c && z.at + z.len > c.start && z.at < c.end;
      pick.textContent = `${inside ? tenth(z.at - c.start) + 's' : formatTime(z.at)} · ${z.target === 'face' ? 'face' : 'video'}${inside ? '' : ' (outside clip)'}`;
      pick.onclick = () => { player.pause(); seek(z.at + Math.min(0.5, z.len / 2)); };
      const del = document.createElement('button'); del.textContent = '✕'; del.setAttribute('aria-label', 'Remove zoom');
      del.onclick = () => { state.look.zooms.splice(i, 1); app.refresh(); paintZoom(); };
      chip.append(pick, del); return chip;
    }));
  }
  for (const [id, key] of [['qeTarget', 'target'], ['qeStrength', 'strength'], ['qeLength', 'len']]) {
    $(id).onclick = e => {
      const b = e.target.closest('button'); if (!b) return;
      choice[key] = key === 'target' ? b.dataset.v : Number(b.dataset.v);
      if (key === 'target' && choice.target !== 'face') app.closeCrop();
      paintZoom();
    };
  }
  $('qeZoom').onclick = () => {
    const c = clip(); if (!c) return;
    let at = player.currentTime;
    if (at < c.start || at >= c.end - 0.2) at = c.start;
    at = Math.floor(at * 100) / 100;
    // a new zoom replaces any zoom of the same kind that it overlaps
    state.look.zooms = state.look.zooms.filter(z => z.target !== choice.target || at >= z.at + z.len || at + choice.len <= z.at);
    state.look.zooms.push({ at, len: choice.len, strength: choice.strength, target: choice.target });
    state.look.zooms.sort((a, b) => a.at - b.at);
    app.closeCrop(); app.refresh(); paintZoom();
    // play it once so the effect can be seen
    state.previewEnd = null;
    player.currentTime = Math.max(c.start, at - 0.4);
    state.previewEnd = Math.min(c.end, at + choice.len + 0.4);
    player.play().catch(() => {});
    window.scrollTo(0, 0);
  };
  $('qeFind').onclick = () => app.findCam($('qeCamMsg'));
  $('qeCam').onclick = () => { player.pause(); app.openCrop('camRect'); cropper.scrollIntoView({ block: 'end', behavior: 'smooth' }); };

  /* ----- screen ----- */
  $('qeTabs').onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    tab = b.dataset.v;
    if (tab !== 'zoom') app.closeCrop();
    splitSay(''); paint(); window.scrollTo(0, 0);
    if (tab === 'zoom' && !app.camKnown()) app.findCam($('qeCamMsg'));
  };
  function paintTimeline() {
    const c = clip(); if (!c) return;
    const span = view.hi - view.lo || 1, pct = t => clamp((t - view.lo) / span, 0, 1) * 100 + '%';
    $('qeStartH').style.left = pct(c.start); $('qeEndH').style.left = pct(c.end);
    $('qeSel').style.left = pct(c.start);
    $('qeSel').style.width = clamp((c.end - c.start) / span, 0, 1) * 100 + '%';
    paintMarks();
    $('qeRange').textContent = `${formatTime(tenth(c.start))} → ${formatTime(tenth(c.end))}`;
    for (const [id, v] of [['qeStartH', c.start], ['qeEndH', c.end]]) $(id).setAttribute('aria-valuetext', formatTime(tenth(v)));
    tick();
  }
  function tick() {
    if (!open) return;
    const c = clip(); if (!c) return;
    const t = player.currentTime;
    $('qeHead').style.left = clamp((t - view.lo) / (view.hi - view.lo || 1), 0, 1) * 100 + '%';
    const removed = state.look.cuts.some(([a, b]) => t >= a && t < b - 0.03 && t >= c.start && t < c.end);
    $('qeTime').textContent = removed && player.paused ? 'Removed part' : `${clamp(t - c.start, 0, c.duration).toFixed(1)} / ${c.duration.toFixed(1)} sec`;
    $('qePlay').textContent = player.paused ? '▶ Play' : '❚❚ Pause';
  }
  function paint() {
    $('qeTabs').querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === tab)));
    root.querySelectorAll('[data-tab]').forEach(s => s.hidden = s.dataset.tab !== tab);
    $('qeMute').checked = state.look.mute;
    preview.style.touchAction = tab === 'move' || tab === 'text' ? 'none' : 'pan-y';
    paintColor(); paintZoom(); paintSplit(); paintTimeline();
  }
  // while a keyboard is up, shrink the preview so the field being typed in stays visible
  let typingTimer, fullHeight = 0;
  // Android can close the keyboard without leaving the field
  window.visualViewport?.addEventListener('resize', () => {
    if (root.classList.contains('typing') && window.visualViewport.height >= fullHeight - 80) root.classList.remove('typing');
  });
  const isField = el => el.matches('textarea, input[type=number]');
  root.addEventListener('focusin', e => {
    if (!isField(e.target)) return;
    clearTimeout(typingTimer);
    if (!root.classList.contains('typing')) fullHeight = window.visualViewport?.height ?? innerHeight;
    root.classList.add('typing');
    typingTimer = setTimeout(() => e.target.scrollIntoView({ block: 'center' }), 300);
  });
  root.addEventListener('focusout', e => {
    if (!isField(e.target)) return;
    // wait, so that a button being tapped doesn't move away under the finger
    clearTimeout(typingTimer); typingTimer = setTimeout(() => root.classList.remove('typing'), 300);
  });
  function show() {
    const c = clip();
    if (open || !c || state.busy) return;
    open = true; tab = 'trim';
    app.closeCrop();
    player.pause(); state.previewEnd = null;
    player.muted = state.look.mute;
    mainScroll = window.scrollY;
    $('qeStage').append(preview);
    $('qePosSlot').append(posBox);
    root.hidden = false;
    document.body.classList.add('editing');
    page.inert = true;
    window.scrollTo(0, 0);
    frameView(); renderTexts(); splitSay(''); paint(); seek(c.start); app.requestDraw();
    history.pushState({ quickEdit: true }, '', '#edit'); // a page of its own, so Back works
  }
  function hide(fromBack = false) {
    if (!open) return;
    open = false; drag = null;
    app.closeCrop();
    player.pause(); player.muted = false; state.previewEnd = null;
    previewHome.append(preview);
    preview.style.touchAction = '';
    cropHome.insertBefore(cropper, cropNext);
    posHome.insertBefore(posBox, posNext);
    clearTimeout(typingTimer); root.classList.remove('typing');
    root.hidden = true;
    document.body.classList.remove('editing');
    page.inert = false;
    window.scrollTo(0, mainScroll);
    app.refresh();
    // the Android back button closes the editor; leave no extra history entry behind
    if (!fromBack && history.state?.quickEdit) history.back();
  }
  window.addEventListener('popstate', () => hide(true));
  $('qeDone').onclick = () => hide();
  $('qeCreate').onclick = () => { hide(); $('progressBox').scrollIntoView({ block: 'center' }); app.create(); };

  return {
    open: show, close: () => hide(), isOpen: () => open, tab: () => tab, tick,
    placeCropper() {
      if (open) $('qeCropSlot').append(cropper);
      else if (cropper.parentElement !== cropHome) cropHome.insertBefore(cropper, cropNext);
    }
  };
}
