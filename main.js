const { app, BrowserWindow, ipcMain, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const {
  scanLocalSteam,
  resolveSteamId,
  fetchOwnedGamesViaApi,
  fetchOwnedGamesPublicXml,
  fetchStoreDetails,
  fetchBatchAssets,
} = require('./steamService');

let mainWindow;

function getDataFile(name) {
  return path.join(app.getPath('userData'), name);
}

function readJsonSafe(filePath, fallback) {
  try {
    if (fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    }
  } catch (_) {}
  return fallback;
}

function writeJsonSafe(filePath, data) {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
  } catch (e) {
    console.error('Failed to write JSON:', filePath, e);
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 980,
    minHeight: 660,
    backgroundColor: '#0b1017',
    autoHideMenuBar: true,
    title: 'NextPlay — Умный подбор игр из Steam',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

app.whenReady().then(() => {
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// IPC handlers
ipcMain.handle('app:getState', () => {
  const userState = readJsonSafe(getDataFile('state.json'), {
    config: { profileInput: '', apiKey: '' },
    hiddenAppIds: [],
    shortlistAppIds: [],
    notes: {},
  });
  const libraryCache = readJsonSafe(getDataFile('library-cache.json'), null);
  const metadataCache = readJsonSafe(getDataFile('metadata-cache.json'), {});
  return { userState, libraryCache, metadataCache };
});

ipcMain.handle('app:saveState', (_event, nextState) => {
  writeJsonSafe(getDataFile('state.json'), nextState);
  return { ok: true };
});

ipcMain.handle('steam:scanLocal', async () => {
  return await scanLocalSteam();
});

ipcMain.handle('steam:loadProfile', async (_event, { profileInput, familyInputs, apiKey }) => {
  const local = await scanLocalSteam();
  const installedMap = new Map(local.installedGames.map((g) => [g.appid, g]));

  let result;
  const trimmedKey = (apiKey || '').trim();
  const trimmedProfile = (profileInput || '').trim();

  if (trimmedKey) {
    const steamId = await resolveSteamId(trimmedProfile, trimmedKey);
    result = await fetchOwnedGamesViaApi(steamId, trimmedKey);
  } else {
    result = await fetchOwnedGamesPublicXml(trimmedProfile);
  }

  const gameMap = new Map();
  for (const g of result.games) {
    const inst = installedMap.get(g.appid);
    gameMap.set(g.appid, {
      ...g,
      installed: Boolean(inst),
      sizeOnDisk: inst ? inst.sizeOnDisk : 0,
      fromFamily: false,
    });
  }

  // Optional family member profiles
  const extraList = (familyInputs || '')
    .split(/[\n,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  if (trimmedKey && extraList.length > 0) {
    for (const extra of extraList) {
      try {
        const famId = await resolveSteamId(extra, trimmedKey);
        const famRes = await fetchOwnedGamesViaApi(famId, trimmedKey);
        for (const fg of famRes.games) {
          if (!gameMap.has(fg.appid)) {
            const inst = installedMap.get(fg.appid);
            gameMap.set(fg.appid, {
              ...fg,
              playtimeForever: 0, // user's own playtime is 0 if not in their owned list
              installed: Boolean(inst),
              sizeOnDisk: inst ? inst.sizeOnDisk : 0,
              fromFamily: true,
              familyOwner: famRes.player?.personaName || famId,
            });
          }
        }
      } catch (e) {
        console.warn('Family profile load failed:', extra, e.message);
      }
    }
  }

  // Also include locally installed games (e.g. installed family games) not returned by API
  for (const inst of local.installedGames) {
    if (!gameMap.has(inst.appid)) {
      gameMap.set(inst.appid, {
        appid: inst.appid,
        name: inst.name,
        playtimeForever: 0,
        playtime2Weeks: 0,
        lastPlayed: inst.lastUpdated || 0,
        iconUrl: null,
        installed: true,
        sizeOnDisk: inst.sizeOnDisk || 0,
        fromFamily: true,
      });
    }
  }

  const mergedGames = Array.from(gameMap.values());
  mergedGames.sort((a, b) => b.playtimeForever - a.playtimeForever);

  const payload = {
    player: result.player,
    games: mergedGames,
    syncedAt: Date.now(),
    localSteamPath: local.steamPath,
  };

  writeJsonSafe(getDataFile('library-cache.json'), payload);
  return payload;
});

ipcMain.handle('steam:loadLocalOnly', async () => {
  const local = await scanLocalSteam();
  if (!local.installedGames.length) {
    throw new Error('Установленные игры Steam на этом ПК не найдены.');
  }
  const games = local.installedGames
    .map((g) => ({
      appid: g.appid,
      name: g.name,
      playtimeForever: 0,
      playtime2Weeks: 0,
      lastPlayed: g.lastUpdated || 0,
      iconUrl: null,
      installed: true,
      sizeOnDisk: g.sizeOnDisk || 0,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  const payload = {
    player: {
      steamId: local.users[0]?.steamId || 'local',
      personaName: local.users[0]?.personaName || 'Локальный Steam',
      avatar: null,
      profileUrl: null,
    },
    games,
    syncedAt: Date.now(),
    localSteamPath: local.steamPath,
    localOnly: true,
  };

  writeJsonSafe(getDataFile('library-cache.json'), payload);
  return payload;
});

ipcMain.handle('steam:hydrateAssets', async (_event, appids) => {
  if (!Array.isArray(appids) || !appids.length) return {};
  const assets = await fetchBatchAssets(appids);
  const libPath = getDataFile('library-cache.json');
  const lib = readJsonSafe(libPath, null);
  if (lib && Array.isArray(lib.games)) {
    let changed = false;
    for (const g of lib.games) {
      const info = assets[g.appid];
      if (!info) continue;
      if (info.headerImage && g.headerImage !== info.headerImage) {
        g.headerImage = info.headerImage;
        changed = true;
      }
      if (typeof info.isOnlineOnly === 'boolean' && g.isOnlineOnly !== info.isOnlineOnly) {
        g.isOnlineOnly = info.isOnlineOnly;
        changed = true;
      }
      if (typeof info.isCoop === 'boolean' && g.isCoop !== info.isCoop) {
        g.isCoop = info.isCoop;
        changed = true;
      }
      if (info.steamRating !== undefined && g.steamRating !== info.steamRating) {
        g.steamRating = info.steamRating;
        g.reviewLabel = info.reviewLabel;
        changed = true;
      }
    }
    if (changed) writeJsonSafe(libPath, lib);
  }
  return assets;
});

ipcMain.handle('steam:getGameDetails', async (_event, appid) => {
  const cachePath = getDataFile('metadata-cache.json');
  const cache = readJsonSafe(cachePath, {});
  const key = String(appid);
  if (cache[key] && !cache[key].notFound) {
    return cache[key];
  }
  try {
    const details = await fetchStoreDetails(appid);
    cache[key] = details;
    writeJsonSafe(cachePath, cache);
    return details;
  } catch (e) {
    return { appid, error: e.message };
  }
});

ipcMain.handle('steam:launchGame', async (_event, appid) => {
  await shell.openExternal(`steam://run/${Number(appid)}`);
  return { ok: true };
});

ipcMain.handle('steam:installGame', async (_event, appid) => {
  await shell.openExternal(`steam://install/${Number(appid)}`);
  return { ok: true };
});

ipcMain.handle('app:openExternal', async (_event, url) => {
  if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
    await shell.openExternal(url);
  }
  return { ok: true };
});
