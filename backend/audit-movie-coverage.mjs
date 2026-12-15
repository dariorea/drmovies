import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const samplePath = path.join(__dirname, 'sample-100.json');
const outputDir = path.join(__dirname, 'reports');
const apiBase = (process.env.DRMOVIES_API_BASE || 'http://localhost:3000/api').replace(/\/$/, '');
const delayMs = Math.max(500, Number(process.env.DRMOVIES_AUDIT_DELAY_MS || 1200));
const timeoutMs = Math.max(10000, Number(process.env.DRMOVIES_AUDIT_TIMEOUT_MS || 40000));
const limitArg = process.argv.find(arg => arg.startsWith('--limit='));
const limit = limitArg ? Math.max(1, Math.min(100, Number(limitArg.split('=')[1]) || 100)) : 100;

const sample = JSON.parse(await fs.readFile(samplePath, 'utf8')).slice(0, limit);
await fs.mkdir(outputDir, { recursive: true });

function classifyLanguage(value) {
  const s = String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  if (/\b(latino|latam|latin|es-419|es419)\b/.test(s)) return 'latino_etiquetado';
  if (/\b(ingles|english|en)\b/.test(s)) return 'ingles_etiquetado';
  if (/\b(castellano|espanol|spanish|es-es)\b/.test(s)) return 'espanol_sin_confirmar_latino';
  if (/varios|multiple|multi/.test(s)) return 'varios_idiomas_sin_confirmar';
  return 'desconocido';
}

const results = [];
for (let i = 0; i < sample.length; i++) {
  const movie = sample[i];
  const url = `${apiBase}/movies/${movie.tmdbId}/sources?refresh=1`;
  const startedAt = new Date().toISOString();
  let row;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, { signal: controller.signal, headers: { accept: 'application/json' } });
    const bodyText = await response.text();
    let body;
    try { body = JSON.parse(bodyText); } catch { body = null; }

    if (!response.ok || !body || !Array.isArray(body.sources)) {
      row = {
        ...movie,
        checkedAt: startedAt,
        httpStatus: response.status,
        result: 'http_or_response_error',
        error: body?.error || bodyText.slice(0, 300),
        plugins: [],
        sources: [],
      };
    } else {
      row = {
        ...movie,
        checkedAt: startedAt,
        httpStatus: response.status,
        result: 'discovered',
        cached: body.cached === true,
        plugins: (body.plugins || []).map(p => ({
          id: p.id,
          name: p.name,
          status: p.status,
          sourceCount: p.sourceCount,
        })),
        sources: body.sources.map(s => ({
          pluginId: s.pluginId,
          pluginName: s.pluginName,
          server: s.server || null,
          language: s.language || 'Desconocido',
          languageClass: classifyLanguage(s.language),
          quality: s.quality || null,
          format: s.format || null,
          deliveryType: s.deliveryType || null,
          status: s.status || null,
        })),
      };
    }
  } catch (error) {
    row = {
      ...movie,
      checkedAt: startedAt,
      result: 'request_error',
      error: error.name === 'AbortError' ? `timeout_${timeoutMs}ms` : String(error.message || error),
      plugins: [],
      sources: [],
    };
  } finally {
    clearTimeout(timer);
  }

  results.push(row);
  const cuevana = row.plugins.find(p => p.id === 'cuevanapro');
  const embed69 = row.plugins.find(p => p.id === 'embed69');
  const latino = row.sources.filter(s => s.languageClass === 'latino_etiquetado').length;
  console.log(`[${i + 1}/${sample.length}] ${movie.tmdbId} ${movie.title} | Cuevana=${cuevana?.status ?? 'n/a'} (${cuevana?.sourceCount ?? 0}) | Embed69=${embed69?.status ?? 'n/a'} (${embed69?.sourceCount ?? 0}) | Latino etiquetado=${latino} | ${row.result}`);

  if (i < sample.length - 1) await new Promise(resolve => setTimeout(resolve, delayMs));
}

const byPlugin = new Map();
const totals = {
  checked: results.length,
  discovered: results.filter(r => r.result === 'discovered').length,
  errors: results.filter(r => r.result !== 'discovered').length,
  moviesWithAnyLatinoLabel: results.filter(r => r.sources.some(s => s.languageClass === 'latino_etiquetado')).length,
  moviesWithEmbed69: results.filter(r => r.sources.some(s => s.pluginId === 'embed69')).length,
  moviesWithCuevana: results.filter(r => r.sources.some(s => s.pluginId === 'cuevanapro')).length,
};

for (const movie of results) {
  for (const plugin of movie.plugins || []) {
    if (!byPlugin.has(plugin.id)) byPlugin.set(plugin.id, { id: plugin.id, name: plugin.name, checked: 0, success: 0, errors: 0, moviesWithSources: 0, sources: 0, latinoLabeledSources: 0, languageUnknownSources: 0 });
    const agg = byPlugin.get(plugin.id);
    agg.checked++;
    if (plugin.status === 'success') agg.success++;
    else agg.errors++;
    if (plugin.sourceCount > 0) agg.moviesWithSources++;
    agg.sources += plugin.sourceCount || 0;
    const sources = (movie.sources || []).filter(s => s.pluginId === plugin.id);
    agg.latinoLabeledSources += sources.filter(s => s.languageClass === 'latino_etiquetado').length;
    agg.languageUnknownSources += sources.filter(s => s.languageClass === 'desconocido' || s.languageClass === 'varios_idiomas_sin_confirmar').length;
  }
}

const report = {
  generatedAt: new Date().toISOString(),
  note: 'Auditoría de descubrimiento solamente. Una etiqueta de idioma no confirma la pista de audio y una fuente descubierta no equivale a reproducción verificada.',
  apiBase,
  delayMs,
  timeoutMs,
  totals,
  byPlugin: [...byPlugin.values()],
  movies: results,
};

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const jsonOut = path.join(outputDir, `audit-${stamp}.json`);
const csvOut = path.join(outputDir, `audit-${stamp}.csv`);
await fs.writeFile(jsonOut, JSON.stringify(report, null, 2), 'utf8');

const csvRows = [['tmdbId','title','year','provider','pluginStatus','sourceCount','latinoLabeled','servers','languages','result']];
for (const movie of results) {
  for (const plugin of movie.plugins || []) {
    const sources = (movie.sources || []).filter(s => s.pluginId === plugin.id);
    csvRows.push([
      movie.tmdbId,
      movie.title,
      movie.year,
      plugin.name,
      plugin.status,
      plugin.sourceCount,
      sources.filter(s => s.languageClass === 'latino_etiquetado').length,
      [...new Set(sources.map(s => s.server).filter(Boolean))].join('; '),
      [...new Set(sources.map(s => s.language).filter(Boolean))].join('; '),
      movie.result,
    ]);
  }
}
const csvEscape = value => `"${String(value ?? '').replace(/"/g, '""')}"`;
await fs.writeFile(csvOut, csvRows.map(row => row.map(csvEscape).join(',')).join('\n'), 'utf8');

console.log('\n=== RESUMEN DE DESCUBRIMIENTO ===');
console.log(JSON.stringify({ totals, byPlugin: [...byPlugin.values()], jsonOut, csvOut }, null, 2));
console.log('\nIMPORTANTE: este informe mide fuentes detectadas y etiquetas declaradas; no confirma que el audio sea latino ni que la reproducción completa funcione.');
