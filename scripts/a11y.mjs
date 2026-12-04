import { readFileSync } from 'node:fs';
// Auditoria de acessibilidade (axe-core) + responsividade + teclado, em Chrome real via CDP.
// Uso: BASE=http://127.0.0.1:3333 EMAIL=... PASSWORD=... node scripts/a11y.mjs [arquivo-saida.json]
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';

const BASE = process.env.BASE ?? 'http://127.0.0.1:3333';
const outFile = process.argv[2] ?? 'docs/syncflow/a11y/axe-report.json';
mkdirSync(outFile.replace(/\/[^/]*$/, ''), { recursive: true });
const chrome = spawn(
  process.env.CHROME ?? '/usr/bin/google-chrome',
  [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    '--remote-debugging-port=9334',
    '--user-data-dir=/tmp/sf-chrome-a11y',
    'about:blank',
  ],
  { stdio: 'ignore' },
);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws;
for (let i = 0; i < 50; i++) {
  try {
    const list = await (await fetch('http://127.0.0.1:9334/json')).json();
    ws = new WebSocket(list.find((t) => t.type === 'page').webSocketDebuggerUrl);
    await new Promise((res, rej) => {
      ws.onopen = res;
      ws.onerror = rej;
    });
    break;
  } catch {
    await sleep(200);
  }
}
let id = 0;
const pending = new Map();
ws.onmessage = (m) => {
  const d = JSON.parse(m.data);
  if (d.id && pending.has(d.id)) {
    pending.get(d.id)(d);
    pending.delete(d.id);
  }
};
const send = (method, params = {}) =>
  new Promise((res) => {
    const i = ++id;
    pending.set(i, res);
    ws.send(JSON.stringify({ id: i, method, params }));
  });

const axeSource = readFileSync('node_modules/axe-core/axe.min.js', 'utf8');
const evalJs = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.result.exceptionDetails)
    throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 300));
  return r.result.result.value;
};
const login = await fetch(`${BASE}/api/auth/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email: process.env.EMAIL, password: process.env.PASSWORD }),
});
if (!login.ok) throw new Error('login falhou ' + login.status);
const cookie = login.headers
  .getSetCookie()
  .find((c) => c.startsWith('sf_session='))
  .split(';')[0]
  .split('=');
const tasks = await (
  await fetch(`${BASE}/api/tasks?limit=1&status=succeeded`, {
    headers: { cookie: cookie.join('=') },
  })
).json();
const taskId = (tasks.tasks ?? tasks.items ?? [])[0]?.id ?? 1;
await send('Network.enable');
await send('Page.enable');
const only = process.env.PAGES ? process.env.PAGES.split(',') : null;
const pages0 = [
  ['login', '/login', false],
  ['visao-geral', '/', true],
  ['tarefas', '/tarefas', true],
  ['nova-tarefa', '/tarefas/nova', true],
  ['detalhe-tarefa', `/tarefas/${taskId}`, true],
  ['filas', '/filas', true],
  ['workers', '/workers', true],
  ['falhas', '/falhas', true],
  ['desempenho', '/desempenho', true],
  ['configuracoes', '/configuracoes', true],
  ['api', '/api', true],
];
const pages = only ? pages0.filter((p) => only.includes(p[0])) : pages0;
const widths = (process.env.WIDTHS ?? '320,375,768,1024,1440,1920').split(',').map(Number);
const overflowExpr = `(() => { const w = document.documentElement.clientWidth; const bad = []; for (const el of document.body.querySelectorAll('*')) { const r = el.getBoundingClientRect(); if (r.width === 0 || r.right <= w + 1) continue; let p = el.parentElement, s = false; while (p && p !== document.body) { const o = getComputedStyle(p).overflowX; if (o === 'auto' || o === 'scroll' || o === 'hidden') { s = true; break; } p = p.parentElement; } if (!s) bad.push(el.tagName + '.' + String(el.className).slice(0, 40)); } const wide = []; for (const el of document.querySelectorAll('body *')) { const r = el.getBoundingClientRect(); if (r.right > w + 1 && r.width > 0) wide.push(el.tagName + '.' + String(el.className).slice(0, 50) + ' r=' + Math.round(r.right)); } let chain = []; const t = document.querySelector('table'); for (let e = t; e && e !== document.documentElement; e = e.parentElement) chain.push(e.tagName + '.' + String(e.className).slice(0, 30) + ' w=' + Math.round(e.getBoundingClientRect().width) + ' sw=' + e.scrollWidth + ' ox=' + getComputedStyle(e).overflowX); wide.push(...chain); return { bad: bad.slice(0, 5), wide: wide.slice(0, 12), docW: document.documentElement.scrollWidth, pageScrollsX: (() => { document.scrollingElement.scrollLeft = 9999; const x = document.scrollingElement.scrollLeft; document.scrollingElement.scrollLeft = 0; return x > 0; })() }; })()`;
const violations = [];
let runs = 0;
let overflows = 0;
for (const theme of (process.env.THEMES ?? 'dark,light').split(',')) {
  for (const w of widths) {
    await send('Emulation.setDeviceMetricsOverride', {
      width: w,
      height: 900,
      deviceScaleFactor: 1,
      mobile: w < 600,
    });
    for (const [name, path, auth] of pages) {
      await send('Network.clearBrowserCookies');
      if (auth)
        await send('Network.setCookie', {
          name: cookie[0],
          value: cookie.slice(1).join('='),
          url: BASE,
        });
      await send('Page.navigate', { url: BASE + path });
      await sleep(900);
      await evalJs(`localStorage.setItem('syncflow-theme','${theme}')`);
      await send('Page.navigate', { url: BASE + path });
      await sleep(1800);
      await evalJs(axeSource);
      const res = await evalJs(
        `axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa','best-practice'] } }).then(r => r.violations.map(v => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.slice(0,3).map(n => n.target.join(' ') + ' :: ' + (n.any[0]?.message ?? n.all[0]?.message ?? '').slice(0,160)), count: v.nodes.length })))`,
      );
      const o = await evalJs(overflowExpr);
      runs++;
      if (o.bad.length || o.pageScrollsX) overflows++;
      for (const v of res) violations.push({ theme, width: w, page: name, ...v });
      if (o.bad.length || o.pageScrollsX)
        violations.push({
          theme,
          width: w,
          page: name,
          id: 'overflow-horizontal',
          impact: 'layout',
          help: 'Conteúdo além da largura da janela',
          nodes: [...o.bad, ...o.wide, 'scrollWidth=' + o.docW],
          count: o.bad.length,
        });
    }
  }
}
const summary = {};
for (const v of violations) {
  const k = `${v.id}|${v.page}`;
  summary[k] = (summary[k] ?? 0) + 1;
}
writeFileSync(
  outFile,
  JSON.stringify(
    {
      date: new Date().toISOString(),
      axe: 'axe-core',
      runs,
      widths,
      themes: ['dark', 'light'],
      pages: pages.map((p) => p[0]),
      totalViolations: violations.length,
      violations,
    },
    null,
    2,
  ),
);
console.log(`execuções=${runs} violações=${violations.length} comOverflow=${overflows}`);
for (const [k, n] of Object.entries(summary).slice(0, 40)) console.log(n, k);
chrome.kill();
process.exit(0);
