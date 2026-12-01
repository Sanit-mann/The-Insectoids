'use strict';
/**
 * A fake Ollama for e2e (Phase 5 A3–A5): the HTTP API the app uses, with the real shapes (0.40.x), and no models
 * at all. Run as a program (`node fake-ollama-server.cjs serve`, like `ollama serve`) it listens on OLLAMA_HOST;
 * `createFakeOllama()` gives the same server in-process (a "user's own" Ollama in a test).
 *
 * Behaviour comes from the environment (so the copy the app fetches and starts can be steered by the test):
 * - FAKE_OLLAMA_VERSION (default 0.40.13);
 * - FAKE_OLLAMA_FAIL_START=1: exits at once like Ollama when its port is taken;
 * - FAKE_OLLAMA_PULL_MS (default 600): how long a pull takes (progress in between);
 * - FAKE_OLLAMA_NO_TOOLS=1: pulled models lack the `tools` capability;
 * - FAKE_OLLAMA_SLOW=1: the speed test answers at 3 words a second (too slow);
 * - FAKE_OLLAMA_MODELS: comma-separated models already there.
 * Never touches ~/.ollama: everything lives in memory.
 */
const http = require('node:http');

function createFakeOllama(env = process.env) {
  const version = env.FAKE_OLLAMA_VERSION || '0.40.13';
  const pullMs = Number(env.FAKE_OLLAMA_PULL_MS || 600);
  const caps = env.FAKE_OLLAMA_NO_TOOLS === '1' ? ['completion'] : ['completion', 'tools', 'thinking'];
  const slow = env.FAKE_OLLAMA_SLOW === '1';
  const name = (n) => (String(n).includes(':') ? String(n) : `${n}:latest`);
  const digestFor = (n) => {
    let h = 0;
    for (const c of n) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    return (h.toString(16).padStart(8, '0') + 'a1b2c3d4e5f6a7b8').slice(0, 16);
  };
  /** name -> { size, digest, capabilities, numCtx } */
  const models = new Map();
  for (const m of (env.FAKE_OLLAMA_MODELS || '').split(',').filter(Boolean)) models.set(name(m), { size: 5_200_000_000, digest: digestFor(m), capabilities: caps, numCtx: null });
  const loaded = new Map();

  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      let body;
      try {
        body = raw ? JSON.parse(raw) : {};
      } catch {
        body = {};
      }
      const json = (code, data) => {
        res.writeHead(code, { 'content-type': 'application/json' });
        res.end(JSON.stringify(data));
      };
      const url = req.url || '';
      if (url === '/api/version') return json(200, { version });
      if (url === '/api/tags') return json(200, { models: [...models].map(([n, m]) => ({ name: n, model: n, size: m.size, digest: m.digest, details: {} })) });
      if (url === '/api/ps') return json(200, { models: [...loaded].map(([n, l]) => ({ name: n, model: n, size: l.size, size_vram: l.vram, context_length: models.get(n)?.numCtx ?? 4096 })) });
      if (url === '/api/pull') {
        const n = name(body.model);
        res.writeHead(200, { 'content-type': 'application/x-ndjson' });
        const total = 5_200_000_000;
        const steps = 6;
        let i = 0;
        res.write(`${JSON.stringify({ status: 'pulling manifest' })}\n`);
        const tick = setInterval(() => {
          i++;
          res.write(`${JSON.stringify({ status: 'pulling layer', digest: 'sha256:fake', total, completed: Math.round((total * i) / steps) })}\n`);
          if (i >= steps) {
            clearInterval(tick);
            models.set(n, { size: total, digest: digestFor(n), capabilities: caps, numCtx: null });
            res.write(`${JSON.stringify({ status: 'verifying sha256 digest' })}\n`);
            res.write(`${JSON.stringify({ status: 'writing manifest' })}\n`);
            res.end(`${JSON.stringify({ status: 'success' })}\n`);
          }
        }, Math.max(10, Math.round(pullMs / steps)));
        // The response closing (the client went away), not the request: Node closes the request once its body is read.
        res.on('close', () => clearInterval(tick));
        return;
      }
      if (url === '/api/show') {
        const m = models.get(name(body.model));
        return m ? json(200, { capabilities: m.capabilities, details: {}, model_info: {} }) : json(404, { error: `model '${body.model}' not found` });
      }
      if (url === '/api/create') {
        const from = models.get(name(body.from));
        if (!from) return json(404, { error: `model '${body.from}' not found` });
        models.set(name(body.model), { ...from, size: from.size, digest: digestFor(body.model), numCtx: body.parameters?.num_ctx ?? null });
        return json(200, { status: 'success' });
      }
      if (url === '/api/chat') {
        const n = name(body.model);
        const m = models.get(n);
        if (!m) return json(404, { error: `model '${body.model}' not found` });
        const first = !loaded.has(n);
        if (body.keep_alive === 0) loaded.delete(n);
        else loaded.set(n, { size: 7_500_000_000, vram: 7_500_000_000 });
        const timing = {
          load_duration: first ? 2e9 : 1e7,
          prompt_eval_count: 2500,
          prompt_eval_duration: 1e9,
          eval_count: 150,
          eval_duration: slow ? 50e9 : 3e9,
        };
        if (Array.isArray(body.tools) && body.tools.length) {
          return json(200, { message: { role: 'assistant', content: '', tool_calls: [{ function: { name: 'add_numbers', arguments: { a: 17, b: 25 } } }] }, done: true, ...timing });
        }
        return json(200, { message: { role: 'assistant', content: '1 done\n2 done' }, done: true, ...timing });
      }
      if (url === '/api/delete') {
        if (!models.delete(name(body.model))) return json(404, { error: `model '${body.model}' not found` });
        loaded.delete(name(body.model));
        return json(200, {});
      }
      res.statusCode = 404;
      res.end('404 page not found');
    });
  });
  return { server, models };
}

module.exports = { createFakeOllama };

if (require.main === module) {
  if (process.argv[2] !== 'serve') {
    console.log(`ollama version is ${process.env.FAKE_OLLAMA_VERSION || '0.40.13'}`);
    process.exit(0);
  }
  if (process.env.FAKE_OLLAMA_FAIL_START === '1') {
    console.error(`Error: listen tcp ${process.env.OLLAMA_HOST}: bind: address already in use`);
    process.exit(1);
  }
  const [host, port] = (process.env.OLLAMA_HOST || '127.0.0.1:11434').split(':');
  if (host !== '127.0.0.1') {
    console.error('refusing a non-loopback host');
    process.exit(3);
  }
  createFakeOllama().server.listen(Number(port), host);
}
