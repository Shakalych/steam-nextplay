const fs = require('fs');
const path = require('path');
const https = require('https');
const { execFile } = require('child_process');

function fetchJson(url, timeoutMs = 12000) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        headers: {
          'User-Agent': 'NextPlay-SteamPicker/1.0',
          'Accept': 'application/json, text/plain, */*',
        },
        timeout: timeoutMs,
      },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          const nextUrl = new URL(res.headers.location, url).toString();
          return fetchJson(nextUrl, timeoutMs).then(resolve, reject);
        }
        let raw = '';
        res.on('data', (chunk) => (raw += chunk));
        res.on('end', () => {
          if (res.statusCode !== 200) {
            return reject(new Error(`HTTP ${res.statusCode}`));
          }
          try {
            resolve(JSON.parse(raw));
          } catch (e) {
            reject(new Error('Invalid JSON response'));
          }
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy(new Error('Request timeout'));
    });
  });
}

function fetchText(url, timeoutMs = 12000) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        },
        timeout: timeoutMs,
      },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          const nextUrl = new URL(res.headers.location, url).toString();
          if (nextUrl.includes('/login')) {
            return reject(
              new Error(
                'Steam закрыл публичный доступ к списку игр без авторизации. Вставьте бесплатный Steam Web API Key (ссылка выше) или нажмите «Только установленные на ПК».'
              )
            );
          }
          return fetchText(nextUrl, timeoutMs).then(resolve, reject);
        }
        let raw = '';
        res.on('data', (chunk) => (raw += chunk));
        res.on('end', () => {
          if (res.statusCode !== 200) {
            return reject(new Error(`HTTP ${res.statusCode}`));
          }
          resolve({ url: res.responseUrl || url, body: raw });
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy(new Error('Request timeout'));
    });
  });
}

/**
 * Minimal VDF/ACF parser for Steam's Valve Data Format files.
 */
function parseVdf(text) {
  const root = {};
  const stack = [root];
  let currentKey = null;
  const tokenRegex = /"([^"\\]*(?:\\.[^"\\]*)*)"|(\{)|(\})/g;
  let match;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match[1] !== undefined) {
      const val = match[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\');
      if (currentKey === null) {
        currentKey = val;
      } else {
        stack[stack.length - 1][currentKey] = val;
        currentKey = null;
      }
    } else if (match[2]) {
      const obj = {};
      if (currentKey !== null) {
        stack[stack.length - 1][currentKey] = obj;
        currentKey = null;
      }
      stack.push(obj);
    } else if (match[3]) {
      if (stack.length > 1) stack.pop();
      currentKey = null;
    }
  }
  return root;
}

function getSteamInstallPath() {
  return new Promise((resolve) => {
    execFile(
      'reg',
      ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath'],
      { windowsHide: true },
      (err, stdout) => {
        if (!err && stdout) {
          const m = stdout.match(/SteamPath\s+REG_SZ\s+(.+)/i);
          if (m && m[1]) {
            const p = path.normalize(m[1].trim());
            if (fs.existsSync(p)) return resolve(p);
          }
        }
        const fallbacks = [
          'C:\\Program Files (x86)\\Steam',
          'C:\\Program Files\\Steam',
          'D:\\Steam',
          'D:\\Program Files (x86)\\Steam',
        ];
        for (const fb of fallbacks) {
          if (fs.existsSync(fb)) return resolve(fb);
        }
        resolve(null);
      }
    );
  });
}

async function scanLocalSteam() {
  const steamPath = await getSteamInstallPath();
  if (!steamPath) {
    return { steamPath: null, users: [], installedGames: [] };
  }

  // 1. Logged-in users
  const users = [];
  const loginUsersPath = path.join(steamPath, 'config', 'loginusers.vdf');
  if (fs.existsSync(loginUsersPath)) {
    try {
      const vdf = parseVdf(fs.readFileSync(loginUsersPath, 'utf8'));
      const usersObj = vdf.users || {};
      for (const [steamId, info] of Object.entries(usersObj)) {
        users.push({
          steamId,
          accountName: info.AccountName || '',
          personaName: info.PersonaName || info.AccountName || steamId,
          mostRecent: info.MostRecent === '1',
          timestamp: Number(info.Timestamp || 0),
        });
      }
      users.sort((a, b) => Number(b.mostRecent) - Number(a.mostRecent) || b.timestamp - a.timestamp);
    } catch (_) {}
  }

  // 2. Library folders & installed appmanifests
  const libraryPaths = new Set([steamPath]);
  const libVdfPath = path.join(steamPath, 'steamapps', 'libraryfolders.vdf');
  const libVdfConfigPath = path.join(steamPath, 'config', 'libraryfolders.vdf');
  const targetLibFile = fs.existsSync(libVdfPath) ? libVdfPath : libVdfConfigPath;

  if (fs.existsSync(targetLibFile)) {
    try {
      const vdf = parseVdf(fs.readFileSync(targetLibFile, 'utf8'));
      const folders = vdf.libraryfolders || vdf.LibraryFolders || {};
      for (const [k, entry] of Object.entries(folders)) {
        if (typeof entry === 'string' && fs.existsSync(entry)) {
          libraryPaths.add(path.normalize(entry));
        } else if (entry && typeof entry === 'object' && entry.path && fs.existsSync(entry.path)) {
          libraryPaths.add(path.normalize(entry.path));
        } else if (/^\d+$/.test(k) && typeof entry === 'string' && fs.existsSync(entry)) {
          libraryPaths.add(path.normalize(entry));
        }
      }
    } catch (_) {}
  }

  const installedMap = new Map();
  for (const lib of libraryPaths) {
    const steamappsDir = path.join(lib, 'steamapps');
    if (!fs.existsSync(steamappsDir)) continue;
    try {
      const files = fs.readdirSync(steamappsDir);
      for (const file of files) {
        if (!/^appmanifest_\d+\.acf$/i.test(file)) continue;
        try {
          const content = fs.readFileSync(path.join(steamappsDir, file), 'utf8');
          const acf = parseVdf(content);
          const state = acf.AppState || {};
          const appid = Number(state.appid);
          if (!appid || appid === 228980) continue; // skip Steamworks Common Redistributables
          installedMap.set(appid, {
            appid,
            name: state.name || `App ${appid}`,
            sizeOnDisk: Number(state.SizeOnDisk || 0),
            lastUpdated: Number(state.LastUpdated || 0),
            installed: true,
          });
        } catch (_) {}
      }
    } catch (_) {}
  }

  return {
    steamPath,
    users,
    installedGames: Array.from(installedMap.values()),
  };
}

function parseProfileInput(input) {
  const trimmed = (input || '').trim();
  if (!trimmed) return { type: 'empty', value: '' };

  const profilesMatch = trimmed.match(/steamcommunity\.com\/profiles\/(\d{17})/i);
  if (profilesMatch) return { type: 'steamid64', value: profilesMatch[1] };

  const idMatch = trimmed.match(/steamcommunity\.com\/id\/([^/?#]+)/i);
  if (idMatch) return { type: 'vanity', value: idMatch[1] };

  if (/^\d{17}$/.test(trimmed)) return { type: 'steamid64', value: trimmed };

  return { type: 'vanity', value: trimmed.replace(/^@/, '') };
}

async function resolveSteamId(input, apiKey) {
  const parsed = parseProfileInput(input);
  if (parsed.type === 'empty') {
    throw new Error('Укажите ссылку на профиль Steam или SteamID64.');
  }
  if (parsed.type === 'steamid64') {
    return parsed.value;
  }
  if (apiKey) {
    const url = `https://api.steampowered.com/ISteamUser/ResolveVanityURL/v1/?key=${encodeURIComponent(
      apiKey
    )}&vanityurl=${encodeURIComponent(parsed.value)}`;
    const data = await fetchJson(url);
    if (data?.response?.success === 1 && data.response.steamid) {
      return data.response.steamid;
    }
    throw new Error('Не удалось найти Steam-профиль по этому никнейму.');
  }
  throw new Error(
    'Для поиска по короткому имени (id/...) нужен Steam Web API Key или 17-значный SteamID64.'
  );
}

async function fetchOwnedGamesViaApi(steamId, apiKey) {
  const gamesUrl = `https://api.steampowered.com/IPlayerService/GetOwnedGames/v1/?key=${encodeURIComponent(
    apiKey
  )}&steamid=${encodeURIComponent(steamId)}&include_appinfo=1&include_played_free_games=1&include_free_sub=1&format=json`;
  const profileUrl = `https://api.steampowered.com/ISteamUser/GetPlayerSummaries/v2/?key=${encodeURIComponent(
    apiKey
  )}&steamids=${encodeURIComponent(steamId)}`;

  const [gamesRes, profileRes] = await Promise.all([
    fetchJson(gamesUrl),
    fetchJson(profileUrl).catch(() => null),
  ]);

  const rawGames = gamesRes?.response?.games;
  if (!Array.isArray(rawGames)) {
    throw new Error(
      'Профиль скрыт или список игр недоступен. Убедитесь, что в настройках приватности Steam «Доступ к игровой информации» открыт.'
    );
  }

  const player = profileRes?.response?.players?.[0] || null;
  const games = rawGames.map((g) => ({
    appid: g.appid,
    name: g.name,
    playtimeForever: g.playtime_forever || 0, // minutes
    playtime2Weeks: g.playtime_2weeks || 0,
    lastPlayed: g.rtime_last_played || 0,
    iconUrl: g.img_icon_url
      ? `https://media.steampowered.com/steamcommunity/public/images/apps/${g.appid}/${g.img_icon_url}.jpg`
      : null,
  }));

  return {
    player: player
      ? {
          steamId,
          personaName: player.personaname,
          avatar: player.avatarmedium || player.avatar,
          profileUrl: player.profileurl,
        }
      : { steamId, personaName: steamId, avatar: null, profileUrl: null },
    games,
  };
}

/**
 * Fallback: try public XML endpoint if no API key is provided.
 */
async function fetchOwnedGamesPublicXml(input) {
  const parsed = parseProfileInput(input);
  if (parsed.type === 'empty') {
    throw new Error('Укажите ссылку на профиль Steam или SteamID64.');
  }
  const baseUrl =
    parsed.type === 'steamid64'
      ? `https://steamcommunity.com/profiles/${parsed.value}/games/?tab=all&xml=1`
      : `https://steamcommunity.com/id/${encodeURIComponent(parsed.value)}/games/?tab=all&xml=1`;

  const { body } = await fetchText(baseUrl);
  if (!body.includes('<gamesList>') || !body.includes('<game>')) {
    throw new Error(
      'Steam ограничил публичный XML-запрос или требует вход. Добавьте бесплатный Steam Web API Key (ссылка в настройках) — это работает мгновенно и без ограничений.'
    );
  }

  const steamIdMatch = body.match(/<steamID64>(\d+)<\/steamID64>/);
  const nameMatch = body.match(/<steamID><!\[CDATA\[(.*?)\]\]><\/steamID>/);
  const games = [];
  const gameBlocks = body.match(/<game>[\s\S]*?<\/game>/g) || [];
  for (const block of gameBlocks) {
    const appid = Number((block.match(/<appID>(\d+)<\/appID>/) || [])[1]);
    const name = (block.match(/<name><!\[CDATA\[(.*?)\]\]><\/name>/) || [])[1];
    const hoursStr = (block.match(/<hoursOnRecord>([\d.,]+)<\/hoursOnRecord>/) || [])[1] || '0';
    const minutes = Math.round(parseFloat(hoursStr.replace(',', '')) * 60) || 0;
    if (appid && name) {
      games.push({
        appid,
        name,
        playtimeForever: minutes,
        playtime2Weeks: 0,
        lastPlayed: 0,
        iconUrl: null,
      });
    }
  }

  return {
    player: {
      steamId: steamIdMatch ? steamIdMatch[1] : parsed.value,
      personaName: nameMatch ? nameMatch[1] : parsed.value,
      avatar: null,
      profileUrl: null,
    },
    games,
  };
}

async function fetchStoreDetails(appid) {
  const attempts = [
    `https://store.steampowered.com/api/appdetails?appids=${appid}&l=russian`,
    `https://store.steampowered.com/api/appdetails?appids=${appid}&cc=us&l=russian`,
    `https://store.steampowered.com/api/appdetails?appids=${appid}&cc=us&l=english`,
  ];

  let entry = null;
  for (const url of attempts) {
    try {
      const data = await fetchJson(url, 10000);
      const candidate = data?.[String(appid)];
      if (candidate && candidate.success && candidate.data) {
        entry = candidate;
        break;
      }
    } catch (_) {}
  }

  if (!entry) {
    return { appid, notFound: true };
  }
  const d = entry.data;
  return {
    appid,
    type: d.type || 'game',
    shortDescription: d.short_description || '',
    genres: (d.genres || []).map((g) => g.description),
    categories: (d.categories || []).map((c) => c.description),
    metacritic: d.metacritic?.score || null,
    releaseDate: d.release_date?.date || '',
    isFree: Boolean(d.is_free),
    headerImage: d.header_image || null,
    fetchedAt: Date.now(),
  };
}

async function fetchBatchAssets(appids) {
  const result = {};
  const chunkSize = 80;
  for (let i = 0; i < appids.length; i += chunkSize) {
    const chunk = appids.slice(i, i + chunkSize);
    const input = JSON.stringify({
      ids: chunk.map((appid) => ({ appid: Number(appid) })),
      context: { language: 'russian', country_code: 'US' },
      data_request: { include_assets: true, include_basic_info: true, include_reviews: true },
    });
    const url = `https://api.steampowered.com/IStoreBrowseService/GetItems/v1/?input_json=${encodeURIComponent(
      input
    )}`;
    try {
      const data = await fetchJson(url, 12000);
      const items = data?.response?.store_items || [];
      for (const item of items) {
        const appid = item.appid;
        if (!appid) continue;
        const assets = item.assets;
        const playerCats = item.categories?.supported_player_categoryids || [];
        const hasSinglePlayer = playerCats.includes(2);
        const isOnlineOnly = playerCats.length > 0 && !hasSinglePlayer;
        const isCoop = playerCats.some((id) => [9, 38, 39, 24, 48].includes(id));
        const steamRating = item.reviews?.summary_filtered?.percent_positive ?? null;
        const reviewLabel = item.reviews?.summary_filtered?.review_score_label || null;
        let headerImage = null;
        if (assets?.asset_url_format && assets?.header) {
          const rel = assets.asset_url_format.replace('${FILENAME}', assets.header);
          headerImage = `https://shared.fastly.steamstatic.com/store_item_assets/${rel}`;
        }
        result[appid] = {
          headerImage,
          isOnlineOnly,
          isCoop,
          steamRating,
          reviewLabel,
        };
      }
    } catch (_) {}
  }
  return result;
}

module.exports = {
  scanLocalSteam,
  resolveSteamId,
  fetchOwnedGamesViaApi,
  fetchOwnedGamesPublicXml,
  fetchStoreDetails,
  fetchBatchAssets,
};
