/* The page a blocked navigation lands on. It only shows the remaining time
 * and never provides a way to turn the lock off. */
(() => {
  const shell = document.getElementById('shell');
  const eyebrow = document.getElementById('eyebrow');
  const title = document.getElementById('title');
  const lede = document.getElementById('lede');
  const timer = document.getElementById('timer');
  const timerLabel = document.getElementById('timerLabel');
  const bar = document.getElementById('bar');
  const barWrap = bar.parentElement;
  const ends = document.getElementById('ends');
  const guard = document.getElementById('guard');
  const quiet = document.getElementById('quiet');
  const closeBtn = document.getElementById('closeBtn');
  const siteHost = document.getElementById('sites');

  for (const site of FM_BLOCKED_SITES) {
    const chip = document.createElement('span');
    chip.className = 'site';
    chip.textContent = site.name;
    siteHost.append(chip);
  }

  const browserName = /Edg\//.test(navigator.userAgent) ? 'Edge' : 'Chrome';
  guard.textContent = `Guarded in ${browserName}`;

  let focusState = fmNormalizeState(null);
  let loading = true;
  let endSentFor = null;

  function refresh() {
    return chrome.storage.local
      .get(['focusState', 'guardConnected'])
      .then((data) => {
        focusState = fmNormalizeState(data.focusState);
        loading = false;
      })
      .catch(() => {
        loading = false;
      });
  }

  function showComplete() {
    shell.dataset.mode = 'complete';
    document.title = 'Focus Mode — complete';
    eyebrow.textContent = 'Focus Mode complete';
    title.textContent = "You're free to browse";
    lede.textContent = 'The 4-hour lock has ended and blocking is off in Chrome and Edge.';
  }

  function render() {
    if (loading) {
      shell.dataset.mode = 'loading';
      return;
    }
    const now = Date.now();
    if (!fmIsActive(focusState, now)) {
      showComplete();
      return;
    }

    const remaining = Math.max(0, focusState.endsAt - now);
    const duration = Math.max(1, focusState.durationMs);
    const progress = Math.min(100, Math.max(0, ((duration - remaining) / duration) * 100));
    shell.dataset.mode = 'active';
    document.title = 'Focus Mode — blocked';
    eyebrow.textContent = 'Focus Mode Guard';
    title.textContent = 'This site is blocked';
    lede.textContent = 'Instagram, YouTube, Reddit and LinkedIn are blocked in this browser while Focus Mode is on.';
    timer.textContent = fmFormatRemaining(remaining);
    timerLabel.textContent = `remaining of ${Math.round(duration / 3600000)} hours`;
    bar.style.width = `${progress.toFixed(2)}%`;
    barWrap.setAttribute('aria-valuenow', String(Math.round(progress)));
    ends.textContent = `Ends at ${fmFormatEndTime(focusState.endsAt)}`;
    quiet.textContent = 'No off switch — this page unlocks by itself when the timer reaches zero.';

    if (remaining <= 0 && endSentFor !== focusState.sessionId) {
      endSentFor = focusState.sessionId;
      chrome.runtime.sendMessage({ type: 'endIfDue' }).catch(() => undefined);
    }
  }

  closeBtn.addEventListener('click', () => {
    window.close();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.focusState) {
      void refresh().then(render);
    }
  });

  void refresh().then(render);
  chrome.runtime.sendMessage({ type: 'wake' }).catch(() => undefined);
  setInterval(render, 500);
})();
