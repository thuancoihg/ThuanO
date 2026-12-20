const express = require('express');
const cors = require('cors');

const app = express();
app.use(cors());

app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', '*');
  next();
});

const BASE_API = 'https://ophim1.com/v1/api';
const DEFAULT_IMG_CDN = 'https://img.ophim.live';
const ID_PREFIX = 'thuano:';

const manifest = {
  id: 'com.thuano.ophim',
  version: '1.0.0',
  name: 'ThuanO',
  description: 'Xem phim trực tiếp (.m3u8) từ OPhim: Phim lẻ mới, Phim lẻ tiếng Việt, Phim bộ mới, Phim bộ tiếng Việt.',
  resources: ['catalog', 'meta', 'stream'],
  types: ['movie', 'series'],
  idPrefixes: [ID_PREFIX],
  catalogs: [
    { type: 'movie', id: 'thuano_phim_le_moi', name: '[OPhim] Phim lẻ mới', extra: [{ name: 'skip' }, { name: 'search' }] },
    { type: 'movie', id: 'thuano_phim_le_vn', name: '[OPhim] Phim lẻ tiếng Việt', extra: [{ name: 'skip' }] },
    { type: 'series', id: 'thuano_phim_bo_moi', name: '[OPhim] Phim bộ mới', extra: [{ name: 'skip' }, { name: 'search' }] },
    { type: 'series', id: 'thuano_phim_bo_vn', name: '[OPhim] Phim bộ tiếng Việt', extra: [{ name: 'skip' }] }
  ]
};

async function fetchOPhim(endpoint) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(`${BASE_API}${endpoint}`, {
      headers: {
        'Accept': 'application/json'
      },
      signal: controller.signal
    });
    if (!res.ok) {
      return { _error: `HTTP ${res.status}` };
    }
    return await res.json();
  } catch (err) {
    return { _error: err.message };
  } finally {
    clearTimeout(timeout);
  }
}

function buildImageUrl(path, cdnDomain) {
  if (!path) return '';
  if (path.startsWith('http://') || path.startsWith('https://')) return path;
  const cdn = (cdnDomain || DEFAULT_IMG_CDN).replace(/\/$/, '');
  const cleanPath = path.replace(/^\/+/, '');
  return cleanPath.startsWith('uploads/')
    ? `${cdn}/${cleanPath}`
    : `${cdn}/uploads/movies/${cleanPath}`;
}

function stripHtml(text) {
  return String(text || '').replace(/<[^>]*>/g, '').trim();
}

function isVietnameseAudio(item) {
  const lang = String(item.lang || '').toLowerCase();
  return (
    lang.includes('thuyết minh') ||
    lang.includes('lồng tiếng') ||
    lang.includes('thuyet minh') ||
    lang.includes('long tieng')
  );
}

function isSingleMovie(item) {
  return item.type === 'single';
}

function toMetaPreview(item, type, cdnDomain) {
  const poster = buildImageUrl(item.thumb_url || item.poster_url, cdnDomain);
  const background = buildImageUrl(item.poster_url || item.thumb_url, cdnDomain);
  const extraInfo = [item.year, item.quality, item.lang].filter(Boolean).join(' • ');

  return {
    id: `${ID_PREFIX}${item.slug}`,
    type,
    name: item.name || item.origin_name || 'Không rõ tên',
    poster,
    background,
    releaseInfo: item.year ? String(item.year) : undefined,
    description: extraInfo ? `${extraInfo}\n${item.origin_name || ''}`.trim() : (item.origin_name || '')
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
  res.send('ThuanO Stremio Addon (OPhim) đang hoạt động. Truy cập /manifest.json hoặc /debug để kiểm tra.');
});

app.get('/debug', async (req, res) => {
  const test = await fetchOPhim('/danh-sach/phim-le?page=1');
  const items = test?.data?.items || [];
  res.json({
    ok: !test._error && items.length > 0,
    error: test._error || null,
    count: items.length,
    cdn: test?.data?.APP_DOMAIN_CDN_IMAGE || DEFAULT_IMG_CDN,
    sample: items[0] || null
  });
});

app.get('/manifest.json', (req, res) => {
  res.setHeader('Cache-Control', 'max-age=3600, public');
  res.json(manifest);
});

app.get(['/catalog/:type/:id.json', '/catalog/:type/:id/:extra.json'], async (req, res) => {
  const { type, id, extra } = req.params;
  const extraParams = parseExtra(extra);
  const skip = parseInt(extraParams.skip || '0', 10);
  const page = Math.floor(skip / 24) + 1;

  let items = [];
  let cdnDomain = DEFAULT_IMG_CDN;

  if (extraParams.search) {
    const keyword = encodeURIComponent(extraParams.search);
    const resData = await fetchOPhim(`/tim-kiem?keyword=${keyword}&page=${page}`);
    cdnDomain = resData?.data?.APP_DOMAIN_CDN_IMAGE || DEFAULT_IMG_CDN;
    items = (resData?.data?.items || []).filter((item) =>
      type === 'movie' ? isSingleMovie(item) : !isSingleMovie(item)
    );
  } else if (id === 'thuano_phim_le_moi') {
    const resData = await fetchOPhim(`/danh-sach/phim-le?page=${page}`);
    cdnDomain = resData?.data?.APP_DOMAIN_CDN_IMAGE || DEFAULT_IMG_CDN;
    items = resData?.data?.items || [];
  } else if (id === 'thuano_phim_bo_moi') {
    const resData = await fetchOPhim(`/danh-sach/phim-bo?page=${page}`);
    cdnDomain = resData?.data?.APP_DOMAIN_CDN_IMAGE || DEFAULT_IMG_CDN;
    items = resData?.data?.items || [];
  } else if (id === 'thuano_phim_le_vn' || id === 'thuano_phim_bo_vn') {
    const listSlug = id === 'thuano_phim_le_vn' ? 'phim-le' : 'phim-bo';
    const startPage = (page - 1) * 3 + 1;
    const pages = [startPage, startPage + 1, startPage + 2];

    const results = await Promise.all(
      pages.map((p) => fetchOPhim(`/danh-sach/${listSlug}?page=${p}`))
    );

    const mergedMap = new Map();
    results.forEach((resData) => {
      if (resData?.data?.APP_DOMAIN_CDN_IMAGE) {
        cdnDomain = resData.data.APP_DOMAIN_CDN_IMAGE;
      }
      (resData?.data?.items || []).forEach((item) => {
        if (item?.slug && isVietnameseAudio(item) && !mergedMap.has(item.slug)) {
          mergedMap.set(item.slug, item);
        }
      });
    });

    items = Array.from(mergedMap.values());
  }

  const metas = items.map((item) => toMetaPreview(item, type, cdnDomain));
  res.setHeader('Cache-Control', 'max-age=600, public');
  res.json({ metas });
});

app.get('/meta/:type/:id.json', async (req, res) => {
  const { type, id } = req.params;
  if (!id.startsWith(ID_PREFIX)) return res.json({ meta: null });

  const slug = id.replace(ID_PREFIX, '');
  const resData = await fetchOPhim(`/phim/${slug}`);
  const movie = resData?.data?.item;
  if (!movie) return res.json({ meta: null });

  const cdnDomain = resData?.data?.APP_DOMAIN_CDN_IMAGE || DEFAULT_IMG_CDN;

  const meta = {
    id,
    type,
    name: movie.name || movie.origin_name,
    poster: buildImageUrl(movie.thumb_url || movie.poster_url, cdnDomain),
    background: buildImageUrl(movie.poster_url || movie.thumb_url, cdnDomain),
    description: stripHtml(movie.content),
    releaseInfo: movie.year ? String(movie.year) : undefined,
    runtime: movie.time || undefined,
    genres: Array.isArray(movie.category) ? movie.category.map((c) => c.name).filter(Boolean) : undefined,
    director: Array.isArray(movie.director) ? movie.director.filter(Boolean) : undefined,
    cast: Array.isArray(movie.actor) ? movie.actor.filter(Boolean) : undefined
  };

  if (type === 'series' && Array.isArray(movie.episodes)) {
    const epMap = new Map();
    movie.episodes.forEach((server) => {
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

app.get('/stream/:type/:id.json', async (req, res) => {
  const { type, id } = req.params;
  if (!id.startsWith(ID_PREFIX)) return res.json({ streams: [] });

  const raw = id.replace(ID_PREFIX, '');
  const [slug, epSlug] = raw.split(':');

  const resData = await fetchOPhim(`/phim/${slug}`);
  const movie = resData?.data?.item;
  const episodes = movie?.episodes || [];
  const streams = [];

  episodes.forEach((server) => {
    const serverName = server.server_name || 'OPhim';
    const items = server.server_data || [];
    const targetEp = type === 'movie' ? items[0] : items.find((ep) => ep.slug === epSlug);
    if (!targetEp) return;

    if (targetEp.link_m3u8) {
      streams.push({
        name: `ThuanO\n${serverName}`,
        title: `${movie.name} - Tập ${targetEp.name} (${movie.quality || 'HD'} • ${movie.lang || 'Vietsub'})`,
        url: targetEp.link_m3u8
      });
    } else if (targetEp.link_embed) {
      streams.push({
        name: `ThuanO\n${serverName}`,
        title: `${movie.name} - Tập ${targetEp.name} (Mở trình duyệt)`,
        externalUrl: targetEp.link_embed
      });
    }
  });

  res.setHeader('Cache-Control', 'max-age=600, public');
  res.json({ streams });
});

if (require.main === module) {
  const PORT = process.env.PORT || 7000;
  app.listen(PORT, () => console.log(`ThuanO Addon: http://localhost:${PORT}/manifest.json`));
}

module.exports = app;
