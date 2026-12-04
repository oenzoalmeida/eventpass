// Capturas reais (Chrome headless via CDP) do painel rodando contra a API real e dados semeados.
// Uso: BASE=http://127.0.0.1:3333 EMAIL=... PASSWORD=... node scripts/screenshots.mjs <pasta-saida>
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';

const BASE = process.env.BASE ?? 'http://127.0.0.1:3333';
const out = process.argv[2] ?? 'docs/syncflow/screenshots';
mkdirSync(out, { recursive: true });
const chrome = spawn(
  process.env.CHROME ?? '/usr/bin/google-chrome',
  [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    '--remote-debugging-port=9333',
    '--user-data-dir=/tmp/sf-chrome',
    'about:blank',
  ],
  { stdio: 'ignore' },
);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws;
for (let i = 0; i < 50; i++) {
  try {
    const list = await (await fetch('http://127.0.0.1:9333/json')).json();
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
await send('Network.setCookie', { name: cookie[0], value: cookie.slice(1).join('='), url: BASE });
const pages = [
  ['visao-geral', '/'],
  ['tarefas', '/tarefas'],
  ['nova-tarefa', '/tarefas/nova'],
  ['detalhe-tarefa', `/tarefas/${taskId}`],
  ['filas', '/filas'],
  ['workers', '/workers'],
  ['falhas', '/falhas'],
  ['desempenho', '/desempenho'],
  ['configuracoes', '/configuracoes'],
  ['api', '/api'],
];
const sizes = {
  desktop: { width: 1440, height: 900, mobile: false },
  mobile: { width: 390, height: 844, mobile: true },
};
for (const [kind, s] of Object.entries(sizes)) {
  await send('Emulation.setDeviceMetricsOverride', {
    width: s.width,
    height: s.height,
    deviceScaleFactor: s.mobile ? 2 : 1,
    mobile: s.mobile,
  });
  for (const [name, path] of pages) {
    await send('Page.navigate', { url: BASE + path });
    await sleep(2500);
    const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    writeFileSync(`${out}/${kind}-${name}.png`, Buffer.from(r.result.data, 'base64'));
    // Elementos que passam da largura da janela e NÃO estão dentro de um contêiner com rolagem própria (overflow-x: auto/scroll).
    const expr = `(() => { const w = document.documentElement.clientWidth; const bad = []; for (const el of document.body.querySelectorAll('*')) { const r = el.getBoundingClientRect(); if (r.width === 0 || r.right <= w + 1) continue; let p = el.parentElement, scrolled = false; while (p && p !== document.body) { const o = getComputedStyle(p).overflowX; if (o === 'auto' || o === 'scroll' || o === 'hidden') { scrolled = true; break; } p = p.parentElement; } if (!scrolled) bad.push(el.tagName + '.' + String(el.className).slice(0, 40) + ' right=' + Math.round(r.right)); } return bad.slice(0, 5); })()`;
    const m = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
    console.log(kind, name, 'elementosForaDaJanela=', JSON.stringify(m.result.result.value));
  }
}
chrome.kill();
process.exit(0);
