import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

import dotenv from 'dotenv';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const backendDir = path.resolve(__dirname, '..');
const reportsDir = path.join(backendDir, 'reports');
dotenv.config({ path: path.join(backendDir, '.env') });

// Importamos después de cargar backend/.env para que los servicios que leen
// variables de entorno durante su inicialización reciban la configuración.
const { requestText } = await import('../services/resolver/resolver-client.service.js');
const { resolveEmbed } = await import('../services/resolver/resolver-dispatcher.service.js');
const { initializeMoviePlugins } = await import('../plugins/core/initialize-plugins.js');
const { discoverMovieSources } = await import('../plugins/core/plugin-manager.js');

const SITE = 'https://www.doramasyt.com';
const USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const PAGE_HEADERS = {
  'User-Agent': USER_AGENT,
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'es-MX,es;q=0.9,es-419;q=0.8',
};

// TMDB IDs verified against public movie records. The DoramasYT slugs point to
// the variants whose titles explicitly identify Latino audio.
const MOVIES = [
  { tmdbId: '662237', title: 'Dulce y amargo', year: 2021, slug: 'dulce-y-amargo-latino-sub-espanol' },
  { tmdbId: '633374', title: 'Venganza por el pasado', year: 2022, slug: 'venganza-por-el-pasado-latino-sub-espanol' },
  { tmdbId: '838209', title: 'Exhuma: La tumba del diablo', year: 2024, slug: 'exhuma-la-tumba-del-diablo-latino-sub-espanol' },
  { tmdbId: '635996', title: 'Wonderland', year: 2024, slug: 'wonderland-latino-sub-espanol' },
  { tmdbId: '760497', title: 'La partida de Go', year: 2025, slug: 'la-partida-de-go-latino-sub-espanol' },
];

const KNOWN_HOST_LABELS = [
  'mp4upload', 'luluvdo', 'lulu', 'streamtape', 'mixdrop', 'mxdrop',
  'filemoon', 'voe', 'streamwish', 'strwish', 'wishonly', 'uqload',
  'listeamed', 'streams ilk', 'streamsilik', 'vid-guard', 'filelions',
  'pixeldrain', '1cloudfile', 'mega', 'mediafire', 'fireload', 'cloud',
];

function parseArgs(argv) {
  const options = {
    ffprobe: argv.includes('--ffprobe'),
    noBaseline: argv.includes('--no-baseline'),
    maxPlayers: 12,
    delayMs: 700,
    probePerMovie: 1,
  };
  for (const arg of argv) {
    const match = /^--(max-players|delay|probe-per-movie)=(\d+)$/.exec(arg);
    if (!match) continue;
    const value = Number(match[2]);
    if (match[1] === 'max-players') options.maxPlayers = Math.min(30, Math.max(1, value));
    if (match[1] === 'delay') options.delayMs = Math.min(10000, Math.max(0, value));
    if (match[1] === 'probe-per-movie') options.probePerMovie = Math.min(5, Math.max(0, value));
  }
  return options;
}

const OPTIONS = parseArgs(process.argv.slice(2));

function decodeHtml(value) {
  return String(value ?? '')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#x([0-9a-f]{1,6});/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#([0-9]{1,7});/g, (_, number) => String.fromCodePoint(Number(number)));
}

function stripHtml(value) {
  return decodeHtml(String(value ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')).trim();
}

// Strict parser copied in shape from the current DoramasYT Kino adapter.
function parsePlayersStrict(html) {
  const out = [];
  for (const match of String(html ?? '').matchAll(/<button\b[^>]*\bclass="[^"]*\bplay-video\b[^"]*"[^>]*\bdata-player="([^"]+)"[^>]*>([\s\S]*?)<\/button>/gi)) {
    const name = stripHtml(match[2]);
    if (name && match[1]) out.push({ name, value: decodeHtml(match[1]) });
  }
  return out;
}

// A tolerant fallback reports whether the live site only changed attribute order/quoting.
function parsePlayersFlexible(html) {
  const out = [];
  const seen = new Set();
  for (const match of String(html ?? '').matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/gi)) {
    const attrs = match[1] || '';
    if (!/\bclass\s*=\s*(["'])[^"']*\bplay-video\b[^"']*\1/i.test(attrs)) continue;
    const data = /\bdata-player\s*=\s*(["'])([\s\S]*?)\1/i.exec(attrs);
    const name = stripHtml(match[2]);
    if (!data || !name) continue;
    const value = decodeHtml(data[2]);
    const key = `${name}|${value}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push({ name, value });
    }
  }
  return out;
}

function parseIframe(html, baseUrl) {
  const match = /<iframe\b[^>]*\bsrc\s*=\s*(["'])(.*?)\1/i.exec(String(html ?? ''));
  if (!match) return null;
  try {
    const url = new URL(decodeHtml(match[2]), baseUrl);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}

function hostname(value) {
  try { return new URL(value).hostname.toLowerCase().replace(/^www\./, ''); }
  catch { return null; }
}

function labelsSeen(html) {
  const text = String(html ?? '').toLowerCase();
  return KNOWN_HOST_LABELS.filter(label => text.includes(label));
}

async function fetchPage(url, { referer = `${SITE}/`, maxBytes = 2 * 1024 * 1024 } = {}) {
  const response = await requestText(url, {
    timeoutMs: 15000,
    maxBytes,
    maxRedirects: 4,
    redirect: 'follow',
    headers: { ...PAGE_HEADERS, Referer: referer },
  });
  return {
    statusCode: response.statusCode,
    url: response.url || url,
    body: String(response.body ?? ''),
  };
}

function headersForFfprobe(headers) {
  if (!headers || typeof headers !== 'object') return '';
  return Object.entries(headers)
    .filter(([name, value]) => /^[a-z0-9-]+$/i.test(name) && typeof value === 'string' && !/[\r\n]/.test(value))
    .map(([name, value]) => `${name}: ${value}\r\n`)
    .join('');
}

function runFfprobe(stream, timeoutMs = 18000) {
  return new Promise(resolve => {
    const args = ['-v', 'error', '-rw_timeout', '12000000'];
    const headers = headersForFfprobe(stream.headers);
    if (headers) args.push('-headers', headers);
    args.push(
      '-show_entries', 'stream=index,codec_type,codec_name:stream_tags=language,title',
      '-of', 'json', '-i', stream.url,
    );

    let child;
    try {
      child = spawn('ffprobe', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      resolve({ status: 'ffprobe_unavailable', error: error.message });
      return;
    }

    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = result => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish({ status: 'ffprobe_timeout' });
    }, timeoutMs);

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { if (stdout.length < 200000) stdout += chunk; });
    child.stderr.on('data', chunk => { if (stderr.length < 3000) stderr += chunk; });
    child.on('error', error => finish({ status: 'ffprobe_unavailable', error: error.message }));
    child.on('close', code => {
      if (code !== 0) {
        finish({ status: 'ffprobe_failed', code, error: stderr.trim().slice(0, 500) });
        return;
      }
      try {
        const parsed = JSON.parse(stdout || '{}');
        const audio = (parsed.streams || []).filter(streamInfo => streamInfo.codec_type === 'audio').map(streamInfo => ({
          codec: streamInfo.codec_name || null,
          language: streamInfo.tags?.language || null,
          title: streamInfo.tags?.title || null,
        }));
        finish({ status: audio.length ? 'audio_tracks_found' : 'no_audio_track_found', audio });
      } catch (error) {
        finish({ status: 'ffprobe_parse_error', error: error.message });
      }
    });
  });
}

async function testMovie(movie) {
  const baseSlug = movie.slug.replace(/-sub-espanol$/i, '');
  const attempts = [0, 1];
  const result = {
    ...movie,
    catalog: 'listed_as_latino',
    watchPage: null,
    strictParserCount: 0,
    flexibleParserCount: 0,
    detectedPlayerLabels: [],
    players: [],
    status: 'not_tested',
  };

  let watchHtml = null;
  let watchUrl = null;
  let lastError = null;

  for (const episodeNumber of attempts) {
    const candidate = `${SITE}/ver/${baseSlug}-episodio-${episodeNumber}`;
    try {
      const page = await fetchPage(candidate, { referer: `${SITE}/dorama/${movie.slug}` });
      if (page.statusCode >= 200 && page.statusCode < 300) {
        const strict = parsePlayersStrict(page.body);
        const flexible = parsePlayersFlexible(page.body);
        if (strict.length || flexible.length) {
          watchHtml = page.body;
          watchUrl = page.url;
          result.strictParserCount = strict.length;
          result.flexibleParserCount = flexible.length;
          result.detectedPlayerLabels = labelsSeen(page.body);
          result.watchPage = { episodeNumber, statusCode: page.statusCode };
          break;
        }
        if (episodeNumber === 1 || !watchHtml) {
          watchHtml = page.body;
          watchUrl = page.url;
          result.watchPage = { episodeNumber, statusCode: page.statusCode };
          result.detectedPlayerLabels = labelsSeen(page.body);
        }
      } else {
        lastError = `watch_http_${page.statusCode}`;
      }
    } catch (error) {
      lastError = error.code || error.message || 'watch_request_failed';
    }
  }

  if (!watchHtml || !watchUrl) {
    result.status = lastError || 'watch_page_unavailable';
    return result;
  }

  const strictPlayers = parsePlayersStrict(watchHtml);
  const flexiblePlayers = parsePlayersFlexible(watchHtml);
  const players = strictPlayers.length ? strictPlayers : flexiblePlayers;
  result.strictParserCount = strictPlayers.length;
  result.flexibleParserCount = flexiblePlayers.length;
  result.detectedPlayerLabels = labelsSeen(watchHtml);

  if (!players.length) {
    result.status = result.detectedPlayerLabels.length
      ? 'page_has_hoster_text_but_no_parseable_play_video_buttons'
      : 'no_play_video_buttons_found';
    return result;
  }

  const limitedPlayers = players.slice(0, OPTIONS.maxPlayers);
  for (const player of limitedPlayers) {
    const item = { label: player.name, embedHost: null, resolverStatus: null, resolverId: null, streams: [] };
    const playerUrl = `${SITE}/reproductor?video=${encodeURIComponent(player.value)}`;

    try {
      const playerPage = await fetchPage(playerUrl, { referer: watchUrl, maxBytes: 1024 * 1024 });
      if (playerPage.statusCode < 200 || playerPage.statusCode >= 300) {
        item.resolverStatus = `player_http_${playerPage.statusCode}`;
        result.players.push(item);
        continue;
      }

      const embedUrl = parseIframe(playerPage.body, playerPage.url);
      if (!embedUrl) {
        item.resolverStatus = 'no_iframe_in_reproductor_page';
        result.players.push(item);
        continue;
      }

      item.embedHost = hostname(embedUrl);
      const resolved = await resolveEmbed(embedUrl, {
        provider: 'DoramasYT audit',
        referer: `${SITE}/`,
      });
      item.resolverStatus = resolved.error || (resolved.streams?.length ? 'resolved' : 'empty_result');
      item.resolverId = resolved.extractorId || null;
      item.streams = (resolved.streams || []).map(stream => ({
        host: hostname(stream.url),
        kind: stream.kind || stream.format || null,
        quality: stream.quality || null,
        server: stream.server || null,
        hasReferer: Boolean(stream.headers?.Referer || stream.headers?.referer),
      }));

      if (OPTIONS.ffprobe && item.streams.length && result.players.filter(x => x.ffprobe).length < OPTIONS.probePerMovie) {
        const firstStream = resolved.streams[0];
        item.ffprobe = await runFfprobe(firstStream);
      }
    } catch (error) {
      item.resolverStatus = error.code || error.message || 'resolver_failed';
    }

    result.players.push(item);
  }

  result.status = result.players.some(player => player.streams.length)
    ? 'at_least_one_resolver_opened'
    : result.players.some(player => player.resolverStatus === 'unsupported_embed')
      ? 'players_found_but_resolvers_do_not_support_them'
      : 'players_found_but_none_resolved';
  result.playersNotChecked = Math.max(0, players.length - limitedPlayers.length);
  return result;
}

function safeBaselineSource(source, pluginId) {
  return {
    pluginId: pluginId || source.pluginId || null,
    provider: source.provider || null,
    server: source.server || null,
    language: source.language || 'Desconocido',
    quality: source.quality || null,
    format: source.format || null,
    resolverId: source.resolverId || null,
    status: source.status || null,
  };
}

async function testBaseline(movie) {
  const outcomes = await discoverMovieSources(movie.tmdbId);
  return outcomes.map(outcome => ({
    pluginId: outcome.pluginId,
    pluginName: outcome.pluginName,
    status: outcome.status,
    sources: (outcome.sources || []).map(source => safeBaselineSource(source, outcome.pluginId)),
  }));
}

function summariseMovie(movie) {
  const successful = movie.players.filter(player => player.streams.length).length;
  const unsupported = movie.players.filter(player => player.resolverStatus === 'unsupported_embed').length;
  return `${movie.title} (${movie.year}) | players=${movie.players.length} | resolved=${successful} | unsupported=${unsupported} | status=${movie.status}`;
}

async function main() {
  console.log('=== Auditoría de prueba DoramasYT para DRMovies ===');
  console.log(`Sitio: ${SITE}`);
  console.log(`Muestra: ${MOVIES.length} películas 2021–2025`);
  console.log(`Extractores actuales: Fastream, FileLions, StreamTape, StreamWish y Vimeos`);
  console.log(`Límite por título: ${OPTIONS.maxPlayers} servidores`);
  if (OPTIONS.ffprobe) console.log('ffprobe: activado (solo una fuente por película por defecto)');
  console.log('No se modifican archivos de configuración ni se registra un proveedor nuevo.\n');

  initializeMoviePlugins();
  const report = {
    generatedAt: new Date().toISOString(),
    site: SITE,
    note: 'Una etiqueta Latino en el catálogo no confirma el idioma real del audio. ffprobe puede mostrar etiquetas de idioma, pero no diferencia por sí solo el doblaje latino del castellano.',
    options: OPTIONS,
    movies: [],
  };

  for (let index = 0; index < MOVIES.length; index++) {
    const movie = MOVIES[index];
    console.log(`[${index + 1}/${MOVIES.length}] ${movie.title} (${movie.year})`);
    const record = await testMovie(movie);
    if (!OPTIONS.noBaseline) {
      try {
        record.baseline = await testBaseline(movie);
        for (const outcome of record.baseline) {
          console.log(`  DRMovies ${outcome.pluginId}: ${outcome.status}, fuentes=${outcome.sources.length}`);
        }
      } catch (error) {
        record.baselineError = error.code || error.message || 'baseline_failed';
      }
    }
    report.movies.push(record);
    console.log(`  ${summariseMovie(record)}`);
    if (record.detectedPlayerLabels.length) console.log(`  hoster labels: ${record.detectedPlayerLabels.join(', ')}`);
    if (record.strictParserCount === 0 && record.flexibleParserCount > 0) {
      console.log('  AVISO: el parser estricto de Kino no encontró botones; el parser tolerante sí. Puede haber cambiado el HTML.');
    }
    for (const player of record.players) {
      console.log(`  - ${player.label}: ${player.embedHost || 'sin iframe'} -> ${player.resolverStatus || 'sin estado'}${player.resolverId ? ` [${player.resolverId}]` : ''}`);
      if (player.ffprobe) console.log(`      ffprobe: ${JSON.stringify(player.ffprobe)}`);
    }
    if (index < MOVIES.length - 1 && OPTIONS.delayMs) {
      await new Promise(resolve => setTimeout(resolve, OPTIONS.delayMs));
    }
  }

  const totals = {
    titlesChecked: report.movies.length,
    titlesWithPlayerButtons: report.movies.filter(movie => movie.players.length > 0).length,
    titlesWithAtLeastOneResolvedSource: report.movies.filter(movie => movie.players.some(player => player.streams.length)).length,
    titlesWithOnlyUnsupportedEmbeds: report.movies.filter(movie => movie.status === 'players_found_but_resolvers_do_not_support_them').length,
    totalPlayersFound: report.movies.reduce((sum, movie) => sum + movie.players.length, 0),
    totalPlayersResolved: report.movies.reduce((sum, movie) => sum + movie.players.filter(player => player.streams.length).length, 0),
  };
  report.totals = totals;

  await fs.mkdir(reportsDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const reportPath = path.join(reportsDir, `doramasyt-audit-${stamp}.json`);
  await fs.writeFile(reportPath, JSON.stringify(report, null, 2), 'utf8');

  console.log('\n=== RESUMEN ===');
  console.log(JSON.stringify(totals, null, 2));
  console.log(`Informe: ${reportPath}`);
  console.log('\nIMPORTANTE: fuente resuelta no equivale a audio Latino confirmado. Para confirmar el doblaje hay que revisar la pista de audio y, si no tiene una etiqueta inequívoca, escuchar una muestra.');
}

main().catch(error => {
  console.error('[DORAMASYT AUDIT FAILED]', error.code || error.message || error);
  process.exitCode = 1;
});
