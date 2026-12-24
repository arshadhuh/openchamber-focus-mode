/* Read-only popup. It never offers a way to start or stop a lock. */
(() => {
  const app = document.getElementById('app');
  const pill = document.getElementById('pill');
  const count = document.getElementById('count');
  const sub = document.getElementById('sub');
  const bar = document.getElementById('bar');
  const barWrap = bar.parentElement;
  const ends = document.getElementById('ends');
  const browserLabel = document.getElementById('browser');
  const connNote = document.getElementById('conn-note');

  const browserName = /Edg\//.test(navigator.userAgent) ? 'Edge' : 'Chrome';
  browserLabel.textContent = `Guarded in ${browserName}`;

  for (const id of ['sites', 'off-sites']) {
    const host = document.getElementById(id);
    for (const site of FM_BLOCKED_SITES) {
      const chip = document.createElement('span');
      chip.className = 'site';
      chip.textContent = site.name;
      host.append(chip);
    }
  }

  let focusState = fmNormalizeState(null);
  let connected = null;
  let endSentFor = null;
  let loading = true;

  function applyData(data) {
    focusState = fmNormalizeState(data.focusState);
    connected = data.guardConnected;
    if (data.guardBrowser === 'edge' || data.guardBrowser === 'chrome') {
      // The browser name comes from the page itself, not from whichever profile wrote last.
    }
    loading = false;
  }

  function refresh() {
    return chrome.storage.local
      .get(['focusState', 'guardConnected', 'guardBrowser'])
      .then(applyData)
      .catch(() => undefined);
  }

  function render() {
    const now = Date.now();
    const active = fmIsActive(focusState, now);
    const recentlyEnded = !loading && !active && focusState.endedAt !== null && now - focusState.endedAt < 10 * 60 * 1000;

    if (loading) {
      app.dataset.mode = 'loading';
      pill.textContent = '…';
      return;
    }

    if (active) {
      const remaining = Math.max(0, focusState.endsAt - now);
      const duration = Math.max(1, focusState.durationMs);
      const progress = Math.min(100, Math.max(0, ((duration - remaining) / duration) * 100));
      app.dataset.mode = 'active';
      pill.textContent = remaining <= 0 ? 'Finishing' : 'ON';
      count.textContent = fmFormatRemaining(remaining);
      sub.textContent = `remaining of ${Math.round(duration / 3600000)} hours`;
      bar.style.width = `${progress.toFixed(2)}%`;
      barWrap.setAttribute('aria-valuenow', String(Math.round(progress)));
      ends.textContent = `Ends at ${fmFormatEndTime(focusState.endsAt)}`;
      if (remaining <= 0 && endSentFor !== focusState.sessionId) {
        endSentFor = focusState.sessionId;
        chrome.runtime.sendMessage({ type: 'endIfDue' }).catch(() => undefined);
      }
      return;
    }

    app.dataset.mode = recentlyEnded ? 'complete' : 'off';
    pill.textContent = recentlyEnded ? 'Done' : 'Off';
    if (recentlyEnded) {
      connNote.textContent = 'The last focus lock is complete. OpenChamber can start a new one.';
      connNote.classList.remove('warn');
    } else if (connected === false) {
      connNote.textContent = 'Not connected to its helper. Run Focus Mode setup in OpenChamber.';
      connNote.classList.add('warn');
    } else {
      connNote.textContent = 'Waiting for a lock from OpenChamber.';
      connNote.classList.remove('warn');
    }
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.focusState || changes.guardConnected || changes.guardBrowser) {
      void refresh().then(render);
    }
  });

  void refresh().then(render);
  chrome.runtime.sendMessage({ type: 'wake' }).catch(() => undefined);
  setInterval(render, 500);
})();
