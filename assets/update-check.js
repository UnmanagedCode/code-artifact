// Update notice on a latest or pinned artifact page: polls the artifact's record while the page is visible and offers the latest when the shown version is no longer it.
(function () {
  var POLL_MS = 10000;
  var REQUEST_TIMEOUT_MS = 15000;
  var body = document.body;
  var api = body.getAttribute('data-update-api');
  var notice = document.querySelector('[data-role="update"]');
  if (!api || !notice) return;
  var shown = Number(body.getAttribute('data-shown-version'));
  // Present only on a pinned page: where its latest version lives. A reload of a pinned URL shows the same version (or 404s), so pinned controls navigate.
  var latestUrl = body.getAttribute('data-latest-url');
  var timer = null;
  var done = false;
  var generation = 0;
  var rendered = '';

  function schedule() {
    clearTimeout(timer);
    timer = done ? null : setTimeout(tick, POLL_MS);
  }

  // Only a change of state or target version touches the DOM: the button, its focus and the live-region announcement survive unchanged polls.
  function render(state, latest, text, buttonText) {
    var key = state + ':' + latest;
    if (key === rendered) return;
    rendered = key;
    while (notice.firstChild) notice.removeChild(notice.firstChild);
    // Nothing at all when current, so the stylesheet's :empty hides the region.
    if (!text) return;
    var span = document.createElement('span');
    span.textContent = text;
    notice.appendChild(span);
    if (!buttonText) return;
    if (latestUrl) {
      var link = document.createElement('a');
      link.setAttribute('class', 'btn primary');
      link.setAttribute('href', latestUrl);
      link.textContent = buttonText;
      notice.appendChild(link);
      return;
    }
    var button = document.createElement('button');
    button.setAttribute('type', 'button');
    button.setAttribute('class', 'btn primary');
    button.textContent = buttonText;
    // The latest URL is never cached: the reload shows whatever is latest at click time.
    button.addEventListener('click', function () { location.reload(); });
    notice.appendChild(button);
  }

  function decide(status, data) {
    if (status === 404 && data && data.code === 'ARTIFACT_UNKNOWN') {
      done = true;
      render('artifactGone', 0, 'This artifact was deleted.');
      return;
    }
    if (status !== 200 || !data || !data.versions || !data.versions.length) return;
    var latest = data.versions[data.versions.length - 1].n;
    var present = data.versions.some(function (v) { return v.n === shown; });
    if (!present) render('versionGone', latest, 'v' + shown + ' was deleted.', 'View v' + latest);
    else if (latest !== shown) {
      if (latestUrl) render('newer', latest, 'Newer version v' + latest + ' available.', 'View latest');
      else render('newer', latest, 'Updated to v' + latest + '.', 'View update');
    }
    else render('current', latest, '');
  }

  function tick() {
    timer = null;
    if (document.hidden) return;
    // A superseded request is not cancelled: only the newest one's outcome is applied or schedules the next poll.
    // A request that never settles is aborted after REQUEST_TIMEOUT_MS, so it cannot end polling.
    var mine = ++generation;
    var current = function () { return mine === generation && !done; };
    var ctrl = new AbortController();
    var abort = setTimeout(function () { ctrl.abort(); }, REQUEST_TIMEOUT_MS);
    fetch(api, { cache: 'no-store', signal: ctrl.signal })
      .then(function (res) {
        return res.json().then(function (data) { if (current()) decide(res.status, data); }, function () {});
      })
      .catch(function () {})
      .then(function () { clearTimeout(abort); if (current()) schedule(); });
  }

  document.addEventListener('visibilitychange', function () {
    if (document.hidden || done) return;
    clearTimeout(timer);
    tick();
  });
  schedule();
})();
