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
const ID_PREFIX = 'thuanvod:';

const manifest = {
  id: 'com.thuanvod.vodphim',
  version: '1.0.1',
  name: 'ThuanVod',
  description: 'Addon Stremio/Nuvio ThuanVod lấy dữ liệu từ VodPhim (tự động tách m3u8).',
  resources: ['catalog', 'meta', 'stream'],
  types: ['movie', 'series'],
  idPrefixes: [ID_PREFIX],
  catalogs: [
    { type: 'movie', id: 'thuanvod_phim_le', name: '[Vod] Phim lẻ mới', extra: [{ name: 'skip' }, { name: 'search' }] },
    { type: 'movie', id: 'thuanvod_chieu_rap', name: '[Vod] Phim chiếu rạp', extra: [{ name: 'skip' }] },
    { type: 'series', id: 'thuanvod_phim_bo', name: '[Vod] Phim bộ mới', extra: [{ name: 'skip' }, { name: 'search' }] },
    { type: 'series', id: 'thuanvod_dang_chieu', name: '[Vod] Phim đang chiếu', extra: [{ name: 'skip' }] }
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

// Tự động cào link .m3u8 từ trang playembed.vip
async function extractM3u8FromEmbed(embedUrl) {
  if (!embedUrl) return { url: null, error: 'Missing embedUrl' };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 9000);
  try {
    const res = await fetch(embedUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        'Referer': 'https://vodphim.com/',
        'Origin': 'https://vodphim.com'
      },
      signal: controller.signal
    });

    if (!res.ok) {
      return { url: null, error: `HTTP ${res.status}` };
    }

    const html = await res.text();
    const cleaned = html.replace(/\\\//g, '/');

    // 1. Tìm trực tiếp link .m3u8 trong HTML / script
    const directMatch = cleaned.match(/https?:\/\/[^"'\s<>\\]+\.m3u8[^"'\s<>\\]*/i);
    if (directMatch) {
      return { url: directMatch[0], error: null };
    }

    // 2. Dự phòng: tìm link dạng /playlist.m3u8 hoặc đường dẫn tương đối
    const relMatch = cleaned.match(/["'](\/[^"'\s<>]+\.m3u8[^"'\s<>]*)["']/i);
    if (relMatch) {
      const origin = new URL(embedUrl).origin;
      return { url: `${origin}${relMatch[1]}`, error: null };
    }

    return { url: null, error: 'Không tìm thấy link .m3u8 trong HTML (có thể bị mã hóa JS hoặc gọi qua API phụ)' };
  } catch (err) {
    return { url: null, error: err.message };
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
  res.send('ThuanVod Addon đang hoạt động. Truy cập /manifest.json, /debug hoặc /debug-player để kiểm tra.');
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

// Kiểm tra thử khả năng cào .m3u8 từ playembed.vip
app.get('/debug-player', async (req, res) => {
  const testEmbed = 'https://playembed.vip/player/21155de19daa474e9d1c25d013e7babd';
  const result = await extractM3u8FromEmbed(testEmbed);
  res.json({
    embedUrl: testEmbed,
    m3u8: result.url,
    error: result.error
  });
});

app.get('/manifest.json', (req, res) => {
  res.setHeader('Cache-Control', 'max-age=3600, public');
  res.json(manifest);
});

// 1. Catalog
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
  } else if (id === 'thuanvod_phim_le') {
    const data = await fetchVodPhim(`/phim-le/page/${page}?limit=${limit}`);
    items = data?.items || [];
  } else if (id === 'thuanvod_chieu_rap') {
    const data = await fetchVodPhim(`/phim-chieu-rap/page/${page}?limit=${limit}`);
    items = data?.items || [];
  } else if (id === 'thuanvod_phim_bo') {
    const data = await fetchVodPhim(`/phim-bo/page/${page}?limit=${limit}`);
    items = data?.items || [];
  } else if (id === 'thuanvod_dang_chieu') {
    const data = await fetchVodPhim(`/phim-dang-chieu/page/${page}?limit=${limit}`);
    items = data?.items || [];
  }

  const metas = items.map((item) => toMetaPreview(item, type));
  res.setHeader('Cache-Control', 'max-age=600, public');
  res.json({ metas });
});

// 2. Meta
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

// 3. Stream (Ưu tiên phát trực tiếp .m3u8 trên Nuvio/Stremio)
app.get('/stream/:type/:id.json', async (req, res) => {
  const { type, id } = req.params;
  if (!id.startsWith(ID_PREFIX)) return res.json({ streams: [] });

  const raw = id.replace(ID_PREFIX, '');
  const [slug, epSlug] = raw.split(':');

  const data = await fetchVodPhim(`/phim/${slug}`);
  const movie = data?.movie;
  const episodes = data?.episodes || [];

  const streamPromises = episodes.map(async (server) => {
    const serverName = server.server_name || 'VodPhim';
    const items = server.server_data || [];
    const targetEp = type === 'movie' || !epSlug
      ? items[0]
      : items.find((ep) => ep.slug === epSlug);

    if (!targetEp) return null;

    const epTitle = `${movie?.name || slug} - ${targetEp.filename || `Tập ${targetEp.name}`} (${movie?.quality || 'HD'} • ${movie?.lang || 'Vietsub'})`;

    // Ưu tiên link_m3u8 nếu API có sẵn, nếu không thì tự cào từ link_embed
    let m3u8Url = targetEp.link_m3u8 || null;
    if (!m3u8Url && targetEp.link_embed) {
      const extracted = await extractM3u8FromEmbed(targetEp.link_embed);
      m3u8Url = extracted.url;
    }

    if (m3u8Url) {
      return {
        name: `ThuanVod\n${serverName}`,
        title: `${epTitle} [Trực tiếp]`,
        url: m3u8Url,
        behaviorHints: {
          notWebReady: true,
          proxyHeaders: {
            request: {
              'Referer': 'https://playembed.vip/',
              'Origin': 'https://playembed.vip'
            }
          }
        }
      };
    }

    // Dự phòng nếu không tách được m3u8
    if (targetEp.link_embed) {
      return {
        name: `ThuanVod\n${serverName}`,
        title: `${epTitle} [Mở trình duyệt]`,
        externalUrl: targetEp.link_embed
      };
    }

    return null;
  });

  const streams = (await Promise.all(streamPromises)).filter(Boolean);
  res.setHeader('Cache-Control', 'max-age=600, public');
  res.json({ streams });
});

if (require.main === module) {
  const PORT = process.env.PORT || 7000;
  app.listen(PORT, () => console.log(`ThuanVod Addon: http://localhost:${PORT}/manifest.json`));
}

module.exports = app;
