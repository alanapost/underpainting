// Studio time (code name: work session) on the home page: "I'll come this week", the count once it's 5 or more,
// and who's in the room while it's on. The members app keeps one number per week and
// resets it after each session. Without JavaScript the button is a plain form post.
(function () {
  var API = 'https://members.underpainting.club/work-session/';
  var form = document.getElementById('coming'), text = document.getElementById('coming-text'), btn = document.getElementById('coming-btn');
  if (!form || !window.fetch) return;
  var people = function (n) { return n === 1 ? '1 person' : n + ' people'; };
  var day = function (iso) { return new Date(iso).toLocaleDateString([], { weekday: 'long' }); };
  var state = null;

  // Live dot next to "Studio time" in the menu: on while the session runs.
  var liveDot = function (on) { document.querySelectorAll('.live-dot').forEach(function (d) { d.hidden = !on; }); };
  // Fallback when the members app can't be reached: Wednesdays 10:00-11:30 Pacific.
  var liveBySchedule = function () {
    var p = {}; new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' })
      .formatToParts(new Date()).forEach(function (x) { p[x.type] = x.value; });
    var m = +p.hour * 60 + +p.minute; return p.weekday === 'Wed' && m >= 600 && m < 690;
  };
  liveDot(liveBySchedule());

  function show(s) {
    state = s;
    liveDot(!!s.live);
    // Signed-in members: the menu's "Studio time" goes straight to the session (or its next time, outside hours).
    if (s.member) document.querySelectorAll('[data-member-href]').forEach(function (a) { a.href = a.getAttribute('data-member-href'); });
    // While studio time is open: a "join now" pill for every visitor, and the hero button joins too.
    var bar = document.getElementById('onnow'), cta = document.getElementById('hero-cta');
    if (bar) {
      bar.hidden = !s.live;
      if (s.live) document.getElementById('onnow-text').textContent = 'Studio time is open now, until ' +
        new Date(s.end).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) + '.' + (s.online ? ' ' + people(s.online) + ' in the room.' : '');
    }
    if (cta && s.live) { cta.href = 'https://members.underpainting.club/join'; cta.textContent = 'Join studio time now'; }
    var msg = '';
    if (s.live) {
      msg = 'Happening now.' + (s.online ? ' ' + people(s.online) + ' in the room.' : '');
      btn.textContent = 'Join now';
    } else if (s.you) {
      msg = 'You’re on the list. See you ' + day(s.start) + '.' + (s.coming ? ' ' + people(s.coming) + ' are planning to come.' : '');
      btn.textContent = 'Can’t make it after all';
      btn.className = 'linkish';
    } else {
      if (s.coming) msg = people(s.coming) + ' are planning to come this ' + day(s.start) + '. See you there?';
      btn.textContent = 'I’ll come this week';
      btn.className = 'btn ghost';
    }
    text.textContent = msg;
    text.hidden = !msg;
  }

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    if (!state) return form.submit();
    if (state.live) { window.location.href = 'https://members.underpainting.club/join'; return; }
    btn.disabled = true;
    fetch(API + (state.you ? 'not-coming' : 'coming'), { method: 'POST', credentials: 'include', headers: { accept: 'application/json' } })
      .then(function (r) { return r.json(); })
      .then(function (j) { state.you = j.you; state.coming = j.coming; show(state); })
      .catch(function () {})
      .then(function () { btn.disabled = false; });
  });

  // Calendar invite by email (any form with class "invite"; each has its own role=status line)
  document.querySelectorAll('form.invite').forEach(function (inv) {
    var note = inv.querySelector('[role=status]');
    inv.addEventListener('submit', function (e) {
      e.preventDefault();
      var b = inv.querySelector('button'); b.disabled = true;
      fetch(API + 'invite', { method: 'POST', headers: { accept: 'application/json' }, body: new URLSearchParams(new FormData(inv)) })
        .then(function (r) { return r.json(); })
        .then(function (j) {
          note.textContent = j.result === 'sent' ? 'Sent. Check your inbox, and your spam folder if it isn’t there in a few minutes.'
            : j.result === 'bad-email' ? 'That email address doesn’t look right. Check it and try again.'
            : j.result === 'busy' ? 'Too many invites just now. Try again in an hour, or download the calendar file.'
            : 'The invite didn’t send. Try again later, or download the calendar file.';
          note.hidden = false;
          if (j.result === 'sent') inv.reset();
        })
        .catch(function () { note.textContent = 'The invite didn’t send. Try again later.'; note.hidden = false; })
        .then(function () { b.disabled = false; });
    });
  });

  var check = function () {
    fetch(API + 'status', { credentials: 'include' })
      .then(function (r) { return r.json(); })
      .then(show)
      .catch(function () { /* the plain form still works */ });
  };
  check();
  // Look again every 5 minutes while the page is open, so the "open now" pill appears without a reload.
  setInterval(function () { if (!document.hidden) check(); }, 300000);
})();
