#!/usr/bin/env node
/*
 * check-features.js: does the page actually have the zeromark features its mode promises?
 *
 *   node check-features.js <url-or-file> --mode story|expressive|quiet [--widths 1280,390] [--frames <dir>] [--json]
 *
 * Loads the page in Chromium and checks, per mode:
 *   all modes   zeromark tokens loaded, paper background, fonts, mono numbers, mono table headers,
 *               no horizontal overflow, no console errors
 *   expressive  ZeromarkFX loaded, statement headline with a flame half, masthead field that actually drew
 *               and settled into data, >= 2 numbered sections, count-ups, reveals
 *   story       fixed stage canvas, >= 3 scenes with >= 2 pinned, >= 3 distinct non-hidden layouts,
 *               formations that change as you scroll, scroll-scrubbed counter that moves,
 *               rewind (scrolling back to the top restores the first frame), dashboard content in flow sections
 *
 * --frames <dir>  also saves scroll frames at each width plus a contact sheet (sheet-<width>.png), for review.
 *
 * Exit code 0 = every required feature present (warnings allowed), 1 = at least one FAIL, 2 = could not run.
 * Needs Playwright (npm i -D playwright && npx playwright install chromium) or CHROMIUM_PATH.
 */
let chromium;
try { ({ chromium } = require('playwright')); } catch (_) {
  try { ({ chromium } = require('playwright-core')); } catch (__) {
    console.error('Playwright not found: npm i -D playwright && npx playwright install chromium'); process.exit(2);
  }
}
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const VALUED = ['--mode', '--widths', '--frames'];
const opt = (k, d) => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : d; };
const target = args.find((a, i) => !a.startsWith('--') && !VALUED.includes(args[i - 1]));
const mode = opt('mode', 'expressive');
const widths = String(opt('widths', '1280,390')).split(',').map(Number);
const framesDir = opt('frames', null);
const asJson = args.includes('--json');
if (!target || !['story', 'expressive', 'quiet'].includes(mode)) {
  console.error('Usage: node check-features.js <url-or-file> --mode story|expressive|quiet [--widths 1280,390] [--frames dir] [--json]');
  process.exit(2);
}
const url = /^(https?|file):/.test(target) ? target : 'file://' + path.resolve(target);

const results = [];
const add = (level, id, ok, detail, width) => results.push({ level: ok ? 'PASS' : level, id, detail, width });
const FAIL = 'FAIL', WARN = 'WARN';

(async () => {
  const launch = process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH, args: ['--no-sandbox'] } : {};
  let browser;
  try { browser = await chromium.launch(launch); } catch (e) { console.error('Could not start Chromium: ' + e.message); process.exit(2); }

  for (const w of widths) {
    const h = w < 600 ? 844 : 800;
    const page = await browser.newPage({ viewport: { width: w, height: h } });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    try { await page.goto(url, { waitUntil: 'networkidle', timeout: 60000 }); }
    catch (e) { add(FAIL, 'load', false, 'page did not load: ' + e.message, w); await page.close(); continue; }
    await page.waitForTimeout(3200);   // let compact-mode fields settle and count-ups finish

    /* ---------------- all modes ---------------- */
    const base = await page.evaluate(() => {
      const root = getComputedStyle(document.documentElement);
      const paper = root.getPropertyValue('--zm-paper').trim();
      const bodyBg = getComputedStyle(document.body).backgroundColor;
      const isMono = el => /plex mono|mono|consolas|menlo/i.test(getComputedStyle(el).fontFamily);
      const numericCells = [...document.querySelectorAll('td')].filter(td => /^[\s$€£¥]*[-+−]?[\d.,]+\s*(%|ms|s|k|m|h|pts?)?\s*$/i.test(td.textContent) && td.textContent.trim());
      const nonMonoNums = numericCells.filter(td => !isMono(td)).length;
      const ths = [...document.querySelectorAll('th')];
      const badTh = ths.filter(th => !isMono(th) || getComputedStyle(th).textTransform !== 'uppercase').length;
      const kpiVals = [...document.querySelectorAll('.zm-kpi-value, .zm-figure')];
      const kpiNonMono = kpiVals.filter(e => !isMono(e)).length;
      return {
        paper, bodyBg, overflowX: document.documentElement.scrollWidth - innerWidth,
        fonts: { sans: document.fonts.check('16px "Space Grotesk"'), mono: document.fonts.check('16px "IBM Plex Mono"') },
        numericCells: numericCells.length, nonMonoNums, ths: ths.length, badTh, kpiVals: kpiVals.length, kpiNonMono,
        cards: document.querySelectorAll('.zm-card, .zm-kpi').length,
      };
    });
    add(FAIL, 'tokens', !!base.paper, base.paper ? '--zm-paper = ' + base.paper : 'zeromark.css not loaded (no --zm-* variables on :root)', w);
    const paperBg = ['rgb(250, 247, 240)', 'rgb(23, 21, 19)'].includes(base.bodyBg);
    add(FAIL, 'paper-background', paperBg, 'body background ' + base.bodyBg + (paperBg ? '' : ' (expected paper; add class="zm-adopt" or zm-base to <body>)'), w);
    add(WARN, 'fonts', base.fonts.sans && base.fonts.mono, `Space Grotesk ${base.fonts.sans ? 'loaded' : 'MISSING'}, IBM Plex Mono ${base.fonts.mono ? 'loaded' : 'MISSING'} (blocked network? self-host the fonts)`, w);
    add(FAIL, 'mono-numbers', base.nonMonoNums === 0 && base.kpiNonMono === 0,
      `${base.numericCells} numeric table cells, ${base.nonMonoNums} not mono; ${base.kpiVals} KPI/figure values, ${base.kpiNonMono} not mono` + (base.nonMonoNums ? ' (add class="num" to numeric cells)' : ''), w);
    add(FAIL, 'table-headers', base.badTh === 0, `${base.ths} <th>, ${base.badTh} not mono uppercase`, w);
    add(FAIL, 'no-horizontal-scroll', base.overflowX <= 0, `${base.overflowX}px horizontal overflow`, w);

    /* ---------------- expressive ---------------- */
    if (mode === 'expressive') {
      const ex = await page.evaluate(() => {
        const st = document.querySelector('.zm-statement');
        const canvas = document.querySelector('.zm-masthead canvas.zm-field, canvas.zm-field');
        let drawn = 0;
        if (canvas && canvas.width) {
          try {
            const d = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
            for (let i = 3; i < d.length; i += 4 * 97) if (d[i] > 20) drawn++;
          } catch (_) {}
        }
        const kickers = [...document.querySelectorAll('.zm-section > .zm-kicker, .zm-kicker')].filter(k => /^\s*\d{2}\s*[·.:\-—]/.test(k.textContent));
        return {
          fx: typeof window.ZeromarkFX === 'object' && !!window.ZeromarkFX.field,
          statement: !!st, statementEm: !!(st && st.querySelector('em')),
          masthead: !!document.querySelector('.zm-masthead'), field: !!canvas, fieldData: canvas ? canvas.getAttribute('data-zm-field') : null, drawn,
          numbered: kickers.length, counts: document.querySelectorAll('[data-zm-count]').length,
          reveals: document.querySelectorAll('.zm-reveal, .zm-reveal-group, .zm-table--animate, .zm-strip, .zm-chain').length,
        };
      });
      add(FAIL, 'fx-loaded', ex.fx, ex.fx ? 'ZeromarkFX loaded' : 'zeromark-fx.js not loaded', w);
      add(FAIL, 'statement-headline', ex.statement && ex.statementEm, ex.statement ? (ex.statementEm ? 'statement with flame <em> half' : 'statement has no <em> flame half') : 'no .zm-statement headline', w);
      add(FAIL, 'masthead-field', ex.masthead && ex.field && ex.drawn > 20, ex.field ? `field drew ${ex.drawn} sampled pixels` : 'no .zm-masthead with canvas.zm-field', w);
      add(FAIL, 'field-uses-data', !!ex.fieldData && ex.fieldData !== 'none', 'field settles into: ' + (ex.fieldData || 'nothing') + ' (pass stacks, columns or cells from the page data)', w);
      add(FAIL, 'numbered-sections', ex.numbered >= 2, `${ex.numbered} numbered kickers ("01 · …")`, w);
      add(FAIL, 'count-ups', ex.counts >= 1, `${ex.counts} [data-zm-count] values`, w);
      add(WARN, 'reveals', ex.reveals >= 2, `${ex.reveals} revealing blocks`, w);
    }

    /* ---------------- story ---------------- */
    if (mode === 'story') {
      const st = await page.evaluate(() => {
        const stage = document.querySelector('canvas.zm-stage');
        const layouts = (document.documentElement.getAttribute('data-zm-layouts') || '').split(' ').filter(Boolean);
        const scenes = [...document.querySelectorAll('.zm-scene')];
        const pins = scenes.filter(s => s.classList.contains('zm-scene--pin'));
        const strayContent = [...document.querySelectorAll('.zm-kpi, table')].filter(e => e.closest('.zm-scene--pin')).length;
        const sm = document.querySelector('.zm-statement');
        return {
          fx: typeof window.ZeromarkFX === 'object' && !!window.ZeromarkFX.stage,
          stage: !!stage, fixed: stage ? getComputedStyle(stage).position === 'fixed' : false,
          layouts, scenes: scenes.length, pins: pins.length,
          pinTops: pins.map(p => p.getBoundingClientRect().top + scrollY + Math.max(0, p.offsetHeight - innerHeight) * .5),
          scrubs: document.querySelectorAll('[data-zm-scrub]').length,
          statement: !!sm, statementEm: !!(sm && sm.querySelector('em')), strayContent,
          maxY: document.documentElement.scrollHeight - innerHeight,
        };
      });
      add(FAIL, 'fx-loaded', st.fx, st.fx ? 'ZeromarkFX.stage available' : 'zeromark-fx.js (v1.2+) not loaded', w);
      add(FAIL, 'fixed-stage', st.stage && st.fixed, st.stage ? (st.fixed ? 'canvas.zm-stage fixed behind the page' : 'stage canvas is not position:fixed') : 'no canvas.zm-stage (call ZeromarkFX.stage)', w);
      add(FAIL, 'scenes', st.scenes >= 3 && st.pins >= 2, `${st.scenes} scenes, ${st.pins} pinned (need >= 3 and >= 2)`, w);
      const distinct = [...new Set(st.layouts.filter(l => l !== 'hidden'))];
      add(FAIL, 'layouts', distinct.length >= 3, 'layouts: ' + (st.layouts.join(' → ') || 'none') + ` (${distinct.length} distinct, need >= 3)`, w);
      add(FAIL, 'statement-headline', st.statement && st.statementEm, st.statement ? (st.statementEm ? 'statement with flame <em> half' : 'statement has no <em> flame half') : 'no .zm-statement headline', w);
      add(FAIL, 'scrub-counter', st.scrubs >= 1, `${st.scrubs} [data-zm-scrub] counters`, w);
      add(WARN, 'content-in-flow', st.strayContent === 0, st.strayContent ? `${st.strayContent} KPI/table blocks inside pinned scenes (put dashboard content in .zm-scene--flow)` : 'dashboard content sits in flow sections', w);

      if (st.stage) {
        // fingerprint the stage at the top, at each pinned scene's hold, and back at the top
        const snap = async () => page.evaluate(() => {
          const c = document.querySelector('canvas.zm-stage'), ctx = c.getContext('2d');
          const W = c.width, H = c.height, d = ctx.getImageData(0, 0, W, H).data, cols = 24, rows = 16, grid = [];
          for (let gy = 0; gy < rows; gy++) for (let gx = 0; gx < cols; gx++) {
            let n = 0; const x0 = Math.floor(gx * W / cols), y0 = Math.floor(gy * H / rows), x1 = Math.floor((gx + 1) * W / cols), y1 = Math.floor((gy + 1) * H / rows);
            for (let y = y0; y < y1; y += 4) for (let x = x0; x < x1; x += 4) if (d[(y * W + x) * 4 + 3] > 20) n++;
            grid.push(n);
          }
          const scrub = [...document.querySelectorAll('[data-zm-scrub]')].map(e => e.textContent).join('|');
          return { grid, scrub };
        });
        const go = async y => { await page.evaluate(y => scrollTo(0, y), Math.round(y)); await page.waitForTimeout(450); };
        await go(0); const top = await snap();
        const holds = [];
        for (const y of st.pinTops) { await go(y); holds.push(await snap()); }
        await go(st.maxY * .5); const mid = await snap();
        await go(0); const back = await snap();
        const diff = (a, b) => { let s = 0, t = 0; a.grid.forEach((v, i) => { s += Math.abs(v - b.grid[i]); t += v + b.grid[i]; }); return t ? s / t : 0; };
        const seq = [top, ...holds];
        const changes = seq.slice(1).map((f, i) => diff(seq[i], f));
        const distinctFrames = changes.filter(c => c > .25).length;
        add(FAIL, 'formations-change', distinctFrames >= 2, `formation changed at ${distinctFrames} of ${changes.length} pinned scenes (diffs ${changes.map(c => c.toFixed(2)).join(', ')})`, w);
        const scrubMoved = new Set([top, ...holds, mid].map(f => f.scrub)).size > 1;
        add(FAIL, 'scrub-moves', scrubMoved, scrubMoved ? 'scrubbed counters change with scroll' : 'scrubbed counters never change', w);
        const rew = diff(top, back);
        add(FAIL, 'rewind', rew < .08, `top vs. back-at-top difference ${rew.toFixed(3)} (must be < 0.08)`, w);
      }

      if (framesDir) {
        fs.mkdirSync(framesDir, { recursive: true });
        const n = 12, files = [];
        for (let i = 0; i < n; i++) {
          await page.evaluate(y => scrollTo(0, y), Math.round(st.maxY * i / (n - 1))); await page.waitForTimeout(400);
          const f = path.join(framesDir, `frame-${w}-${String(i).padStart(2, '0')}.png`); await page.screenshot({ path: f }); files.push(f);
        }
        await page.evaluate(() => scrollTo(0, 0)); await page.waitForTimeout(400);
        const rf = path.join(framesDir, `frame-${w}-rewind.png`); await page.screenshot({ path: rf }); files.push(rf);
        await sheet(browser, files, path.join(framesDir, `sheet-${w}.png`), w, h);
      }
    }

    add(FAIL, 'console', errors.length === 0, errors.length ? errors.slice(0, 3).join(' | ') : 'no console errors', w);
    await page.close();
  }
  await browser.close();

  const fails = results.filter(r => r.level === FAIL), warns = results.filter(r => r.level === WARN);
  if (asJson) console.log(JSON.stringify({ url, mode, pass: fails.length === 0, fails: fails.length, warnings: warns.length, results }, null, 2));
  else {
    console.log(`zeromark feature check · mode=${mode} · ${url}`);
    for (const r of results) console.log(`${r.level.padEnd(4)}  [${r.width}] ${r.id.padEnd(20)} ${r.detail}`);
    console.log(fails.length ? `\n${fails.length} FAIL, ${warns.length} WARN: required features are missing. Fix the FAIL lines and run again.`
                             : `\nAll required ${mode} features present (${warns.length} warnings).`);
    if (framesDir) console.log(`Frames and contact sheets: ${path.resolve(framesDir)}`);
  }
  process.exit(fails.length ? 1 : 0);
})();

// contact sheet rendered with the browser itself, so no image library is needed
async function sheet(browser, files, out, w, h) {
  const cols = w < 600 ? 7 : 4, tw = w < 600 ? 180 : 360, th = Math.round(tw * h / w);
  const imgs = files.map(f => `<figure><img src="data:image/png;base64,${fs.readFileSync(f).toString('base64')}"><figcaption>${path.basename(f)}</figcaption></figure>`).join('');
  const html = `<style>body{margin:0;padding:8px;background:#e7e0d3;font:11px monospace;display:grid;grid-template-columns:repeat(${cols},${tw}px);gap:8px}
    figure{margin:0}img{width:${tw}px;height:${th}px;display:block;border:1px solid #bbb}</style>${imgs}`;
  const p = await browser.newPage({ viewport: { width: cols * (tw + 8) + 8, height: 200 } });
  await p.setContent(html); await p.screenshot({ path: out, fullPage: true }); await p.close();
}
