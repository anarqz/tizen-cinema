/* Cinema — TV client screens. Plain ES2017 (Tizen 5.5 / Chromium ~63): no ?. or ??, no flex gap,
   no inline style="" in injected HTML (use data-bg / data-w; see Cinema.hydrate in common.js).
   Strings come from i18n.js via t(). */
(function () {
  'use strict';
  var U = window.Cinema, JF = window.Jellyfin, Player = window.Player, I18n = window.I18n;
  var K = U.K, $ = U.$, esc = U.esc, api = U.api, toast = U.toast, bytes = U.bytes, eta = U.eta, fmtDate = U.fmtDate;
  var publicCfg = null;


  var backdropUrl = '';
  function setBackdrop(url) {
    var b = $('backdrop');
    if (url === backdropUrl) return;
    backdropUrl = url;
    if (!url) { b.classList.remove('on'); return; }
    var img = new Image();
    img.onload = function () { if (backdropUrl === url) { b.style.backgroundImage = 'url("' + url + '")'; b.classList.add('on'); } };
    img.src = url;
  }
  function ratingPills(r) {
    var h = '';
    if (r && r.imdb) h += '<span class="pill imdb">IMDb ' + esc(r.imdb) + '</span>';
    if (r && r.rottenTomatoes) h += '<span class="pill rt">RT ' + esc(r.rottenTomatoes) + '</span>';
    if (r && r.metascore) h += '<span class="pill meta">MC ' + esc(r.metascore) + '</span>';
    if (r && r.tmdb && !r.imdb) h += '<span class="pill tmdb">★ ' + esc(I18n.num(r.tmdb, 1)) + '</span>';
    return h;
  }
  // Small line icons (24×24, drawn with the text color) used instead of text badges.
  var ICONS = {
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    down: '<path d="M12 4v11M7 10.5l5 5 5-5M6 19.5h12"/>',
    alert: '<path d="M12 6.5v7M12 17.5v.5"/>',
    cal: '<rect x="4" y="5.5" width="16" height="14" rx="2"/><path d="M4 10h16M8.5 3.5v4M15.5 3.5v4"/>',
    off: '<circle cx="12" cy="12" r="7.5"/><path d="M6.8 6.8l10.4 10.4"/>',
    people: '<circle cx="9" cy="8.5" r="3.2"/><path d="M3 19.5c0-3.4 2.7-5.5 6-5.5s6 2.1 6 5.5"/><path d="M15.5 5.3a3.2 3.2 0 0 1 0 6.4M17.5 14.3c2 .6 3.5 2.4 3.5 5.2"/>',
    clock: '<circle cx="12" cy="12" r="8"/><path d="M12 7.5V12l3 2"/>',
    play: '<path d="M8 5.5v13l10.5-6.5z" fill="currentColor"/>'
  };
  function icon(name) { return '<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">' + ICONS[name] + '</svg>'; }
  var STATUS_ICON = { library: 'check', downloading: 'down', wanted: 'clock' };
  // Library status next to a title (banner, title page): the same round icon the cards use; the text is in its tooltip.
  function statusPill(st) { return st && st !== 'missing' && STATUS_ICON[st] ? '<span class="sdot ' + st + '" title="' + esc(t('status.' + st)) + '">' + icon(STATUS_ICON[st]) + '</span>' : ''; }
  // Episode file status as a round icon; downloads show a ring that fills up, with the percentage inside.
  var EP_ICON = { downloaded: 'check', missing: 'down', blocked: 'alert', unaired: 'cal', unmonitored: 'off' };
  function epIcon(e) {
    if (e.status === 'downloading') {
      var p = Math.max(0, Math.min(100, e.progress || 0)), len = 2 * Math.PI * 15;
      return '<span class="ei prog"><svg viewBox="0 0 36 36"><circle cx="18" cy="18" r="15" class="bg"/><circle cx="18" cy="18" r="15" class="fg" stroke-dasharray="' + len.toFixed(1) +
        '" stroke-dashoffset="' + (len * (1 - p / 100)).toFixed(1) + '" transform="rotate(-90 18 18)"/></svg><b>' + p + '</b></span>';
    }
    return EP_ICON[e.status] ? '<span class="ei ' + e.status + '">' + icon(EP_ICON[e.status]) + '</span>' : '';
  }
  function certBox(c) { return c ? '<span class="cert">' + esc(c) + '</span>' : ''; }
  function rowTitle(r) { return r.titleKey ? t(r.titleKey) : r.title + (r.of ? ' · ' + t(r.of === 'show' ? 'nav.shows' : 'nav.movies') : ''); }
  function titleArt(it) { return it.logo ? '<img class="logo" src="' + esc(it.logo) + '">' : '<h1 class="logo-text">' + esc(it.title) + '</h1>'; }
  function loadingHtml(it) { return '<div class="loading-center">' + (it && (it.logo || it.title) ? titleArt(it) : '') + '<div class="ring"></div></div>'; }
  function typeLabel(type) { return type === 'show' ? t('common.show') : t('common.movie'); }

  // ── on-screen keyboard (setup, passwords, settings fields, PIN) ──────────────
  // Keyboard({ title, hint, value, secret, numeric, onDone(value) })
  function Keyboard(o) {
    var rows = o.numeric ? [['1', '2', '3'], ['4', '5', '6'], ['7', '8', '9'], ['⌫', '0', 'OK']] : null;
    return {
      v: o.value || '', r: 0, c: 0, caps: false,
      layout: function () {
        if (rows) return rows;
        var parts = (this.caps ? 'ABCDEFGHIJKLM|NOPQRSTUVWXYZ' : 'abcdefghijklm|nopqrstuvwxyz').split('|');
        return [parts[0].split(''), parts[1].split(''), '0123456789.:/'.split(''), '-_@?&=%#~+!,'.split(''),
          ['⇧', t('key.space'), t('key.delete'), t('key.clear'), 'OK']];
      },
      mount: function (el) { this.el = el; this.draw(); },
      draw: function () {
        var lay = this.layout(), self = this;
        var shown = o.secret ? this.v.replace(/./g, '•') : this.v;
        this.el.innerHTML = '<div class="kb-screen"><div class="kb-title">' + esc(o.title) + '</div>' +
          (o.hint ? '<div class="kb-hint">' + esc(o.hint) + '</div>' : '') +
          '<div class="kb-value">' + esc(shown) + '<span class="caret"></span></div><div class="kb-keys' + (rows ? ' numeric' : '') + '">' +
          lay.map(function (row, r) {
            return '<div class="kb-row">' + row.map(function (k, c) {
              return '<div class="key' + (k.length > 1 && k !== 'OK' ? ' wide' : '') + (k === 'OK' ? ' ok' : '') + (r === self.r && c === self.c ? ' focus' : '') + '">' + esc(k) + '</div>';
            }).join('') + '</div>';
          }).join('') + '</div></div>';
      },
      key: function (k) {
        var lay = this.layout();
        if (k === K.UP) { if (this.r > 0) { this.r--; this.c = Math.min(this.c, lay[this.r].length - 1); } }
        else if (k === K.DOWN) { if (this.r < lay.length - 1) { this.r++; this.c = Math.min(this.c, lay[this.r].length - 1); } }
        else if (k === K.LEFT) { if (this.c > 0) this.c--; }
        else if (k === K.RIGHT) { if (this.c < lay[this.r].length - 1) this.c++; }
        else if (k >= 48 && k <= 57) this.v += String(k - 48);          // remote number keys
        else if (k === K.BKSP) this.v = this.v.slice(0, -1);
        else if (k === K.ENTER) {
          var key = lay[this.r][this.c];
          if (key === 'OK') { popOverlay(); o.onDone(this.v); return true; }
          if (key === '⇧') this.caps = !this.caps;
          else if (key === '⌫' || key === t('key.delete')) this.v = this.v.slice(0, -1);
          else if (key === t('key.clear')) this.v = '';
          else if (key === t('key.space')) this.v += ' ';
          else this.v += key;
        }
        this.draw(); return true;
      }
    };
  }
  function ask(o) { pushOverlay(Keyboard(o)); }

  // ── first run: Cinema server address ─────────────────────────────────────────
  function Setup(onReady) {
    return {
      mount: function (el) {
        this.el = el;
        el.innerHTML = '<div class="gate"><div class="gate-logo"><svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="40" fill="none" stroke="#fff" stroke-width="7"/><path d="M42 33 L42 67 L69 50 Z" fill="#ffcc34"/></svg></div>' +
          '<div class="gate-t">' + t('setup.title') + '</div><div class="gate-s">' + esc(t('setup.hint')) + '</div>' +
          '<div class="btn primary focus">' + t('setup.connect') + '</div><div class="gate-msg" id="setupMsg"></div></div>';
      },
      back: function () { return true; },    // nothing behind this screen
      key: function (k) {
        if (k !== K.ENTER) return true;
        ask({ title: t('setup.title'), hint: t('setup.hint'), value: U.API || 'http://', onDone: function (v) {
          var url = v.trim().replace(/\/+$/, '');
          if (!/^https?:\/\//.test(url)) url = 'http://' + url;
          $('setupMsg').textContent = t('setup.checking');
          fetch(url + '/api/public').then(function (r) { return r.json(); }).then(function (cfg) {
            if (cfg.app !== 'cinema') throw new Error('not a Cinema server');
            U.setServer(url); popOverlay(); onReady();
          }).catch(function (e) { $('setupMsg').textContent = t('setup.fail', { url: url, msg: e.message }); });
        } });
        return true;
      }
    };
  }

  // ── profiles (Jellyfin users) ────────────────────────────────────────────────
  // Profile PINs live on the Cinema server; unlockedId is the profile whose PIN was entered (or that has none) this run.
  var profilesInfo = {}, unlockedId = null;
  // Kids profile: the server only serves allowed titles; the TV also hides the adult screens and actions.
  var kidsMode = false, kidsKeys = {};
  function loadKids() {
    if (!JF.signedIn()) { kidsMode = false; kidsKeys = {}; return Promise.resolve(false); }
    return api('/api/kids/allowed').then(function (r) {
      kidsMode = !!r.kids; kidsKeys = {};
      (r.keys || []).forEach(function (k) { kidsKeys[k] = true; });
      return kidsMode;
    }).catch(function () { return kidsMode; });
  }
  function kidsOk(c) { return !kidsMode || !!kidsKeys[c.type + ':' + c.tmdb]; }
  function loadProfilesInfo() {
    return api('/api/profiles').then(function (p) { profilesInfo = p || {}; return profilesInfo; }).catch(function () { return profilesInfo; });
  }
  function isLocked(id) { return !!(id && profilesInfo[id] && profilesInfo[id].locked); }
  function pinError(e) {
    toast(e.code === 'pin_wrong' ? t('parental.wrong') : e.code === 'pin_wait' ? t('parental.wait') : e.code === 'pin_format' ? t('parental.format') : e.message, 5000);
  }
  // Ask for a locked profile's PIN every time it is picked (no-op when it has none).
  function unlockProfile(id, name, then) {
    if (!isLocked(id)) { unlockedId = id; return then(); }
    ask({ title: t('pf.enter', { name: name }), numeric: true, secret: true, onDone: function (pin) {
      api('/api/profile/' + encodeURIComponent(id) + '/unlock', { pin: pin }).then(function () { unlockedId = id; then(); }).catch(pinError);
    } });
  }

  function Profiles(onDone, closable) {
    return {
      users: null, i: 0, isProfiles: true,
      mount: function (el) {
        this.el = el; var self = this;
        if (this.users) return this.draw();
        el.innerHTML = '<div class="gate"><div class="ring"></div></div>';
        // Jellyfin users hidden from the login screen still show up once signed in on this TV or known to the Cinema server.
        Promise.all([JF.publicUsers().catch(function () { return []; }), loadProfilesInfo()]).then(function (r) {
          var list = r[0].slice(), seen = {}, known = JF.knownSessions();
          list.forEach(function (u) { seen[u.Id] = true; });
          Object.keys(known).forEach(function (id) {
            if (!seen[id]) { seen[id] = true; list.push({ Id: id, Name: known[id].userName, PrimaryImageTag: known[id].imageTag }); }
          });
          Object.keys(profilesInfo).forEach(function (id) {
            if (!seen[id]) { seen[id] = true; list.push({ Id: id, Name: profilesInfo[id].name }); }
          });
          list.sort(function (a, b) { return a.Name.localeCompare(b.Name); });
          self.users = list.concat([{ Id: null, Name: t('profile.other') }]);
          var cur = JF.current(); if (cur) self.users.forEach(function (u, n) { if (u.Id === cur.userId) self.i = n; });
          if (stack[stack.length - 1] === self) self.draw();
        }).catch(function (e) { el.innerHTML = '<div class="gate"><div class="gate-msg">' + esc(t('common.error', { msg: e.message })) + '</div></div>'; });
      },
      draw: function () {
        var self = this, known = JF.knownSessions();
        this.el.innerHTML = '<div class="gate"><div class="gate-t">' + t('profile.who') + '</div><div class="profiles">' +
          this.users.map(function (u, n) {
            var img = u.Id ? JF.userImage(u.Id, u.PrimaryImageTag, 300) : null, info = u.Id && profilesInfo[u.Id];
            return '<div class="profile' + (n === self.i ? ' focus' : '') + '"><div class="pf-avatar"' + (img ? ' data-bg="' + esc(img) + '"' : '') + '>' +
              (img ? '' : (u.Id ? esc(u.Name.charAt(0).toUpperCase()) : '+')) + '</div><div class="pf-name">' + esc(u.Name) + '</div>' +
              (info && info.locked ? '<div class="pf-tag">🔒</div>' : info && info.kids ? '<div class="pf-tag kids">' + esc(t('pf.kidsBadge')) + '</div>' : '') +
              (u.Id && known[u.Id] ? '<div class="pf-dot"></div>' : '') + '</div>';
          }).join('') + '</div></div>';
      },
      back: function () { return !closable; },
      key: function (k) {
        if (!this.users) return true;
        if (k === K.LEFT) this.i = Math.max(0, this.i - 1);
        else if (k === K.RIGHT) this.i = Math.min(this.users.length - 1, this.i + 1);
        else if (k === K.ENTER) { this.pick(this.users[this.i]); return true; }
        this.draw(); return true;
      },
      pick: function (u) {
        var self = this, prev = JF.current() ? JF.current().userId : null;
        var finish = function () {
          if (stack.indexOf(self) >= 0) { while (stack[stack.length - 1] !== self) popOverlay(); popOverlay(); }
          if (!JF.current() || JF.current().userId !== prev) onSignedIn(!!prev);   // same profile again: keep the screen as it was
          if (onDone) onDone();
        };
        // after signing in to a profile not known yet (e.g. "Other user"), it may still turn out to have a PIN
        var signedIn = function () {
          var s = JF.current();
          loadProfilesInfo().then(function () {
            if (!isLocked(s.userId)) { unlockedId = s.userId; return finish(); }
            unlockedId = null;
            unlockProfile(s.userId, s.userName, finish);
          });
        };
        if (!u.Id) return pushOverlay(SignIn(null, signedIn));
        loadProfilesInfo().then(function () { unlockProfile(u.Id, u.Name, function () {
          if (JF.use(u.Id)) return finish();
          if (u.HasPassword === false) return JF.signInPassword(u.Name, '').then(finish).catch(function () { pushOverlay(SignIn(u, finish)); });
          pushOverlay(SignIn(u, finish));
        }); });
      }
    };
  }

  // The app always opens on "Who's watching?": at launch (boot) and when it comes back from the background
  // (Home key, launcher). Profiles with a PIN ask for it when picked.
  function profilePickerOpen() { return stack.some(function (o) { return o.isProfiles; }); }
  document.addEventListener('visibilitychange', function () {
    if (document.hidden || !JF.signedIn() || profilePickerOpen()) return;
    unlockedId = null;
    if (Player.active) Player.close();
    pushOverlay(Profiles(null, false));
  });

  // Quick Connect (any user approves the code) with a password fallback for a known user.
  function SignIn(user, then) {
    var qc = null;
    return {
      mount: function (el) {
        this.el = el;
        el.innerHTML = '<div class="gate"><div class="gate-t">' + esc(user ? t('qc.as', { name: user.Name }) : t('qc.title')) + '</div>' +
          '<div class="qc-code" id="qcCode">······</div><div class="qc-s">' + t('qc.howto') + '</div>' +
          '<div class="qc-hint" id="qcHint">' + t('qc.waiting') + '</div>' +
          (user ? '<div class="btn focus" id="qcPw">' + t('qc.password') + '</div>' : '') + '</div>';
        if (qc) return;
        qc = JF.quickConnect(function (code) { var c = $('qcCode'); if (c) c.textContent = code; });
        qc.promise.then(function (s) { toast(t('qc.connected', { name: s.userName }), 4000); popOverlay(); then(); })
          .catch(function (e) {
            if (e.message === 'cancelled') return;
            var c = $('qcCode'); if (c) c.textContent = '—';
            var h = $('qcHint'); if (h) h.textContent = t('qc.error', { msg: e.message });
          });
      },
      unmount: function () { if (qc) qc.cancel(); },
      key: function (k) {
        if (k === K.ENTER && user) {
          ask({ title: t('pw.title', { name: user.Name }), secret: true, onDone: function (pw) {
            JF.signInPassword(user.Name, pw).then(function (s) { toast(t('qc.connected', { name: s.userName }), 4000); popOverlay(); then(); })
              .catch(function () { toast(t('pw.wrong'), 4000); });
          } });
        }
        return true;
      }
    };
  }

  // A new profile: nothing of the previous one may stay on screen (pages opened under it, its
  // "Continue watching", search results). userGen invalidates answers still on their way.
  var userGen = 0;
  function closeOverlays() {
    while (stack.length) { var o = stack.pop(); if (o.unmount) o.unmount(); }
    $('overlay').classList.add('hidden'); $('overlay').innerHTML = '';
  }
  function onSignedIn(switched) {
    userGen++;
    if (switched) closeOverlays();
    paintAvatar();
    BROWSES.forEach(function (b) { b.rows = null; b.resume = null; b.because = null; b.r = 0; b.c = 0; b.cols = {}; b.ty = 0; b.dirty = false; b.stale = false; b.seq++; });
    Search.reset && Search.reset();
    Categories.reset();
    if (switched && current !== Settings) $('screen').innerHTML = '<div class="loading-center"><div class="ring"></div></div>';
    var gen = userGen;
    loadKids().then(function () {
      if (gen !== userGen) return;
      paintRail();
      if (kidsMode && (current === Downloads || current === Upcoming)) return showTab(ORDER.indexOf('discover'));
      Discover.loadResume();
      if (current && current.mount) current.mount($('screen'));
    });
  }

  // ── playback entry points ──────────────────────────────────────────────────
  function withJellyfin(then) {
    if (JF.signedIn()) return then();
    pushOverlay(Profiles(then, true));
  }
  // ctx for Player.open: { itemId, title, subtitle, logo, backdrop, type, tmdb, season, episode, resume }
  function play(ctx) {
    parentalGate(ctx, function () {
      Player.open(ctx, afterPlayer);
    });
  }
  // Back from the player: the TV may have scrolled or moved focus while the video ran; put the
  // page back exactly as the app draws it and redraw the screen underneath.
  function afterPlayer() {
    resetScroll();
    if (stack.length) { var top = stack[stack.length - 1]; if (top.refresh) top.refresh(); else top.mount($('overlay')); Discover.loadResume(); }
    else {
      backToScreen();   // redraws the screen and reloads its "Continue watching"
      BROWSES.forEach(function (b) { if (b !== current) b.loadResume(); });
    }
  }
  function resetScroll() {
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    ['overlay', 'screen'].forEach(function (id) { var el = $(id); if (el) { el.scrollTop = 0; el.scrollLeft = 0; } });
    document.body.scrollTop = 0; document.documentElement.scrollTop = 0; window.scrollTo(0, 0);
  }
  // Parental lock (Settings › Security): movies rated above 13 ask for the 4-digit PIN.
  function parentalGate(ctx, go) {
    if (ctx.type !== 'movie' || ctx.stream || !JF.signedIn()) return go();
    api('/api/parental/check', { type: ctx.type, tmdb: ctx.tmdb, rating: ctx.rating || null }).then(function (r) {
      if (!r.locked) return go();
      if (r.noAdult) return toast(t('parental.noAdult', { c: r.certification }), 7000);
      ask({ title: t('parental.ask', { c: r.certification }), hint: t('parental.hint'), numeric: true, secret: true, onDone: function (pin) {
        api('/api/parental/unlock', { pin: pin }).then(go).catch(pinError);
      } });
    }).catch(function (e) { toast(t('parental.checkFail', { msg: e.message }), 6000); });   // fail closed
  }

  // From the player: series / season / movie page, or a cast member / related title on top of it.
  Player.onNavigate = function (kind, c, target) {
    while (stack.length) { var o = stack.pop(); if (o.unmount) o.unmount(); }
    var card = { type: c.type === 'movie' ? 'movie' : 'show', tmdb: c.tmdb, title: c.title, logo: c.logo, backdrop: c.backdrop };
    pushOverlay(Detail(card));
    if (kind === 'season' && c.season != null) pushOverlay(Season(card, c.season));
    if (kind === 'person' && target) pushOverlay(Person(target));
    if (kind === 'title' && target) openDetail(target);
  };
  function playEpisode(d, season, episode, title, opts) {
    opts = opts || {};
    withJellyfin(function () {
      toast(t('pl.opening'), 2000);
      JF.findByTmdb('show', d.tmdb, d.originalTitle || d.title, d.year).then(function (s) {
        if (!s) throw new Error(t('pl.notInJf'));
        return JF.episode(s.Id, season, episode);
      }).then(function (ep) {
        if (!ep) throw new Error(t('pl.epNotInJf'));
        play({ itemId: ep.Id, title: d.title, logo: d.logo, backdrop: d.backdrop, type: 'show', tmdb: d.tmdb, season: season, episode: episode,
               subtitle: t('ep.code', { s: season, e: episode }) + ' · ' + (title || ep.Name), resume: !!opts.resume, fromStart: !!opts.fromStart });
      }).catch(function (e) { toast(e.message, 6000); });
    });
  }

  // ── cards ──────────────────────────────────────────────────────────────────
  function cardBadge(c) {
    if (c.watchers) return t('badge.watching', { n: I18n.compact(c.watchers) });
    if (c.badgeKey) return t(c.badgeKey);
    return c.badge || '';
  }
  // Download progress on cards: the not-yet-downloaded part is veiled and the percentage sits in the
  // middle. Cards carry data-dl="movie:<tmdb>" / "season:<tmdb>:<n>" so DlWatch can update them in place.
  function dlLabel(dl) { return dl.state === 'downloading' ? dl.progress + '%' : t('dlc.' + dl.state); }
  function dlTime(s) {   // Sonarr/Radarr "hh:mm:ss" (or "d.hh:mm:ss")
    var m = /^(?:(\d+)\.)?(\d+):(\d+):\d+$/.exec(s || ''); if (!m) return '';
    var h = (Number(m[1] || 0) * 24) + Number(m[2]), min = Number(m[3]);
    return h ? h + 'h ' + min + 'min' : (min || 1) + ' min';
  }
  function dlOverlay(dl) {
    return '<div class="dl-veil" data-w="' + (100 - dl.progress) + '%"></div><div class="dl-pct">' + esc(dlLabel(dl)) + '</div>';
  }
  function seasonDlLine(dl) {
    var bits = [t(dl.eps === 1 ? 'dlc.eps1' : 'dlc.eps', { n: dl.eps }), t('dlc.' + dl.state)];
    if (dl.state === 'downloading' && dl.timeleft) bits.push(t('season.left', { t: dlTime(dl.timeleft) }));
    return '↓ ' + bits.join(' · ');
  }
  function landCard(c) {
    var st = STATUS_ICON[c.status] ? '<div class="dot ' + c.status + '">' + icon(STATUS_ICON[c.status]) + '</div>' : '';
    var b = cardBadge(c), badge = c.watchers ? '<div class="badge ib">' + icon('people') + esc(I18n.compact(c.watchers)) + '</div>' : b ? '<div class="badge">' + esc(b) + '</div>' : '';
    var art = c.logo ? '<img class="mini-logo" src="' + esc(c.logo) + '">' : '<div class="mini-title">' + esc(c.title) + '</div>';
    var resume = c.progress != null && c.jellyfinId ? '<div class="ep-sub">' + esc(c.subtitle || '') + '</div><div class="progress"><i data-w="' + c.progress + '%"></i></div>' : '';
    var dl = c.type === 'movie' && c.status === 'downloading' && c.dl && !resume;
    return '<div class="card land' + (resume ? ' resume' : '') + (dl ? ' dl" data-dl="movie:' + c.tmdb : '') + '" data-bg="' + esc(c.thumb || c.backdrop || c.poster || '') + '">' +
      '<div class="shade"></div>' + art + st + badge + resume + (dl ? dlOverlay(c.dl) : '') + '</div>';
  }
  function topCard(c, i) {
    var st = STATUS_ICON[c.status] ? '<div class="dot ' + c.status + '">' + icon(STATUS_ICON[c.status]) + '</div>' : '';
    var dl = c.type === 'movie' && c.status === 'downloading' && c.dl;
    return '<div class="top"><div class="num">' + (i + 1) + '</div><div class="card' + (dl ? ' dl" data-dl="movie:' + c.tmdb : '') + '" data-bg="' + esc(c.poster || '') + '">' +
      st + (dl ? dlOverlay(c.dl) : '') + '</div></div>';
  }

  // ── browse screens (Home, TV Shows, Movies) ─────────────────────────────────
  function Browse(path, onlyType, withBecause) { return {
    rows: null, resume: null, because: null, r: 0, c: 0, cols: {}, dirty: false, stale: false, seq: 0, ty: 0,
    // Back on this screen (overlay closed, player closed, tab chosen): draw it again from its data, so what is on
    // screen always matches what OK opens; data marked stale (a title was added) is fetched again quietly.
    reshow: function () {
      if (!this.rows) return this.mount(this.el || $('screen'));
      this.draw();
      if (this.stale) this.reloadDownloads();
      this.loadResume();
    },
    mount: function (el) {
      this.el = el;
      if (this.rows) { this.draw(); if (this.stale) this.reloadDownloads(); return; }
      if (!this.rows) {
        el.innerHTML = '<div class="loading-center"><div class="ring"></div></div>';
        var self = this;
        api(path).then(function (d) {
          self.rows = d.rows;
          if (d.errors && d.errors.length) toast(d.errors[0], 6000);
          if (current === self) self.draw();
        }).catch(function (e) { el.innerHTML = '<div class="spinner">' + esc(t('common.error', { msg: e.message })) + '</div>'; });
        this.loadResume(); this.loadBecause();
        return;
      }
    },
    allRows: function () {
      var rows = (this.rows || []).slice();
      // "Because you watched…" rows go after the first three rows of the screen
      if (this.because && this.because.length) rows.splice.apply(rows, [Math.min(3, rows.length), 0].concat(this.because));
      return this.resume && this.resume.items.length ? [this.resume].concat(rows) : rows;
    },
    // Rows appear or vanish above the focus (resume, because): keep the focus on the same row.
    keepRow: function (change) {
      var before = this.allRows()[this.r], id = before && before.id;
      change();
      var rows = this.allRows();
      for (var i = 0; i < rows.length; i++) if (rows[i].id === id) { this.r = i; return; }
      this.r = Math.min(this.r, Math.max(0, rows.length - 1));
    },
    // Two titles the profile watched recently (a different pick each time Home loads): TMDB recommendations for each.
    loadBecause: function () {
      var self = this;
      if (!withBecause || !JF.signedIn()) return;
      var gen = userGen;
      JF.recentlyWatched().then(function (items) {
        var seriesIds = items.filter(function (i) { return i.SeriesId; }).map(function (i) { return i.SeriesId; });
        return JF.providerIds(seriesIds).then(function (prov) {
          var seen = {}, seeds = [];
          items.forEach(function (it) {
            var isEp = it.Type === 'Episode', pid = isEp ? (prov[it.SeriesId] || {}) : (it.ProviderIds || {});
            var tmdb = Number(pid.Tmdb || pid.tmdb), type = isEp ? 'show' : 'movie';
            if (!tmdb || seen[type + tmdb]) return;
            seen[type + tmdb] = 1; seeds.push({ type: type, tmdb: tmdb, title: isEp ? it.SeriesName : it.Name });
          });
          seeds = seeds.slice(0, 10).filter(function (x) { return kidsOk(x) || !kidsMode; });
          var pick = [];
          while (seeds.length && pick.length < 2) pick.push(seeds.splice(Math.floor(Math.random() * Math.min(seeds.length, 6)), 1)[0]);
          return Promise.all(pick.map(function (x) {
            return api('/api/because/' + x.type + '/' + x.tmdb).then(function (r) {
              return r.items && r.items.length ? { id: r.id, title: t('row.because', { t: x.title }), items: r.items.filter(kidsOk) } : null;
            }).catch(function () { return null; });
          }));
        });
      }).then(function (rows) {
        if (gen !== userGen) return;
        rows = rows.filter(function (r) { return r && r.items.length; });
        self.keepRow(function () { self.because = rows; });
        if (current === self && self.rows && !overlayOpen()) self.draw(); else if (self.rows) self.dirty = true;
      }).catch(function () { /* not fatal */ });
    },
    // "Continue watching" straight from the Jellyfin server (current profile).
    loadResume: function () {
      var self = this;
      if (!JF.signedIn()) return;
      // Answers that arrive after a profile switch or a newer request are dropped.
      var seq = ++this.seq, gen = userGen, stale = function () { return seq !== self.seq || gen !== userGen; };
      JF.resume().then(function (items) {
        var seriesIds = items.filter(function (i) { return i.SeriesId; }).map(function (i) { return i.SeriesId; });
        return JF.providerIds(seriesIds).then(function (prov) {
          return items.map(function (it) {
            var isEp = it.Type === 'Episode', pid = isEp ? (prov[it.SeriesId] || {}) : (it.ProviderIds || {});
            return {
              type: isEp ? 'show' : 'movie', tmdb: Number(pid.Tmdb || pid.tmdb) || null, title: isEp ? it.SeriesName : it.Name,
              logo: it.ParentLogoItemId ? JF.image(it.ParentLogoItemId, 'Logo', 400) : (it.ImageTags && it.ImageTags.Logo ? JF.image(it.Id, 'Logo', 400) : null),
              thumb: JF.image(it.Id, isEp ? 'Primary' : 'Backdrop', 640), backdrop: JF.image(isEp ? it.SeriesId : it.Id, 'Backdrop', 1280),
              overview: it.Overview, year: it.ProductionYear, jellyfinId: it.Id, rating: it.OfficialRating || null,
              progress: Math.round((it.UserData && it.UserData.PlayedPercentage) || 0),
              season: it.ParentIndexNumber, episode: it.IndexNumber,
              subtitle: isEp ? t('ep.code', { s: it.ParentIndexNumber, e: it.IndexNumber }) + ' · ' + it.Name : null
            };
          });
        });
      }).then(function (cards) {
        if (stale()) return;
        if (onlyType) cards = cards.filter(function (c) { return c.type === onlyType; });
        cards = cards.filter(kidsOk);
        self.keepRow(function () { self.resume = { id: 'resume', kind: 'resume', titleKey: 'row.continue', items: cards }; });
        // Not visible right now: redraw when it is, so the cards on screen always match the data.
        if (current === self && self.rows && !overlayOpen()) self.draw(); else if (self.rows) self.dirty = true;
      }).catch(function () { /* not fatal */ });
    },
    stripX: function (row, c) { return -Math.max(0, c - 1) * (row.kind === 'top10' ? 340 : 370); },
    draw: function () {
      this.dirty = false;
      var self = this, all = this.allRows();
      this.r = Math.max(0, Math.min(this.r, all.length - 1));
      var h = '<div class="billboard" id="billboard"></div><div class="rows"><div class="rows-inner" id="rowsInner" style="transform:translateY(' + this.ty + 'px)">';
      // Images load on demand (see loadNear): hundreds of decoded backdrops at once exhaust older TVs and none show.
      var lazy = function (html, ri, ci) { return ri < 4 && ci < 10 ? html : html.replace(' data-bg="', ' data-lz="').replace(' src="', ' data-lzsrc="'); };
      all.forEach(function (row, ri) {
        var cards = row.items.map(function (it, ci) { return lazy(row.kind === 'top10' ? topCard(it, ci) : landCard(it), ri, ci); }).join('');
        var c = ri === self.r ? self.c : (self.cols[row.id] || 0);
        h += '<div class="row' + (row.kind === 'top10' ? ' top10' : '') + '"><h2>' + esc(rowTitle(row)) + '</h2><div class="strip" style="transform:translateX(' + self.stripX(row, c) + 'px)">' + cards + '</div></div>';
      });
      this.el.innerHTML = h + '</div></div>';
      this.focus();
    },
    item: function () { var rows = this.allRows(); return rows[this.r] && rows[this.r].items[this.c]; },
    // Load images for the rows around the focus: this row up to 10 cards past the cursor, the 3 below and the one above.
    loadNear: function (rows) {
      var rowEls = this.el.querySelectorAll('.row'), self = this;
      for (var ri = Math.max(0, this.r - 1); ri <= Math.min(rows.length - 1, this.r + 3); ri++) {
        var upto = (ri === self.r ? self.c : (self.cols[rows[ri].id] || 0)) + 10;
        var cells = rowEls[ri].querySelectorAll('.strip > *');
        for (var ci = 0; ci < cells.length && ci <= upto; ci++) {
          var lz = cells[ci].querySelectorAll('[data-lz], [data-lzsrc]');
          var all = [cells[ci]].concat(Array.prototype.slice.call(lz));
          for (var n = 0; n < all.length; n++) {
            var e = all[n], u = e.getAttribute('data-lz'), src = e.getAttribute('data-lzsrc');
            if (u != null) { e.removeAttribute('data-lz'); if (u) e.style.backgroundImage = 'url("' + u + '")'; }
            if (src != null) { e.removeAttribute('data-lzsrc'); e.setAttribute('src', src); }
          }
        }
      }
    },
    focus: function () {
      if (this.dirty && this.el) return this.draw();
      var rows = this.allRows(); if (!rows.length) return;
      var inner = $('rowsInner'); if (!inner) return;
      this.r = Math.max(0, Math.min(this.r, rows.length - 1));
      this.c = Math.max(0, Math.min(this.c, rows[this.r].items.length - 1));
      var rowEls = this.el.querySelectorAll('.row');
      if (rowEls.length !== rows.length) return this.draw();   // the page on screen is not this data: redraw
      var prev = this.el.querySelectorAll('.focus'); for (var p = 0; p < prev.length; p++) prev[p].classList.remove('focus');
      var rowEl = this.el.querySelectorAll('.row')[this.r], strip = rowEl.querySelector('.strip');
      var top10 = rows[this.r].kind === 'top10';
      var cells = strip.querySelectorAll(top10 ? '.top' : '.card');
      if (focusArea === 'content' && cells[this.c]) {
        cells[this.c].classList.add('focus');
        if (top10) cells[this.c].querySelector('.card').classList.add('focus');
      }
      this.ty = -rowEl.offsetTop;
      inner.style.transform = 'translateY(' + this.ty + 'px)';
      strip.style.transform = 'translateX(' + this.stripX(rows[this.r], this.c) + 'px)';
      this.loadNear(rows);
      var it = this.item(); if (!it) return;
      setBackdrop(it.backdrop);
      var meta = [ratingPills(it.ratings || { tmdb: it.rating }), '<span>' + esc(it.year || '') + '</span>', '<span>' + typeLabel(it.type) + '</span>', statusPill(it.status)].join('');
      $('billboard').innerHTML = (it.jellyfinId ? '<div class="chip-new"><span class="sdot play" title="' + esc(t('badge.continue')) + '">' + icon('play') + '</span>' + esc(it.subtitle || '') + '</div>' : '') +
        titleArt(it) + '<div class="meta">' + meta + '</div><div class="overview">' + esc(it.overview || '') + '</div>';
    },
    key: function (k) {
      if (!this.rows) return k !== K.LEFT;   // still loading: only LEFT (to the menu) does anything
      var rows = this.allRows(); if (!rows.length) return false;
      var n = rows[this.r].items.length;
      if (k === K.LEFT) { if (this.c === 0) return false; this.c--; }
      else if (k === K.RIGHT) { if (this.c < n - 1) this.c++; }
      else if (k === K.UP || k === K.DOWN) {
        // each row keeps its own horizontal position (new rows start at the first card)
        var to = this.r + (k === K.UP ? -1 : 1);
        if (to < 0 || to >= rows.length) return true;
        this.cols[rows[this.r].id] = this.c;
        this.r = to; this.c = Math.min(this.cols[rows[to].id] || 0, rows[to].items.length - 1);
      }
      else if (k === K.ENTER) {
        var it = this.item();
        if (it && it.jellyfinId) play({ itemId: it.jellyfinId, title: it.title, logo: it.logo, backdrop: it.backdrop, type: it.type, tmdb: it.tmdb,
          season: it.season, episode: it.episode, subtitle: it.subtitle, rating: it.rating, resume: true });
        else openDetail(it);
        return true;
      }
      else return false;
      this.focus(); return true;
    },
    refreshStatus: function () { this.stale = true; },
    reloadDownloads: function () {   // a download finished or a title was added: fresh data without the loading screen
      var self = this; this.stale = false;
      api(path).then(function (d) {
        self.keepRow(function () { self.rows = d.rows; });
        if (current === self && !overlayOpen()) self.draw(); else self.dirty = true;
      }).catch(function () { self.stale = true; });
    }
  }; }
  var Home = Browse('/api/home', null, true), Shows = Browse('/api/browse/show', 'show'), Movies = Browse('/api/browse/movie', 'movie');
  var BROWSES = [Home, Shows, Movies];
  // Every 10 s, while the visible screen shows a downloading card: patch progress in place; when one
  // finishes (no longer in the queue) the screen reloads to show its new status.
  var DlWatch = {
    tick: function () {
      if (Player.active) return;
      var top = overlayOpen() ? stack[stack.length - 1] : current, root = overlayOpen() ? $('overlay') : $('screen');
      if (!top || !root || !root.querySelector('[data-dl]')) return;
      api('/api/progress').then(function (r) {
        var els = root.querySelectorAll('[data-dl]'), done = false;
        for (var i = 0; i < els.length; i++) {
          var dl = r.items[els[i].getAttribute('data-dl')];
          if (!dl) { done = true; continue; }
          var veil = els[i].querySelector('.dl-veil'), pct = els[i].querySelector('.dl-pct'), line = els[i].querySelector('.sc-s');
          if (veil) veil.style.width = (100 - dl.progress) + '%';
          if (pct) pct.textContent = dlLabel(dl);
          if (line) line.textContent = seasonDlLine(dl);
        }
        if (done && top.reloadDownloads) top.reloadDownloads();
      }).catch(function () {});
    }
  };
  setInterval(function () { DlWatch.tick(); }, 10000);
  var Discover = {   // fan-out helpers used across screens
    refreshStatus: function () { BROWSES.forEach(function (b) { b.refreshStatus(); }); },
    loadResume: function () { BROWSES.forEach(function (b) { b.loadResume(); }); }
  };

  // ── search ─────────────────────────────────────────────────────────────────
  var KEYS = 'abcdefghijklmnopqrstuvwxyz0123456789'.split('');
  var Search = {
    q: '', zone: 'kbd', kr: 0, kc: 0, items: [], ri: 0, timer: null, seq: 0,
    mount: function (el) { this.el = el; setBackdrop(''); this.draw(); },
    reset: function () { this.q = ''; this.items = []; this.ri = 0; this.zone = 'kbd'; },
    kbdRows: function () {
      var rows = []; for (var i = 0; i < KEYS.length; i += 9) rows.push(KEYS.slice(i, i + 9));
      rows.push(['space', 'delete', 'clear']); return rows;
    },
    draw: function () {
      var rows = this.kbdRows();
      var kb = rows.map(function (row, r) {
        return row.map(function (k, c) {
          return '<div class="key' + (k.length > 1 ? ' wide' : '') + '" data-r="' + r + '" data-c="' + c + '">' + esc(k.length > 1 ? t('key.' + k) : k) + '</div>';
        }).join('') + '<br>';
      }).join('');
      var res = this.items.length ? '<h3>' + t('search.results') + '</h3>' + this.items.map(landCard).join('')
        : '<div class="hint">' + esc(this.q.length < 2 ? t('search.hint') : t('search.none', { q: this.q })) + '</div>';
      this.el.innerHTML = '<div class="search"><div class="query">' + esc(this.q) + '<span class="caret"></span></div>' +
        '<div class="kbd">' + kb + '</div><div class="results"><div class="results-inner" id="resInner">' + res + '</div></div></div>';
      this.focus();
    },
    focus: function () {
      var f = this.el.querySelectorAll('.focus'); for (var i = 0; i < f.length; i++) f[i].classList.remove('focus');
      if (focusArea !== 'content') return;
      if (this.zone === 'kbd') {
        var key = this.el.querySelector('.key[data-r="' + this.kr + '"][data-c="' + this.kc + '"]'); if (key) key.classList.add('focus');
      } else {
        var cards = this.el.querySelectorAll('#resInner .card'), c = cards[this.ri];
        if (c) { c.classList.add('focus'); $('resInner').style.transform = 'translateY(' + (-Math.max(0, c.offsetTop - 300)) + 'px)'; }
        var it = this.items[this.ri]; if (it) setBackdrop(it.backdrop);
      }
    },
    type: function (k) {
      if (k === 'space') this.q += ' ';
      else if (k === 'delete') this.q = this.q.slice(0, -1);
      else if (k === 'clear') this.q = '';
      else this.q += k;
      this.draw();
      var self = this; clearTimeout(this.timer);
      this.timer = setTimeout(function () { self.run(); }, 450);
    },
    run: function () {
      var self = this, seq = ++this.seq, q = this.q.trim();
      if (q.length < 2) { this.items = []; this.draw(); return; }
      api('/api/search?q=' + encodeURIComponent(q)).then(function (d) {
        if (seq !== self.seq) return; self.items = d.items; self.ri = 0; if (current === self) self.draw();
      }).catch(function (e) { toast(e.message); });
    },
    key: function (k) {
      var rows = this.kbdRows();
      if (this.zone === 'kbd') {
        if (k === K.LEFT) { if (this.kc === 0) return false; this.kc--; }
        else if (k === K.RIGHT) {
          if (this.kc < rows[this.kr].length - 1) this.kc++;
          else if (this.items.length) { this.zone = 'res'; this.ri = 0; }
        }
        else if (k === K.UP) { if (this.kr > 0) { this.kr--; this.kc = Math.min(this.kc, rows[this.kr].length - 1); } }
        else if (k === K.DOWN) { if (this.kr < rows.length - 1) { this.kr++; this.kc = Math.min(this.kc, rows[this.kr].length - 1); } }
        else if (k === K.ENTER) { this.type(rows[this.kr][this.kc]); return true; }
        else if (k === K.BKSP) { this.type('delete'); return true; }
        else return false;
      } else {
        var per = 3, n = this.items.length;
        if (k === K.LEFT) { if (this.ri % per === 0) this.zone = 'kbd'; else this.ri--; }
        else if (k === K.RIGHT) { if (this.ri % per < per - 1 && this.ri < n - 1) this.ri++; }
        else if (k === K.UP) { if (this.ri >= per) this.ri -= per; }
        else if (k === K.DOWN) { if (this.ri + per < n) this.ri += per; }
        else if (k === K.ENTER) { openDetail(this.items[this.ri]); return true; }
        else return false;
      }
      this.focus(); return true;
    }
  };

  // ── list screens (Downloads, Coming up) ──────────────────────────────────────
  function ListScreen(opts) {
    return {
      i: 0, items: [], timer: null,
      mount: function (el) {
        this.el = el; var self = this;
        el.innerHTML = '<div class="page-title">' + esc(t(opts.titleKey)) + '</div><div class="page-sub" id="listSub"></div>' +
          '<div class="list"><div class="list-inner" id="listInner"><div class="spinner flush">' + t('common.loading') + '</div></div></div>';
        setBackdrop('');
        this.load();
        clearInterval(this.timer);
        if (opts.refreshMs) this.timer = setInterval(function () { if (current === self && !overlayOpen() && !Player.active) self.load(); }, opts.refreshMs);
      },
      unmount: function () { clearInterval(this.timer); },
      load: function () {
        var self = this;
        (opts.fetch ? opts.fetch() : api(opts.path)).then(function (d) {
          if (current !== self) return;
          var out = opts.build(d); self.items = out.items; self.i = Math.min(self.i, Math.max(0, self.items.length - 1));
          $('listInner').innerHTML = out.html || '<div class="spinner flush">' + esc(t(opts.emptyKey)) + '</div>';
          $('listSub').textContent = out.sub || '';
          if (d.errors && d.errors.length) toast(d.errors[0], 5000);
          self.focus();
        }).catch(function (e) { if (current === self) $('listInner').innerHTML = '<div class="spinner flush">' + esc(t('common.error', { msg: e.message })) + '</div>'; });
      },
      focus: function () {
        var lis = this.el.querySelectorAll('.li');
        for (var n = 0; n < lis.length; n++) lis[n].classList.toggle('focus', focusArea === 'content' && n === this.i);
        var el = lis[this.i]; if (el) $('listInner').style.transform = 'translateY(' + (-Math.max(0, el.offsetTop - 220)) + 'px)';
      },
      key: function (k) {
        if (k === K.UP) { if (this.i > 0) this.i--; }
        else if (k === K.DOWN) { if (this.i < this.items.length - 1) this.i++; }
        else if (k === K.ENTER) { if (opts.enter && this.items[this.i]) opts.enter(this.items[this.i], this); }
        else return false;
        this.focus(); return true;
      }
    };
  }

  // ── categories: the genres of the library's movies and shows ────────────────
  function genreName(g) { return I18n.has('genre.' + g.key) ? t('genre.' + g.key) : g.name; }
  function countLabel(n) { return t(n === 1 ? 'cat.count1' : 'cat.count', { n: I18n.num(n) }); }
  var CAT_COLS = 5;
  var Categories = {
    d: null, r: 0, c: 0, grid: [],
    reset: function () { this.d = null; this.r = 0; this.c = 0; this.grid = []; },
    mount: function (el) {
      this.el = el; setBackdrop('');
      if (this.d) this.draw();
      else el.innerHTML = '<div class="page-title">' + esc(t('nav.categories')) + '</div><div class="cat"><div class="spinner flush">' + esc(t('common.loading')) + '</div></div>';
      this.load();
    },
    load: function () {
      var self = this, gen = userGen;   // an answer for the previous profile is dropped
      api('/api/categories').then(function (d) { if (gen !== userGen) return; self.d = d; if (current === self && !overlayOpen()) self.draw(); })
        .catch(function (e) { if (current === self && !self.d) self.el.querySelector('.cat').innerHTML = '<div class="spinner flush">' + esc(t('common.error', { msg: e.message })) + '</div>'; });
    },
    draw: function () {
      var self = this, html = '';
      this.grid = [];
      ['movie', 'show'].forEach(function (type) {
        var list = self.d[type] || []; if (!list.length) return;
        html += '<h2 class="cat-h">' + esc(t(type === 'show' ? 'nav.shows' : 'nav.movies')) + '</h2><div class="cat-grid">';
        for (var i = 0; i < list.length; i += CAT_COLS) {
          var row = list.slice(i, i + CAT_COLS), r = self.grid.length;
          self.grid.push(row.map(function (g) { return { type: type, g: g }; }));
          html += row.map(function (g, c) {
            return '<div class="card cat-tile" data-k="' + r + ':' + c + '" data-bg="' + esc(g.image || '') + '"><div class="shade"></div>' +
              '<div class="cat-name">' + esc(genreName(g)) + '</div><div class="cat-count">' + esc(countLabel(g.count)) + '</div></div>';
          }).join('');
        }
        html += '</div>';
      });
      this.el.innerHTML = '<div class="page-title">' + esc(t('nav.categories')) + '</div><div class="cat"><div class="cat-inner" id="catInner">' +
        (html || '<div class="spinner flush">' + esc(t('cat.none')) + '</div>') + '</div></div>';
      this.focus();
    },
    focus: function () {
      if (!this.grid.length) return;
      this.r = Math.min(this.r, this.grid.length - 1); this.c = Math.min(this.c, this.grid[this.r].length - 1);
      var f = this.el.querySelectorAll('.cat-tile.focus'); for (var i = 0; i < f.length; i++) f[i].classList.remove('focus');
      var el = this.el.querySelector('[data-k="' + this.r + ':' + this.c + '"]'); if (!el) return;
      if (focusArea === 'content') el.classList.add('focus');
      $('catInner').style.transform = 'translateY(' + (-Math.max(0, el.offsetTop - 300)) + 'px)';
    },
    key: function (k) {
      if (!this.grid.length) return false;
      if (k === K.LEFT) { if (this.c === 0) return false; this.c--; }
      else if (k === K.RIGHT) { if (this.c < this.grid[this.r].length - 1) this.c++; }
      else if (k === K.UP) { if (this.r > 0) this.r--; }
      else if (k === K.DOWN) { if (this.r < this.grid.length - 1) this.r++; }
      else if (k === K.ENTER) { var x = this.grid[this.r][this.c]; pushOverlay(Genre(x.type, x.g)); return true; }
      else return false;
      this.focus(); return true;
    }
  };

  // One genre: the library's titles (recently added or best rated), or more from TMDB ("Discover").
  var GN_COLS = 4;
  function Genre(type, g) {
    var SORTS = ['recent', 'top'].concat(g.discover ? ['discover'] : []);
    return {
      si: 0, chip: 0, zone: 'grid', i: 0, items: [], page: 0, more: true, busy: false, seq: 0, started: false,
      mount: function (el) { this.el = el; this.draw(); if (!this.started) { this.started = true; this.loadMore(); } },
      reload: function (si) {
        this.si = si; this.items = []; this.page = 0; this.more = true; this.busy = false; this.i = 0; this.seq++;
        this.draw(); this.loadMore();
      },
      loadMore: function () {
        if (this.busy || !this.more) return;
        var self = this, seq = this.seq; this.busy = true; this.drawState();
        api('/api/category/' + type + '/' + encodeURIComponent(g.key) + '?sort=' + SORTS[this.si] + '&page=' + (this.page + 1)).then(function (d) {
          if (seq !== self.seq) return;
          var from = self.items.length;
          self.items = self.items.concat(d.items || []); self.page = d.page; self.more = !!d.more && (d.items || []).length > 0; self.busy = false;
          if (stack[stack.length - 1] !== self) return;
          $('gnGrid').insertAdjacentHTML('beforeend', self.items.slice(from).map(landCard).join(''));
          self.drawState(); self.focus();
        }).catch(function (e) {
          if (seq !== self.seq) return;
          self.busy = false; self.more = false; self.drawState(); toast(e.message, 5000);
        });
      },
      draw: function () {
        var self = this;
        var chips = SORTS.map(function (k, n) { return '<div class="btn small' + (n === self.si ? ' primary' : '') + '" data-chip="' + n + '">' + esc(t('cat.sort.' + k)) + '</div>'; }).join('');
        this.el.innerHTML = '<div class="backdrop dim" id="gnBg" data-bg="' + esc(g.image || '') + '"></div><div class="scrim"></div>' +
          '<div class="tp"><div class="tp-inner gn" id="gnInner"><div class="gn-head"><h1 class="logo-text">' + esc(genreName(g)) + '</h1>' +
          '<div class="meta"><span>' + esc(t(type === 'show' ? 'nav.shows' : 'nav.movies')) + '</span><span>' + esc(countLabel(g.count)) + '</span></div>' +
          '<div class="gn-chips">' + chips + '</div></div><div class="gn-grid" id="gnGrid">' + this.items.map(landCard).join('') + '</div>' +
          '<div class="gn-state" id="gnState"></div></div></div>';
        this.drawState(); this.focus();
      },
      drawState: function () {
        var el = $('gnState'); if (!el || stack[stack.length - 1] !== this) return;
        el.innerHTML = this.busy ? '<div class="ring"></div>' : !this.items.length ? '<div class="spinner flush">' + esc(t('cat.empty')) + '</div>' : '';
      },
      focus: function () {
        if (stack[stack.length - 1] !== this) return;
        var zone = this.items.length ? this.zone : 'chips';
        var f = this.el.querySelectorAll('.focus'); for (var n = 0; n < f.length; n++) f[n].classList.remove('focus');
        var inner = $('gnInner');
        if (zone === 'chips') {
          var b = this.el.querySelector('[data-chip="' + this.chip + '"]'); if (b) b.classList.add('focus');
          inner.style.transform = 'translateY(0)';
          return;
        }
        this.i = Math.min(this.i, this.items.length - 1);
        var c = $('gnGrid').children[this.i]; if (!c) return;
        c.classList.add('focus');
        inner.style.transform = 'translateY(' + (-Math.max(0, c.offsetTop - 420)) + 'px)';
        var it = this.items[this.i], bg = $('gnBg');
        if (it && it.backdrop && bg) { bg.style.backgroundImage = 'url("' + it.backdrop + '")'; bg.classList.add('on'); }
        if (this.more && this.i >= this.items.length - GN_COLS * 2) this.loadMore();
      },
      key: function (k) {
        var n = this.items.length;
        if (this.zone === 'grid' && !n) { this.zone = 'chips'; this.chip = this.si; }
        if (this.zone === 'chips') {
          if (k === K.LEFT) { if (this.chip > 0) this.chip--; }
          else if (k === K.RIGHT) { if (this.chip < SORTS.length - 1) this.chip++; }
          else if (k === K.DOWN) { if (n) this.zone = 'grid'; }
          else if (k === K.ENTER) { if (this.chip !== this.si) { this.reload(this.chip); this.zone = 'chips'; } else if (n) this.zone = 'grid'; }
          else return true;
          this.focus(); return true;
        }
        if (k === K.LEFT) { if (this.i % GN_COLS > 0) this.i--; }
        else if (k === K.RIGHT) { if (this.i % GN_COLS < GN_COLS - 1 && this.i < n - 1) this.i++; }
        else if (k === K.UP) { if (this.i >= GN_COLS) this.i -= GN_COLS; else { this.zone = 'chips'; this.chip = this.si; } }
        else if (k === K.DOWN) {
          if (this.i + GN_COLS < n) this.i += GN_COLS;
          else if (Math.floor(this.i / GN_COLS) < Math.floor((n - 1) / GN_COLS)) this.i = n - 1;
        }
        else if (k === K.ENTER) { openDetail(this.items[this.i]); return true; }
        else return true;
        this.focus(); return true;
      }
    };
  }

  // Sync = import finished downloads (Sonarr/Radarr), then make Jellyfin re-scan. Scopes:
  // 'movie' / 'show' scan just those Jellyfin libraries; 'all' runs the full library scan.
  var syncs = {};
  function syncState(scope) { return syncs[scope] || (syncs[scope] = { key: 'sync.' + scope, p: null, running: false, err: false, idle: true }); }
  var attentionCache = { at: 0, items: [] };
  function loadAttention(force) {
    if (!force && Date.now() - attentionCache.at < 15000) return Promise.resolve(attentionCache.items);
    return api('/api/sync/attention').then(function (r) { attentionCache = { at: Date.now(), items: r.items }; return r.items; })
      .catch(function () { return attentionCache.items; });
  }
  function syncLabel(scope) { var s = syncState(scope); return (s.running || s.idle ? '⟳  ' : s.err ? '✗  ' : '✓  ') + t(s.key, s.p || {}); }
  function syncError(s, e) {
    s.err = true;
    if (e.code === 'jf_admin' || e.code === 'jf_key_invalid') { s.key = e.code === 'jf_admin' ? 'dl.noAdmin' : 'dl.badKey'; s.p = null; } else { s.key = 'common.error'; s.p = { msg: e.message }; }
  }
  function pollUntil(check, onTick) {   // check() -> Promise<{ done, p }>
    return new Promise(function (resolve) {
      var tries = 0;
      (function poll() {
        check().then(function (r) {
          tries++;
          if (r && r.running) { onTick(r.p); setTimeout(poll, 2000); }
          else if (tries < 4) setTimeout(poll, 1500);   // the scan may take a moment to start
          else resolve();
        }).catch(function () { resolve(); });
      })();
    });
  }
  function scanScope(scope, onTick) {
    if (scope === 'all') {
      return JF.scanLibrary().then(function () {
        return pollUntil(function () { return JF.scanProgress().then(function (p) { return p && { running: p.running, p: p.percent }; }); }, onTick);
      });
    }
    var want = scope === 'movie' ? 'movies' : 'tvshows';
    return JF.libraries().then(function (libs) {
      var mine = libs.filter(function (l) { return l.type === want; });
      if (!mine.length) throw new Error(t('sync.noLib.' + scope));
      var ids = mine.map(function (l) { return l.id; });
      return Promise.all(ids.map(JF.scanFolder)).then(function () {
        return pollUntil(function () {
          return JF.libraries().then(function (all) {
            var act = all.filter(function (l) { return ids.indexOf(l.id) !== -1 && l.active; });
            return { running: act.length > 0, p: act.length ? Math.round(act.reduce(function (a, l) { return a + l.percent; }, 0) / act.length) : 100 };
          });
        }, onTick);
      });
    });
  }
  function runSync(scope, screen) {
    var s = syncState(scope);
    if (s.running) return;
    var redraw = function () { if (current === screen) screen.load(); };
    s.running = true; s.idle = false; s.err = false; s.key = 'dl.importing'; s.p = null; redraw();
    api('/api/sync', { scope: scope }).then(function () {
      if (!JF.signedIn()) { s.key = 'dl.syncNoJf'; return; }
      s.key = 'dl.scanStart'; redraw();
      return scanScope(scope, function (p) { s.key = 'dl.scanning'; s.p = { p: p }; redraw(); })
        .then(function () { s.key = 'sync.done.' + scope; s.p = { t: new Date().toTimeString().slice(0, 5) }; Discover.refreshStatus(); Discover.loadResume(); });
    }).catch(function (e) { syncError(s, e); })
      .then(function () { s.running = false; attentionCache.at = 0; redraw(); });
  }
  // One movie: Radarr import, then have Jellyfin re-read just that movie (FullRefresh re-probes the file
  // and its external subtitles). Done when its streams change, or after ~25 s with nothing new.
  function syncMovie(d, s, redraw) {
    if (s.running) return Promise.resolve();
    s.running = true; s.idle = false; s.err = false; s.key = 'dl.importing'; s.p = null; redraw();
    function sig(it) { return (it.MediaStreams || []).map(function (x) { return x.Type + x.Index + (x.Path || '') + (x.Language || ''); }).join('|') + '#' + (it.Path || ''); }
    return api('/api/sync', { scope: 'movie' }).then(function () {
      if (!JF.signedIn()) { s.key = 'dl.syncNoJf'; return; }
      s.key = 'dl.scanStart'; redraw();
      JF.forget('movie', d.tmdb);
      return JF.findByTmdb('movie', d.tmdb, d.originalTitle || d.title, d.year).then(function (hit) {
        if (hit) return hit;
        return scanScope('movie', function (p) { s.key = 'dl.scanning'; s.p = { p: p }; redraw(); }).then(function () {
          JF.forget('movie', d.tmdb);
          return JF.findByTmdb('movie', d.tmdb, d.originalTitle || d.title, d.year);
        }).then(function (h2) { if (!h2) throw new Error(t('pl.notInJf')); return { fresh: h2 }; });
      }).then(function (hit) {
        if (hit.fresh) return { changed: true };   // just discovered by the library scan
        return JF.item(hit.Id).then(function (before) {
          var was = sig(before), started = Date.now();
          s.key = 'sync.movieScan'; redraw();
          return JF.rescanItem(hit.Id).then(function () {
            return new Promise(function (resolve) {
              (function poll() {
                JF.item(hit.Id).then(function (it) {
                  if (sig(it) !== was) return resolve({ changed: true, item: it });
                  if (Date.now() - started > 25000) return resolve({ changed: false });
                  setTimeout(poll, 2500);
                }).catch(function () { resolve({ changed: false }); });
              })();
            });
          });
        });
      }).then(function (r) {
        var subs = r.item ? (r.item.MediaStreams || []).filter(function (x) { return x.Type === 'Subtitle'; }).length : null;
        var audio = r.item ? (r.item.MediaStreams || []).filter(function (x) { return x.Type === 'Audio'; }).length : null;
        s.key = r.changed ? (r.item ? 'sync.movieChanged' : 'sync.movieDone') : 'sync.movieSame';
        s.p = { t: new Date().toTimeString().slice(0, 5), a: audio, s: subs };
        Discover.loadResume();
      });
    }).catch(function (e) { syncError(s, e); })
      .then(function () { s.running = false; attentionCache.at = 0; redraw(); });
  }

  // One show (n = null) or one season: Sonarr import, then re-scan only that folder (or the TV
  // library if Jellyfin doesn't know the show yet) and wait until Jellyfin lists the downloaded episodes.
  function syncShow(d, n, expected, s, redraw) {
    if (s.running) return Promise.resolve();
    s.running = true; s.idle = false; s.err = false; s.key = 'dl.importing'; s.p = null; redraw();
    var series = null;
    function count() {
      if (n == null) return JF.episodes(series.Id).then(function (eps) { return eps.filter(function (e) { return e.LocationType !== 'Virtual'; }).length; });
      return JF.seasons(series.Id).then(function (ss) {
        var se = ss.filter(function (x) { return x.IndexNumber === Number(n); })[0];
        return se ? JF.seasonEpisodes(series.Id, se.Id).then(function (eps) { return eps.length; }) : 0;
      });
    }
    return api('/api/sync', { scope: 'show' }).then(function () {
      if (!JF.signedIn()) { s.key = 'dl.syncNoJf'; return; }
      s.key = 'dl.scanStart'; redraw();
      JF.forget('show', d.tmdb);
      return JF.findByTmdb('show', d.tmdb, d.originalTitle || d.title, d.year).then(function (hit) {
        series = hit;
        if (!series) {   // new series: Jellyfin has to discover its folder first
          return scanScope('show', function (p) { s.key = 'dl.scanning'; s.p = { p: p }; redraw(); }).then(function () {
            JF.forget('show', d.tmdb);
            return JF.findByTmdb('show', d.tmdb, d.originalTitle || d.title, d.year);
          }).then(function (h2) { series = h2; if (!series) throw new Error(t('pl.notInJf')); });
        }
        if (n == null) return JF.scanFolder(series.Id);
        return JF.seasons(series.Id).then(function (ss) {
          var se = ss.filter(function (x) { return x.IndexNumber === Number(n); })[0];
          return JF.scanFolder(se ? se.Id : series.Id);
        });
      }).then(function () {
        var started = Date.now();
        return new Promise(function (resolve) {
          (function poll() {
            count().then(function (have) {
              s.key = 'sync.seasonScan'; s.p = { have: have, total: expected }; redraw();
              if (have >= expected && Date.now() - started > 3000) return resolve(have);
              if (Date.now() - started > 90000) return resolve(have);
              setTimeout(poll, 2500);
            }).catch(function () { resolve(null); });
          })();
        });
      }).then(function (have) {
        var tm = new Date().toTimeString().slice(0, 5);
        if (have != null && have < expected) { s.err = true; s.key = 'sync.seasonPartial'; s.p = { have: have, total: expected }; }
        else { s.key = n == null ? 'sync.showDone' : 'sync.seasonDone'; s.p = { t: tm }; }
        Discover.loadResume();
      });
    }).catch(function (e) { syncError(s, e); })
      .then(function () { s.running = false; attentionCache.at = 0; redraw(); });
  }

  // ── Downloads: torrent client (Deluge) + Sonarr/Radarr queue + blocked imports ──
  var LIMITS = [-1, 1024, 5120, 10240, 25600];      // KiB/s, Deluge's unit
  function limitLabel(v) { return v > 0 ? (v >= 1024 ? I18n.num(v / 1024, v % 1024 ? 1 : 0) + ' MB/s' : v + ' KB/s') : '∞'; }
  function nextLimit(v) { var i = LIMITS.indexOf(v > 0 ? v : -1); return LIMITS[(i + 1) % LIMITS.length]; }
  var TSTATE = { Downloading: ['dl', '▼'], Seeding: ['seed', '▲'], Paused: ['paused', '❚❚'], Error: ['err', '!'], Checking: ['check', '⟳'],
                 Queued: ['queued', '⋯'], Allocating: ['check', '⟳'], Moving: ['check', '⇢'] };
  function speed(v) { return v > 0 ? bytes(v) + '/s' : '0 B/s'; }
  function tCls(s) { return (TSTATE[s] || ['queued'])[0]; }
  function tIcon(s) { return (TSTATE[s] || ['', '•'])[1]; }
  function tStateLabel(s) { return I18n.has('tor.state.' + s) ? t('tor.state.' + s) : s; }
  function duration(sec) {
    if (!sec || sec < 0) return '';
    var d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
    return d ? d + 'd ' + h + 'h' : h ? h + 'h ' + m + 'min' : m + ' min';
  }
  var DL_FILTERS = ['all', 'downloading', 'seeding', 'paused', 'error', 'queue', 'attention'];
  function inFilter(f, x) {
    if (f === 'all') return true;
    if (f === 'downloading') return x.state === 'Downloading' || x.state === 'Checking' || x.state === 'Allocating' || (x.state === 'Queued' && x.progress < 100);
    if (f === 'seeding') return x.state === 'Seeding' || (x.state === 'Queued' && x.progress >= 100);
    if (f === 'paused') return x.state === 'Paused';
    if (f === 'error') return x.state === 'Error' || !!x.message;
    return false;
  }

  var Downloads = {
    data: null, queue: [], attention: [], filter: 0, zone: 'list', top: 0, i: 0, timer: null, armed: null, error: null,
    mount: function (el) {
      this.el = el; var self = this; setBackdrop('');
      if (!this.data) el.innerHTML = '<div class="page-title">' + t('nav.downloads') + '</div><div class="loading-center"><div class="ring"></div></div>';
      else this.draw();
      this.load();
      clearInterval(this.timer);
      this.timer = setInterval(function () { if (current === self && !overlayOpen() && !Player.active) self.load(); }, 2500);
    },
    unmount: function () { clearInterval(this.timer); },
    load: function () {
      var self = this;
      Promise.all([api('/api/torrents').catch(function (e) { return { error: e.message, torrents: [], stats: {} }; }),
                   api('/api/downloads').catch(function () { return { queue: [] }; }), loadAttention()]).then(function (r) {
        self.data = r[0]; self.queue = r[1].queue || []; self.attention = r[2] || [];
        if (current === self && !overlayOpen()) self.draw();
      });
    },
    items: function () {
      var f = DL_FILTERS[this.filter];
      if (f === 'queue') return this.queue;
      if (f === 'attention') return this.attention;
      return ((this.data && this.data.torrents) || []).filter(function (x) { return inFilter(f, x); });
    },
    count: function (f) {
      if (f === 'queue') return this.queue.length;
      if (f === 'attention') return this.attention.length;
      return ((this.data && this.data.torrents) || []).filter(function (x) { return inFilter(f, x); }).length;
    },
    topButtons: function () {
      var st = (this.data && this.data.stats) || {};
      return [{ id: 'sync', scope: 'movie', label: syncLabel('movie'), cls: 'sync' }, { id: 'sync', scope: 'show', label: syncLabel('show'), cls: 'sync' },
              { id: 'sync', scope: 'all', label: syncLabel('all'), cls: 'sync' },
              this.data && this.data.paused ? { id: 'resumeAll', label: '▶  ' + t('tor.resumeAll') } : { id: 'pauseAll', label: '❚❚  ' + t('tor.pauseAll') },
              { id: 'limit', label: '↓  ' + t('tor.limit', { v: limitLabel(st.limitDown) }) }];
    },
    torrentRow: function (x) {
      var cls = tCls(x.state), bits = [tStateLabel(x.state), bytes(x.done) + ' / ' + bytes(x.size)];
      if (x.eta) bits.push(t('tor.eta', { t: duration(x.eta) }));
      bits.push(t('tor.seeds', { a: x.seeds || 0, b: x.seedsTotal > 0 ? x.seedsTotal : 0 }), t('tor.peers', { a: x.peers || 0, b: x.peersTotal > 0 ? x.peersTotal : 0 }),
                t('tor.ratio', { r: I18n.num(x.ratio > 0 ? x.ratio : 0, 2) }));
      if (x.label) bits.push(x.label);
      var speeds = (x.down ? '↓ ' + bytes(x.down) + '/s' : '') + (x.down && x.up ? '  ' : '') + (x.up ? '↑ ' + bytes(x.up) + '/s' : '');
      return '<div class="li tor"><div class="ticon ' + cls + '">' + tIcon(x.state) + '</div><div class="grow"><div class="t">' + esc(x.name) + '</div>' +
        '<div class="s">' + esc(bits.join(' · ')) + (x.message ? ' · <span class="rej">' + esc(x.message) + '</span>' : '') + '</div>' +
        '<div class="bar ' + cls + '"><i data-w="' + x.progress + '%"></i></div></div>' +
        '<div class="r"><b>' + I18n.num(x.progress, x.progress < 100 && x.progress % 1 ? 1 : 0) + '%</b><br><span class="spd">' + (speeds || '—') + '</span></div></div>';
    },
    queueRow: function (q) {
      var pct = q.size ? Math.round(100 * (1 - q.left / q.size)) : 0;
      var title = (q.title || '') + (q.season != null ? ' · ' + t('ep.code', { s: q.season, e: q.episode }) : '');
      return '<div class="li"><div class="grow"><div class="t">' + esc(title) + '</div><div class="s">' + esc(q.svc) + ' · ' + esc(q.status) +
        (q.messages && q.messages.length ? ' · ' + esc(q.messages[0]) : '') + '</div><div class="bar"><i data-w="' + pct + '%"></i></div></div>' +
        '<div class="r">' + pct + '%' + (q.timeleft ? '<br>' + esc(q.timeleft) : '') + '</div></div>';
    },
    attentionRow: function (a) {
      var name = (a.name || a.title) + (a.episodes > 1 ? ' · ' + t('dl.episodes', { n: a.episodes }) : '');
      var reason = a.reason !== 'other' && I18n.has('reason.' + a.reason) ? t('reason.' + a.reason) : a.raw;
      return '<div class="li attn"><div class="grow"><div class="t">⚠  ' + esc(name) + '</div><div class="s">' + esc(reason) + ' · ' + esc(a.title) + '</div></div>' +
        '<div class="r">' + esc(a.action ? t('action.' + a.action) : (a.svc === 'sonarr' ? 'Sonarr' : 'Radarr')) + '</div></div>';
    },
    draw: function () {
      var self = this, st = (this.data && this.data.stats) || {}, f = DL_FILTERS[this.filter], items = this.items();
      this.i = Math.min(this.i, Math.max(0, items.length - 1));
      var stats = this.data && !this.data.error
        ? '↓ ' + bytes(st.down) + '/s   ↑ ' + bytes(st.up) + '/s   ·   ' + t('tor.connections', { n: st.connections || 0 }) + '   ·   ' + t('tor.free', { s: bytes(st.freeSpace) })
        : (this.data && this.data.error ? t('common.error', { msg: this.data.error }) : '');
      var top = this.topButtons().map(function (b, n) {
        return '<div class="btn small' + (b.cls ? ' ' + b.cls : '') + (self.zone === 'top' && self.top === n ? ' focus' : '') + '">' + esc(b.label) + '</div>';
      }).join('');
      var chips = DL_FILTERS.map(function (k, n) {
        var c = self.count(k); if (k === 'attention' && !c) return '';
        return '<div class="chip' + (n === self.filter ? ' on' : '') + (self.zone === 'filters' && n === self.filter ? ' focus' : '') + (k === 'attention' ? ' warn' : '') + '">' +
          esc(t('tor.f.' + k)) + ' <small>' + c + '</small></div>';
      }).join('');
      var rows = items.map(function (x) {
        return f === 'queue' ? self.queueRow(x) : f === 'attention' ? self.attentionRow(x) : self.torrentRow(x);
      }).join('') || '<div class="spinner flush">' + t('tor.empty') + '</div>';
      this.el.innerHTML = '<div class="page-title">' + t('nav.downloads') + '</div><div class="page-sub">' + esc(stats) + '</div>' +
        '<div class="dl-top">' + top + '</div><div class="dl-chips">' + chips + '</div>' +
        '<div class="list dl-list"><div class="list-inner" id="listInner">' + rows + '</div></div>';
      var lis = this.el.querySelectorAll('.dl-list .li');
      if (this.zone === 'list' && focusArea === 'content' && lis[this.i]) lis[this.i].classList.add('focus');
      if (lis[this.i]) $('listInner').style.transform = 'translateY(' + (-Math.max(0, lis[this.i].offsetTop - 260)) + 'px)';
    },
    focus: function () { this.draw(); },
    visibleFilters: function () { var self = this; return DL_FILTERS.map(function (k, n) { return n; }).filter(function (n) { return DL_FILTERS[n] !== 'attention' || self.count('attention'); }); },
    runTop: function (b) {
      var self = this, st = (this.data && this.data.stats) || {};
      if (b.id === 'sync') return runSync(b.scope, this);
      var call = b.id === 'pauseAll' ? api('/api/torrents/session', { action: 'pause' })
        : b.id === 'resumeAll' ? api('/api/torrents/session', { action: 'resume' })
        : api('/api/torrents/session', { action: 'limit', down: nextLimit(st.limitDown) });
      call.then(function () { setTimeout(function () { self.load(); }, 600); }).catch(function (e) { toast(e.message, 6000); });
    },
    toggle: function (x) {
      var self = this;
      api('/api/torrent/' + x.hash + '/' + (x.state === 'Paused' ? 'resume' : 'pause'), {})
        .then(function () { toast(x.state === 'Paused' ? t('tor.resumed') : t('tor.paused'), 2500); setTimeout(function () { self.load(); }, 600); })
        .catch(function (e) { toast(e.message, 6000); });
    },
    key: function (k) {
      var items = this.items(), f = DL_FILTERS[this.filter], vis = this.visibleFilters(), pos = vis.indexOf(this.filter);
      if (this.zone === 'top') {
        if (k === K.LEFT) { if (this.top === 0) return false; this.top--; }
        else if (k === K.RIGHT) { if (this.top < this.topButtons().length - 1) this.top++; }
        else if (k === K.DOWN) this.zone = 'filters';
        else if (k === K.ENTER) { this.runTop(this.topButtons()[this.top]); return true; }
      } else if (this.zone === 'filters') {
        if (k === K.LEFT) { if (pos <= 0) return false; this.filter = vis[pos - 1]; this.i = 0; }
        else if (k === K.RIGHT) { if (pos < vis.length - 1) { this.filter = vis[pos + 1]; this.i = 0; } }
        else if (k === K.UP) this.zone = 'top';
        else if (k === K.DOWN) { if (items.length) this.zone = 'list'; }
      } else {
        var x = items[this.i];
        if (k === K.UP) { if (this.i > 0) this.i--; else this.zone = 'filters'; }
        else if (k === K.DOWN) { if (this.i < items.length - 1) this.i++; }
        else if (k === K.LEFT) return false;
        else if ((k === K.PLAYPAUSE || k === K.PLAY || k === K.PAUSE) && x && x.hash) { this.toggle(x); return true; }
        else if (k === K.ENTER && x) {
          if (x.hash) { pushOverlay(TorrentDetail(x.hash, x.name)); return true; }
          if (f === 'attention') { this.resolveAttention(x); return true; }
        }
      }
      this.draw(); return true;
    },
    resolveAttention: function (it) {
      var self = this;
      if (!it.action) return toast(t('dl.resolveIn', { svc: it.svc === 'sonarr' ? 'Sonarr' : 'Radarr', msg: it.raw }), 7000);
      if (this.armed !== it.downloadId) { this.armed = it.downloadId; return toast(t('common.pressOkAgain', { what: t('action.' + it.action).toLowerCase() }), 5000); }
      this.armed = null; toast(t('dl.resolving'), 4000);
      api('/api/sync/resolve', { svc: it.svc, action: it.action, queueIds: it.queueIds, downloadId: it.downloadId, movieId: it.movieId, seriesId: it.seriesId })
        .then(function () { toast(t('dl.done.' + it.action), 5000); attentionCache.at = 0; setTimeout(function () { self.load(); }, 3000); })
        .catch(function (e) { toast(e.message, 7000); });
    }
  };

  // Torrent detail: stats, actions, files and peers. Refreshes every 2 s while open.
  function TorrentDetail(hash, name) {
    return {
      d: null, zone: 'act', a: 0, tab: 0, li: 0, armed: null, timer: null,
      mount: function (el) {
        this.el = el; var self = this;
        if (!this.d) el.innerHTML = '<div class="page-title tor-title">' + esc(name) + '</div><div class="loading-center"><div class="ring"></div></div>';
        else this.draw();
        this.load();
        clearInterval(this.timer);
        this.timer = setInterval(function () { if (stack[stack.length - 1] === self) self.load(); }, 2000);
      },
      unmount: function () { clearInterval(this.timer); },
      load: function () {
        var self = this;
        api('/api/torrent/' + hash).then(function (d) { self.d = d; if (stack[stack.length - 1] === self) self.draw(); })
          .catch(function (e) { toast(e.message, 5000); });
      },
      actions: function () {
        var d = this.d;
        return [d.state === 'Paused' ? { id: 'resume', label: '▶  ' + t('tor.resume') } : { id: 'pause', label: '❚❚  ' + t('tor.pause') },
          { id: 'recheck', label: '⟳  ' + t('tor.recheck') }, { id: 'reannounce', label: '↻  ' + t('tor.reannounce') },
          { id: 'top', label: '⤒  ' + t('tor.top') }, { id: 'limit', label: '↓  ' + t('tor.limit', { v: limitLabel(d.limitDown) }) }]
          .concat(d.import && d.import.tmdb ? [{ id: 'open', label: '→  ' + t(d.import.type === 'show' ? 'tor.openShow' : 'tor.openMovie') }] : [])
          .concat([{ id: 'remove', label: t('tor.remove'), danger: true }, { id: 'removeData', label: t('tor.removeData'), danger: true }]);
      },
      list: function () { return this.tab === 0 ? this.d.files : this.d.peerList; },
      // Imported by Sonarr/Radarr? Their library copy is separate, so only then is "Remove + files" harmless.
      importBox: function () {
        var im = this.d.import; if (!im || im.state === 'unknown') return '';
        var svc = im.svc === 'sonarr' ? 'Sonarr' : 'Radarr', what = im.title || '';
        if (im.type === 'show' && im.seasons && im.seasons.length) what += ' · ' + im.seasons.map(function (n) { return t('title.season', { n: n }); }).join(', ');
        var line, cls;
        if (im.state === 'imported') {
          cls = 'ok'; line = '✓  ' + t('tor.imp.imported', { svc: svc }) + (im.type === 'show' ? ' · ' + t('tor.imp.eps', { a: im.imported, b: im.expected }) : '') +
            (im.date ? ' · ' + fmtDate(im.date) : '');
        } else if (im.state === 'partial') {
          cls = 'warn'; line = '⚠  ' + t('tor.imp.partial', { svc: svc, a: im.imported, b: im.expected });
        } else if (im.state === 'pending') {
          cls = 'warn'; line = '⏳  ' + t(this.d.progress >= 100 ? 'tor.imp.pending' : 'tor.imp.downloading', { svc: svc });
        } else { cls = 'warn'; line = t('tor.imp.none'); }
        var hint = im.state === 'imported' ? t('tor.imp.safe') : t('tor.imp.unsafe');
        return '<div class="imp-box ' + cls + '"><div class="imp-t">' + esc(line) + '</div>' + (what && im.state !== 'none' ? '<div class="imp-s">' + esc(what) + '</div>' : '') +
          '<div class="imp-s">' + esc(hint) + '</div></div>';
      },
      draw: function () {
        var d = this.d, self = this, cls = tCls(d.state);
        var facts = [
          [t('tor.size'), bytes(d.size)], [t('tor.done'), bytes(d.done) + ' (' + I18n.num(d.progress, 1) + '%)'],
          [t('tor.speed'), '↓ ' + speed(d.down) + '   ↑ ' + speed(d.up)], [t('tor.etaL'), d.eta ? duration(d.eta) : '—'],
          [t('tor.seedsL'), (d.seeds || 0) + ' (' + Math.max(0, d.seedsTotal || 0) + ')'], [t('tor.peersL'), (d.peers || 0) + ' (' + Math.max(0, d.peersTotal || 0) + ')'],
          [t('tor.uploaded'), bytes(d.uploaded)], [t('tor.ratioL'), I18n.num(d.ratio > 0 ? d.ratio : 0, 2)],
          [t('tor.seedTime'), duration(d.seedingTime) || '—'], [t('tor.added'), d.added ? fmtDate(new Date(d.added * 1000).toISOString()) : '—'],
          [t('tor.tracker'), d.tracker || '—'], [t('tor.queue'), d.queue >= 0 ? '#' + (d.queue + 1) : '—']
        ];
        var acts = this.actions().map(function (b, n) {
          return '<div class="btn small' + (b.danger ? ' danger' : '') + (self.zone === 'act' && n === self.a ? ' focus' : '') + '">' + esc(b.label) + '</div>';
        }).join('');
        var tabs = [t('tor.files', { n: d.files.length }), t('tor.peerList', { n: d.peerList.length })].map(function (l, n) {
          return '<div class="chip' + (n === self.tab ? ' on' : '') + (self.zone === 'tab' && n === self.tab ? ' focus' : '') + '">' + esc(l) + '</div>';
        }).join('');
        var rows = this.tab === 0
          ? d.files.map(function (f) {
              return '<div class="li slim' + (f.skipped ? ' dim' : '') + '"><div class="grow"><div class="t">' + esc(f.path.split('/').pop()) + '</div>' +
                '<div class="bar ' + cls + '"><i data-w="' + f.progress + '%"></i></div></div><div class="r">' + bytes(f.size) + '<br>' + I18n.num(f.progress, 0) + '%</div></div>';
            }).join('')
          : d.peerList.map(function (p) {
              return '<div class="li slim"><div class="grow"><div class="t">' + esc((p.country ? p.country + ' · ' : '') + (p.client || '?')) + (p.seed ? ' · seed' : '') + '</div>' +
                '<div class="bar ' + cls + '"><i data-w="' + p.progress + '%"></i></div></div><div class="r">↓ ' + speed(p.down) + '<br>↑ ' + speed(p.up) + '</div></div>';
            }).join('');
        this.el.innerHTML = '<div class="page-title tor-title">' + esc(d.name) + '</div>' +
          '<div class="page-sub"><span class="ticon inline ' + cls + '">' + tIcon(d.state) + '</span> ' + esc(tStateLabel(d.state)) + (d.label ? ' · ' + esc(d.label) : '') +
          (d.message ? ' · <span class="rej">' + esc(d.message) + '</span>' : '') + '</div>' +
          '<div class="tor-wrap"><div class="tor-left"><div class="bar big ' + cls + '"><i data-w="' + d.progress + '%"></i></div>' + this.importBox() + '<div class="tor-facts">' +
          facts.map(function (f) { return '<div class="fact"><b>' + esc(f[0]) + '</b><span>' + esc(f[1]) + '</span></div>'; }).join('') + '</div>' +
          '<div class="tor-acts">' + acts + '</div></div>' +
          '<div class="tor-right"><div class="dl-chips">' + tabs + '</div><div class="tor-list"><div class="list-inner" id="torInner">' +
          (rows || '<div class="hint">' + t('tor.none') + '</div>') + '</div></div></div></div>';
        var lis = this.el.querySelectorAll('.tor-list .li');
        if (this.zone === 'list' && lis[this.li]) { lis[this.li].classList.add('focus'); $('torInner').style.transform = 'translateY(' + (-Math.max(0, lis[this.li].offsetTop - 300)) + 'px)'; }
      },
      key: function (k) {
        if (!this.d) return true;
        var acts = this.actions(), n = this.list().length;
        if (this.zone === 'act') {
          if (k === K.LEFT) { if (this.a > 0) this.a--; }
          else if (k === K.RIGHT) { if (this.a < acts.length - 1) this.a++; else this.zone = 'tab'; }
          else if (k === K.ENTER) { this.run(acts[this.a]); return true; }
          else if (k === K.PLAYPAUSE || k === K.PLAY || k === K.PAUSE) { this.run(acts[0]); return true; }
        } else if (this.zone === 'tab') {
          if (k === K.LEFT) { if (this.tab > 0) this.tab--; else this.zone = 'act'; }
          else if (k === K.RIGHT) { if (this.tab < 1) this.tab++; }
          else if (k === K.DOWN) { if (n) { this.zone = 'list'; this.li = 0; } }
          this.li = 0;
        } else {
          if (k === K.UP) { if (this.li > 0) this.li--; else this.zone = 'tab'; }
          else if (k === K.DOWN) { if (this.li < n - 1) this.li++; }
          else if (k === K.LEFT) this.zone = 'act';
        }
        this.draw(); return true;
      },
      run: function (b) {
        var self = this, d = this.d;
        if (b.id === 'open') { this.armed = null; return openDetail({ type: d.import.type, tmdb: d.import.tmdb, title: d.import.title }); }
        if (b.danger) {
          // Deleting files that Sonarr/Radarr haven't imported loses the download: one more confirmation.
          var risky = b.id === 'removeData' && !(d.import && d.import.state === 'imported');
          if (this.armed !== b.id) { this.armed = b.id; this.presses = 1; return toast(t('common.pressOkAgain', { what: b.label.toLowerCase() }), 5000); }
          this.presses++;
          if (risky && this.presses < 3) return toast(t('tor.imp.confirm'), 8000);
          this.armed = null;
          return api('/api/torrent/' + hash + '/remove', { withData: b.id === 'removeData', force: risky }).then(function () {
            toast(t('tor.removed'), 4000); popOverlay(); Downloads.load();
          }).catch(function (e) { toast(e.code === 'not_imported' ? t('tor.imp.blocked') : e.message, 7000); });
        }
        this.armed = null;
        var body = b.id === 'limit' ? { down: nextLimit(d.limitDown) } : {};
        api('/api/torrent/' + hash + '/' + b.id, body).then(function () {
          toast(t('tor.done.' + b.id), 2500); setTimeout(function () { self.load(); }, 500);
        }).catch(function (e) { toast(e.message, 6000); });
      }
    };
  }

  var Upcoming = ListScreen({
    titleKey: 'nav.upcoming', path: '/api/upcoming', emptyKey: 'up.empty',
    build: function (d) {
      var h = '', last = '';
      d.items.forEach(function (x) {
        var dt = new Date(x.date), day = t('week.' + dt.getDay()) + ', ' + dt.getDate() + '/' + (dt.getMonth() + 1);
        if (day !== last) { h += '<div class="section-title">' + esc(day) + '</div>'; last = day; }
        var sub = x.type === 'show' ? t('ep.code', { s: x.season, e: x.episode }) + ' · ' + (x.episodeTitle || '') : t('up.release.' + x.release);
        h += '<div class="li"><div class="thumb" data-bg="' + esc(x.poster || '') + '"></div><div class="grow"><div class="t">' + esc(x.title) +
          '</div><div class="s">' + esc(sub) + '</div></div><div class="r">' + esc(x.hasFile ? t('up.done') : (x.type === 'show' ? t('up.episode') : t('common.movie'))) + '</div></div>';
      });
      return { items: d.items, html: h, sub: t('up.count', { n: d.items.length }) };
    },
    enter: function (x) { if (x.tmdb) openDetail({ type: x.type, tmdb: x.tmdb, title: x.title }); }
  });

  // ── settings ───────────────────────────────────────────────────────────────
  var SECTIONS = ['app', 'jellyfin', 'tmdb', 'trakt', 'omdb', 'sonarr', 'radarr', 'prowlarr', 'bazarr', 'deluge', 'prefs', 'security'];
  var CYCLE = {
    'prefs.metadataLanguage': ['en-US', 'pt-BR', 'pt-PT', 'es-ES', 'es-MX', 'fr-FR', 'de-DE', 'it-IT', 'ja-JP'],
    'prefs.region': ['US', 'BR', 'PT', 'GB', 'ES', 'MX', 'FR', 'DE', 'IT', 'CA', 'AU']
  };
  function secs() { return kidsMode ? ['app'] : SECTIONS; }
  var Settings = {
    s: null, status: {}, options: { sonarrProfiles: [], radarrProfiles: [] }, sec: 0, f: 0, zone: 'sec',
    mount: function (el) {
      this.el = el; setBackdrop('');
      el.innerHTML = '<div class="page-title">' + t('set.title') + '</div><div class="loading-center"><div class="ring"></div></div>';
      this.load();
    },
    load: function () {
      var self = this;
      this.loadMe();
      if (kidsMode) { this.sec = 0; this.s = {}; this.status = {}; return this.draw(); }
      api('/api/settings').then(function (r) {
        self.s = r.settings; self.draw(); self.test();
        api('/api/settings/options').then(function (o) { self.options = o; }).catch(function () {});
      }).catch(function (e) {
        if (e.code === 'pin_required') {
          return ask({ title: t('set.pin'), numeric: true, secret: true, onDone: function (pin) { U.pin = pin; self.load(); } });
        }
        self.el.innerHTML = '<div class="page-title">' + t('set.title') + '</div><div class="spinner">' + esc(t('common.error', { msg: e.message })) + '</div>';
      });
    },
    me: null,
    loadMe: function () {
      var self = this; this.me = null;
      if (!JF.signedIn()) return;
      api('/api/profile/me').then(function (m) { self.me = m; if (current === self && !overlayOpen()) self.draw(); }).catch(function () {});
    },
    test: function () {
      var self = this;
      api('/api/settings/status').then(function (r) { self.status = r.services; if (current === self && !overlayOpen()) self.draw(); }).catch(function () {});
    },
    fields: function (sec) {
      if (sec === 'app') {
        return [{ id: 'lang', label: t('set.language'), value: (I18n.langs.filter(function (l) { return l[0] === I18n.lang(); })[0] || [])[1] },
                kidsMode ? null : { id: 'server', label: t('set.server'), value: U.API },
                { id: 'profile', label: t('nav.profile'), value: JF.current() ? JF.current().userName : '—' },
                { id: 'pfPin', label: t('pf.pin'), value: !this.me ? '—' : this.me.kids ? t('pf.kidsNoPin') : this.me.locked ? t('set.secretOn') : t('set.secretEmpty') },
                { id: 'pfKids', label: t('pf.kids'), value: !this.me ? '—' : this.me.kids ? t('pf.yes') : t('pf.no') },
                { id: 'signout', label: t('profile.signout'), value: '' },
                { id: 'about', label: t('set.about'), value: t('set.version', { v: publicCfg ? publicCfg.version : '' }) }].filter(Boolean);
      }
      var f = this.s[sec];
      return Object.keys(f).map(function (k) {
        var v = f[k];
        var shown = v && typeof v === 'object' && v.secret ? (v.set ? (v.hint ? t('set.secretSet', { h: v.hint }) : t('set.secretOn')) : t('set.secretEmpty'))
          : (v || (k === 'qualityProfile' ? t('set.auto') : t('set.empty')));
        return { id: k, label: t('field.' + k), value: shown, secret: !!(v && v.secret), raw: v };
      });
    },
    statusDot: function (sec) { var st = this.status[sec]; return st ? '<span class="sdot ' + st.state + '"></span>' : ''; },
    draw: function () {
      if (!this.s) return;
      var self = this, sec = secs()[this.sec], fields = this.fields(sec), st = this.status[sec];
      var left = secs().map(function (s, i) {
        return '<div class="set-sec' + (i === self.sec ? (self.zone === 'sec' ? ' focus' : ' sel') : '') + '">' + self.statusDot(s) +
          esc(s === 'app' ? t('set.app') : t('sec.' + s)) + '</div>';
      }).join('');
      var head = sec !== 'app' && st ? '<div class="set-status ' + st.state + '">' + esc(t('set.status.' + st.state)) +
        (st.version ? ' · v' + esc(st.version) : '') + (st.name ? ' · ' + esc(st.name) : '') + (st.message ? ' · ' + esc(st.message) : '') + '</div>' : '';
      var right = '<div class="set-h">' + esc(sec === 'app' ? t('set.app') : t('sec.' + sec)) + '</div>' + head +
        fields.map(function (f, i) {
          return '<div class="set-field' + (self.zone === 'field' && i === self.f ? ' focus' : '') + '"><span class="k">' + esc(f.label) + '</span><span class="v">' + esc(f.value) + '</span></div>';
        }).join('') + (sec !== 'app' ? '<div class="set-field test' + (self.zone === 'field' && self.f === fields.length ? ' focus' : '') + '"><span class="k">⟳  ' + t('set.test') + '</span></div>' : '');
      this.el.innerHTML = '<div class="page-title">' + t('set.title') + '</div><div class="page-sub">' + esc(t('set.web', { url: U.API + '/settings' })) + '</div>' +
        '<div class="set-wrap"><div class="set-left">' + left + '</div><div class="set-right">' + right + '</div></div>';
    },
    focus: function () { this.draw(); },
    // Profile PIN / kids flag of the signed-in profile. Changing a PIN asks the current one; leaving kids asks an adult PIN.
    editProfile: function (id) {
      var self = this, me = this.me, name = JF.current() ? JF.current().userName : '';
      if (!me) return;
      var send = function (patch, msg) {
        api('/api/profile/me', patch, 'PUT').then(function (m) { self.me = m; toast(msg(m), 4000); loadProfilesInfo(); if (patch.kids != null) onSignedIn(false); else self.draw(); }).catch(pinError);
      };
      var withCurrent = function (then) {
        if (!me.locked) return then('');
        ask({ title: t('pf.current', { name: name }), numeric: true, secret: true, onDone: then });
      };
      if (id === 'pfPin') {
        if (me.kids) return toast(t('pf.kidsNoPin'), 4000);
        return withCurrent(function (cur) {
          ask({ title: t('pf.new', { name: name }), hint: t('pf.newHint'), numeric: true, secret: true, onDone: function (pin) {
            if (pin && !/^\d{4}$/.test(pin)) return toast(t('parental.format'), 4000);
            send({ pin: pin, currentPin: cur }, function (m) { if (m.locked) unlockedId = m.id; return t(m.locked ? 'pf.pinSet' : 'pf.pinCleared'); });
          } });
        });
      }
      if (!me.kids) return withCurrent(function (cur) { send({ kids: true, currentPin: cur }, function () { return t('pf.kidsOn'); }); });
      if (!me.adultsLocked) return send({ kids: false }, function () { return t('pf.kidsOff'); });
      ask({ title: t('pf.adult'), hint: t('pf.adultHint'), numeric: true, secret: true, onDone: function (pin) {
        send({ kids: false, adultPin: pin }, function () { return t('pf.kidsOff'); });
      } });
    },
    save: function (sec, field, value) {
      var self = this, patch = {}; patch[sec] = {}; patch[sec][field] = value;
      api('/api/settings', patch, 'PUT').then(function (r) {
        self.s = r.settings; toast(t('set.saved'), 2500); self.draw(); self.test();
        if (sec === 'jellyfin' || sec === 'prefs' || sec === 'security') refreshPublic();
        if (sec === 'prefs' || sec === 'tmdb' || sec === 'trakt') Discover.refreshStatus();
      }).catch(function (e) {
        if (e.code === 'pin_required') {
          return ask({ title: t('set.pin'), numeric: true, secret: true,
                       onDone: function (pin) { U.pin = pin; self.save(sec, field, value); } });
        }
        toast(e.message, 6000);
      });
    },
    edit: function (f) {
      var self = this, sec = secs()[this.sec];
      if (sec === 'app') {
        if (f.id === 'lang') {
          var i = I18n.langs.map(function (l) { return l[0]; }).indexOf(I18n.lang());
          I18n.set(I18n.langs[(i + 1) % I18n.langs.length][0]); paintRailLabels(); Discover.refreshStatus(); return this.draw();
        }
        if (f.id === 'server') return ask({ title: t('set.server'), value: U.API, onDone: function (v) { U.setServer(/^https?:\/\//.test(v) ? v : 'http://' + v); boot(); } });
        if (f.id === 'profile') return pushOverlay(Profiles(function () { self.loadMe(); self.draw(); }, true));
        if (f.id === 'pfPin' || f.id === 'pfKids') return this.editProfile(f.id);
        if (f.id === 'signout') { JF.signOut(); unlockedId = null; this.me = null; paintAvatar(); return pushOverlay(Profiles(function () { self.loadMe(); self.draw(); }, false)); }
        return;
      }
      var key = sec + '.' + f.id;
      if (CYCLE[key]) {
        var list = CYCLE[key];
        return this.save(sec, f.id, list[(list.indexOf(f.raw) + 1) % list.length]);
      }
      if (f.id === 'qualityProfile') {
        var opts = [''].concat(sec === 'sonarr' ? this.options.sonarrProfiles : this.options.radarrProfiles);
        return this.save(sec, f.id, opts[(opts.indexOf(f.raw || '') + 1) % opts.length]);
      }
      ask({ title: t('sec.' + sec) + ' · ' + f.label, value: f.secret ? '' : (f.raw || (f.id === 'url' ? 'http://' : '')), secret: f.secret,
            numeric: f.id === 'pin',
            onDone: function (v) { self.save(sec, f.id, v); } });
    },
    key: function (k) {
      if (!this.s) return k !== K.LEFT;
      var fields = this.fields(secs()[this.sec]), max = fields.length + (secs()[this.sec] === 'app' ? -1 : 0);
      if (this.zone === 'sec') {
        if (k === K.UP) this.sec = Math.max(0, this.sec - 1);
        else if (k === K.DOWN) this.sec = Math.min(secs().length - 1, this.sec + 1);
        else if (k === K.RIGHT || k === K.ENTER) { this.zone = 'field'; this.f = 0; }
        else if (k === K.LEFT) return false;
      } else {
        if (k === K.UP) this.f = Math.max(0, this.f - 1);
        else if (k === K.DOWN) this.f = Math.min(max, this.f + 1);
        else if (k === K.LEFT) this.zone = 'sec';
        else if (k === K.ENTER) {
          if (this.f === fields.length) { toast(t('set.testing'), 2000); this.test(); return true; }
          this.edit(fields[this.f]); return true;
        }
      }
      this.draw(); return true;
    }
  };

  // ── overlays ───────────────────────────────────────────────────────────────
  var stack = [];
  function overlayOpen() { return stack.length > 0; }
  function pushOverlay(o) { stack.push(o); $('overlay').classList.remove('hidden'); o.mount($('overlay')); }
  function popOverlay() {
    var o = stack.pop(); if (o && o.unmount) o.unmount();
    if (stack.length) stack[stack.length - 1].mount($('overlay'));
    else { $('overlay').classList.add('hidden'); $('overlay').innerHTML = ''; backToScreen(); }
  }
  function backToScreen() {
    resetScroll();
    if (current && current.reshow) current.reshow(); else if (current && current.focus) current.focus();
  }
  // Slide a horizontal strip so its item #idx has `lead` items before it on screen. Positions come from the
  // items themselves (any width, any margin), so the strip never drifts or jumps back.
  function stripTo(strip, idx, lead) {
    if (!strip) return;
    var items = strip.children, anchor = items[Math.max(0, idx - lead)];
    var x = anchor ? anchor.offsetLeft - items[0].offsetLeft : 0;
    strip.style.transform = 'translateX(' + (-x) + 'px)';
  }
  function openDetail(card) { if (card && card.tmdb) pushOverlay(Detail(card)); }

  // Trailer: the Cinema server downloads it (yt-dlp) and Cinema's own player plays it.
  // If YouTube blocks the download, OK opens it in the TV's YouTube app instead.
  function tvIp() {
    return new Promise(function (resolve) {
      try {
        tizen.systeminfo.getPropertyValue('NETWORK', function (n) {
          var kind = n && n.networkType === 'ETHERNET' ? 'ETHERNET_NETWORK' : 'WIFI_NETWORK';
          tizen.systeminfo.getPropertyValue(kind, function (w) { resolve(w && w.ipAddress); }, function () { resolve(null); });
        }, function () { resolve(null); });
      } catch (e) { resolve(null); }
    });
  }
  function Trailer(d) {
    var id = d.trailerYouTubeId, timer = null;
    return {
      st: { state: 'starting', progress: 0 },
      mount: function (el) {
        this.el = el; var self = this;
        this.draw();
        api('/api/trailer/prepare', { id: id }).then(function (st) { self.update(st); }).catch(function (e) { self.update({ state: 'error', error: e.message }); });
        clearInterval(timer);
        timer = setInterval(function () { api('/api/trailer/status/' + id).then(function (st) { self.update(st); }).catch(function () {}); }, 800);
      },
      unmount: function () { clearInterval(timer); },
      update: function (st) {
        if (stack[stack.length - 1] !== this) return;   // already left (or already playing)
        this.st = st;
        if (st.state === 'ready') {
          clearInterval(timer); popOverlay();
          Player.open({ stream: { url: U.API + st.url, subs: st.subs || [], subsBase: '/api/trailer/' + id + '/subs/' },
                        title: d.title, logo: d.logo, backdrop: d.backdrop, type: d.type, tmdb: d.tmdb,
                        subtitle: d.trailerName || t('title.trailer') }, afterPlayer);
          return;
        }
        if (st.state === 'error') clearInterval(timer);
        if (stack[stack.length - 1] === this) this.draw();
      },
      draw: function () {
        var st = this.st, err = st.state === 'error';
        this.el.innerHTML = '<div class="backdrop dim" data-bg="' + esc(d.backdrop || '') + '"></div><div class="scrim"></div><div class="loading-center trailer-prep">' +
          titleArt(d) + '<div class="tp-label">' + esc(err ? t('yt.failed', { msg: st.error || '' }) : t('yt.preparing', { p: st.progress || 0 })) + '</div>' +
          (err ? '<div class="btn primary focus">' + t('yt.openApp') + '</div>' : '<div class="bar big"><i data-w="' + (st.progress || 0) + '%"></i></div>') + '</div>';
      },
      key: function (k) {
        if (k === K.ENTER && this.st.state === 'error') {
          toast(t('yt.opening'), 4000);
          tvIp().then(function (ip) { return api('/api/trailer/youtube', { id: id, tvIp: ip }); }).catch(function (e) { toast(e.message, 6000); });
        }
        return true;
      }
    };
  }

  // Title page: hero + seasons + cast + "More like this" + details.
  function Detail(card) {
    return {
      d: null, jf: null, sec: 0, idx: [0, 0, 0, 0, 0], busy: false,
      sync: { key: card.type === 'movie' ? 'sync.film' : 'sync.series', p: null, running: false, err: false, idle: true },
      mount: function (el) {
        this.el = el; var self = this;
        if (this.d) return this.draw();
        el.innerHTML = '<div class="backdrop dim" data-bg="' + esc(card.backdrop || '') + '"></div><div class="scrim"></div>' + loadingHtml(card);
        api('/api/item/' + card.type + '/' + card.tmdb).then(function (d) {
          self.d = d; if (stack[stack.length - 1] === self) self.draw();
          self.loadJellyfin();
        }).catch(function (e) { toast(e.message); });
      },
      refresh: function () { this.loadJellyfin(); if (this.d) this.draw(); },
      reloadDownloads: function () {
        var self = this, d = this.d; if (!d) return;
        api('/api/item/' + d.type + '/' + d.tmdb).then(function (nd) {
          self.d = nd; if (stack[stack.length - 1] === self) self.draw(); self.loadJellyfin();
        }).catch(function () {});
      },
      // What "▶ Watch" plays: the movie, or the next-up episode (with resume position) for series.
      loadJellyfin: function () {
        var self = this, d = this.d;
        if (!d || !JF.signedIn() || d.status === 'missing') return;
        JF.findByTmdb(d.type, d.tmdb, d.originalTitle || d.title, d.year).then(function (it) {
          if (!it) return null;
          if (d.type === 'movie') {
            var ud = it.UserData || {};
            return { item: it, label: ud.PlaybackPositionTicks ? t('ep.continueFrom', { t: U.clock(ud.PlaybackPositionTicks / 10000) }) : ud.Played ? t('title.watchAgain') : t('title.watch') };
          }
          return JF.nextUp(it.Id).then(function (ep) {
            if (!ep) return JF.episodes(it.Id).then(function (eps) { return eps[0] ? { item: eps[0], label: t('title.watchEp', { s: eps[0].ParentIndexNumber, e: eps[0].IndexNumber }) } : null; });
            var resumed = ep.UserData && ep.UserData.PlaybackPositionTicks;
            return { item: ep, label: t(resumed ? 'title.continueEp' : 'title.watchEp', { s: ep.ParentIndexNumber, e: ep.IndexNumber }) };
          });
        }).then(function (jf) {
          self.jf = jf; if (stack[stack.length - 1] === self) self.draw();
        }).catch(function () { /* stays without the play button */ });
      },
      sections: function () {
        var d = this.d, s = ['hero'];
        if (d.type === 'show' && d.seasons && d.seasons.length && d.status !== 'missing') s.push('seasons');
        if (d.people && d.people.length) s.push('cast');
        if (d.recommendations && d.recommendations.length) s.push('recs');
        return s;
      },
      buttons: function () {
        var d = this.d, b = [];
        if (d.status !== 'missing') {
          if (this.jf) {
            b.push({ id: 'play', label: '▶  ' + this.jf.label, primary: true });
            var ud = this.jf.item.UserData || {};
            if (ud.PlaybackPositionTicks) b.push({ id: 'restart', label: '↺  ' + t('title.fromStart') });
          }
          else if (!JF.signedIn()) b.push({ id: 'signin', label: '▶  ' + t('title.watch'), primary: true });
        }
        if (d.trailerYouTubeId) b.push({ id: 'trailer', label: '▷  ' + t('title.trailer') });
        if (kidsMode) return b;
        if (d.jellyfinOnly) { b.push({ id: 'none', label: '✓  ' + t('status.library') }); return b; }   // not in Sonarr/Radarr: nothing to manage
        if (d.status === 'missing') b.push({ id: 'add', label: '+  ' + t('title.add'), primary: !b.length || b[0].id === 'trailer' });
        else b.push({ id: 'none', label: '✓  ' + t('status.' + d.status) + (d.type === 'show' && d.total ? ' · ' + d.have + '/' + d.total : '') });
        if (d.status !== 'missing' && d.type === 'movie') b.push({ id: 'releases', label: t('title.versions') });
        if (d.status !== 'missing') {
          var s = this.sync;
          b.push({ id: 'sync', label: (s.running || s.idle ? '⟳  ' : s.err ? '✗  ' : '✓  ') + t(s.key, s.p || {}) });
          b.push({ id: 'fixmeta', label: (this.fixing ? '⟳  ' + t('fix.running') : '⚒  ' + t('fix.label')) });
        }
        return b;
      },
      draw: function () {
        var d = this.d;
        var meta = [ratingPills(d.ratings), '<span>' + esc(d.year) + '</span>', certBox(d.certification),
          d.counts ? '<span>' + (d.counts.seasons === 1 ? t('title.seasonCount1') : t('title.seasonsCount', { n: d.counts.seasons })) + '</span>'
                   : (d.runtime ? '<span>' + t('common.min', { n: d.runtime }) + '</span>' : ''), statusPill(d.status)].join('');
        var by = d.creators && d.creators.length ? '<div class="credits"><b>' + (d.type === 'show' ? t('title.createdBy') : t('title.directedBy')) + ':</b> ' + esc(d.creators.slice(0, 3).join(', ')) + '</div>' : '';
        var cast = d.cast && d.cast.length ? '<div class="credits"><b>' + t('title.starring') + ':</b> ' + esc(d.cast.slice(0, 4).join(', ')) + '</div>' : '';
        var next = d.nextEpisode ? '<div class="credits"><b>' + t('title.nextEp') + ':</b> ' + t('ep.code', { s: d.nextEpisode.season, e: d.nextEpisode.episode }) + ' · ' + esc(fmtDate(d.nextEpisode.date + 'T12:00:00')) + '</div>' : '';
        var hero = '<div class="tp-hero" data-sec="hero">' + titleArt(d) + '<div class="meta">' + meta + '</div>' +
          (d.tagline ? '<div class="tagline">' + esc(d.tagline) + '</div>' : '') +
          '<div class="overview">' + esc(d.overview) + '</div>' + by + cast + next +
          '<div class="actions one-line"><div class="act-strip" id="actStrip">' + this.buttons().map(function (b, i) {
            return '<div class="btn' + (b.primary ? ' primary' : '') + '" data-i="' + i + '">' + esc(b.label) + '</div>';
          }).join('') + '</div></div></div>';
        var secs = this.sections(), body = '';
        if (secs.indexOf('seasons') !== -1) {
          body += '<div class="tp-sec" data-sec="seasons"><h2>' + t('title.seasons') + '</h2><div class="tp-strip">' + d.seasons.map(function (s, i) {
            var pct = s.have != null && s.episodes ? Math.round(100 * s.have / s.episodes) : null;
            // poster card: season poster (or the show's), name + episode count at the bottom
            var info = s.dl ? esc(seasonDlLine(s.dl)) : t('title.episodesOf', { have: s.have != null ? s.have : '–', n: s.episodes });
            return '<div class="season-card' + (s.dl ? ' dl" data-dl="season:' + d.tmdb + ':' + s.number : '') + '" data-i="' + i + '" data-bg="' + esc(s.poster || d.poster || '') + '">' +
              '<div class="sc-shade"></div>' + (s.poster ? '' : '<div class="sc-n">' + s.number + '</div>') +
              '<div class="sc-info"><div class="sc-t">' + t('title.season', { n: s.number }) + (s.airYear ? ' <small>' + esc(s.airYear) + '</small>' : '') + '</div>' +
              '<div class="sc-s">' + info + '</div>' + (!s.dl && pct != null ? '<div class="bar"><i data-w="' + pct + '%"></i></div>' : '') + '</div>' +
              (s.dl ? dlOverlay(s.dl) : '') + '</div>';
          }).join('') + '</div></div>';
        }
        if (secs.indexOf('cast') !== -1) {
          body += '<div class="tp-sec" data-sec="cast"><h2>' + t('title.cast') + '</h2><div class="tp-strip">' + d.people.map(function (p, i) {
            return '<div class="person" data-i="' + i + '"><div class="ph" data-bg="' + esc(p.photo || '') + '">' + (p.photo ? '' : esc((p.name || '?').charAt(0))) + '</div>' +
              '<div class="pn">' + esc(p.name) + '</div><div class="pc">' + esc(p.character || '') + '</div></div>';
          }).join('') + '</div></div>';
        }
        if (secs.indexOf('recs') !== -1) {
          body += '<div class="tp-sec" data-sec="recs"><h2>' + t('title.more') + '</h2><div class="tp-strip">' + d.recommendations.map(landCard).join('') + '</div></div>';
        }
        var subs = d.subtitlesMissing == null ? null : (Array.isArray(d.subtitlesMissing)
          ? (d.subtitlesMissing.length ? t('fact.subsMissing', { l: d.subtitlesMissing.join(', ') }) : t('fact.subsOk'))
          : (d.subtitlesMissing ? t('fact.subsEpisodes', { n: d.subtitlesMissing }) : t('fact.subsOk')));
        var facts = [
          [t('fact.original'), d.originalTitle], [d.type === 'show' ? t('title.createdBy') : t('title.directedBy'), (d.creators || []).join(', ')],
          [d.type === 'show' ? t('fact.network') : t('fact.studio'), d.network], [t('fact.rating'), d.certification],
          [t('fact.status'), d.statusCode ? (I18n.has('tvstatus.' + d.statusCode) ? t('tvstatus.' + d.statusCode) : d.statusCode) : null],
          [t('fact.episodes'), d.counts ? t('fact.episodesVal', { e: d.counts.episodes, s: d.counts.seasons }) : null],
          [t('fact.genres'), (d.genres || []).join(', ')],
          ['IMDb', d.ratings && d.ratings.imdb ? t('fact.imdbVal', { r: d.ratings.imdb, v: d.ratings.imdbVotes || '' }) : null],
          [t('fact.budget'), d.budget ? t('fact.money', { n: Math.round(d.budget / 1e6) }) : null],
          [t('fact.revenue'), d.revenue ? t('fact.money', { n: Math.round(d.revenue / 1e6) }) : null],
          [t('fact.subs'), subs]
        ].filter(function (f) { return f[1]; });
        body += '<div class="tp-sec tp-facts"><h2>' + t('title.details') + '</h2><div class="facts">' + facts.map(function (f) {
          return '<div class="fact"><b>' + esc(f[0]) + '</b><span>' + esc(f[1]) + '</span></div>';
        }).join('') + '</div></div>';
        this.el.innerHTML = '<div class="backdrop" data-bg="' + esc(d.backdrop || '') + '"></div><div class="scrim"></div>' +
          '<div class="tp" id="tpPage"><div class="tp-inner" id="tpInner">' + hero + body + '</div></div>';
        this.focus();
      },
      focus: function () {
        var f = this.el.querySelectorAll('.focus'); for (var i = 0; i < f.length; i++) f[i].classList.remove('focus');
        var name = this.sections()[this.sec], idx = this.idx[this.sec];
        var secEl = this.el.querySelector('[data-sec="' + name + '"]'); if (!secEl) return;
        var target = name === 'hero' ? secEl.querySelector('.btn[data-i="' + idx + '"]') : secEl.querySelectorAll('.tp-strip > *')[idx];
        if (target) target.classList.add('focus');
        if (name === 'hero' && target) {   // buttons stay on one line and scroll sideways
          var strip0 = $('actStrip'), view = strip0.parentNode.offsetWidth;
          strip0.style.transform = 'translateX(' + (-Math.max(0, target.offsetLeft + target.offsetWidth + 40 - view)) + 'px)';
        }
        if (name !== 'hero') stripTo(secEl.querySelector('.tp-strip'), idx, 2);
        $('tpInner').style.transform = 'translateY(' + (name === 'hero' ? 0 : -(secEl.offsetTop - 120)) + 'px)';
        this.el.querySelector('.backdrop').classList.toggle('dim', name !== 'hero');
      },
      count: function (name) {
        var d = this.d;
        return name === 'hero' ? this.buttons().length : name === 'seasons' ? d.seasons.length : name === 'cast' ? d.people.length : d.recommendations.length;
      },
      key: function (k) {
        if (!this.d) return true;
        var secs = this.sections(), name = secs[this.sec], n = this.count(name);
        if (k === K.LEFT) this.idx[this.sec] = Math.max(0, this.idx[this.sec] - 1);
        else if (k === K.RIGHT) this.idx[this.sec] = Math.min(n - 1, this.idx[this.sec] + 1);
        else if (k === K.DOWN) { if (this.sec < secs.length - 1) this.sec++; }
        else if (k === K.UP) { if (this.sec > 0) this.sec--; }
        else if (k === K.ENTER) { this.press(name, this.idx[this.sec]); return true; }
        this.focus(); return true;
      },
      press: function (name, i) {
        var self = this, d = this.d;
        if (name === 'seasons') return pushOverlay(Season(d, d.seasons[i].number));
        if (name === 'recs') return openDetail(d.recommendations[i]);
        if (name === 'cast') return pushOverlay(Person(d.people[i]));
        var b = this.buttons()[i]; if (!b) return;
        if (b.id === 'play' || b.id === 'restart') {
          var it = this.jf.item, isEp = it.Type === 'Episode';
          play({ itemId: it.Id, title: d.title, logo: d.logo, backdrop: d.backdrop, type: d.type, tmdb: d.tmdb,
                 season: isEp ? it.ParentIndexNumber : null, episode: isEp ? it.IndexNumber : null,
                 subtitle: isEp ? t('ep.code', { s: it.ParentIndexNumber, e: it.IndexNumber }) + ' · ' + it.Name : null,
                 rating: d.certification || it.OfficialRating || null, resume: b.id === 'play', fromStart: b.id === 'restart' });
        } else if (b.id === 'signin') withJellyfin(function () { self.loadJellyfin(); });
        else if (b.id === 'trailer') pushOverlay(Trailer(d));
        else if (b.id === 'add' && !this.busy) {
          this.busy = true; toast(t('title.adding'));
          api('/api/add', { type: d.type, tmdb: d.tmdb }).then(function (r) {
            toast(r.already ? t('title.alreadyIn') : (d.type === 'show' ? t('title.addedShow') : t('title.addedMovie')));
            Discover.refreshStatus(); self.d = null; self.busy = false; self.mount(self.el);
          }).catch(function (e) { self.busy = false; toast(e.message, 6000); });
        } else if (b.id === 'releases') pushOverlay(Releases(d, null, null, t('rel.title')));
        else if (b.id === 'fixmeta' && !this.fixing) {
          var redrawFix = function () { if (stack[stack.length - 1] === self && self.d) self.draw(); };
          self.fixing = true; redrawFix();
          api('/api/jf/identify', { type: d.type, tmdb: d.tmdb, title: d.title, originalTitle: d.originalTitle, force: true }).then(function (r) {
            JF.forget(d.type, d.tmdb);
            toast(r && r.identified ? t('fix.done') : t('fix.noMatch'), 6000);
            self.loadJellyfin();
          }).catch(function (e) {
            toast(e.code === 'jf_admin' ? t('dl.noAdmin') : e.code === 'jf_not_found' ? t('fix.notFound') : t('pl.failed', { msg: e.message }), 7000);
          }).then(function () { self.fixing = false; redrawFix(); });
        }
        else if (b.id === 'sync') {
          withJellyfin(function () {
            var redraw = function () { if (stack[stack.length - 1] === self && self.d) self.draw(); };
            (d.type === 'movie' ? syncMovie(d, self.sync, redraw) : syncShow(d, null, d.have || 0, self.sync, redraw)).then(function () {
              // fresh counts (have/total per season) and the play button
              api('/api/item/' + d.type + '/' + d.tmdb).then(function (nd) { self.d = nd; redraw(); self.loadJellyfin(); }).catch(function () {});
            });
          });
        }
      }
    };
  }

  // Person page: big portrait, bio, "Known for" + filmography rows.
  function Person(p) {
    return {
      d: null, sec: 0, idx: [0, 0],
      mount: function (el) {
        this.el = el; var self = this;
        if (this.d) return this.draw();
        el.innerHTML = '<div class="backdrop dim" data-bg=""></div><div class="scrim"></div><div class="loading-center">' +
          (p.photo ? '<div class="pp-avatar" data-bg="' + esc(p.photo) + '"></div>' : '') + '<div class="pp-loading-name">' + esc(p.name) + '</div><div class="ring"></div></div>';
        api('/api/person/' + p.id).then(function (d) { self.d = d; if (stack[stack.length - 1] === self) self.draw(); })
          .catch(function (e) { toast(e.message, 6000); });
      },
      draw: function () {
        var d = this.d;
        var bg = d.rows[0] && d.rows[0].items[0] ? d.rows[0].items[0].backdrop : '';
        var meta = [d.department ? (I18n.has('dept.' + d.department) ? t('dept.' + d.department) : d.department) : null,
          d.age != null ? t('common.years', { n: d.age }) + (d.deathday ? ' (' + t('person.died') + ')' : '') : null, d.place,
          d.count ? t('person.works', { n: d.count }) : null].filter(Boolean).map(function (x) { return '<span>' + esc(x) + '</span>'; }).join('');
        var rows = d.rows.map(function (r, i) {
          return '<div class="tp-sec pp-row" data-sec="' + i + '"><h2>' + esc(rowTitle(r)) + '</h2><div class="tp-strip">' + r.items.map(landCard).join('') + '</div></div>';
        }).join('');
        this.el.innerHTML = '<div class="backdrop dim" data-bg="' + esc(bg) + '"></div><div class="scrim"></div>' +
          '<div class="tp"><div class="tp-inner pp" id="tpInner"><div class="pp-head">' +
          '<div class="pp-photo" data-bg="' + esc(d.photo || '') + '">' + (d.photo ? '' : esc(d.name.charAt(0))) + '</div>' +
          '<div class="pp-text"><h1 class="logo-text">' + esc(d.name) + '</h1><div class="meta">' + meta + '</div>' +
          '<div class="pp-bio">' + esc(d.biography || t('person.noBio')) + '</div></div></div>' + rows + '</div></div>';
        this.focus();
      },
      focus: function () {
        var f = this.el.querySelectorAll('.focus'); for (var i = 0; i < f.length; i++) f[i].classList.remove('focus');
        var secEl = this.el.querySelector('[data-sec="' + this.sec + '"]'); if (!secEl) return;
        var cards = secEl.querySelectorAll('.tp-strip > .card'), c = cards[this.idx[this.sec]];
        if (c) c.classList.add('focus');
        stripTo(secEl.querySelector('.tp-strip'), this.idx[this.sec], 2);
        $('tpInner').style.transform = 'translateY(' + (this.sec === 0 ? 0 : -(secEl.offsetTop - 160)) + 'px)';
      },
      key: function (k) {
        if (!this.d || !this.d.rows.length) return true;
        var n = this.d.rows[this.sec].items.length;
        if (k === K.LEFT) this.idx[this.sec] = Math.max(0, this.idx[this.sec] - 1);
        else if (k === K.RIGHT) this.idx[this.sec] = Math.min(n - 1, this.idx[this.sec] + 1);
        else if (k === K.UP) { if (this.sec > 0) this.sec--; }
        else if (k === K.DOWN) { if (this.sec < this.d.rows.length - 1) this.sec++; }
        else if (k === K.ENTER) { openDetail(this.d.rows[this.sec].items[this.idx[this.sec]]); return true; }
        this.focus(); return true;
      }
    };
  }

  var EP_CLS = { downloaded: 'library', downloading: 'downloading', blocked: 'blocked', missing: 'wanted', unaired: 'missing', unmonitored: 'missing' };
  function Season(d, n) {
    return {
      data: null, zone: 'list', i: 0, a: 0, h: 0, timer: null, seen: {},
      mount: function (el) {
        this.el = el; var self = this;
        el.innerHTML = '<div class="backdrop dim" data-bg="' + esc(d.backdrop || '') + '"></div><div class="scrim"></div>' +
          '<div id="seasonBody"><div class="ep-head">' + titleArt(d) + '<span class="summary">' + t('title.season', { n: n }) + '</span></div></div>';
        if (this.data) this.draw();
        this.load(); this.loadSeen();
        clearInterval(this.timer);
        this.timer = setInterval(function () {
          if (stack[stack.length - 1] === self && !Player.active && self.data && self.data.episodes.some(function (e) { return e.status === 'downloading'; })) self.load();
        }, 5000);
      },
      unmount: function () { clearInterval(this.timer); },
      load: function () {
        var self = this;
        api('/api/season/' + d.tmdb + '/' + n).then(function (r) {
          self.data = r; self.i = Math.min(self.i, r.episodes.length - 1);
          if (stack[stack.length - 1] === self) self.draw();
        }).catch(function (e) { toast(e.message, 6000); });
      },
      ep: function () { return this.data && this.data.episodes[this.i]; },
      // Watched / stopped-at for each episode of this season, for the current profile (Jellyfin).
      loadSeen: function () {
        var self = this;
        if (!JF.signedIn()) return;
        JF.findByTmdb('show', d.tmdb, d.originalTitle || d.title, d.year).then(function (series) {
          if (!series) return null;
          return JF.seasons(series.Id).then(function (ss) {
            var se = ss.filter(function (x) { return x.IndexNumber === Number(n); })[0];
            return se ? JF.seasonEpisodes(series.Id, se.Id) : [];
          });
        }).then(function (eps) {
          if (!eps) return;
          var seen = {};
          eps.forEach(function (e) {
            var u = e.UserData || {};
            seen[e.IndexNumber] = { played: !!u.Played, pos: u.PlaybackPositionTicks ? u.PlaybackPositionTicks / 10000 : 0,
              pct: Math.round(u.PlayedPercentage || 0) };
          });
          self.seen = seen;
          if (stack[stack.length - 1] === self && self.data) self.draw();
        }).catch(function () { /* no marks */ });
      },
      sync: { key: 'sync.season', p: null, running: false, err: false, idle: true },
      head: function () {
        if (kidsMode || (this.data && this.data.jellyfinOnly)) return [];
        var s = this.sync;
        return [{ id: 'seasonSync', label: (s.running || s.idle ? '⟳  ' : s.err ? '✗  ' : '✓  ') + t(s.key, s.p || {}) },
                { id: 'seasonAuto', label: t('season.searchAll') }, { id: 'seasonPick', label: t('season.pickPack') }];
      },
      actions: function (e) {
        if (!e) return [];
        var a = [];
        if (e.status === 'downloaded') {
          var w = this.seen[e.number];
          if (w && w.pos) {
            a.push({ id: 'play', resume: true, label: '▶  ' + t('ep.continueFrom', { t: U.clock(w.pos) }), primary: true });
            a.push({ id: 'restart', label: '↺  ' + t('title.fromStart') });
          } else a.push({ id: 'play', label: '▶  ' + (w && w.played ? t('title.watchAgain') : t('title.watch')), primary: true });
        }
        if (this.data.jellyfinOnly) return a;
        var subs = e.status === 'downloaded' && e.missingSubtitles && e.missingSubtitles.length ? { id: 'subs', label: t('season.subs') } : null;
        if (kidsMode) return subs ? a.concat(subs) : a;
        if (e.status === 'blocked') a.push({ id: 'fixImport', label: t('season.fixImport'), primary: true });
        if (e.status === 'missing') a.push({ id: 'auto', label: t('season.searchAuto'), primary: true });
        if (e.status !== 'unaired') a.push({ id: 'pick', label: e.status === 'downloaded' ? t('season.change') : t('season.pick') });
        if (subs) a.push(subs);
        return a;
      },
      draw: function () {
        var eps = this.data.episodes;
        var have = eps.filter(function (e) { return e.status === 'downloaded'; }).length;
        var seen = this.seen;
        var list = eps.map(function (e) {
          var w = seen[e.number], mark = w && w.pos ? '<div class="ep-prog"><i style="width:' + Math.max(3, w.pct) + '%"></i></div>' : '';
          var seenMark = w && w.played && !w.pos ? '<i class="seen-mark">' + icon('check') + '</i>' : '';
          var subsWarn = e.missingSubtitles && e.missingSubtitles.length ? '<span class="ei nosubs">CC</span>' : '';
          return '<div class="li ep' + (w && w.played && !w.pos ? ' watched' : '') + '"><div class="thumb" data-bg="' + esc(e.still || '') + '">' + mark + seenMark + '</div><div class="grow"><div class="t">' + e.number + '. ' + esc(e.title) + '</div>' +
            '<div class="s">' + (e.runtime ? t('common.min', { n: e.runtime }) + ' · ' : '') + esc(fmtDate(e.airDate)) + '</div></div>' +
            '<div class="eis">' + subsWarn + epIcon(e) + '</div></div>';
        }).join('');
        var head = this.head().map(function (b, i) { return '<div class="btn small" data-h="' + i + '">' + esc(b.label) + '</div>'; }).join('');
        $('seasonBody').innerHTML = '<div class="ep-head">' + titleArt(d) + '<span class="summary">' + t('season.summary', { n: n, have: have, total: eps.length }) + '</span>' + head + '</div>' +
          '<div class="ep-list"><div class="list-inner" id="epInner">' + list + '</div></div><div class="ep-panel" id="epPanel"></div>';
        this.drawPanel(); this.focus();
      },
      drawPanel: function () {
        var e = this.ep(); if (!e) return;
        var subs = '';
        if (e.subtitles || e.missingSubtitles) {
          var ok = (e.subtitles || []).map(function (s) { return esc(s.name) + (s.embedded ? ' ' + t('season.embedded') : ''); });
          var miss = (e.missingSubtitles || []).map(function (s) { return '<span class="rej">' + esc(t('season.missingLang', { l: s.name })) + '</span>'; });
          subs = '<div class="ep-line"><b>' + t('season.subtitles') + '</b> ' + (ok.concat(miss).join(' · ') || '—') + '</div>';
        }
        var file = e.file ? '<div class="ep-line"><b>' + t('season.file') + '</b> ' + esc([e.file.quality, bytes(e.file.size), e.file.releaseGroup, e.file.video].filter(Boolean).join(' · ')) + '</div>' +
          (e.file.audio && e.file.audio.length ? '<div class="ep-line"><b>' + t('season.audio') + '</b> ' + esc(e.file.audio.join(', ')) + '</div>' : '') : '';
        var blocked = e.status === 'blocked' ? '<div class="ep-line"><b>' + t('ep.blocked') + '</b> <span class="rej">' +
          esc(e.blockReason && e.blockReason !== 'other' && I18n.has('reason.' + e.blockReason) ? t('reason.' + e.blockReason) : (e.blockMessage || '')) + '</span></div>' : '';
        var prog = e.status === 'downloading' ? '<div class="ep-line"><b>' + t('season.download') + '</b> ' + (e.progress || 0) + '%' + (e.timeleft ? ' · ' + esc(t('season.left', { t: dlTime(e.timeleft) || e.timeleft })) : '') +
          (e.downloadState ? ' · ' + esc(e.downloadState) : '') + '</div><div class="bar"><i data-w="' + (e.progress || 0) + '%"></i></div>' : '';
        var acts = this.actions(e).map(function (b, i) { return '<div class="btn' + (b.primary ? ' primary' : '') + '" data-a="' + i + '">' + esc(b.label) + '</div>'; }).join('');
        $('epPanel').innerHTML = '<div class="still" data-bg="' + esc(e.still || d.backdrop || '') + '"></div>' +
          '<h2>' + e.number + '. ' + esc(e.title) + '</h2>' +
          '<div class="meta"><span class="pill ' + EP_CLS[e.status] + '">' + t('ep.' + e.status) + '</span><span>' + (e.airDate ? (e.status === 'unaired' ? t('season.premieres', { d: fmtDate(e.airDate) }) : fmtDate(e.airDate)) : '') + '</span>' +
          (e.runtime ? '<span>' + t('common.min', { n: e.runtime }) + '</span>' : '') + '</div>' +
          (this.seen[e.number] && (this.seen[e.number].pos || this.seen[e.number].played) ? '<div class="ep-line ep-seen">' + (this.seen[e.number].pos
            ? esc(t('ep.stoppedAt', { t: U.clock(this.seen[e.number].pos), p: this.seen[e.number].pct })) : '✓ ' + esc(t('ep.seen'))) + '</div>' : '') +
          '<div class="overview">' + esc(e.overview || t('season.noOverview')) + '</div>' + file + subs + blocked + prog +
          '<div class="ep-actions">' + (acts || '<span class="hint">' + t('season.nothing') + '</span>') + '</div>';
      },
      focus: function () {
        var f = this.el.querySelectorAll('.focus'); for (var x = 0; x < f.length; x++) f[x].classList.remove('focus');
        var lis = this.el.querySelectorAll('.li.ep');
        for (var y = 0; y < lis.length; y++) lis[y].classList.remove('sel');
        if (lis[this.i]) {
          lis[this.i].classList.add(this.zone === 'list' ? 'focus' : 'sel');
          $('epInner').style.transform = 'translateY(' + (-Math.max(0, lis[this.i].offsetTop - 420)) + 'px)';
        }
        if (this.zone === 'act') { var b = this.el.querySelector('.btn[data-a="' + this.a + '"]'); if (b) b.classList.add('focus'); }
        if (this.zone === 'head') { var hb = this.el.querySelector('.btn[data-h="' + this.h + '"]'); if (hb) hb.classList.add('focus'); }
      },
      key: function (k) {
        if (!this.data) return true;
        var n2 = this.data.episodes.length, acts = this.actions(this.ep());
        if (this.zone === 'list') {
          if (k === K.UP) { if (this.i > 0) { this.i--; this.drawPanel(); } else if (this.head().length) { this.zone = 'head'; this.h = 0; } }
          else if (k === K.DOWN) { if (this.i < n2 - 1) { this.i++; this.drawPanel(); } }
          else if (k === K.ENTER && acts[0] && acts[0].id === 'play') { this.run(acts[0]); return true; }   // OK plays straight away
          else if (k === K.RIGHT || k === K.ENTER) { if (acts.length) { this.zone = 'act'; this.a = 0; } }
        } else if (this.zone === 'act') {
          if (k === K.LEFT) { if (this.a > 0) this.a--; else this.zone = 'list'; }
          else if (k === K.RIGHT) { if (this.a < acts.length - 1) this.a++; }
          else if (k === K.UP || k === K.DOWN) { this.zone = 'list'; }
          else if (k === K.ENTER) { this.run(acts[this.a]); return true; }
        } else {
          if (k === K.LEFT) { if (this.h > 0) this.h--; }
          else if (k === K.RIGHT) { if (this.h < this.head().length - 1) this.h++; }
          else if (k === K.DOWN) { this.zone = 'list'; }
          else if (k === K.ENTER) { this.run(this.head()[this.h]); return true; }
        }
        this.focus(); return true;
      },
      back: function () { if (this.zone !== 'list') { this.zone = 'list'; this.focus(); return true; } return false; },
      run: function (b) {
        var self = this, e = this.ep(), sid = this.data.seriesId;
        if (!b) return;
        if (b.id === 'play' || b.id === 'restart') return playEpisode(d, n, e.number, e.title, { resume: !!b.resume, fromStart: b.id === 'restart' });
        if (b.id === 'seasonSync') {
          var expected = this.data.episodes.filter(function (x) { return x.status === 'downloaded'; }).length;
          return withJellyfin(function () {
            syncShow(d, n, expected, self.sync, function () { if (stack[stack.length - 1] === self && self.data) self.draw(); })
              .then(function () { self.load(); });
          });
        }
        if (b.id === 'fixImport') {
          // same fix as Downloads → Needs attention, matched by the download id
          return loadAttention(true).then(function (items) {
            var it = items.filter(function (x) { return x.downloadId === e.downloadId; })[0];
            if (!it) return toast(t('season.fixNone'), 6000);
            if (!it.action) return toast(t('dl.resolveIn', { svc: 'Sonarr', msg: it.raw }), 8000);
            if (self.armed !== e.downloadId) { self.armed = e.downloadId; return toast(t('common.pressOkAgain', { what: t('action.' + it.action).toLowerCase() }), 6000); }
            self.armed = null; toast(t('dl.resolving'), 4000);
            return api('/api/sync/resolve', { svc: it.svc, action: it.action, queueIds: it.queueIds, downloadId: it.downloadId, movieId: it.movieId, seriesId: it.seriesId })
              .then(function () { toast(t('dl.done.' + it.action), 6000); setTimeout(function () { self.load(); }, 5000); });
          }).catch(function (x) { toast(x.message, 6000); });
        }
        if (b.id === 'pick') return pushOverlay(Releases(d, n, e.id, e.number + '. ' + e.title));
        if (b.id === 'seasonPick') return pushOverlay(Releases(d, n, null, t('title.season', { n: n })));
        var call = b.id === 'auto' ? api('/api/episode/search', { episodeId: e.id })
          : b.id === 'seasonAuto' ? api('/api/season/search', { seriesId: sid, season: n })
          : b.id === 'subs' ? api('/api/episode/subtitles', { seriesId: sid, episodeId: e.id }) : null;
        if (!call) return;
        toast(b.id === 'subs' ? t('season.subsSearching') : t('season.searching'), 8000);
        call.then(function (r) {
          if (b.id === 'subs') toast(r.nothingMissing ? t('season.subsNone') : (r.ok ? t('season.subsResult', { r: r.searched.map(function (s) { return s.language + (s.ok ? ' ✓' : ' ✗'); }).join(', ') }) : t('season.subsNotFound')), 6000);
          else toast(t('season.searchSent'), 6000);
          setTimeout(function () { self.load(); }, 4000);
        }).catch(function (x) { toast(x.message, 6000); });
      }
    };
  }

  function Releases(d, season, episodeId, label) {
    return {
      items: null, i: 0, armed: -1,
      mount: function (el) {
        this.el = el; var self = this;
        el.innerHTML = '<div class="backdrop dim" data-bg="' + esc(d.backdrop || '') + '"></div><div class="scrim"></div>' +
          '<div class="page-title">' + esc(d.title) + '</div><div class="page-sub">' + esc((label || t('rel.title')) + ' · ' + t('rel.hint')) + '</div>' +
          '<div class="list"><div class="list-inner" id="relInner"><div class="spinner flush">' + t('rel.searching') + '</div></div></div>';
        if (this.items) return this.draw();
        api('/api/releases/' + d.type + '/' + d.tmdb + (episodeId ? '?episodeId=' + episodeId : (season ? '?season=' + season : ''))).then(function (r) {
          self.items = r.items; if (stack[stack.length - 1] === self) self.draw();
        }).catch(function (e) { $('relInner').innerHTML = '<div class="spinner flush">' + esc(t('common.error', { msg: e.message })) + '</div>'; });
      },
      draw: function () {
        var h = this.items.map(function (r) {
          var age = r.age != null ? (r.age < 48 ? t('rel.hours', { n: Math.round(r.age) }) : t('rel.days', { n: Math.round(r.age / 24) })) : '';
          return '<div class="li"><div class="grow"><div class="t">' + esc(r.title) + '</div><div class="s">' +
            esc([r.quality, r.indexer, age, (r.languages || []).join('/'), r.fullSeason ? t('rel.fullSeason') : ''].filter(Boolean).join(' · ')) +
            (r.approved ? '' : ' · <span class="rej">' + esc((r.rejections[0] || t('rel.rejected'))) + '</span>') + '</div></div>' +
            '<div class="r">' + bytes(r.size) + '<br>' + (r.seeders != null ? r.seeders + ' seeds' : '') + '</div></div>';
        }).join('');
        $('relInner').innerHTML = h || '<div class="spinner flush">' + t('rel.none') + '</div>';
        this.focus();
      },
      focus: function () {
        var lis = this.el.querySelectorAll('.li');
        for (var n = 0; n < lis.length; n++) lis[n].classList.toggle('focus', n === this.i);
        var el = lis[this.i]; if (el) $('relInner').style.transform = 'translateY(' + (-Math.max(0, el.offsetTop - 220)) + 'px)';
      },
      key: function (k) {
        if (!this.items) return true;
        if (k === K.UP) { if (this.i > 0) this.i--; this.armed = -1; }
        else if (k === K.DOWN) { if (this.i < this.items.length - 1) this.i++; this.armed = -1; }
        else if (k === K.ENTER) {
          var r = this.items[this.i]; if (!r) return true;
          if (this.armed !== this.i) { this.armed = this.i; toast(t('rel.confirm', { s: bytes(r.size), q: r.quality || '' })); return true; }
          this.armed = -1; toast(t('rel.sending'));
          api('/api/grab', { type: d.type, guid: r.guid, indexerId: r.indexerId })
            .then(function () { toast(t('rel.sent')); Discover.refreshStatus(); })
            .catch(function (e) { toast(e.message, 6000); });
          return true;
        }
        this.focus(); return true;
      }
    };
  }

  // ── rail + key routing ─────────────────────────────────────────────────────
  // ── Sync library (rail): Jellyfin "refresh metadata" on Movies + TV Shows, with its progress ──
  function LibSync() {
    return {
      state: 'idle', libs: null, timer: null, started: 0, sawActive: false, err: null,
      mount: function (el) {
        var self = this; this.el = el; this.draw(); this.poll();
        clearInterval(this.timer); this.timer = setInterval(function () { self.poll(); }, 2000);
      },
      unmount: function () { clearInterval(this.timer); },
      errText: function (e) { return e.code === 'jf_admin' ? t('dl.noAdmin') : e.code === 'jf_key_invalid' ? t('dl.badKey') : e.message; },
      poll: function () {
        var self = this;
        api('/api/jf/libraries').then(function (libs) {
          self.libs = (libs || []).filter(function (l) { return l.type === 'movies' || l.type === 'tvshows'; });
          var active = self.libs.some(function (l) { return l.active; });
          if (active) { self.sawActive = true; if (self.state === 'idle' || self.state === 'done') self.state = 'running'; }
          if (self.state === 'running' && !active && (self.sawActive || Date.now() - self.started > 15000)) {
            self.state = 'done'; Discover.refreshStatus();
          }
          if (stack[stack.length - 1] === self) self.draw();
        }).catch(function (e) { self.err = self.errText(e); if (stack[stack.length - 1] === self) self.draw(); });
      },
      start: function () {
        var self = this;
        if (this.state === 'starting' || this.state === 'running') return;
        this.state = 'starting'; this.err = null; this.sawActive = false; this.started = Date.now(); this.draw();
        api('/api/jf/scan', { scope: 'library' }).then(function () { self.state = 'running'; self.poll(); })
          .catch(function (e) { self.state = 'idle'; self.err = self.errText(e); self.draw(); });
      },
      draw: function () {
        var self = this, overall = 0, n = 0;
        // one line per kind (all Movies libraries together, all TV Shows libraries together)
        var libs = this.libs ? ['movies', 'tvshows'].map(function (type) {
          var of = self.libs.filter(function (l) { return l.type === type; }); if (!of.length) return '';
          var act = of.filter(function (l) { return l.active; });
          var pct = act.length ? Math.round(act.reduce(function (a, l) { return a + l.percent; }, 0) / act.length) : (self.state === 'done' ? 100 : 0);
          overall += pct; n++;
          return '<div class="ls-lib"><div class="ls-name">' + esc(type === 'movies' ? t('nav.movies') : t('nav.shows')) + '</div>' +
            '<div class="bar"><i style="width:' + pct + '%"></i></div><div class="ls-st">' + (act.length ? t('ls.running', { p: pct }) : t('ls.idle')) + '</div></div>';
        }).join('') : '';
        var status = this.err ? '<div class="ls-err">' + esc(this.err) + '</div>'
          : this.state === 'starting' ? '<div class="ls-msg">' + t('ls.starting') + '</div>'
          : this.state === 'running' ? '<div class="ls-msg">' + t('ls.running', { p: n ? Math.round(overall / n) : 0 }) + '<br><small>' + t('ls.wait') + '</small></div>'
          : this.state === 'done' ? '<div class="ls-msg ok">✓ ' + t('ls.done') + '</div>' : '';
        var busy = this.state === 'starting' || this.state === 'running';
        this.el.innerHTML = '<div class="scrim solid"></div><div class="ls-box"><h1>' + t('ls.title') + '</h1><p>' + t('ls.text') + '</p>' +
          '<div class="ls-libs">' + (libs || (this.err ? '' : '<div class="ring"></div>')) + '</div>' + status +
          '<div class="btn primary' + (busy ? ' off' : ' focus') + '">' + (busy ? '⟳  ' + t('ls.running', { p: n ? Math.round(overall / n) : 0 }) : (this.state === 'done' ? '⟳  ' + t('ls.again') : '⟳  ' + t('ls.start'))) + '</div></div>';
      },
      key: function (k) { if (k === K.ENTER) this.start(); }
    };
  }

  // ── BACK pressed 3 times in a row (quickly): straight to Home, freshly loaded ──
  // (A long press can't be used: the TV itself closes the app on a long BACK.)
  var burst = { n: 0, last: 0 };
  function backBurst(e) {   // how many quick BACK presses in a row this one is (repeats of a held key don't count)
    if (e.repeat) return 0;
    var now = Date.now();
    burst.n = now - burst.last < 800 ? burst.n + 1 : 1; burst.last = now;
    return burst.n;
  }
  function goHome() {
    $('toast').classList.remove('show');
    closeOverlays();
    focusArea = 'content';
    Home.r = 0; Home.c = 0; Home.cols = {}; Home.ty = 0; Home.stale = true;
    showTab(ORDER.indexOf('discover'));
    Home.loadResume(); Home.loadBecause();
  }

  var SCREENS = { discover: Home, shows: Shows, movies: Movies, categories: Categories, search: Search, downloads: Downloads, upcoming: Upcoming, settings: Settings };
  var ORDER = ['profile', 'discover', 'shows', 'movies', 'categories', 'search', 'downloads', 'upcoming', 'settings', 'synclib'];
  var tab = 1, railFocus = 1, current = null, focusArea = 'content';

  function paintRailLabels() {
    var map = { profile: 'nav.profile', discover: 'nav.home', shows: 'nav.shows', movies: 'nav.movies', categories: 'nav.categories', search: 'nav.search',
                downloads: 'nav.downloads', upcoming: 'nav.upcoming', settings: 'nav.settings', synclib: 'nav.synclib' };
    var items = document.querySelectorAll('.rail-item');
    for (var n = 0; n < items.length; n++) {
      var k = items[n].getAttribute('data-tab'), span = items[n].querySelector('span');
      if (span) span.textContent = k === 'profile' && JF.current() ? JF.current().userName : t(map[k]);
    }
  }
  function paintAvatar() {
    var el = $('railAvatar'), s = JF.current(), img = JF.configured() ? JF.avatar() : null;
    el.style.backgroundImage = img ? 'url("' + img + '")' : '';
    el.textContent = img ? '' : (s ? s.userName.charAt(0).toUpperCase() : '?');
    paintRailLabels();
  }
  function railHidden(i) { return kidsMode && (ORDER[i] === 'downloads' || ORDER[i] === 'upcoming' || ORDER[i] === 'synclib'); }
  function paintRail() {
    var items = document.querySelectorAll('.rail-item');
    for (var h = 0; h < items.length; h++) items[h].classList.toggle('hidden', railHidden(h));
    $('rail').classList.toggle('open', focusArea === 'rail');
    for (var n = 0; n < items.length; n++) {
      items[n].classList.toggle('active', n === tab);
      items[n].classList.toggle('focus', focusArea === 'rail' && n === railFocus);
    }
  }
  function showTab(i) {
    if (current && current.unmount) current.unmount();
    tab = i; railFocus = i; current = SCREENS[ORDER[i]];
    paintRail();
    current.mount($('screen'));
  }
  function setArea(a) {
    focusArea = a; if (a === 'rail') railFocus = tab;
    paintRail();
    if (current && current.focus) current.focus();
  }

  document.addEventListener('keydown', function (e) {
    var k = e.keyCode;
    if (Player.active) { e.preventDefault(); Player.key(k); return; }
    if (k === K.UP || k === K.DOWN || k === K.LEFT || k === K.RIGHT) e.preventDefault();
    if (k === K.BACK || k === K.ESC) {
      e.preventDefault();
      var n = backBurst(e);
      if (!n) return;
      if (n >= 3) { burst.n = 0; return goHome(); }
      if (n === 2) toast(t('back.home'), 1500);
      if (overlayOpen()) { var top = stack[stack.length - 1]; if (top.back && top.back()) return; return popOverlay(); }
      if (focusArea === 'content') return setArea('rail');
      if (n >= 2) { burst.n = 0; return goHome(); }   // a quick burst never closes the app: it goes Home
      try { tizen.application.getCurrentApplication().exit(); } catch (x) { /* desktop preview */ }
      return;
    }
    if (overlayOpen()) { stack[stack.length - 1].key(k); return; }
    if (!current) return;
    if (focusArea === 'rail') {
      if (k === K.UP || k === K.DOWN) {
        var nf = railFocus, step = k === K.UP ? -1 : 1;
        do { nf += step; } while (nf >= 0 && nf < ORDER.length && railHidden(nf));
        if (nf >= 0 && nf < ORDER.length) { railFocus = nf; paintRail(); }
      }
      else if (k === K.RIGHT || k === K.ENTER) {
        if (ORDER[railFocus] === 'profile') { if (k === K.ENTER) pushOverlay(Profiles(null, true)); return; }
        if (ORDER[railFocus] === 'synclib') { if (k === K.ENTER) withJellyfin(function () { pushOverlay(LibSync()); }); return; }
        focusArea = 'content'; if (railFocus !== tab) showTab(railFocus); else setArea('content');
      }
      return;
    }
    if (!current.key(k) && k === K.LEFT) setArea('rail');
  });

  // ── boot: server → public config → profile → home ─────────────────────────
  function refreshPublic() {
    return api('/api/public').then(function (cfg) { publicCfg = cfg; JF.configure(cfg.jellyfinUrl); return cfg; });
  }
  function boot() {
    while (stack.length) { var o = stack.pop(); if (o.unmount) o.unmount(); }
    $('overlay').classList.add('hidden');
    paintRailLabels();
    if (!U.API) return pushOverlay(Setup(boot));
    refreshPublic().then(function (cfg) {
      paintAvatar();
      BROWSES.forEach(function (b) { b.rows = null; b.resume = null; });
      if (!cfg.jellyfinUrl || !cfg.ready) { toast(t('setup.noJellyfin'), 8000); return showTab(ORDER.indexOf('settings')); }
      if (!JF.signedIn()) { showTab(1); return pushOverlay(Profiles(null, false)); }
      loadKids().then(function () { showTab(1); if (!profilePickerOpen()) pushOverlay(Profiles(null, false)); });
    }).catch(function () { pushOverlay(Setup(boot)); });
  }

  U.registerMediaKeys();
  boot();
})();
