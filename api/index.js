const express = require('express');
const cors = require('cors');

const app = express();
app.use(cors());

app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', '*');
  next();
});

const BASE_HOST = 'https://ophim1.com';
const DEFAULT_IMG_PATH = 'https://img.ophim.live/uploads/movies/';
const ID_PREFIX = 'thuano:';

const manifest = {
  id: 'com.thuano.ophim',
  version: '1.0.2',
  name: 'ThuanO',
  description: 'Xem phim mới cập nhật trực tiếp (.m3u8) từ OPhim.',
  resources: ['catalog', 'meta', 'stream'],
  types: ['movie', 'series'],
  idPrefixes: [ID_PREFIX],
  catalogs: [
    {
      type: 'movie',
      id: 'thuano_ophim_moi',
      name: '[OPhim] Phim mới cập nhật',
      extra: [{ name: 'skip' }]
    }
  ]
};

async function fetchOPhim(path) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(`${BASE_HOST}${path}`, {
      headers: { 'Accept': 'application/json' },
      signal: controller.signal
    });
    if (!res.ok) return { _error: `HTTP ${res.status}` };
    return await res.json();
  } catch (err) {
    return { _error: err.message };
  } finally {
    clearTimeout(timeout);
  }
}

function buildImageUrl(file, pathImage) {
  if (!file) return '';
  if (file.startsWith('http://') || file.startsWith('https://')) return file;
  const base = (pathImage || DEFAULT_IMG_PATH).replace(/\/$/, '');
  return `${base}/${file.replace(/^\/+/, '')}`;
}

function stripHtml(text) {
  return String(text || '').replace(/<[^>]*>/g, '').trim();
}

function parseExtra(extraStr) {
  const params = {};
  if (!extraStr) return params;
  extraStr.split('&').forEach((pair) => {
    const [k, v] = pair.split('=');
    if (k && v !== undefined) params[k] = decodeURIComponent(v);
  });
  return params;
}

app.get('/', (req, res) => {
  res.send('ThuanO Stremio Addon (OPhim) đang hoạt động. Truy cập /manifest.json hoặc /debug để kiểm tra.');
});

app.get('/debug', async (req, res) => {
  const test = await fetchOPhim('/danh-sach/phim-moi-cap-nhat?page=1');
  const items = test?.items || [];
  res.json({
    ok: !test._error && items.length > 0,
    error: test._error || null,
    count: items.length,
    pathImage: test?.pathImage || DEFAULT_IMG_PATH,
    sample: items[0] || null
  });
});

app.get('/manifest.json', (req, res) => {
  res.setHeader('Cache-Control', 'max-age=3600, public');
  res.json(manifest);
});

// 1. Catalog: Danh sách phim mới cập nhật từ OPhim
app.get(['/catalog/:type/:id.json', '/catalog/:type/:id/:extra.json'], async (req, res) => {
  const { extra } = req.params;
  const extraParams = parseExtra(extra);
  const skip = parseInt(extraParams.skip || '0', 10);
  const page = Math.floor(skip / 24) + 1;

  const data = await fetchOPhim(`/danh-sach/phim-moi-cap-nhat?page=${page}`);
  const pathImage = data?.pathImage || DEFAULT_IMG_PATH;
  const items = data?.items || [];

  const metas = items.map((item) => {
    const itemType = item?.tmdb?.type === 'tv' ? 'series' : 'movie';
    return {
      id: `${ID_PREFIX}${item.slug}`,
      type: itemType,
      name: item.name || item.origin_name || 'Không rõ tên',
      poster: buildImageUrl(item.thumb_url || item.poster_url, pathImage),
      background: buildImageUrl(item.poster_url || item.thumb_url, pathImage),
      releaseInfo: item.year ? String(item.year) : undefined,
      description: item.origin_name || ''
    };
  });

  res.setHeader('Cache-Control', 'max-age=600, public');
  res.json({ metas });
});

// 2. Meta: Chi tiết phim & danh sách tập
app.get('/meta/:type/:id.json', async (req, res) => {
  const { type, id } = req.params;
  if (!id.startsWith(ID_PREFIX)) return res.json({ meta: null });

  const slug = id.replace(ID_PREFIX, '');
  const data = await fetchOPhim(`/phim/${slug}`);
  const movie = data?.movie;
  if (!movie) return res.json({ meta: null });

  const episodes = data?.episodes || [];
  const totalEpInServer = episodes[0]?.server_data?.length || 0;
  const isSeries = type === 'series' || movie.type === 'series' || totalEpInServer > 1;

  const meta = {
    id,
    type: isSeries ? 'series' : 'movie',
    name: movie.name || movie.origin_name,
    poster: buildImageUrl(movie.thumb_url || movie.poster_url),
    background: buildImageUrl(movie.poster_url || movie.thumb_url),
    description: stripHtml(movie.content),
    releaseInfo: movie.year ? String(movie.year) : undefined,
    runtime: movie.time || undefined,
    genres: Array.isArray(movie.category) ? movie.category.map((c) => c.name).filter(Boolean) : undefined,
    director: Array.isArray(movie.director) ? movie.director.filter(Boolean) : undefined,
    cast: Array.isArray(movie.actor) ? movie.actor.filter(Boolean) : undefined
  };

  if (isSeries && Array.isArray(episodes)) {
    const epMap = new Map();
    episodes.forEach((server) => {
      (server.server_data || []).forEach((ep, idx) => {
        const epKey = ep.slug || String(idx + 1);
        if (!epMap.has(epKey)) {
          epMap.set(epKey, {
            id: `${ID_PREFIX}${slug}:${epKey}`,
            title: `Tập ${ep.name}`,
            season: 1,
            episode: idx + 1
          });
        }
      });
    });
    meta.videos = Array.from(epMap.values());
  }

  res.setHeader('Cache-Control', 'max-age=1800, public');
  res.json({ meta });
});

// 3. Stream: Trả link .m3u8 phát trực tiếp trên Stremio / Nuvio
app.get('/stream/:type/:id.json', async (req, res) => {
  const { type, id } = req.params;
  if (!id.startsWith(ID_PREFIX)) return res.json({ streams: [] });

  const raw = id.replace(ID_PREFIX, '');
  const [slug, epSlug] = raw.split(':');

  const data = await fetchOPhim(`/phim/${slug}`);
  const movie = data?.movie;
  const episodes = data?.episodes || [];
  const streams = [];

  episodes.forEach((server) => {
    const serverName = server.server_name || 'OPhim';
    const items = server.server_data || [];
    const targetEp = !epSlug ? items[0] : items.find((ep) => ep.slug === epSlug);
    if (!targetEp) return;

    if (targetEp.link_m3u8) {
      streams.push({
        name: `ThuanO\n${serverName}`,
        title: `${movie?.name || slug} - Tập ${targetEp.name} (${movie?.quality || 'HD'} • ${movie?.lang || 'Vietsub'})`,
        url: targetEp.link_m3u8
      });
    } else if (targetEp.link_embed) {
      streams.push({
        name: `ThuanO\n${serverName}`,
        title: `${movie?.name || slug} - Tập ${targetEp.name} (Mở trình duyệt)`,
        externalUrl: targetEp.link_embed
      });
    }
  });

  res.setHeader('Cache-Control', 'max-age=600, public');
  res.json({ streams });
});

if (require.main === module) {
  const PORT = process.env.PORT || 7000;
  app.listen(PORT, () => console.log(`ThuanO Addon (OPhim): http://localhost:${PORT}/manifest.json`));
}

module.exports = app;
