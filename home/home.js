// Home page: play a dropped / chosen video file, or a live camera + audio input.
// window.crtHome comes from page-preload.js (only exposed on this page).
(function () {
  const $ = (id) => document.getElementById(id);
  const menu = $('menu'), player = $('player'), video = $('video');
  const videoIn = $('video-in'), audioIn = $('audio-in'), audioOut = $('audio-out');
  const crt = window.crtHome;
  const STORE = 'crt-home-devices';

  let liveStream = null;
  let mode = null; // 'file' | 'live' | null

  // ---- Errors -----------------------------------------------------------------
  function showError(msg) {
    $('error').textContent = msg;
    $('error').hidden = !msg;
  }

  // ---- Player -----------------------------------------------------------------
  function openPlayer(kind, title) {
    mode = kind;
    menu.hidden = true;
    player.hidden = false;
    $('title').textContent = title || '';
    const live = kind === 'live';
    $('play').hidden = live;
    $('seek').hidden = live;
    $('time').hidden = live;
    $('duration').hidden = live;
    $('live-badge').hidden = !live;
    $('spacer').hidden = !live;
    poke();
  }

  function closePlayer() {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    stopLive();
    video.pause();
    video.removeAttribute('src');
    video.srcObject = null;
    video.load();
    mode = null;
    player.hidden = true;
    menu.hidden = false;
    document.title = 'Home';
  }

  function playFile(url, name) {
    showError('');
    stopLive();
    video.srcObject = null;
    video.src = url;
    video.muted = false;
    openPlayer('file', name || decodeURIComponent(url.split('/').pop()));
    document.title = name || 'Video';
    video.play().catch(() => {});
  }

  video.addEventListener('error', () => {
    if (mode !== 'file') return;
    closePlayer();
    showError("Couldn't play that file. It may use a format or codec Chromium doesn't support (try MP4/H.264, WebM or MOV).");
  });

  const fmt = (t) => {
    if (!isFinite(t)) return '0:00';
    t = Math.floor(t);
    const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = String(t % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
  };

  let seeking = false;
  video.addEventListener('timeupdate', () => {
    $('time').textContent = fmt(video.currentTime);
    if (!seeking && video.duration) $('seek').value = (video.currentTime / video.duration) * 1000;
  });
  video.addEventListener('durationchange', () => { $('duration').textContent = fmt(video.duration); });
  video.addEventListener('play', () => { $('play').innerHTML = '&#10074;&#10074;'; });
  video.addEventListener('pause', () => { $('play').innerHTML = '&#9654;'; poke(); });
  video.addEventListener('volumechange', () => {
    $('mute').innerHTML = video.muted || video.volume === 0 ? '&#128263;' : '&#128266;';
    $('volume').value = video.muted ? 0 : video.volume;
  });

  $('seek').addEventListener('input', () => {
    seeking = true;
    if (video.duration) $('time').textContent = fmt(($('seek').value / 1000) * video.duration);
  });
  $('seek').addEventListener('change', () => {
    if (video.duration) video.currentTime = ($('seek').value / 1000) * video.duration;
    seeking = false;
  });

  const togglePlay = () => { if (mode === 'file') (video.paused ? video.play() : video.pause()); };
  const toggleFullscreen = () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else player.requestFullscreen().catch(() => {});
  };

  $('play').onclick = togglePlay;
  $('mute').onclick = () => { video.muted = !video.muted; };
  $('volume').oninput = (e) => { video.volume = Number(e.target.value); video.muted = video.volume === 0; };
  $('fullscreen').onclick = toggleFullscreen;
  $('close').onclick = closePlayer;
  video.addEventListener('click', togglePlay);
  video.addEventListener('dblclick', toggleFullscreen);

  document.addEventListener('keydown', (e) => {
    if (player.hidden || e.target.tagName === 'INPUT') return;
    poke();
    switch (e.key) {
      case ' ': case 'k': e.preventDefault(); togglePlay(); break;
      case 'f': toggleFullscreen(); break;
      case 'm': video.muted = !video.muted; break;
      case 'ArrowLeft': if (mode === 'file') video.currentTime -= 5; break;
      case 'ArrowRight': if (mode === 'file') video.currentTime += 5; break;
      case 'ArrowUp': video.volume = Math.min(1, video.volume + 0.1); break;
      case 'ArrowDown': video.volume = Math.max(0, video.volume - 0.1); break;
    }
  });

  // Hide the controls after a moment without mouse movement.
  let idleTimer = null;
  function poke() {
    player.classList.remove('idle');
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (!video.paused || mode === 'live') player.classList.add('idle');
    }, 2500);
  }
  player.addEventListener('mousemove', poke);
  player.addEventListener('mousedown', poke);

  // ---- Files ----------------------------------------------------------------------
  $('choose-file').onclick = async () => {
    if (!crt) return showError('File picker unavailable.');
    const picked = await crt.openFile();
    if (picked) playFile(picked.url, picked.name);
  };
  if (crt) crt.onPlayFile((url, name) => playFile(url, name));

  // A file dropped while another site was open arrives as #play=<url>&name=<name>.
  function playFromHash() {
    const params = new URLSearchParams(location.hash.slice(1));
    const url = params.get('play');
    if (!url) return;
    history.replaceState(null, '', location.pathname);
    playFile(url, params.get('name'));
  }

  // ---- Live input -----------------------------------------------------------------
  function loadSaved() {
    try { return JSON.parse(localStorage.getItem(STORE) || '{}'); } catch (_) { return {}; }
  }
  function save() {
    try {
      localStorage.setItem(STORE, JSON.stringify({ video: videoIn.value, audio: audioIn.value, out: audioOut.value }));
    } catch (_) {}
  }
  [videoIn, audioIn, audioOut].forEach((s) => s.addEventListener('change', save));

  function fill(select, devices, { none, fallbackLabel, saved }) {
    const prev = select.value || saved;
    select.innerHTML = '';
    if (none) select.add(new Option(none, ''));
    devices.forEach((d, i) => select.add(new Option(d.label || `${fallbackLabel} ${i + 1}`, d.deviceId)));
    if ([...select.options].some((o) => o.value === prev)) select.value = prev;
  }

  async function refreshDevices() {
    let devices = [];
    try { devices = await navigator.mediaDevices.enumerateDevices(); } catch (_) {}
    const saved = loadSaved();
    const cams = devices.filter((d) => d.kind === 'videoinput');
    const mics = devices.filter((d) => d.kind === 'audioinput');
    const outs = devices.filter((d) => d.kind === 'audiooutput' && d.deviceId !== 'communications');
    fill(videoIn, cams, { fallbackLabel: 'Camera', saved: saved.video });
    fill(audioIn, mics, { none: 'None', fallbackLabel: 'Microphone', saved: saved.audio ?? '' });
    fill(audioOut, outs, { fallbackLabel: 'Output', saved: saved.out });
    if (!cams.length) videoIn.add(new Option('No cameras found', ''));
    $('start-live').disabled = !cams.length;
    // Without permission, device names are hidden.
    const unlabeled = devices.some((d) => d.deviceId && !d.label);
    $('find-devices').hidden = !unlabeled;
  }

  $('find-devices').onclick = async () => {
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
      s.getTracks().forEach((t) => t.stop());
    } catch (err) {
      showError(`Camera access was denied: ${err.message}`);
    }
    refreshDevices();
  };

  navigator.mediaDevices.addEventListener('devicechange', refreshDevices);

  function stopLive() {
    if (liveStream) liveStream.getTracks().forEach((t) => t.stop());
    liveStream = null;
  }

  $('start-live').onclick = async () => {
    showError('');
    const raw = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
    const constraints = {
      video: {
        deviceId: videoIn.value ? { exact: videoIn.value } : undefined,
        width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 60 },
      },
      audio: audioIn.value ? { deviceId: { exact: audioIn.value }, ...raw } : false,
    };
    try {
      stopLive();
      liveStream = await navigator.mediaDevices.getUserMedia(constraints);
    } catch (err) {
      return showError(`Couldn't start the camera: ${err.message}`);
    }
    video.removeAttribute('src');
    video.srcObject = liveStream;
    video.muted = !audioIn.value;
    if (audioOut.value && video.setSinkId) {
      try { await video.setSinkId(audioOut.value); } catch (_) {}
    }
    const label = videoIn.selectedOptions[0] ? videoIn.selectedOptions[0].text : 'Camera';
    openPlayer('live', label);
    document.title = label;
    video.play().catch(() => {});
    refreshDevices(); // names become available once access is granted
  };

  // ---- Bookmarks ----------------------------------------------------------------------
  function renderBookmarks(list) {
    const box = $('bookmark-list');
    box.innerHTML = '';
    for (const bm of list || []) {
      const a = document.createElement('a');
      a.href = bm.url;
      const t = document.createElement('span'); t.className = 't'; t.textContent = bm.title;
      const u = document.createElement('span'); u.className = 'u';
      try { u.textContent = new URL(bm.url).host || bm.url; } catch (_) { u.textContent = bm.url; }
      a.append(t, u);
      box.appendChild(a);
    }
    $('bookmarks').hidden = !(list && list.length);
  }
  if (crt) {
    crt.getBookmarks().then(renderBookmarks).catch(() => {});
    crt.onBookmarks(renderBookmarks);
  }

  // ---- Start ------------------------------------------------------------------------
  refreshDevices();
  playFromHash();
  window.addEventListener('hashchange', playFromHash);
})();
