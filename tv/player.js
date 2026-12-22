/* Cinema — video player. Engine: Samsung AVPlay (native: MKV/HEVC/HDR) with an HTML5 <video> fallback for
   desktop previews. Subtitles are rendered here (styling, offset); streams/progress come from Jellyfin. */
(function () {
  'use strict';
  var U = window.Cinema, JF = window.Jellyfin, K = U.K, esc = U.esc, $ = U.$;

  // ── subtitle style (persisted) ─────────────────────────────────────────────
  var STYLE_KEY = 'cinemaSubStyle', LANG_KEY = 'cinemaSubLang';
  var STYLE_OPTS = [
    { key: 'size', values: ['s', 'm', 'l', 'xl'] },
    { key: 'bg', values: ['none', 'shadow', 'box', 'band'] },
    { key: 'color', values: ['white', 'yellow'] },
    { key: 'pos', values: ['normal', 'high', 'top'] }
  ];
  function loadStyle() {
    var d = { size: 'm', bg: 'shadow', color: 'white', pos: 'normal' };
    try { var s = JSON.parse(localStorage.getItem(STYLE_KEY) || '{}'); for (var k in s) d[k] = s[k]; } catch (e) { /* default */ }
    return d;
  }
  var subStyle = loadStyle();
  function applySubStyle() {
    var el = $('plSub'); if (!el) return;
    el.className = 'pl-sub size-' + subStyle.size + ' bg-' + subStyle.bg + ' color-' + subStyle.color + ' pos-' + subStyle.pos;
  }

  function isPt(lang) { return /^(por|pob|pt|pt-br|pt-pt|ptbr|pb)$/i.test(lang || ''); }
  function bazarrCode(lang) {
    lang = (lang || '').toLowerCase();
    if (lang === 'pob' || lang === 'pt-br' || lang === 'ptbr' || lang === 'pb') return 'pb';
    if (lang === 'por' || lang === 'pt') return 'pt';
    if (lang === 'eng' || lang === 'en') return 'en';
    if (lang === 'spa' || lang === 'es') return 'es';
    return lang.slice(0, 2);
  }
  function cleanSub(t) {
    var raw = String(t).replace(/\{\\[^}]*\}/g, '')            // ASS override tags {\an8}
      .replace(/<\/?(?!(?:i|b|u)\b)[a-z][^>]*>/gi, '');            // <font color=…> and other markup; keep i/b/u
    var s = esc(raw).replace(/\\N|\\n|\r?\n/g, '<br>');
    return s.replace(/&lt;(\/?(i|b|u))&gt;/gi, '<$1>');
  }

  // ── engines ────────────────────────────────────────────────────────────────
  function AvplayEngine(listener) {
    var av = webapis.avplay;
    return {
      kind: 'avplay',
      open: function (url, startMs) {
        av.open(url);
        av.setDisplayRect(0, 0, 1920, 1080);
        try { av.setDisplayMethod('PLAYER_DISPLAY_MODE_LETTER_BOX'); } catch (e) { /* older firmware */ }
        av.setListener({
          onbufferingstart: function () { listener.buffering(true); },
          onbufferingcomplete: function () { listener.buffering(false); },
          onstreamcompleted: function () { listener.ended(); },
          onerror: function (e) { listener.error(new Error('AVPlay ' + e)); },
          onevent: function () {}, onsubtitlechange: function () {}, oncurrentplaytime: function () {}
        });
        try { av.setSilentSubtitle(true); } catch (e) { /* we render subtitles ourselves */ }
        return new Promise(function (resolve, reject) {
          av.prepareAsync(function () {
            if (startMs > 1000) av.seekTo(Math.floor(startMs), resolve, resolve); else resolve();
          }, function (e) { reject(new Error('AVPlay: ' + (e && e.name || e))); });
        });
      },
      play: function () { av.play(); },
      pause: function () { av.pause(); },
      paused: function () { return av.getState() === 'PAUSED'; },
      seek: function (ms) { return new Promise(function (r) { av.seekTo(Math.max(0, Math.floor(ms)), r, r); }); },
      time: function () { try { return av.getCurrentTime(); } catch (e) { return 0; } },
      duration: function () { try { return av.getDuration(); } catch (e) { return 0; } },
      audioTracks: function () {
        try { return av.getTotalTrackInfo().filter(function (t) { return t.type === 'AUDIO'; }).map(function (t) { return t.index; }); }
        catch (e) { return []; }
      },
      setAudio: function (avIndex) { av.setSelectTrack('AUDIO', avIndex); },
      stop: function () { try { av.stop(); } catch (e) { /* idle */ } try { av.close(); } catch (e) { /* idle */ } }
    };
  }
  function Html5Engine(listener) {
    var v = $('plVideo');
    v.style.display = 'block';
    v.onwaiting = function () { listener.buffering(true); };
    v.onplaying = function () { listener.buffering(false); };
    v.onended = function () { listener.ended(); };
    v.onerror = function () { listener.error(new Error('video not supported by this browser')); };
    return {
      kind: 'html5',
      open: function (url, startMs) {
        v.src = url;
        return new Promise(function (resolve) { v.onloadedmetadata = function () { if (startMs > 1000) v.currentTime = startMs / 1000; resolve(); }; });
      },
      play: function () { v.play(); }, pause: function () { v.pause(); }, paused: function () { return v.paused; },
      seek: function (ms) { v.currentTime = ms / 1000; return Promise.resolve(); },
      time: function () { return v.currentTime * 1000; }, duration: function () { return (v.duration || 0) * 1000; },
      audioTracks: function () { return []; }, setAudio: function () {},
      stop: function () { v.pause(); v.removeAttribute('src'); v.load(); }
    };
  }

  // ── player ─────────────────────────────────────────────────────────────────
  var P = window.Player = { active: false };
  var ctx, item, info, engine, segments, nextEp, dur = 0;
  var ui = { visible: false, zone: 'bar', btn: 0, hideTimer: null, panel: null, col: 0, row: [0, 0, 0], styleRow: 0, searchRow: 0 };
  var subs = { index: null, events: [], offset: 0, ptr: 0, userSet: false }, audioIndex = null, wantAudio = null;
  var peek = null;   // { key, by: { streamIndex: { lang, sure, hi, count, lines, same } } } from /api/subs/peek

  // ── remembered audio/subtitle choices: per title (series/movie TMDB id), with a global fallback ──
  var TRACK_KEY = 'cinemaTracks';
  function langNorm(l) {
    l = (l || '').toLowerCase();
    if (/^(pob|pt-br|ptbr|pb)$/.test(l)) return 'pt-br';
    var map = { por: 'pt', pt: 'pt', eng: 'en', en: 'en', spa: 'es', es: 'es', fre: 'fr', fra: 'fr', fr: 'fr', ger: 'de', deu: 'de', de: 'de',
                ita: 'it', it: 'it', jpn: 'ja', ja: 'ja', kor: 'ko', ko: 'ko', chi: 'zh', zho: 'zh', zh: 'zh', rus: 'ru', ru: 'ru' };
    return map[l] || l;
  }
  function loadTracks() {
    var all; try { all = JSON.parse(localStorage.getItem(TRACK_KEY) || '{}'); } catch (e) { all = {}; }
    var old = localStorage.getItem(LANG_KEY);            // migrate the single language kept by earlier versions
    if (old && !(all.global && all.global.sub)) { all.global = all.global || {}; all.global.sub = old === 'off' ? 'off' : { lang: langNorm(old) }; }
    return all;
  }
  function prefFor() { var all = loadTracks(); return (ctx && ctx.tmdb && all[ctx.tmdb]) || all.global || {}; }
  function savePref(part, value) {
    if (!ctx || ctx.stream) return;                       // trailers don't change your preferences
    var all = loadTracks();
    [ctx.tmdb ? String(ctx.tmdb) : null, 'global'].forEach(function (k) { if (k) { all[k] = all[k] || {}; all[k][part] = value; } });
    localStorage.setItem(TRACK_KEY, JSON.stringify(all));
  }
  function describe(x) { return { lang: langOf(x), forced: !!x.IsForced, hi: !!x.IsHearingImpaired, external: !!x.IsExternal, title: x.DisplayTitle || '' }; }
  // Same language first (exact, then family: pt-br ~ pt), then the same kind of track.
  function bestMatch(list, want) {
    if (!want || !want.lang) return null;
    var best = null, bs = 0;
    list.forEach(function (x) {
      var d = describe(x), sc = 0;
      if (d.lang === want.lang) sc += 8; else if (d.lang.slice(0, 2) === want.lang.slice(0, 2)) sc += 5; else return;
      if (d.forced === !!want.forced) sc += 3;
      if (d.hi === !!want.hi) sc += 1;
      if (d.external === !!want.external) sc += 1;
      if (want.title && d.title === want.title) sc += 1;
      if (sc > bs) { bs = sc; best = x; }
    });
    return best;
  }
  var scrub = null, scrubTimer = null, scrubStep = 10000, lastScrub = 0;
  var tickTimer = null, reportTimer = null, skipShownFor = null, skipDismissed = {}, nextState = null, candidates = null;

  function root() { return $('player'); }
  function rootHtml() {
    return '<object id="plAv" type="application/avplayer" class="pl-av"></object><video id="plVideo" class="pl-video"></video>' +
      '<div id="plSub" class="pl-sub"></div><div id="plSpin" class="pl-spin hidden"><i></i></div>' +
      '<div id="plUi" class="pl-ui">' +
        '<div class="pl-top"><div id="plTitle"></div></div>' +
        '<div class="pl-bottom">' +
          '<div id="plLinks" class="pl-links"></div>' +
          '<div id="plPrev" class="pl-prev hidden"><div id="plThumb" class="pl-thumb"></div><div id="plPTime" class="pl-ptime"></div></div>' +
          '<div id="plEnds" class="pl-ends"></div>' +
          '<div id="plBar" class="pl-bar"><div id="plFill" class="pl-fill"></div><div id="plKnob" class="pl-knob"></div></div>' +
          '<div class="pl-times"><span id="plCur">0:00</span><span id="plRem"></span></div>' +
          '<div id="plBtns" class="pl-btns"></div>' +
        '</div>' +
      '</div>' +
      '<div id="plSkip" class="pl-skip hidden"></div><div id="plNext" class="pl-next hidden"></div>' +
      '<div id="plPanel" class="pl-panel hidden"></div><div id="plPeek" class="pl-peek hidden"></div><div id="plPrompt" class="pl-prompt hidden"></div>';
  }

  // ctx: { itemId, title, subtitle, logo, type ('show'|'movie'), tmdb, season, episode, resume (bool: start at saved position) }
  P.open = function (c, onExit) {
    ctx = c; P.onExit = onExit || P.onExit;
    clearTimeout(ui.hideTimer);
    ui = { visible: false, zone: 'bar', btn: 0, hideTimer: null, panel: null, col: 0, row: [0, 0, 0], styleRow: 0, searchRow: 0 };
    scrub = null; skipShownFor = null;
    P.active = true; document.documentElement.classList.add('playing');
    var r = root(); r.innerHTML = rootHtml(); r.classList.remove('hidden');
    applySubStyle(); spin(true);
    $('plTitle').innerHTML = (ctx.logo ? '<img class="pl-logo" src="' + esc(ctx.logo) + '">' : '<div class="pl-name">' + esc(ctx.title) + '</div>') +
      (ctx.subtitle ? '<div class="pl-subtitle">' + esc(ctx.subtitle) + '</div>' : '');
    shelf = null;
    subs = { index: null, events: [], offset: 0, ptr: 0, userSet: false }; peek = null; segments = []; nextEp = null; nextState = null; skipDismissed = {}; candidates = null;
    audioIndex = null; wantAudio = null;
    if (ctx.stream) { item = { UserData: {} }; return start(0); }   // trailers: a plain file from the Cinema server
    JF.item(ctx.itemId).then(function (it) {
      item = it;
      var pa = prefFor().audio, m = pa ? bestMatch((it.MediaStreams || []).filter(function (x) { return x.Type === 'Audio'; }), pa) : null;
      wantAudio = m ? m.Index : null;
      var pos = it.UserData && it.UserData.PlaybackPositionTicks ? it.UserData.PlaybackPositionTicks / 10000 : 0;
      if (ctx.fromStart) return start(0);
      if (ctx.resume && pos > 0) return start(pos);
      if (pos > 60000 && (!it.RunTimeTicks || pos < it.RunTimeTicks / 10000 - 120000)) return prompt(pos);
      return start(0);
    }).catch(fail);
  };

  function prompt(pos) {
    spin(false);
    ui.zone = 'prompt'; ui.btn = 0;
    var el = $('plPrompt'); el.classList.remove('hidden');
    el.innerHTML = '<div class="pl-prompt-box"><div class="pl-prompt-t">' + t('pl.continueQ') + '</div>' +
      '<div class="btn primary focus" data-p="0">▶  ' + t('pl.continueFrom', { t: U.clock(pos) }) + '</div><div class="btn" data-p="1">' + t('pl.fromStart') + '</div></div>';
    el.setAttribute('data-pos', pos);
  }

  function start(startMs, opts) {
    opts = opts || {};
    spin(true); $('plPrompt').classList.add('hidden'); ui.zone = 'bar';
    var infoP = ctx.stream ? Promise.resolve({ url: ctx.stream.url, method: 'DirectPlay', mediaSource: { Id: 'stream' }, playSessionId: null,
        defaultAudio: null, defaultSubtitle: null,
        streams: (ctx.stream.subs || []).map(function (x, i) { return { Type: 'Subtitle', Index: i, Language: x.lang, DisplayTitle: x.label, IsExternal: true, Codec: 'vtt' }; }) })
      : JF.playbackInfo(ctx.itemId, { startMs: startMs, audioIndex: opts.audioIndex != null ? opts.audioIndex : wantAudio,
          subtitleIndex: opts.burnSubtitle, forceTranscode: opts.forceTranscode });
    return infoP
      .then(function (pi) {
        info = pi;
        if (opts.audioIndex != null) audioIndex = opts.audioIndex;
        else if (audioIndex == null) audioIndex = wantAudio != null ? wantAudio : pi.defaultAudio;
        var listener = { buffering: spin, ended: onEnded, error: function (e) { onEngineError(e, startMs, opts); } };
        engine = (window.webapis && webapis.avplay) ? AvplayEngine(listener) : Html5Engine(listener);
        return engine.open(pi.url, startMs);
      })
      .then(function () {
        engine.play(); spin(false);
        // Direct play starts on the file's default audio track; move to the remembered one.
        if (info.method === 'DirectPlay' && audioIndex != null) nativeAudio(audioIndex);
        dur = engine.duration() || (item.RunTimeTicks ? item.RunTimeTicks / 10000 : 0);
        if (opts.burnSubtitle == null) chooseInitialSubtitle();
        JF.reportStart(report('start'));
        clearInterval(tickTimer); tickTimer = setInterval(tick, 200);
        clearInterval(reportTimer); reportTimer = setInterval(function () { JF.reportProgress(report('timeupdate')); }, 10000);
        if (!ctx.stream) JF.segments(ctx.itemId).then(function (s) { segments = s; });
        if (!ctx.stream && item.Type === 'Episode') JF.nextEpisode(item).then(function (n) { nextEp = n; drawButtons(); });
        drawButtons(); drawLinks(); showUi();
      })
      .catch(function (e) { if (!opts.forceTranscode && info && info.method === 'DirectPlay') return onEngineError(e, startMs, opts); fail(e); });
  }

  function onEngineError(e, startMs, opts) {
    // Direct play failed (codec/container the TV refuses): retry once through the server.
    if (!opts.forceTranscode && info && info.method === 'DirectPlay') {
      U.toast(t('pl.transcoding'), 4000);
      var at = engine ? engine.time() || startMs : startMs;
      if (engine) engine.stop();
      return start(at, { forceTranscode: true, audioIndex: opts.audioIndex });
    }
    fail(e);
  }
  function fail(e) { spin(false); U.toast(t('pl.cantPlay', { msg: e.message }), 7000); P.close(); }

  function report(event) {
    if (ctx.stream) return null;
    var p = { ItemId: ctx.itemId, MediaSourceId: info.mediaSource.Id, PlaySessionId: info.playSessionId,
      PositionTicks: JF.ticks(engine ? engine.time() : 0), CanSeek: true, IsPaused: engine ? engine.paused() : false,
      PlayMethod: info.method, AudioStreamIndex: audioIndex, SubtitleStreamIndex: subs.index == null ? -1 : subs.index, EventName: event };
    return p;
  }

  P.close = function () {
    clearInterval(tickTimer); clearInterval(reportTimer); clearTimeout(ui.hideTimer); clearTimeout(scrubTimer);
    if (engine && info) {
      JF.reportStop(report('stop'));
      if (info.method === 'Transcode') JF.stopTranscode(info.playSessionId);
    }
    if (engine) engine.stop();
    engine = null; info = null; P.active = false;
    root().classList.add('hidden'); root().innerHTML = '';
    document.documentElement.classList.remove('playing');
    if (P.onExit) P.onExit();
  };

  function onEnded() {
    if (nextEp) return playNext();
    P.close();
  }

  // ── subtitles ──────────────────────────────────────────────────────────────
  // ── subtitle previews: language guessed from the text for untagged tracks, sample lines, duplicates ──
  function untagged(s) { return !s.Language || /^(und|undefined|unknown|mis|zxx)$/i.test(s.Language); }
  function peekOf(s) { return s && peek && peek.by ? peek.by[s.Index] || null : null; }
  function langOf(s) { var p = peekOf(s); return untagged(s) && p && p.lang ? p.lang : langNorm(s.Language); }
  function langLabel(code) { return I18n.has('lang.' + code) ? t('lang.' + code) : code; }
  function loadPeek() {
    if (!ctx || ctx.stream || !info || !info.mediaSource) return Promise.resolve(null);
    var key = ctx.itemId + ':' + info.mediaSource.Id;
    if (peek && peek.key === key) return peek.promise;
    var mine = peek = { key: key, by: null, failed: false };
    mine.promise = U.api('/api/subs/peek/' + ctx.itemId + '?source=' + encodeURIComponent(info.mediaSource.Id)).then(function (r) {
      var by = {};
      (r.tracks || []).forEach(function (x) { if (!x.error) by[x.index] = x; });
      if (peek !== mine) return null;
      // keep the highlighted row on the same track while labels change and duplicates drop out
      var was = ui.panel === 'tracks' ? (trackCols()[1].items[ui.row[1]] || {}).index : undefined;
      mine.by = by;
      if (ui.panel === 'tracks') {
        var rows = trackCols()[1].items, at = -1, orig = was != null && by[was] ? by[was].same : null;
        rows.forEach(function (it, i) { if (it.index === was) at = i; });
        if (at < 0) rows.forEach(function (it, i) { if (it.index === orig) at = i; });   // it was a hidden copy: go to the original
        at = Math.max(0, at);
        ui.row[1] = at; drawPanel();
      }
      return by;
    }).catch(function () { mine.failed = true; if (ui.panel === 'tracks') drawPanel(); return null; });
    return mine.promise;
  }
  function textSubs() { return (info ? info.streams : []).filter(function (s) { return s.Type === 'Subtitle'; }); }
  function audioStreams() { return (info ? info.streams : []).filter(function (s) { return s.Type === 'Audio'; }); }
  function isText(s) { return s && !/pgs|dvd|dvb|vobsub/i.test(s.Codec || ''); }

  function chooseInitialSubtitle(again) {
    var list = textSubs().filter(isText), pref = prefFor().sub;
    var a = audioStreams().filter(function (s) { return s.Index === audioIndex; })[0];
    var pick = null;
    if (pref === 'off') return setSubtitle(null, true);
    if (pref) pick = bestMatch(list, pref);
    if (!pick && info.defaultSubtitle != null && info.defaultSubtitle >= 0) pick = list.filter(function (s) { return s.Index === info.defaultSubtitle; })[0] || null;
    if (!pick && !(a && isPt(a.Language))) pick = list.filter(function (s) { return isPt(langOf(s)) && !s.IsForced; })[0] || null;
    if (!pick && !again && list.some(untagged)) {
      // nothing matched by tag, but some tracks have none: read them, then try again (unless the viewer picked one meanwhile)
      var key = ctx.itemId;
      loadPeek().then(function () { if (ctx && ctx.itemId === key && subs.index == null && !subs.userSet) chooseInitialSubtitle(true); });
    }
    if (again && !pick) return;
    setSubtitle(pick ? pick.Index : null, true);
  }

  function setSubtitle(index, quiet) {
    subs.index = index; subs.events = []; subs.ptr = 0; $('plSub').innerHTML = '';
    if (index == null) { if (!quiet) savePref('sub', 'off'); return Promise.resolve(); }
    var s = textSubs().filter(function (x) { return x.Index === index; })[0];
    if (!quiet) subs.userSet = true;
    if (!quiet && s) savePref('sub', describe(s));
    if (s && !isText(s)) {   // image subtitles: the server burns them into the video
      U.toast(t('pl.imageSubs'), 5000);
      var at = engine.time(); engine.stop();
      return start(at, { burnSubtitle: index, forceTranscode: true, audioIndex: audioIndex });
    }
    var load = ctx.stream ? U.api(ctx.stream.subsBase + encodeURIComponent(s.Language)).then(function (r) { return r.events; })
      : JF.subtitleEvents(ctx.itemId, info.mediaSource.Id, index);
    return load.then(function (ev) {
      if (subs.index === index) subs.events = ev;
    }).catch(function (e) { U.toast(t('pl.subFail', { msg: e.message }), 5000); });
  }

  function renderSubs(ms) {
    var el = $('plSub'); if (!el) return;
    if (ui.panel === 'style') { el.innerHTML = '<span>' + t('pl.stylePreview') + '</span>'; return; }
    var ev = subs.events; if (!ev.length) { if (el.innerHTML) el.innerHTML = ''; return; }
    var now = ms - subs.offset, out = [];
    // events are sorted by start; scan a small window around the last position
    var i = subs.ptr;
    while (i > 0 && ev[i - 1].end > now) i--;
    while (i < ev.length && ev[i].end <= now) i++;
    subs.ptr = i;
    for (var j = i; j < ev.length && ev[j].start <= now; j++) if (ev[j].end > now) out.push(cleanSub(ev[j].text));
    var html = out.length ? '<span>' + out.join('<br>') + '</span>' : '';
    if (el.innerHTML !== html) el.innerHTML = html;
  }

  // ── ticking: progress, subtitles, skip intro, next episode ─────────────────
  function tick() {
    if (!engine) return;
    var ms = engine.time();
    if (!dur) dur = engine.duration();
    renderSubs(ms);
    if (ui.visible && scrub == null) drawProgress(ms);
    // skip intro / recap
    var seg = segments.filter(function (s) {
      return (s.Type === 'Intro' || s.Type === 'Recap') && ms >= s.StartTicks / 10000 && ms < s.EndTicks / 10000 - 1500;
    })[0];
    var skipEl = $('plSkip');
    if (seg && !skipDismissed[seg.Id || seg.StartTicks]) {
      if (skipShownFor !== seg) {
        skipShownFor = seg;
        skipEl.innerHTML = '<div class="btn focus">' + (seg.Type === 'Recap' ? t('pl.skipRecap') : t('pl.skipIntro')) + '  ⏭</div>';
        skipEl.classList.remove('hidden');
      }
    } else if (skipShownFor) { skipShownFor = null; skipEl.classList.add('hidden'); }
    // next episode card: at the outro segment or in the last 40 s
    if (nextEp && !nextState && dur > 0) {
      var outro = segments.filter(function (s) { return s.Type === 'Outro'; })[0];
      var at = outro ? outro.StartTicks / 10000 : dur - 40000;
      if (ms >= at && ms < dur - 3000) showNextCard();
    }
  }

  function showNextCard() {
    nextState = { left: 10, dismissed: false };
    var el = $('plNext'); el.classList.remove('hidden');
    var draw = function () {
      el.innerHTML = '<div class="pl-next-thumb" data-bg="' + esc(JF.image(nextEp.Id, 'Primary', 480)) + '"></div><div class="pl-next-info">' +
        '<div class="pl-next-k">' + t('pl.nextIn', { n: nextState.left }) + '</div><div class="pl-next-t">' + t('ep.code', { s: nextEp.ParentIndexNumber, e: nextEp.IndexNumber }) + ' · ' + esc(nextEp.Name) + '</div>' +
        '<div class="btn primary focus">▶  ' + t('pl.playNow') + '</div></div>';
    };
    draw();
    nextState.timer = setInterval(function () {
      if (!nextState || nextState.dismissed) return;
      nextState.left--; if (nextState.left <= 0) { clearInterval(nextState.timer); playNext(); } else draw();
    }, 1000);
  }
  function dismissNext() { if (nextState) { nextState.dismissed = true; clearInterval(nextState.timer); } $('plNext').classList.add('hidden'); }

  function playNext() {
    var n = nextEp; if (!n) return;
    dismissNext();
    var next = { itemId: n.Id, title: ctx.title, logo: ctx.logo, backdrop: ctx.backdrop, type: 'show', tmdb: ctx.tmdb, season: n.ParentIndexNumber, episode: n.IndexNumber,
      subtitle: t('ep.code', { s: n.ParentIndexNumber, e: n.IndexNumber }) + ' · ' + n.Name, resume: true };
    var exit = P.onExit; P.onExit = null; P.close(); P.onExit = exit;
    P.open(next);
  }

  // ── controls UI ────────────────────────────────────────────────────────────
  function spin(on) { var s = $('plSpin'); if (s) s.classList.toggle('hidden', !on); }
  function showUi() {
    ui.visible = true; $('plUi').classList.add('show'); root().classList.add('ui-open'); drawProgress(engine ? engine.time() : 0); paintFocus();
    clearTimeout(ui.hideTimer);
    ui.hideTimer = setTimeout(function () { if (!ui.panel && engine && !engine.paused() && scrub == null) hideUi(); }, 5000);
  }
  function hideUi() { ui.visible = false; ui.zone = 'bar'; $('plUi').classList.remove('show'); root().classList.remove('ui-open'); $('plPrev').classList.add('hidden'); }

  function buttons() {
    var b = [{ id: 'pp', label: engine && engine.paused() ? '▶' : '❚❚', icon: true }, { id: 'back10', label: '↺ 10', icon: true }, { id: 'fwd10', label: '10 ↻', icon: true },
      { id: 'tracks', label: t('pl.tracks') }, { id: 'style', label: t('pl.style') }];
    if (nextEp) b.push({ id: 'next', label: t('pl.next') + '  ⏭' });
    return b;
  }
  // "Ver série" / "Ver temporada" (episodes only), above the progress bar.
  function links() {
    if (!ctx || !ctx.tmdb || ctx.stream) return [];
    if (ctx.type === 'movie') return [{ id: 'movie', label: t('pl.movie') }];
    var l = [{ id: 'series', label: t('pl.series') }];
    if (ctx.season != null) l.push({ id: 'season', label: t('pl.season', { n: ctx.season }) });
    return l;
  }
  function drawLinks() {
    var el = $('plLinks'); if (!el) return;
    el.innerHTML = links().map(function (x, i) { return '<div class="pl-link" data-l="' + i + '">' + esc(x.label) + '</div>'; }).join('');
  }
  function navigate(kind, target) {
    var c = ctx, exit = P.onExit;
    P.onExit = null; P.close(); P.onExit = exit;
    if (P.onNavigate) P.onNavigate(kind, c, target);
  }

  // ── shelf (Down): cast + "More like this" over the playing video ──────────
  var shelf = null;   // { d, row, idx: [0, 0] }
  function openShelf() {
    if (!ctx.tmdb) return showUi();
    ui.panel = 'shelf'; ui.zone = 'panel';
    shelf = shelf && shelf.tmdb === ctx.tmdb ? shelf : { tmdb: ctx.tmdb, d: null, row: 0, idx: [0, 0] };
    drawShelf(); showUi();
    if (!shelf.d) U.api('/api/item/' + ctx.type + '/' + ctx.tmdb).then(function (d) { if (shelf && shelf.tmdb === ctx.tmdb) { shelf.d = d; if (ui.panel === 'shelf') drawShelf(); } })
      .catch(function (e) { U.toast(e.message, 5000); });
  }
  function shelfRows() {
    var d = shelf && shelf.d; if (!d) return [];
    var rows = [];
    if (d.people && d.people.length) rows.push({ kind: 'cast', title: t('title.cast'), items: d.people });
    if (d.recommendations && d.recommendations.length) rows.push({ kind: 'recs', title: t('title.more'), items: d.recommendations });
    return rows;
  }
  function drawShelf() {
    var el = $('plPanel'); el.classList.remove('hidden'); el.className = 'pl-panel shelf';
    if (!shelf.d) { el.innerHTML = '<div class="ring"></div>'; return; }
    var rows = shelfRows();
    shelf.row = Math.min(shelf.row, Math.max(0, rows.length - 1));
    el.innerHTML = rows.map(function (r, ri) {
      var cells = r.items.map(function (x, i) {
        var f = ri === shelf.row && i === shelf.idx[ri] ? ' focus' : '';
        if (r.kind === 'cast') {
          return '<div class="person' + f + '"><div class="ph" data-bg="' + esc(x.photo || '') + '">' + (x.photo ? '' : esc((x.name || '?').charAt(0))) + '</div>' +
            '<div class="pn">' + esc(x.name) + '</div><div class="pc">' + esc(x.character || '') + '</div></div>';
        }
        return '<div class="card land' + f + '" data-bg="' + esc(x.thumb || x.backdrop || '') + '"><div class="shade"></div><div class="mini-title">' + esc(x.title) + '</div></div>';
      }).join('');
      // The shelf is redrawn on every key: each strip starts where it was, so it slides one card instead of
      // jumping back to the first card and sliding all the way to the focus.
      var was = (shelf.x && shelf.x[ri]) || 0;
      return '<div class="shelf-row' + (ri === shelf.row ? ' on' : '') + '"><div class="pl-col-t">' + esc(r.title) + '</div><div class="tp-strip" data-r="' + ri + '" style="transform:translateX(' + was + 'px)">' + cells + '</div></div>';
    }).join('') || '<div class="hint">—</div>';
    var strips = el.querySelectorAll('.tp-strip');
    shelf.x = shelf.x || [];
    for (var n = 0; n < strips.length; n++) {
      var items = strips[n].children, anchor = items[Math.max(0, shelf.idx[n] - 3)];
      var x = anchor ? -(anchor.offsetLeft - items[0].offsetLeft) : 0;
      strips[n].style.transform = 'translateX(' + x + 'px)';
      shelf.x[n] = x;
    }
  }
  function shelfKey(k) {
    var rows = shelfRows(); if (!rows.length) return;
    var r = rows[shelf.row], n = r.items.length;
    if (k === K.LEFT) shelf.idx[shelf.row] = Math.max(0, shelf.idx[shelf.row] - 1);
    else if (k === K.RIGHT) shelf.idx[shelf.row] = Math.min(n - 1, shelf.idx[shelf.row] + 1);
    else if (k === K.UP) { if (shelf.row > 0) shelf.row--; else { closePanel(); return; } }
    else if (k === K.DOWN) { if (shelf.row < rows.length - 1) shelf.row++; }
    else if (k === K.ENTER) { var x = r.items[shelf.idx[shelf.row]]; return navigate(r.kind === 'cast' ? 'person' : 'title', x); }
    drawShelf();
  }
  function drawButtons() {
    var el = $('plBtns'); if (!el) return;
    el.innerHTML = buttons().map(function (b, i) { return '<div class="pl-btn' + (b.icon ? ' icon' : '') + '" data-b="' + i + '">' + esc(b.label) + '</div>'; }).join('');
    paintFocus();
  }
  function paintFocus() {
    var f = root().querySelectorAll('.pl-ui .focus'); for (var i = 0; i < f.length; i++) f[i].classList.remove('focus');
    $('plBar').classList.toggle('focus', ui.zone === 'bar');
    if (ui.zone === 'links') { var l = root().querySelector('.pl-link[data-l="' + ui.link + '"]'); if (l) l.classList.add('focus'); }
    if (ui.zone === 'buttons') { var b = root().querySelector('.pl-btn[data-b="' + ui.btn + '"]'); if (b) b.classList.add('focus'); }
  }
  function drawProgress(ms) {
    if (!dur) return;
    var pct = Math.min(100, Math.max(0, 100 * ms / dur));
    $('plFill').style.width = pct + '%'; $('plKnob').style.left = pct + '%';
    $('plCur').textContent = U.clock(ms); $('plRem').textContent = '-' + U.clock(dur - ms);
    $('plEnds').textContent = t('pl.endsAt', { t: timeOfDay(new Date(Date.now() + Math.max(0, dur - ms))) });
  }
  // Wall-clock time: 21:45 (pt-BR) / 9:45 PM (en-US). Done by hand: the TV's engine has no full Intl data.
  function timeOfDay(d) {
    var h = d.getHours(), m = d.getMinutes(), mm = (m < 10 ? '0' : '') + m;
    if (I18n.lang() === 'en-US') return (h % 12 || 12) + ':' + mm + ' ' + (h < 12 ? 'AM' : 'PM');
    return (h < 10 ? '0' : '') + h + ':' + mm;
  }

  function trickplayFor(ms) {
    var tp = item && item.Trickplay && info && item.Trickplay[info.mediaSource.Id];
    if (!tp) return null;
    var widths = Object.keys(tp).map(Number).sort(function (a, b) { return Math.abs(a - 320) - Math.abs(b - 320); });
    var w = widths[0], t = tp[w]; if (!t) return null;
    var n = Math.min(t.ThumbnailCount - 1, Math.floor(ms / t.Interval)), per = t.TileWidth * t.TileHeight;
    var within = n % per;
    return { url: JF.trickplayTile(ctx.itemId, w, Math.floor(n / per), info.mediaSource.Id), x: (within % t.TileWidth) * t.Width,
             y: Math.floor(within / t.TileWidth) * t.Height, w: t.Width, h: t.Height };
  }

  function scrubBy(delta) {
    var now = Date.now();
    scrubStep = now - lastScrub < 450 ? Math.min(scrubStep * 1.5, 120000) : 10000;
    lastScrub = now;
    if (scrub == null) scrub = engine.time();
    root().classList.add('scrubbing');
    scrub = Math.max(0, Math.min(dur - 2000, scrub + (delta > 0 ? scrubStep : -scrubStep) * Math.abs(delta)));
    showUi(); drawProgress(scrub);
    var prev = $('plPrev'), tp = trickplayFor(scrub);
    prev.classList.remove('hidden');
    $('plPTime').textContent = U.clock(scrub);
    var th = $('plThumb');
    if (tp) {
      th.style.display = 'block'; th.style.width = tp.w + 'px'; th.style.height = tp.h + 'px';
      th.style.backgroundImage = 'url("' + tp.url + '")'; th.style.backgroundPosition = (-tp.x) + 'px ' + (-tp.y) + 'px';
    } else th.style.display = 'none';
    placePreview(scrub);
    clearTimeout(scrubTimer);
    scrubTimer = setTimeout(commitScrub, 800);
  }
  // Centre the preview (thumbnail + time) over the knob, measured in pixels so the bar's inset and
  // the bubble's own width don't matter; keep it on screen at both ends.
  function placePreview(ms) {
    var prev = $('plPrev'), bar = $('plBar'); if (!prev || !bar || !dur) return;
    var x = bar.offsetLeft + bar.offsetWidth * Math.min(1, Math.max(0, ms / dur));
    var w = prev.offsetWidth, max = prev.parentNode.offsetWidth - w - 20;
    prev.style.left = Math.round(Math.max(20, Math.min(max, x - w / 2))) + 'px';
  }
  function commitScrub() {
    clearTimeout(scrubTimer);
    if (scrub == null) return;
    var to = scrub; scrub = null; spin(true); root().classList.remove('scrubbing');
    engine.seek(to).then(function () { spin(false); subs.ptr = 0; JF.reportProgress(report('timeupdate')); });
    setTimeout(function () { $('plPrev').classList.add('hidden'); }, 600);
    showUi();
  }
  function togglePause() {
    if (engine.paused()) { engine.play(); JF.reportProgress(report('unpause')); }
    else { engine.pause(); JF.reportProgress(report('pause')); }
    drawButtons(); showUi();
  }

  function pressButton(b) {
    if (b.id === 'pp') togglePause();
    else if (b.id === 'back10') { scrubBy(-1); commitScrub(); }
    else if (b.id === 'fwd10') { scrubBy(1); commitScrub(); }
    else if (b.id === 'tracks') openPanel('tracks');
    else if (b.id === 'style') openPanel('style');
    else if (b.id === 'next') playNext();
  }

  // ── panels: audio & subtitles, subtitle style, subtitle search ────────────
  function trackCols() {
    var aud = audioStreams().map(function (s) { return { kind: 'audio', index: s.Index, label: s.DisplayTitle || s.Language || t('pl.track', { n: s.Index }), on: s.Index === audioIndex }; });
    var sub = [{ kind: 'sub', index: null, label: t('pl.off'), on: subs.index == null }].concat(textSubs().filter(function (s) {
      var p = peekOf(s);
      return !(p && p.same != null && s.Index !== subs.index);   // identical copies of another track are hidden
    }).map(function (s) {
      var p = peekOf(s), name = s.DisplayTitle || s.Language || t('pl.subtitles');
      if (untagged(s) && !isText(s)) name = t('pl.imageUnknown') + (s.Title ? '  · ' + s.Title : '');
      if (untagged(s) && p && p.lang) name = langLabel(p.lang) + (p.sure ? '' : ' ?') + '  · ' + t('pl.detected') + (s.Title ? '  · ' + s.Title : '');
      if (p && p.hi && !s.IsHearingImpaired) name += '  · CC';
      return { kind: 'sub', index: s.Index, stream: s, label: name + (s.IsExternal ? '  ' + t('pl.file') : ''), on: s.Index === subs.index };
    }));
    var off = subs.offset / 1000;
    var adj = [{ kind: 'search', label: t('pl.searchSubs') }, { kind: 'sync', label: t('pl.sync') },
      { kind: 'delay', d: -250, label: t('pl.earlier') }, { kind: 'delay', d: 250, label: t('pl.later') },
      { kind: 'delay0', label: t('pl.delay', { d: (off > 0 ? '+' : '') + I18n.num(off, 2) }) + (off ? '  ' + t('pl.reset') : '') }];
    if (ctx.stream) adj = adj.filter(function (x) { return x.kind !== 'search' && x.kind !== 'sync'; });
    return [{ title: t('pl.audio'), items: aud }, { title: t('pl.subtitles'), items: sub }, { title: t('pl.subAdjust'), items: adj }];
  }
  function openPanel(name) {
    ui.panel = name; ui.zone = 'panel';
    if (name === 'tracks') { ui.col = 1; ui.row = [0, 0, 0]; loadPeek(); }
    drawPanel(); showUi();
  }
  // The highlighted subtitle track's sample, above the panel, in the viewer's subtitle style.
  function drawPeek(it) {
    var el = $('plPeek'); if (!el) return;
    if (!it || it.kind !== 'sub' || it.index == null || ctx.stream) { el.className = 'pl-peek hidden'; return; }
    var s = it.stream, p = peekOf(s), head = '', body;
    if (!isText(s)) body = '<div class="pl-peek-msg">' + t('pl.peekImage') + '</div>';
    else if (p && p.lines && p.lines.length) {
      var copies = 0;
      for (var k in peek.by) if (peek.by[k].same === s.Index) copies++;
      head = [t('pl.peek'), p.lang ? langLabel(p.lang) : '', t('pl.peekLines', { n: p.count })].filter(Boolean).join('  ·  ') +
        (copies ? '  ·  ' + t(copies === 1 ? 'pl.peekCopy1' : 'pl.peekCopies', { n: copies }) : '');
      body = p.lines.map(function (l) { return '<div><span>' + esc(l) + '</span></div>'; }).join('');
    } else if (peek && (peek.failed || peek.by)) body = '<div class="pl-peek-msg">' + t('pl.peekNone') + '</div>';
    else body = '<div class="pl-peek-msg"><i class="mini-ring"></i> ' + t('pl.peekLoading') + '</div>';
    el.className = 'pl-peek';
    el.innerHTML = (head ? '<div class="pl-peek-t">' + esc(head) + '</div>' : '') + '<div class="pl-peek-lines">' + body + '</div>';
  }
  function closePanel() {
    drawPeek(null);
    ui.panel = null; ui.zone = 'buttons'; $('plPanel').classList.add('hidden'); renderSubs(engine ? engine.time() : 0); showUi();
  }
  function drawPanel() {
    var el = $('plPanel'); el.classList.remove('hidden');
    if (ui.panel !== 'tracks') drawPeek(null);
    if (ui.panel === 'tracks') {
      var cols = trackCols();
      el.className = 'pl-panel tracks';
      el.innerHTML = cols.map(function (c, ci) {
        return '<div class="pl-col"><div class="pl-col-t">' + esc(c.title) + '</div><div class="pl-col-list">' + c.items.map(function (it, ri) {
          return '<div class="pl-opt' + (it.on ? ' on' : '') + (ui.col === ci && ui.row[ci] === ri ? ' focus' : '') + (ui.row[ci] === ri ? ' cur' : '') + '">' +
            (it.on ? '✓ ' : '') + esc(it.label) + '</div>';
        }).join('') + '</div></div>';
      }).join('');
      drawPeek(ui.col === 1 ? cols[1].items[ui.row[1]] : null);
      // long lists (many subtitle tracks) scroll so the highlighted row stays visible
      var lists = el.querySelectorAll('.pl-col-list');
      for (var li = 0; li < lists.length; li++) {
        var cur = lists[li].querySelector('.pl-opt.cur');
        lists[li].scrollTop = cur ? Math.max(0, cur.offsetTop - 140) : 0;
      }
    } else if (ui.panel === 'style') {
      el.className = 'pl-panel style';
      el.innerHTML = '<div class="pl-col-t">' + t('pl.style') + '</div>' + STYLE_OPTS.map(function (o, ri) {
        var cur = o.values.indexOf(subStyle[o.key]) >= 0 ? subStyle[o.key] : o.values[0];
        return '<div class="pl-style-row' + (ui.styleRow === ri ? ' focus' : '') + '"><span class="k">' + t('st.' + o.key) + '</span><span class="v">◀  ' + t('st.' + o.key + '.' + cur) + '  ▶</span></div>';
      }).join('') + '<div class="hint">' + t('pl.styleHint') + '</div>';
      renderSubs(0);
    } else if (ui.panel === 'search') {
      el.className = 'pl-panel search';
      if (!candidates) { el.innerHTML = '<div class="pl-col-t">' + t('pl.searching') + '</div>'; return; }
      var dl = ui.dl ? '<div class="pl-dl ' + ui.dl.status + '">' + (/^(downloading|refreshing|waiting)$/.test(ui.dl.status) ? '<i class="mini-ring"></i>' : ui.dl.status === 'done' ? '✓ ' : '✗ ') + esc(ui.dl.msg) + '</div>' : '';
      el.innerHTML = dl + '<div class="pl-col-t">' + t('pl.pick', { n: candidates.length }) + '</div><div class="pl-search-list" id="plSearchList">' +
        (candidates.length ? candidates.map(function (c, i) {
          return '<div class="pl-cand' + (ui.searchRow === i ? ' focus' : '') + '"><span class="sc">' + (c.score || 0) + '</span><span class="lg">' + esc(c.language || '') +
            (c.hi ? ' · CC' : '') + '</span><span class="rl">' + esc(c.release || '') + '</span><span class="pv">' + esc(c.provider) + '</span></div>';
        }).join('') : '<div class="hint">' + t('pl.noneFound') + '</div>') + '</div>';
      var f = el.querySelector('.pl-cand.focus'), list = $('plSearchList');
      if (f && list) list.scrollTop = Math.max(0, f.offsetTop - 200);
    }
  }

  function subContext() {
    return { type: ctx.type, tmdb: ctx.tmdb, season: ctx.season, episode: ctx.episode };
  }
  function qsOf(o) { return Object.keys(o).filter(function (k) { return o[k] != null; }).map(function (k) { return k + '=' + encodeURIComponent(o[k]); }).join('&'); }

  function panelKey(k) {
    if (ui.panel === 'shelf') return shelfKey(k);
    if (ui.panel === 'tracks') {
      var cols = trackCols(), c = ui.col;
      if (k === K.UP) ui.row[c] = Math.max(0, ui.row[c] - 1);
      else if (k === K.DOWN) ui.row[c] = Math.min(cols[c].items.length - 1, ui.row[c] + 1);
      else if (k === K.LEFT) ui.col = Math.max(0, c - 1);
      else if (k === K.RIGHT) ui.col = Math.min(2, c + 1);
      else if (k === K.ENTER) { chooseTrack(cols[c].items[ui.row[c]]); return; }
      drawPanel();
    } else if (ui.panel === 'style') {
      var o = STYLE_OPTS[ui.styleRow];
      if (k === K.UP) ui.styleRow = Math.max(0, ui.styleRow - 1);
      else if (k === K.DOWN) ui.styleRow = Math.min(STYLE_OPTS.length - 1, ui.styleRow + 1);
      else if (k === K.LEFT || k === K.RIGHT || k === K.ENTER) {
        var idx = Math.max(0, o.values.indexOf(subStyle[o.key]));
        idx = (idx + (k === K.LEFT ? -1 : 1) + o.values.length) % o.values.length;
        subStyle[o.key] = o.values[idx]; localStorage.setItem(STYLE_KEY, JSON.stringify(subStyle)); applySubStyle();
      }
      drawPanel();
    } else if (ui.panel === 'search') {
      if (!candidates) return;
      if (k === K.UP) ui.searchRow = Math.max(0, ui.searchRow - 1);
      else if (k === K.DOWN) ui.searchRow = Math.min(candidates.length - 1, ui.searchRow + 1);
      else if (k === K.ENTER && candidates[ui.searchRow]) { downloadCandidate(candidates[ui.searchRow]); return; }
      drawPanel();
    }
  }

  var NATIVE_AUDIO = /aac|mp3|ac3|eac3|flac|opus|vorbis|pcm/i;
  // Switch the TV's player to a Jellyfin audio stream (direct play only). Returns false if it can't.
  function nativeAudio(index) {
    var list = audioStreams(), target = list.filter(function (x) { return x.Index === index; })[0];
    if (!target) return false;
    var fileDefault = list.filter(function (x) { return x.IsDefault; })[0] || list[0];
    if (fileDefault && fileDefault.Index === index) return true;          // already playing it
    if (!NATIVE_AUDIO.test(target.Codec || '')) {
      // the TV can't decode this codec: let the server convert it
      var at = engine.time(); engine.stop(); clearInterval(tickTimer);
      start(at, { audioIndex: index, forceTranscode: true });
      return true;
    }
    var avTracks = engine.audioTracks(), order = list.map(function (x) { return x.Index; }).indexOf(index);
    if (avTracks[order] == null) return false;
    try { engine.setAudio(avTracks[order]); return true; } catch (e) { return false; }
  }

  function chooseTrack(it) {
    if (!it) return;
    if (it.kind === 'audio') {
      if (it.index === audioIndex) return;
      var target = audioStreams().filter(function (s) { return s.Index === it.index; })[0];
      if (target) savePref('audio', describe(target));
      var order = audioStreams().map(function (s) { return s.Index; }).indexOf(it.index);
      var avTracks = engine.audioTracks();
      var nativeOk = info.method === 'DirectPlay' && avTracks[order] != null && /aac|mp3|ac3|eac3|flac|opus|vorbis|pcm/i.test(target.Codec || '');
      audioIndex = it.index;
      if (nativeOk) { try { engine.setAudio(avTracks[order]); U.toast(t('pl.audioSet', { l: it.label })); } catch (e) { nativeOk = false; } }
      if (!nativeOk) {
        U.toast(t('pl.audioSwitch'), 4000);
        var at = engine.time(); engine.stop(); clearInterval(tickTimer);
        start(at, { audioIndex: it.index, forceTranscode: info.method !== 'DirectPlay' || !/aac|mp3|ac3|eac3|flac|opus|vorbis|pcm/i.test(target.Codec || '') });
      }
      drawPanel();
    } else if (it.kind === 'sub') { setSubtitle(it.index).then(drawPanel); drawPanel(); }
    else if (it.kind === 'delay') { subs.offset += it.d; subs.ptr = 0; drawPanel(); }
    else if (it.kind === 'delay0') { subs.offset = 0; subs.ptr = 0; drawPanel(); }
    else if (it.kind === 'search') {
      if (!ctx.tmdb) return U.toast(t('pl.noRef'), 5000);
      candidates = null; ui.dl = null; ui.searchRow = 0; ui.panel = 'search'; drawPanel();
      U.api('/api/subs/candidates?' + qsOf(subContext())).then(function (r) { candidates = r.items; if (ui.panel === 'search') drawPanel(); })
        .catch(function (e) { U.toast(e.message, 6000); ui.panel = 'tracks'; drawPanel(); });
    } else if (it.kind === 'sync') syncCurrent();
  }

  function syncCurrent() {
    var s = textSubs().filter(function (x) { return x.Index === subs.index; })[0];
    if (!s || !s.IsExternal) return U.toast(t('pl.syncNeedsFile'), 5000);
    U.toast(t('pl.syncing'), 60000);
    var body = subContext(); body.language = bazarrCode(s.Language);
    U.api('/api/subs/sync', body).then(function () {
      U.toast(t('pl.synced'), 4000); subs.offset = 0;
      return setSubtitle(s.Index, true);
    }).catch(function (e) { U.toast(t('pl.syncFail', { msg: e.message }), 7000); });
  }

  // Download a provider subtitle through Bazarr, make Jellyfin pick up the new file, then switch to it.
  // Progress is shown inside the panel (ui.dl) because this takes 10–40 s.
  function setDl(status, msg) { ui.dl = { status: status, msg: msg || '' }; if (ui.panel === 'search') drawPanel(); }
  function downloadCandidate(c) {
    if (ui.dl && /^(downloading|refreshing|waiting)$/.test(ui.dl.status)) return;
    var body = subContext(); body.candidate = c;
    // Remember the external subtitle files Jellyfin already lists; the new one is the file not among them
    // (stream numbers can shift when Jellyfin adds a file, so they are not compared).
    var extKey = function (x) { return (x.Path || '') + '|' + (x.Language || '') + '|' + (x.DisplayTitle || ''); };
    var before = (info.streams || []).filter(function (x) { return x.Type === 'Subtitle' && x.IsExternal; }).map(extKey);
    setDl('downloading', t('pl.dlBazarr', { l: c.language || '', p: c.provider }));
    U.api('/api/subs/download', body).then(function () {
      setDl('refreshing', t('pl.dlRefresh'));
      return JF.refreshItem(ctx.itemId).catch(function (e) {
        if (e.code === 'jf_admin') throw new Error(t('pl.dlNoAdmin'));
        if (e.code === 'jf_key_invalid') throw new Error(t('dl.badKey'));
        throw e;
      });
    }).then(function () {
      setDl('waiting', t('pl.dlWaiting'));
      var started = Date.now(), deep = false;
      return new Promise(function (resolve, reject) {
        (function poll() {
          JF.item(ctx.itemId).then(function (it) {
            var fresh = (it.MediaStreams || []).filter(function (x) { return x.Type === 'Subtitle' && x.IsExternal && before.indexOf(extKey(x)) === -1; });
            if (fresh.length) { item = it; info.streams = it.MediaStreams; return resolve(fresh[0]); }
            var waited = Date.now() - started;
            // Bazarr names files by language, so a second download in a language that already had a file
            // overwrites it: no new file will appear. After the refresh, reload that existing track instead.
            var want = bazarrCode(c.languageCode || c.language), same = (it.MediaStreams || []).filter(function (x) {
              return x.Type === 'Subtitle' && x.IsExternal && bazarrCode(x.Language) === want && !x.IsForced === !c.forced;
            })[0];
            if (same && waited > 4000) { item = it; info.streams = it.MediaStreams; return resolve(same); }
            // Not there yet: once, ask Jellyfin to re-read the file and the subtitle files next to it.
            if (!deep && waited > 25000) { deep = true; JF.rescanItem(ctx.itemId).catch(function () {}); }
            if (waited > 90000) return reject(new Error(t('pl.notListed')));
            setTimeout(poll, 3000);
          }).catch(reject);
        })();
      });
    }).then(function (sub) {
      return setSubtitle(sub.Index).then(function () {
        setDl('done', t('pl.subOn'));
        setTimeout(function () { ui.dl = null; if (ui.panel === 'search') { ui.panel = 'tracks'; drawPanel(); } }, 1800);
      });
    }).catch(function (e) { setDl('error', t('pl.failed', { msg: e.message })); });
  }

  // ── keys ───────────────────────────────────────────────────────────────────
  P.key = function (k) {
    if (!P.active) return;
    if (ui.zone === 'prompt') {
      var pos = Number($('plPrompt').getAttribute('data-pos'));
      if (k === K.UP || k === K.DOWN || k === K.LEFT || k === K.RIGHT) {
        ui.btn = 1 - ui.btn;
        var bs = $('plPrompt').querySelectorAll('.btn'); bs[0].classList.toggle('focus', ui.btn === 0); bs[1].classList.toggle('focus', ui.btn === 1);
      } else if (k === K.ENTER) start(ui.btn === 0 ? pos : 0);
      else if (k === K.BACK || k === K.ESC) P.close();
      return;
    }
    if (!engine) { if (k === K.BACK || k === K.ESC) P.close(); return; }

    if (k === K.BACK || k === K.ESC) {
      if (ui.panel === 'search') { ui.panel = 'tracks'; drawPanel(); return; }
      if (ui.panel) return closePanel();
      if (nextState && !nextState.dismissed) return dismissNext();
      if (scrub != null) { scrub = null; root().classList.remove('scrubbing'); $('plPrev').classList.add('hidden'); drawProgress(engine.time()); return; }
      if (ui.visible) return hideUi();
      return P.close();
    }
    if (k === K.STOP) return P.close();
    if (k === K.PLAYPAUSE || k === K.PLAY || k === K.PAUSE) {
      if (k === K.PLAY && !engine.paused()) return showUi();
      if (k === K.PAUSE && engine.paused()) return showUi();
      return togglePause();
    }
    if (k === K.FF) return scrubBy(3);
    if (k === K.RW) return scrubBy(-3);
    if (k === K.NEXT && nextEp) return playNext();

    if (ui.panel) { panelKey(k); showUi(); return; }

    // next-episode card and skip button take OK while visible
    if (nextState && !nextState.dismissed && k === K.ENTER && !ui.visible) return playNext();
    if (skipShownFor && k === K.ENTER && !ui.visible) {
      var end = skipShownFor.EndTicks / 10000; skipDismissed[skipShownFor.Id || skipShownFor.StartTicks] = true;
      $('plSkip').classList.add('hidden'); skipShownFor = null; spin(true);
      engine.seek(end).then(function () { spin(false); subs.ptr = 0; });
      return;
    }

    if (!ui.visible) {
      if (k === K.LEFT) return scrubBy(-1);
      if (k === K.RIGHT) return scrubBy(1);
      if (k === K.ENTER) return togglePause();
      if (k === K.DOWN) return openShelf();
      return showUi();
    }
    if (ui.zone === 'bar') {
      if (k === K.LEFT) return scrubBy(-1);
      if (k === K.RIGHT) return scrubBy(1);
      if (k === K.ENTER) { if (scrub != null) return commitScrub(); return togglePause(); }
      if (k === K.DOWN) { ui.zone = 'buttons'; ui.btn = 0; paintFocus(); return showUi(); }
      if (k === K.UP && links().length) { if (scrub != null) commitScrub(); ui.zone = 'links'; ui.link = 0; paintFocus(); return showUi(); }
      return showUi();
    }
    if (ui.zone === 'links') {
      var nl = links().length;
      if (k === K.LEFT) ui.link = Math.max(0, ui.link - 1);
      else if (k === K.RIGHT) ui.link = Math.min(nl - 1, ui.link + 1);
      else if (k === K.DOWN) ui.zone = 'bar';
      else if (k === K.ENTER) return navigate(links()[ui.link].id);
      paintFocus(); return showUi();
    }
    if (ui.zone === 'buttons') {
      var n = buttons().length;
      if (k === K.LEFT) ui.btn = Math.max(0, ui.btn - 1);
      else if (k === K.RIGHT) ui.btn = Math.min(n - 1, ui.btn + 1);
      else if (k === K.UP) ui.zone = 'bar';
      else if (k === K.DOWN) return openShelf();
      else if (k === K.ENTER) { pressButton(buttons()[ui.btn]); return; }
      paintFocus(); showUi();
    }
  };

  document.addEventListener('visibilitychange', function () {
    if (document.hidden && P.active && engine && !engine.paused()) { engine.pause(); JF.reportProgress(report('pause')); }
  });
})();
