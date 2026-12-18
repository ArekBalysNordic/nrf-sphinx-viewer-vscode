'use strict';

const fs = require('fs');
const http = require('http');
const path = require('path');

const EVENTS_PATH = '/__ncs_docs/events';

const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.txt': 'text/plain; charset=utf-8',
    '.xml': 'application/xml; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.ico': 'image/x-icon',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.ttf': 'font/ttf',
    '.map': 'application/json',
    '.pdf': 'application/pdf',
    '.inv': 'application/octet-stream',
};

/** Runs inside every served page: shows build status and reloads after a build. */
const CLIENT_SCRIPT = `<script>(function () {
  if (window.__ncsDocsLive) { return; }
  window.__ncsDocsLive = true;
  var badge = null;
  function show(text, color) {
    if (!badge) {
      badge = document.createElement('div');
      badge.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:2147483647;padding:6px 12px;' +
        'border-radius:4px;font:13px/1.4 sans-serif;color:#fff;box-shadow:0 2px 8px rgba(0,0,0,.35);pointer-events:none';
      document.body.appendChild(badge);
    }
    badge.textContent = text;
    badge.style.background = color;
    badge.style.display = 'block';
  }
  function hide() { if (badge) { badge.style.display = 'none'; } }
  function report() {
    try {
      parent.postMessage({ source: 'ncs-matter-docs', type: 'location', href: location.pathname + location.hash }, '*');
    } catch (e) { /* not embedded */ }
  }
  var es = new EventSource('${EVENTS_PATH}');
  es.addEventListener('building', function () { show('Rebuilding documentation\\u2026', '#0b6bcb'); });
  es.addEventListener('failed', function () { show('Documentation build failed (see Output)', '#c62828'); });
  es.addEventListener('idle', hide);
  es.addEventListener('reload', function () { location.reload(); });
  // Other sites cannot be shown inside the preview frame (it would stay blank),
  // so the extension opens them in the system browser.
  var embedded = window.parent !== window;
  document.addEventListener('click', function (e) {
    if (!embedded || e.defaultPrevented || e.button !== 0) { return; }
    var el = e.target;
    while (el && !(el.tagName === 'A' && typeof el.href === 'string')) { el = el.parentNode; }
    if (!el) { return; }
    var url;
    try { url = new URL(el.href, location.href); } catch (err) { return; }
    if (url.origin === location.origin || url.protocol === 'javascript:') { return; }
    e.preventDefault();
    parent.postMessage({ source: 'ncs-matter-docs', type: 'external', href: url.href }, '*');
  }, true);
  window.addEventListener('hashchange', report);
  report();
})();</script>`;

const NOT_FOUND_BODY = (urlPath) => `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Not built yet</title>
<style>body{font:15px/1.5 sans-serif;margin:3em;color:#555}code{background:#eee;padding:1px 4px;border-radius:3px}</style>
</head><body><h2>Page not available</h2><p><code>${escapeHtml(urlPath)}</code> does not exist in the build output.</p>
<p>If a build is running, this page reloads when it finishes.</p></body></html>`;

function escapeHtml(s) {
    return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

/**
 * Serves the Sphinx HTML output on 127.0.0.1 and pushes build events to the
 * open pages via server-sent events.
 */
class PreviewServer {
    /** @param {() => string} getRoot returns the HTML output directory */
    constructor(getRoot) {
        this.getRoot = getRoot;
        /** @type {http.Server|null} */
        this.server = null;
        /** @type {Set<http.ServerResponse>} */
        this.clients = new Set();
        this.lastState = 'idle';
        this.keepAlive = null;
        this.port = 0;
    }

    get running() {
        return this.server !== null;
    }

    get origin() {
        return `http://127.0.0.1:${this.port}`;
    }

    /** @param {number} port 0 selects a free port */
    start(port) {
        return new Promise((resolve, reject) => {
            const server = http.createServer((req, res) => this._handle(req, res));
            server.on('error', reject);
            server.listen(port, '127.0.0.1', () => {
                this.server = server;
                this.port = server.address().port;
                this.keepAlive = setInterval(() => this._write(': keep-alive\n\n'), 20000);
                this.keepAlive.unref();
                resolve(this.port);
            });
        });
    }

    stop() {
        clearInterval(this.keepAlive);
        for (const res of this.clients) {
            res.end();
        }
        this.clients.clear();
        this.server?.close();
        this.server = null;
    }

    /** @param {'building'|'failed'|'idle'|'reload'} event */
    broadcast(event) {
        if (event !== 'reload') {
            this.lastState = event;
        }
        this._write(`event: ${event}\ndata: ${Date.now()}\n\n`);
    }

    _write(chunk) {
        for (const res of this.clients) {
            res.write(chunk);
        }
    }

    _handle(req, res) {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
            res.writeHead(405).end();
            return;
        }
        let urlPath;
        try {
            urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
        } catch {
            res.writeHead(400).end();
            return;
        }
        if (urlPath === EVENTS_PATH) {
            res.writeHead(200, {
                'Content-Type': 'text/event-stream',
                'Cache-Control': 'no-cache',
                Connection: 'keep-alive',
            });
            res.write(`event: ${this.lastState}\ndata: init\n\n`);
            this.clients.add(res);
            req.on('close', () => this.clients.delete(res));
            return;
        }
        const root = path.resolve(this.getRoot());
        let file = path.join(root, path.normalize(urlPath));
        if (file !== root && !file.startsWith(root + path.sep)) {
            res.writeHead(403).end();
            return;
        }
        try {
            if (fs.statSync(file).isDirectory()) {
                file = path.join(file, 'index.html');
            }
        } catch {
            /* handled below */
        }
        fs.readFile(file, (err, data) => {
            if (err) {
                const body = Buffer.from(NOT_FOUND_BODY(urlPath).replace('</body>', CLIENT_SCRIPT + '</body>'));
                res.writeHead(404, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store' });
                res.end(req.method === 'HEAD' ? undefined : body);
                return;
            }
            const ext = path.extname(file).toLowerCase();
            const headers = {
                'Content-Type': MIME[ext] ?? 'application/octet-stream',
                'Cache-Control': 'no-store',
            };
            let body = data;
            if (ext === '.html') {
                const html = data.toString('utf8');
                body = Buffer.from(
                    html.includes('</body>') ? html.replace('</body>', CLIENT_SCRIPT + '</body>') : html + CLIENT_SCRIPT,
                );
            }
            res.writeHead(200, headers);
            res.end(req.method === 'HEAD' ? undefined : body);
        });
    }
}

module.exports = { PreviewServer, EVENTS_PATH };
