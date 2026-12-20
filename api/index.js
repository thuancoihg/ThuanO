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

app.get('/debug
