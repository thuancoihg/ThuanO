const express = require('express');
const cors = require('cors');

const app = express();
app.use(cors());

app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', '*');
  next();
});

const BASE_API = 'https://api.xink.pro/api/content';
const ID_PREFIX = 'vodphim:';

const manifest = {
  id: 'com.thuan.vodphim',
  version: '1.0.0',
  name: 'ThuanV (VodPhim)',
  description: 'Addon Stremio lấy dữ liệu từ VodPhim (api.xink.pro).',
  resources: ['catalog', 'meta', 'stream'],
  types: ['movie', 'series'],
  idPrefixes: [ID_PREFIX],
  catalogs: [
    { type: 'movie', id: 'vodphim_phim_le', name: '[VodPhim] Phim lẻ mới', extra: [{ name: 'skip' }, { name: 'search' }] },
    { type: 'movie', id: 'vodphim_chieu_rap', name: '[VodPhim] Phim chiếu rạp', extra: [{ name: 'skip' }] },
    { type: 'series', id: 'vodphim_phim_bo', name: '[VodPhim] Phim bộ mới', extra: [{ name: 'skip' }, { name: 'search' }] },
    { type: 'series', id: 'vodphim_dang_chieu', name: '[VodPhim] Phim đang chiếu', extra: [{ name: 'skip' }] }
  ]
};

async function fetchVodPhim(endpoint) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(`${BASE_API}${endpoint}`, {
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

function stripHtml(text) {
  return String(text || '').replace(/<[^>]*>/g, '').trim();
}

function isSeriesItem(item) {
  return item.type === 'tv' || item.type === 'series';
}

function toMetaPreview(item, fallbackType) {
  const type = item.type ? (isSeriesItem(item) ? 'series' : 'movie') : fallbackType;
  const info = [item.year, item.quality, item.episode_current].filter(Boolean).join(' • ');

  return {
    id: `${ID_PREFIX}${item.slug}`,
    type,
    name: item.name || item.origin_name || 'Không rõ tên',
    poster: item.poster_url || item.thumb_url || '',
    background: item.thumb_url || item.poster_url || '',
    releaseInfo: item.year ? String(item.year) : undefined,
    description: info ? `${info}\n${item.origin_name || ''}`.trim() : (item.origin_name || '')
  };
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
  res.send('ThuanV (VodPhim) Stremio Addon đang hoạt động. Truy cập /manifest.json hoặc /debug để kiểm tra.');
});

app.get('/debug', async (req, res) => {
  const test = await fetchVodPhim('/phim-le/page/1?limit=24');
  const items = test?.items || [];
  res.json({
    ok: !test._error && items.length > 0,
    error: test._error || null,
    count: items.length,
    sample: items[0] || null
  });
});

app.get('/manifest.json', (req, res) => {
  res.setHeader('Cache-Control', 'max-age=3600, public');
  res.json(manifest);
});

// 1. Catalog (Danh sách phim & Tìm kiếm)
app.get(['/catalog/:type/:id.json', '/catalog/:type/:id/:extra.json'], async (req, res) => {
  const { type, id, extra } = req.params;
  const extraParams = parseExtra(extra);
  const skip = parseInt(extraParams.skip || '0', 10);
  const limit = 24;
  const page = Math.floor(skip / limit) + 1;

  let items = [];

  if (extraParams.search) {
    const q = encodeURIComponent(extraParams.search);
    const data = await fetchVodPhim(`/tim-kiem?q=${q}&page=${page}&limit=${limit}`);
    items = (data?.items || []).filter((item) =>
      type === 'series' ? isSeriesItem(item) : !isSeriesItem(item)
    );
  } else if (id === 'vodphim_phim_le') {
    const data = await fetchVodPhim(`/phim-le/page/${page}?limit=${limit}`);
    items = data?.items || [];
  } else if (id === 'vodphim_chieu_rap') {
    const data = await fetchVodPhim(`/phim-chieu-rap/page/${page}?limit=${limit}`);
    items = data?.items || [];
  } else if (id === 'vodphim_phim_bo') {
    const data = await fetchVodPhim(`/phim-bo/page/${page}?limit=${limit}`);
    items = data?.items || [];
  } else if (id === 'vodphim_dang_chieu') {
    const data = await fetchVodPhim(`/phim-dang-chieu/page/${page}?limit=${limit}`);
    items = data?.items || [];
  }

  const metas = items.map((item) => toMetaPreview(item, type));
  res.setHeader('Cache-Control', 'max-age=600, public');
  res.json({ metas });
});

// 2. Meta (Chi tiết phim & Danh sách tập)
app.get('/meta/:type/:id.json', async (req, res) => {
  const { type, id } = req.params;
  if (!id.startsWith(ID_PREFIX)) return res.json({ meta: null });

  const slug = id.replace(ID_PREFIX, '');
  const data = await fetchVodPhim(`/phim/${slug}`);
  const movie = data?.movie;
  if (!movie) return res.json({ meta: null });

  const isSeries = type === 'series' || isSeriesItem(movie);

  const meta = {
    id,
    type: isSeries ? 'series' : 'movie',
    name: movie.name || movie.origin_name,
    poster: movie.poster_url || movie.thumb_url || '',
    background: movie.thumb_url || movie.poster_url || '',
    description: stripHtml(movie.content),
    releaseInfo: movie.year ? String(movie.year) : undefined,
    runtime: movie.time || undefined,
    genres: Array.isArray(movie.category) ? movie.category.map((c) => c.name).filter(Boolean) : undefined,
    director: Array.isArray(movie.director) ? movie.director.filter(Boolean) : undefined,
    cast: Array.isArray(movie.actor) ? movie.actor.filter(Boolean) : undefined
  };

  const episodes = data?.episodes || [];
  if (isSeries && Array.isArray(episodes)) {
    const epMap = new Map();
    episodes.forEach((server) => {
      (server.server_data || []).forEach((ep, idx) => {
        const epKey = ep.slug || String(idx + 1);
        if (!epMap.has(epKey)) {
          epMap.set(epKey, {
            id: `${ID_PREFIX}${slug}:${epKey}`,
            title: ep.filename || `Tập ${ep.name}`,
            season: Number(movie.season) || 1,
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

// 3. Stream (Lấy link nhúng Player từ VodPhim)
app.get('/stream/:type/:id.json', async (req, res) => {
  const { type, id } = req.params;
  if (!id.startsWith(ID_PREFIX)) return res.json({ streams: [] });

  const raw = id.replace(ID_PREFIX, '');
  const [slug, epSlug] = raw.split(':');

  const data = await fetchVodPhim(`/phim/${slug}`);
  const movie = data?.movie;
  const episodes = data?.episodes || [];
  const streams = [];

  episodes.forEach((server) => {
    const serverName = server.server_name || 'VodPhim';
    const items = server.server_data || [];
    const targetEp = type === 'movie' || !epSlug
      ? items[0]
      : items.find((ep) => ep.slug === epSlug);

    if (!targetEp || !targetEp.link_embed) return;

    streams.push({
      name: `VodPhim\n${serverName}`,
      title: `${movie?.name || slug} - ${targetEp.filename || `Tập ${targetEp.name}`} (${movie?.quality || 'HD'} • ${movie?.lang || 'Vietsub'})`,
      externalUrl: targetEp.link_embed
    });
  });

  res.setHeader('Cache-Control', 'max-age=600, public');
  res.json({ streams });
});

if (require.main === module) {
  const PORT = process.env.PORT || 7000;
  app.listen(PORT, () => console.log(`VodPhim Addon: http://localhost:${PORT}/manifest.json`));
}

module.exports = app;
