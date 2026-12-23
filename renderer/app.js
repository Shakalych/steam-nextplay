const state = {
  userState: {
    config: { profileInput: '', apiKey: '' },
    hiddenAppIds: [],
    shortlistAppIds: [],
    notes: {},
  },
  library: null,
  metadata: {},
  activeTab: 'roulette',
  preset: 'all',
  search: '',
  onlyInstalled: false,
  excludeOnline: false,
  excludeHeavyPlayed: false,
  minRating: 0,
  sort: 'playtime_desc',
  spinning: false,
  currentWinner: null,
  swipeIndex: 0,
  swipePool: [],
  libraryLimit: 120,
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

function headerImg(appid) {
  const libGame = state.library?.games?.find((g) => g.appid === appid);
  if (libGame?.headerImage) return libGame.headerImage;
  const cached = state.metadata?.[String(appid)]?.headerImage;
  if (cached) return cached;
  return `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${appid}/header.jpg`;
}

async function handleImgError(img, appid, name) {
  const step = Number(img.dataset.errStep || 0);
  if (step === 0) {
    img.dataset.errStep = '1';
    img.src = `https://cdn.akamai.steamstatic.com/steam/apps/${appid}/header.jpg`;
    return;
  }
  if (step === 1) {
    img.dataset.errStep = '2';
    try {
      const details = await window.nextplay.getGameDetails(appid);
      if (details && details.headerImage) {
        state.metadata[String(appid)] = details;
        img.src = details.headerImage;
        return;
      }
    } catch (_) {}
  }
  img.onerror = null;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="460" height="215" viewBox="0 0 460 215"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#131b26"/><stop offset="100%" stop-color="#1e293b"/></linearGradient></defs><rect width="460" height="215" fill="url(#g)"/><text x="50%" y="50%" dominant-baseline="middle" text-anchor="middle" fill="#8fa3bd" font-family="Segoe UI, sans-serif" font-size="20" font-weight="600">${escapeHtml(
    (name || 'Steam Game').slice(0, 36)
  )}</text></svg>`;
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}
window.handleImgError = handleImgError;

function formatHours(minutes) {
  if (!minutes) return '0 ч';
  if (minutes < 60) return `${minutes} мин`;
  return `${(minutes / 60).toFixed(1)} ч`;
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function saveUserState() {
  await window.nextplay.saveState(state.userState);
}

function getFilteredGames() {
  if (!state.library || !Array.isArray(state.library.games)) return [];
  const hiddenSet = new Set(state.userState.hiddenAppIds);
  const shortlistSet = new Set(state.userState.shortlistAppIds);
  const q = state.search.trim().toLowerCase();

  let list = state.library.games.filter((g) => {
    const isHidden = hiddenSet.has(g.appid);
    if (state.preset === 'hidden') {
      if (!isHidden) return false;
    } else {
      if (isHidden) return false;
    }

    if (state.preset === 'singleplayer' && g.isOnlineOnly) return false;
    if (state.preset === 'coop' && !g.isCoop) return false;
    if (state.preset === 'unplayed' && g.playtimeForever > 0) return false;
    if (state.preset === 'unfinished' && (g.playtimeForever < 30 || g.playtimeForever > 300)) return false;
    if (state.preset === 'installed' && !g.installed) return false;
    if (state.preset === 'shortlist' && !shortlistSet.has(g.appid)) return false;

    if (state.onlyInstalled && !g.installed) return false;
    if (state.excludeOnline && g.isOnlineOnly) return false;
    if (state.excludeHeavyPlayed && g.playtimeForever >= 6000) return false;
    if (state.minRating > 0) {
      const score = g.steamRating ?? state.metadata?.[String(g.appid)]?.metacritic ?? null;
      if (score === null || score < state.minRating) return false;
    }
    if (q && !g.name.toLowerCase().includes(q)) return false;

    return true;
  });

  if (state.sort === 'playtime_desc') {
    list.sort((a, b) => b.playtimeForever - a.playtimeForever);
  } else if (state.sort === 'playtime_asc') {
    list.sort((a, b) => a.playtimeForever - b.playtimeForever);
  } else if (state.sort === 'name_asc') {
    list.sort((a, b) => a.name.localeCompare(b.name));
  } else if (state.sort === 'random') {
    list = [...list].sort(() => Math.random() - 0.5);
  }

  return list;
}

function updateStats(filtered) {
  const all = state.library?.games || [];
  const installedCount = all.filter((g) => g.installed).length;
  $('#statFiltered').textContent = filtered.length;
  $('#statTotal').textContent = all.length;
  $('#statInstalled').textContent = installedCount;
  $('#statShortlist').textContent = state.userState.shortlistAppIds.length;
  $('#roulettePoolCount').textContent = filtered.length;
}

function renderProfileBar() {
  const el = $('#profileSummary');
  if (!state.library || !state.library.player) {
    el.innerHTML = `<span class="dot offline"></span><span>Профиль не подключён</span>`;
    return;
  }
  const p = state.library.player;
  const avatarHtml = p.avatar ? `<img src="${escapeHtml(p.avatar)}" alt="" />` : `<span class="dot"></span>`;
  el.innerHTML = `${avatarHtml}<span>${escapeHtml(p.personaName)}</span>`;
}

function toggleEmptyState() {
  const hasLib = Boolean(state.library && state.library.games && state.library.games.length);
  $('#emptyState').classList.toggle('hidden', hasLib);
  $$('.tab-panel').forEach((panel) => {
    if (!hasLib) panel.classList.remove('active');
    else panel.classList.toggle('active', panel.id === `tab-${state.activeTab}`);
  });
}

function renderAll() {
  renderProfileBar();
  toggleEmptyState();
  const filtered = getFilteredGames();
  updateStats(filtered);

  if (!state.library?.games?.length) return;

  if (state.activeTab === 'roulette') {
    renderRouletteIdle(filtered);
  } else if (state.activeTab === 'swipe') {
    renderSwipeCard(filtered);
  } else if (state.activeTab === 'library') {
    renderLibraryGrid(filtered);
  }
}

/* ================= ROULETTE ================= */
function renderRouletteIdle(filtered) {
  if (state.spinning) return;
  const track = $('#rouletteTrack');
  if (!filtered.length) {
    track.innerHTML = `<div style="padding: 20px; color: var(--muted);">Нет игр под выбранные фильтры</div>`;
    $('#spinBtn').disabled = true;
    return;
  }
  $('#spinBtn').disabled = false;
  if (!track.children.length) {
    const sample = [...filtered].sort(() => Math.random() - 0.5).slice(0, 14);
    track.style.transition = 'none';
    track.style.transform = 'translateX(0px)';
    track.innerHTML = sample.map(rouletteCardHtml).join('');
  }
}

function rouletteCardHtml(game) {
  return `
    <div class="roulette-item" data-appid="${game.appid}">
      <img src="${headerImg(game.appid)}" alt="${escapeHtml(game.name)}" loading="lazy" onerror="handleImgError(this, ${game.appid}, '${escapeHtml(game.name).replace(/'/g, '')}')" />
      <div class="roulette-item-title">${escapeHtml(game.name)}</div>
    </div>
  `;
}

async function spinRoulette() {
  if (state.spinning) return;
  const pool = getFilteredGames();
  if (!pool.length) return;

  state.spinning = true;
  $('#spinBtn').disabled = true;
  $('#winnerPanel').classList.add('hidden');

  const winnerIndexInPool = Math.floor(Math.random() * pool.length);
  const winner = pool[winnerIndexInPool];

  // Build strip of 42 items, winner at index 34
  const totalItems = 42;
  const targetIdx = 34;
  const strip = [];
  for (let i = 0; i < totalItems; i++) {
    if (i === targetIdx) {
      strip.push(winner);
    } else {
      strip.push(pool[Math.floor(Math.random() * pool.length)]);
    }
  }

  const track = $('#rouletteTrack');
  track.style.transition = 'none';
  track.style.transform = 'translateX(0px)';
  track.innerHTML = strip.map(rouletteCardHtml).join('');

  // Force layout
  track.getBoundingClientRect();

  const viewportWidth = $('.roulette-viewport').clientWidth;
  const firstItem = track.firstElementChild;
  const itemWidth = firstItem ? firstItem.offsetWidth : 310;
  const gap = 12;
  const paddingLeft = 12;
  const jitter = (Math.random() - 0.5) * 100;
  const targetCenter = paddingLeft + targetIdx * (itemWidth + gap) + itemWidth / 2;
  const offset = targetCenter - viewportWidth / 2 + jitter;

  track.style.transition = 'transform 4.2s cubic-bezier(0.12, 0.85, 0.18, 1)';
  track.style.transform = `translateX(-${Math.max(0, offset)}px)`;

  setTimeout(async () => {
    state.spinning = false;
    state.currentWinner = winner;
    $('#spinBtn').disabled = false;
    await showWinnerPanel(winner);
  }, 4300);
}

async function showWinnerPanel(game) {
  const panel = $('#winnerPanel');
  panel.classList.remove('hidden');
  const isShortlisted = state.userState.shortlistAppIds.includes(game.appid);

  panel.innerHTML = `
    <div class="winner-cover">
      <img id="winnerImg" src="${headerImg(game.appid)}" alt="${escapeHtml(game.name)}" onerror="handleImgError(this, ${game.appid}, '${escapeHtml(game.name).replace(/'/g, '')}')" />
    </div>
    <div class="winner-info">
      <div>
        <h2>${escapeHtml(game.name)}</h2>
      </div>
      <div class="badges" id="winnerBadges">
        <span class="badge">⏱ Наиграно: ${formatHours(game.playtimeForever)}</span>
        ${game.installed ? `<span class="badge installed">💾 Установлена на ПК</span>` : `<span class="badge">☁️ Не установлена</span>`}
        ${
          typeof game.steamRating === 'number'
            ? `<span class="badge score">${escapeHtml(
                game.reviewLabel ? `${game.reviewLabel} (${game.steamRating}%)` : `Отзывы Steam: ${game.steamRating}%`
              )}</span>`
            : ''
        }
        ${game.fromFamily ? `<span class="badge">👨‍👩‍👧‍👦 Семья${game.familyOwner ? ` (${escapeHtml(game.familyOwner)})` : ''}</span>` : ''}
      </div>
      <p class="winner-desc" id="winnerDesc">Загружаем описание из Steam Store...</p>
      <div class="winner-actions">
        ${
          game.installed
            ? `<button class="btn btn-accent" id="winPlayBtn">▶ Играть в Steam</button>`
            : `<button class="btn btn-primary" id="winInstallBtn">⬇ Установить в Steam</button>`
        }
        <button class="btn btn-ghost" id="winShortlistBtn">${isShortlisted ? '★ В списке «На вечер»' : '☆ На вечер'}</button>
        <button class="btn btn-danger" id="winHideBtn">🙈 Скрыть навсегда</button>
        <button class="btn btn-ghost" id="winStoreBtn">Страница в Steam ↗</button>
      </div>
    </div>
  `;

  if (game.installed) {
    $('#winPlayBtn').onclick = () => window.nextplay.launchGame(game.appid);
  } else {
    $('#winInstallBtn').onclick = () => window.nextplay.installGame(game.appid);
  }

  $('#winShortlistBtn').onclick = async () => {
    toggleShortlist(game.appid);
    await showWinnerPanel(game);
  };

  $('#winHideBtn').onclick = async () => {
    hideGame(game.appid);
    panel.classList.add('hidden');
  };

  $('#winStoreBtn').onclick = () =>
    window.nextplay.openExternal(`https://store.steampowered.com/app/${game.appid}/`);

  const details = await window.nextplay.getGameDetails(game.appid);
  if (state.currentWinner?.appid !== game.appid) return;

  const descEl = $('#winnerDesc');
  const badgesEl = $('#winnerBadges');
  if (details && !details.notFound && !details.error) {
    state.metadata[String(game.appid)] = details;
    if (details.headerImage && $('#winnerImg')) {
      $('#winnerImg').src = details.headerImage;
    }
    descEl.textContent = details.shortDescription || 'Описание отсутствует.';
    if (details.metacritic) {
      badgesEl.insertAdjacentHTML('beforeend', `<span class="badge score">Metacritic: ${details.metacritic}</span>`);
    }
    if (details.genres?.length) {
      badgesEl.insertAdjacentHTML(
        'beforeend',
        details.genres.slice(0, 3).map((g) => `<span class="badge">${escapeHtml(g)}</span>`).join('')
      );
    }
  } else {
    descEl.textContent = 'Не удалось загрузить описание из магазина Steam.';
  }
}

/* ================= SWIPE MODE ================= */
function renderSwipeCard(filtered) {
  const container = $('#swipeCardContainer');
  if (!filtered.length) {
    container.innerHTML = `<div class="empty-state"><h3>Пусто!</h3><p>Нет игр под текущие фильтры. Измени фильтр слева.</p></div>`;
    return;
  }

  if (!state.swipePool.length) {
    state.swipePool = [...filtered].sort(() => Math.random() - 0.5);
    state.swipeIndex = 0;
  }

  const game = state.swipePool[state.swipeIndex % state.swipePool.length];
  if (!game) return;

  const isShortlisted = state.userState.shortlistAppIds.includes(game.appid);
  container.innerHTML = `
    <div class="swipe-card">
      <img id="swipeImg" class="swipe-banner" src="${headerImg(game.appid)}" alt="${escapeHtml(game.name)}" onerror="handleImgError(this, ${game.appid}, '${escapeHtml(game.name).replace(/'/g, '')}')" />
      <div class="swipe-body">
        <h2>${escapeHtml(game.name)}</h2>
        <div class="badges" id="swipeBadges">
          <span class="badge">⏱ ${formatHours(game.playtimeForever)}</span>
          ${game.installed ? `<span class="badge installed">💾 Установлена</span>` : `<span class="badge">☁️ В облаке</span>`}
          ${
            typeof game.steamRating === 'number'
              ? `<span class="badge score">${escapeHtml(
                  game.reviewLabel ? `${game.reviewLabel} (${game.steamRating}%)` : `Отзывы: ${game.steamRating}%`
                )}</span>`
              : ''
          }
        </div>
        <p class="winner-desc" id="swipeDesc">Загрузка описания...</p>
        <div class="swipe-controls">
          <button class="btn btn-danger" id="swHide">← Скрыть</button>
          <button class="btn btn-ghost" id="swSkip">↓ Пропустить</button>
          <button class="btn btn-primary" id="swKeep">${isShortlisted ? '★ В списке' : '→ На вечер'}</button>
          <button class="btn btn-accent" id="swPlay">${game.installed ? '▶ Играть' : '⬇ Установить'}</button>
        </div>
      </div>
    </div>
  `;

  $('#swHide').onclick = () => swipeAction('hide', game);
  $('#swSkip').onclick = () => swipeAction('skip', game);
  $('#swKeep').onclick = () => swipeAction('keep', game);
  $('#swPlay').onclick = () =>
    game.installed ? window.nextplay.launchGame(game.appid) : window.nextplay.installGame(game.appid);

  window.nextplay.getGameDetails(game.appid).then((details) => {
    const desc = $('#swipeDesc');
    const badges = $('#swipeBadges');
    if (!desc) return;
    if (details && !details.notFound && !details.error) {
      state.metadata[String(game.appid)] = details;
      if (details.headerImage && $('#swipeImg')) {
        $('#swipeImg').src = details.headerImage;
      }
      desc.textContent = details.shortDescription || 'Описание отсутствует.';
      if (details.metacritic) {
        badges?.insertAdjacentHTML('beforeend', `<span class="badge score">MC: ${details.metacritic}</span>`);
      }
      if (details.genres?.length) {
        badges?.insertAdjacentHTML(
          'beforeend',
          details.genres.slice(0, 3).map((g) => `<span class="badge">${escapeHtml(g)}</span>`).join('')
        );
      }
    } else {
      desc.textContent = 'Описание недоступно.';
    }
  });
}

async function swipeAction(action, game) {
  if (action === 'hide') {
    await hideGame(game.appid, false);
    state.swipePool = state.swipePool.filter((g) => g.appid !== game.appid);
  } else if (action === 'keep') {
    if (!state.userState.shortlistAppIds.includes(game.appid)) {
      await toggleShortlist(game.appid, false);
    }
    state.swipeIndex++;
  } else {
    state.swipeIndex++;
  }
  renderAll();
  hydrateMissingAssets();
}

/* ================= LIBRARY GRID ================= */
function renderLibraryGrid(filtered) {
  const grid = $('#libraryGrid');
  if (!filtered.length) {
    grid.innerHTML = `<div class="muted">Ничего не найдено по текущим фильтрам.</div>`;
    return;
  }

  const slice = filtered.slice(0, state.libraryLimit);
  const shortlistSet = new Set(state.userState.shortlistAppIds);

  grid.innerHTML = slice
    .map(
      (g) => `
    <div class="game-card" data-appid="${g.appid}">
      <div class="game-thumb">
        <img src="${headerImg(g.appid)}" alt="${escapeHtml(g.name)}" loading="lazy" onerror="handleImgError(this, ${g.appid}, '${escapeHtml(g.name).replace(/'/g, '')}')" />
        ${g.installed ? `<span class="game-pill installed">Установлена</span>` : ''}
      </div>
      <div class="game-card-body">
        <div class="game-card-title">${escapeHtml(g.name)}</div>
        <div class="game-card-meta">
          <span>⏱ ${formatHours(g.playtimeForever)}</span>
          <span>${typeof g.steamRating === 'number' ? `👍 ${g.steamRating}% ` : ''}${shortlistSet.has(g.appid) ? '⭐' : ''}</span>
        </div>
      </div>
    </div>
  `
    )
    .join('');

  if (filtered.length > state.libraryLimit) {
    grid.insertAdjacentHTML(
      'beforeend',
      `<div style="grid-column: 1 / -1; text-align: center; padding: 12px;">
        <button id="loadMoreBtn" class="btn btn-ghost">Показать ещё (${filtered.length - state.libraryLimit} осталось)</button>
      </div>`
    );
    $('#loadMoreBtn').onclick = () => {
      state.libraryLimit += 120;
      renderLibraryGrid(filtered);
    };
  }

  $$('.game-card').forEach((card) => {
    card.onclick = () => openDetailsModal(Number(card.dataset.appid));
  });
}

async function openDetailsModal(appid) {
  const game = state.library.games.find((g) => g.appid === appid);
  if (!game) return;

  $('#detailsTitle').textContent = game.name;
  $('#detailsModal').classList.remove('hidden');

  const isHidden = state.userState.hiddenAppIds.includes(appid);
  const isShort = state.userState.shortlistAppIds.includes(appid);

  $('#detailsBody').innerHTML = `
    <img id="detImg" src="${headerImg(appid)}" style="width:100%; border-radius: 10px;" onerror="handleImgError(this, ${appid}, '${escapeHtml(game.name).replace(/'/g, '')}')" />
    <div class="badges" id="detBadges">
      <span class="badge">⏱ Наиграно: ${formatHours(game.playtimeForever)}</span>
      ${game.installed ? `<span class="badge installed">💾 Установлена на ПК</span>` : `<span class="badge">☁️ Не установлена</span>`}
      ${
        typeof game.steamRating === 'number'
          ? `<span class="badge score">${escapeHtml(
              game.reviewLabel ? `${game.reviewLabel} (${game.steamRating}%)` : `Отзывы: ${game.steamRating}%`
            )}</span>`
          : ''
      }
    </div>
    <p class="winner-desc" id="detDesc">Загрузка описания...</p>
    <div class="winner-actions">
      ${
        game.installed
          ? `<button class="btn btn-accent" id="detPlay">▶ Играть</button>`
          : `<button class="btn btn-primary" id="detInstall">⬇ Установить</button>`
      }
      <button class="btn btn-ghost" id="detShort">${isShort ? '★ Убрать из «На вечер»' : '☆ В список «На вечер»'}</button>
      <button class="btn btn-danger" id="detHide">${isHidden ? 'Вернуть из скрытых' : '🙈 Скрыть'}</button>
      <button class="btn btn-ghost" id="detStore">Steam Store ↗</button>
    </div>
  `;

  if (game.installed) $('#detPlay').onclick = () => window.nextplay.launchGame(appid);
  else $('#detInstall').onclick = () => window.nextplay.installGame(appid);

  $('#detShort').onclick = async () => {
    await toggleShortlist(appid);
    openDetailsModal(appid);
  };
  $('#detHide').onclick = async () => {
    await hideGame(appid);
    $('#detailsModal').classList.add('hidden');
  };
  $('#detStore').onclick = () =>
    window.nextplay.openExternal(`https://store.steampowered.com/app/${appid}/`);

  const details = await window.nextplay.getGameDetails(appid);
  const desc = $('#detDesc');
  const badges = $('#detBadges');
  if (desc && details && !details.notFound && !details.error) {
    state.metadata[String(appid)] = details;
    if (details.headerImage && $('#detImg')) {
      $('#detImg').src = details.headerImage;
    }
    desc.textContent = details.shortDescription || 'Описание отсутствует.';
    if (details.metacritic) {
      badges?.insertAdjacentHTML('beforeend', `<span class="badge score">Metacritic: ${details.metacritic}</span>`);
    }
    if (details.genres?.length) {
      badges?.insertAdjacentHTML(
        'beforeend',
        details.genres.map((g) => `<span class="badge">${escapeHtml(g)}</span>`).join('')
      );
    }
  } else if (desc) {
    desc.textContent = 'Описание недоступно.';
  }
}

/* ================= STATE MUTATIONS ================= */
async function toggleShortlist(appid, rerender = true) {
  const idx = state.userState.shortlistAppIds.indexOf(appid);
  if (idx === -1) state.userState.shortlistAppIds.push(appid);
  else state.userState.shortlistAppIds.splice(idx, 1);
  await saveUserState();
  if (rerender) renderAll();
}

async function hideGame(appid, rerender = true) {
  const idx = state.userState.hiddenAppIds.indexOf(appid);
  if (idx === -1) state.userState.hiddenAppIds.push(appid);
  else state.userState.hiddenAppIds.splice(idx, 1);
  await saveUserState();
  if (rerender) renderAll();
}

/* ================= CONNECT MODAL ================= */
async function openConnectModal() {
  $('#connectError').classList.add('hidden');
  $('#profileInput').value = state.userState.config?.profileInput || '';
  $('#familyInput').value = state.userState.config?.familyInputs || '';
  $('#apiKeyInput').value = state.userState.config?.apiKey || '';
  $('#connectModal').classList.remove('hidden');

  try {
    const local = await window.nextplay.scanLocal();
    if (local.users?.length) {
      $('#localUsersBox').classList.remove('hidden');
      $('#localUsersList').innerHTML = local.users
        .map(
          (u) =>
            `<button class="user-chip" data-steamid="${escapeHtml(u.steamId)}">${escapeHtml(
              u.personaName
            )} (${u.steamId.slice(-4)})</button>`
        )
        .join('');
      $$('.user-chip').forEach((btn) => {
        btn.onclick = () => {
          $('#profileInput').value = btn.dataset.steamid;
        };
      });
    }
  } catch (_) {}
}

async function syncSteamProfile() {
  const profileInput = $('#profileInput').value.trim();
  const familyInputs = $('#familyInput').value.trim();
  const apiKey = $('#apiKeyInput').value.trim();
  const errEl = $('#connectError');
  const btn = $('#syncProfileBtn');

  errEl.classList.add('hidden');
  btn.disabled = true;
  btn.textContent = 'Загрузка...';

  try {
    state.userState.config = { profileInput, familyInputs, apiKey };
    await saveUserState();

    const lib = await window.nextplay.loadProfile({ profileInput, familyInputs, apiKey });
    state.library = lib;
    state.swipePool = [];
    $('#connectModal').classList.add('hidden');
    renderAll();
    hydrateMissingAssets();
  } catch (e) {
    const cleanMsg = (e.message || 'Ошибка загрузки профиля').replace(
      /^Error invoking remote method '[^']+':\s*(Error:\s*)?/i,
      ''
    );
    errEl.textContent = cleanMsg;
    errEl.classList.remove('hidden');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Загрузить библиотеку';
  }
}

async function loadLocalOnly() {
  const errEl = $('#connectError');
  const btn = $('#loadLocalOnlyBtn');
  errEl.classList.add('hidden');
  btn.disabled = true;

  try {
    const lib = await window.nextplay.loadLocalOnly();
    state.library = lib;
    state.swipePool = [];
    $('#connectModal').classList.add('hidden');
    renderAll();
    hydrateMissingAssets();
  } catch (e) {
    errEl.textContent = e.message || 'Не удалось прочитать локальный Steam';
    errEl.classList.remove('hidden');
  } finally {
    btn.disabled = false;
  }
}

async function hydrateMissingAssets() {
  if (!state.library?.games?.length) return;
  const missing = state.library.games
    .filter(
      (g) =>
        !g.headerImage ||
        typeof g.isOnlineOnly !== 'boolean' ||
        typeof g.isCoop !== 'boolean' ||
        g.steamRating === undefined
    )
    .map((g) => g.appid);
  if (!missing.length) return;
  try {
    const assets = await window.nextplay.hydrateAssets(missing);
    let updated = false;
    for (const g of state.library.games) {
      const info = assets[g.appid];
      if (!info) continue;
      if (info.headerImage && g.headerImage !== info.headerImage) {
        g.headerImage = info.headerImage;
        updated = true;
      }
      if (typeof info.isOnlineOnly === 'boolean' && g.isOnlineOnly !== info.isOnlineOnly) {
        g.isOnlineOnly = info.isOnlineOnly;
        updated = true;
      }
      if (typeof info.isCoop === 'boolean' && g.isCoop !== info.isCoop) {
        g.isCoop = info.isCoop;
        updated = true;
      }
      if (info.steamRating !== undefined && g.steamRating !== info.steamRating) {
        g.steamRating = info.steamRating;
        g.reviewLabel = info.reviewLabel;
        updated = true;
      }
    }
    if (updated) renderAll();
  } catch (_) {}
}

/* ================= INIT & EVENTS ================= */
async function init() {
  const initial = await window.nextplay.getState();
  state.userState = initial.userState;
  state.library = initial.libraryCache;
  state.metadata = initial.metadataCache || {};

  // Tabs
  $$('.tab-btn').forEach((btn) => {
    btn.onclick = () => {
      $$('.tab-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.activeTab = btn.dataset.tab;
      state.swipePool = [];
      renderAll();
    };
  });

  // Presets
  $$('.preset-btn').forEach((btn) => {
    btn.onclick = () => {
      $$('.preset-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.preset = btn.dataset.preset;
      state.swipePool = [];
      state.libraryLimit = 120;
      $('#rouletteTrack').innerHTML = '';
      renderAll();
    };
  });

  $('#searchInput').oninput = (e) => {
    state.search = e.target.value;
    state.swipePool = [];
    $('#rouletteTrack').innerHTML = '';
    renderAll();
  };

  $('#onlyInstalledCheck').onchange = (e) => {
    state.onlyInstalled = e.target.checked;
    state.swipePool = [];
    $('#rouletteTrack').innerHTML = '';
    renderAll();
  };

  $('#excludeOnlineCheck').onchange = (e) => {
    state.excludeOnline = e.target.checked;
    state.swipePool = [];
    $('#rouletteTrack').innerHTML = '';
    renderAll();
  };

  $('#excludeZeroCheck').onchange = (e) => {
    state.excludeHeavyPlayed = e.target.checked;
    state.swipePool = [];
    $('#rouletteTrack').innerHTML = '';
    renderAll();
  };

  $('#minRatingSelect').onchange = (e) => {
    state.minRating = Number(e.target.value || 0);
    state.swipePool = [];
    $('#rouletteTrack').innerHTML = '';
    renderAll();
  };

  $('#sortSelect').onchange = (e) => {
    state.sort = e.target.value;
    renderAll();
  };

  $('#spinBtn').onclick = spinRoulette;
  $('#rouletteTrack').onclick = async (e) => {
    if (state.spinning) return;
    const item = e.target.closest('.roulette-item');
    if (!item) return;
    const appid = Number(item.dataset.appid);
    const game = state.library?.games?.find((g) => g.appid === appid);
    if (!game) return;
    $$('.roulette-item').forEach((el) => el.classList.remove('selected'));
    item.classList.add('selected');
    state.currentWinner = game;
    await showWinnerPanel(game);
  };
  $('#openConnectBtn').onclick = openConnectModal;
  $('#emptyConnectBtn').onclick = openConnectModal;
  $('#closeModalBtn').onclick = () => $('#connectModal').classList.add('hidden');
  $('#closeDetailsBtn').onclick = () => $('#detailsModal').classList.add('hidden');
  $('#syncProfileBtn').onclick = syncSteamProfile;
  $('#loadLocalOnlyBtn').onclick = loadLocalOnly;
  $('#getApiKeyLink').onclick = (e) => {
    e.preventDefault();
    window.nextplay.openExternal('https://steamcommunity.com/dev/apikey');
  };

  // Keyboard shortcuts in swipe mode
  document.addEventListener('keydown', (e) => {
    if (state.activeTab !== 'swipe') return;
    if (!$('#connectModal').classList.contains('hidden')) return;
    if (!$('#detailsModal').classList.contains('hidden')) return;
    if (document.activeElement?.tagName === 'INPUT') return;

    const current = state.swipePool[state.swipeIndex % (state.swipePool.length || 1)];
    if (!current) return;

    if (e.key === 'ArrowLeft') swipeAction('hide', current);
    else if (e.key === 'ArrowDown') swipeAction('skip', current);
    else if (e.key === 'ArrowRight') swipeAction('keep', current);
    else if (e.key === 'Enter') {
      current.installed ? window.nextplay.launchGame(current.appid) : window.nextplay.installGame(current.appid);
    }
  });

  renderAll();
  hydrateMissingAssets();
}

init();
