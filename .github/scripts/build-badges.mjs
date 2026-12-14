#!/usr/bin/env node

import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TRANSIENT_ERROR_RE =
  /:\s*(inaccessible|timed out|timeout|rate limited|unavailable|invalid|internal server error|bad gateway|service unavailable|not found|repo not found|user not found|error)\b/i;

function parseArgs(argv) {
  const args = {
    config: '.github/badges.json',
    outDir: 'dist/badges',
    fallbackDir: '',
  };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === '--config' && argv[i + 1]) args.config = argv[++i];
    else if (flag === '--out-dir' && argv[i + 1]) args.outDir = argv[++i];
    else if (flag === '--fallback-dir' && argv[i + 1]) args.fallbackDir = argv[++i];
  }
  return args;
}

function escapeXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildStackBadgeUrl(item) {
  if (typeof item === 'string') return item;
  if (item.url) return item.url;
  const encodedLabel = encodeURIComponent(
    item.label.replace(/-/g, '--').replace(/_/g, '__').replace(/ /g, '_')
  );
  const params = new URLSearchParams({ style: item.style || 'flat' });
  if (item.logo) params.set('logo', item.logo);
  if (item.logoColor) params.set('logoColor', item.logoColor);
  return `https://img.shields.io/badge/-${encodedLabel}-${item.color}?${params.toString()}`;
}

function extractBadgeTitle(svg) {
  const titleMatch = svg.match(/<title>([\s\S]*?)<\/title>/i);
  if (titleMatch) return titleMatch[1].trim();
  const ariaMatch = svg.match(/\baria-label=(["'])([^"']+)\1/i);
  return ariaMatch ? ariaMatch[2].trim() : '';
}

function validateSvg(svg, url) {
  const trimmed = svg.trim();
  if (!/<svg\b/i.test(trimmed) || !/<\/svg>\s*$/i.test(trimmed)) {
    throw new Error(`Invalid SVG payload from ${url}`);
  }
  const title = extractBadgeTitle(trimmed);
  if (title && TRANSIENT_ERROR_RE.test(title)) {
    throw new Error(`Shields returned error badge "${title}" for ${url}`);
  }
  return trimmed;
}

async function fetchSvg(url, retries = 3) {
  let lastError;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(15000),
        headers: {
          'User-Agent': 'ppdxzz-profile-badge-builder/1.0',
          Accept: 'image/svg+xml, text/xml;q=0.9, */*;q=0.1',
        },
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} ${response.statusText}`);
      }
      const body = await response.text();
      return validateSvg(body, url);
    } catch (error) {
      lastError = error;
      if (attempt < retries) {
        const delayMs = 1000 * 2 ** (attempt - 1);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }
  throw lastError;
}

function parseSvgDimensions(svg) {
  const match = svg.match(/<svg\b([^>]*)>([\s\S]*)<\/svg>/i);
  if (!match) {
    throw new Error('Failed to parse root <svg> element');
  }
  const attrs = match[1];
  const inner = match[2];

  const widthMatch = attrs.match(/\bwidth=(["'])(\d+(?:\.\d+)?)(?:px)?\1/i);
  const heightMatch = attrs.match(/\bheight=(["'])(\d+(?:\.\d+)?)(?:px)?\1/i);

  let width = widthMatch ? Number(widthMatch[2]) : NaN;
  let height = heightMatch ? Number(heightMatch[2]) : NaN;

  if (Number.isNaN(width) || Number.isNaN(height)) {
    const viewBoxMatch = attrs.match(
      /\bviewBox=(["'])[\d.\-]+\s+[\d.\-]+\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\1/i
    );
    if (viewBoxMatch) {
      if (Number.isNaN(width)) width = Number(viewBoxMatch[2]);
      if (Number.isNaN(height)) height = Number(viewBoxMatch[3]);
    }
  }

  if (!Number.isFinite(width) || !Number.isFinite(height)) {
    throw new Error('Could not determine SVG width/height');
  }

  return { width, height, inner };
}

function scopeSvgIds(inner, prefix) {
  const ids = new Set();
  for (const match of inner.matchAll(/\bid=(["'])([^"']+)\1/g)) {
    ids.add(match[2]);
  }
  if (ids.size === 0) return inner;

  let result = inner;
  for (const id of ids) {
    const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    result = result
      .replace(new RegExp(`\\bid=(["'])${escaped}\\1`, 'g'), `id=$1${prefix}${id}$1`)
      .replace(new RegExp(`url\\(#${escaped}\\)`, 'g'), `url(#${prefix}${id})`)
      .replace(new RegExp(`(\\b(?:xlink:)?href=)(["'])#${escaped}\\2`, 'g'), `$1$2#${prefix}${id}$2`);
  }
  return result;
}

export function mergeHorizontalSvgs(svgList, labels, gap = 6) {
  const parsed = svgList.map((svg) => parseSvgDimensions(svg));
  const maxHeight = Math.max(...parsed.map((p) => p.height));

  let cursorX = 0;
  const groups = [];

  for (let i = 0; i < parsed.length; i++) {
    const { width, height, inner } = parsed[i];
    const withoutTitle = inner.replace(/<title>[\s\S]*?<\/title>/gi, '');
    const scoped = scopeSvgIds(withoutTitle, `b${i}_`);
    const offsetY = Math.round((maxHeight - height) / 2);
    groups.push(`<g transform="translate(${cursorX},${offsetY})">${scoped}</g>`);
    cursorX += width + (i < parsed.length - 1 ? gap : 0);
  }

  const totalWidth = Math.round(cursorX * 100) / 100;
  const ariaLabel = labels.filter(Boolean).join(', ');
  const titleTag = ariaLabel ? `<title>${escapeXml(ariaLabel)}</title>` : '';

  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${totalWidth}" height="${maxHeight}" viewBox="0 0 ${totalWidth} ${maxHeight}" role="img" aria-label="${escapeXml(ariaLabel)}">${titleTag}${groups.join('')}</svg>`;
}

async function runPool(tasks, concurrency = 5) {
  const results = new Array(tasks.length);
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < tasks.length) {
      const idx = nextIndex++;
      results[idx] = await tasks[idx]();
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, tasks.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

async function tryReadFallback(fallbackDir, fileName) {
  if (!fallbackDir) return null;
  const fallbackPath = path.join(fallbackDir, fileName);
  if (!existsSync(fallbackPath)) return null;
  const content = await readFile(fallbackPath, 'utf8');
  return content.trim() ? content : null;
}

async function main() {
  const { config: configPath, outDir, fallbackDir } = parseArgs(process.argv.slice(2));
  const config = JSON.parse(await readFile(configPath, 'utf8'));
  const gap = typeof config.gap === 'number' ? config.gap : 6;

  await mkdir(outDir, { recursive: true });

  const failures = [];

  // 1. Fetch standalone badges
  const badgeEntries = Object.entries(config.badges || {});
  await runPool(
    badgeEntries.map(([name, url]) => async () => {
      const fileName = `${name}.svg`;
      const targetPath = path.join(outDir, fileName);
      try {
        const svg = await fetchSvg(url);
        await writeFile(targetPath, `${svg}\n`, 'utf8');
        console.log(`[ok] badges/${fileName}`);
      } catch (error) {
        const fallback = await tryReadFallback(fallbackDir, fileName);
        if (fallback) {
          await writeFile(targetPath, fallback, 'utf8');
          console.warn(`[fallback] badges/${fileName}: ${error.message}`);
        } else {
          console.error(`[fail] badges/${fileName}: ${error.message}`);
          failures.push(`${fileName}: ${error.message}`);
        }
      }
    }),
    5
  );

  // 2. Fetch and merge Tech Stack row badges
  const stackEntries = Object.entries(config.stacks || {});
  for (const [groupName, items] of stackEntries) {
    const fileName = `stack-${groupName}.svg`;
    const targetPath = path.join(outDir, fileName);
    try {
      const svgs = await runPool(
        items.map((item) => () => fetchSvg(buildStackBadgeUrl(item))),
        5
      );
      const labels = items.map((item) => (typeof item === 'string' ? '' : item.label || ''));
      const merged = mergeHorizontalSvgs(svgs, labels, gap);
      await writeFile(targetPath, `${merged}\n`, 'utf8');
      console.log(`[ok] badges/${fileName} (${items.length} badges merged)`);
    } catch (error) {
      const fallback = await tryReadFallback(fallbackDir, fileName);
      if (fallback) {
        await writeFile(targetPath, fallback, 'utf8');
        console.warn(`[fallback] badges/${fileName}: ${error.message}`);
      } else {
        console.error(`[fail] badges/${fileName}: ${error.message}`);
        failures.push(`${fileName}: ${error.message}`);
      }
    }
  }

  if (failures.length > 0) {
    console.error(`\nFailed to generate ${failures.length} badge(s):\n- ${failures.join('\n- ')}`);
    process.exit(1);
  }
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
