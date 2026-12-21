/* Draws the state main.js sends (flow.js documents each one). */
(function () {
  const $ = (id) => document.getElementById(id);
  let tick = null;

  function minutesLeft(at) {
    const m = Math.max(1, Math.ceil((at - Date.now()) / 60000));
    return m === 1 ? 'about a minute' : `${m} minutes`;
  }
  function secondsLeft(at) {
    const s = Math.max(0, Math.ceil((at - Date.now()) / 1000));
    return s <= 1 ? 'Trying again now.' : `Trying again in ${s} seconds.`;
  }

  function draw(state) {
    clearInterval(tick);
    for (const section of document.querySelectorAll('section')) section.classList.toggle('on', section.dataset.screen === state.screen);
    const named = state.name ? `${state.name} · Lyne Station` : 'Lyne Station';
    $('footer').textContent = `Lyne Station ${state.version || ''}`.trim();

    if (state.screen === 'pairing') {
      $('code').textContent = state.code;
      $('pair-offline').hidden = !state.offline;
      const update = () => { $('expires').textContent = `This code changes in ${minutesLeft(state.expiresAt)}.`; };
      update();
      tick = setInterval(update, 15000);
    }
    if (state.screen === 'reconnecting') {
      $('reconnect-name').textContent = named;
      const update = () => { $('retry').textContent = secondsLeft(state.retryAt); };
      update();
      tick = setInterval(update, 1000);
    }
    if (state.screen === 'message') {
      $('message-name').textContent = named;
      $('message-title').textContent = state.title;
      $('message-body').textContent = state.body;
    }
  }

  window.stationUi.onState(draw);
  window.stationUi.ready();
}());
