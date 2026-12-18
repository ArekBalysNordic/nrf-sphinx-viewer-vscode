'use strict';

const crypto = require('crypto');
const vscode = require('vscode');

/**
 * Webview with a small toolbar and an iframe pointing to the local preview
 * server. The iframe reloads itself on build events (see previewServer.js);
 * the toolbar only offers the actions.
 */
class PreviewPanel {
    /**
     * @param {{onMessage: (msg: any) => void, onDispose: () => void}} handlers
     */
    constructor(handlers) {
        this.handlers = handlers;
        /** @type {vscode.WebviewPanel|null} */
        this.panel = null;
        this.frameBase = '';
        this.currentPath = '/index.html';
        this.lastState = null;
        this.title = 'nRF Connect Add-on Docs Viewer';
    }

    setTitle(title) {
        this.title = title;
        if (this.panel) {
            this.panel.title = title;
        }
    }

    get visible() {
        return this.panel !== null;
    }

    /**
     * @param {string} serverOrigin e.g. http://127.0.0.1:4000
     * @param {string} startPath
     */
    async show(serverOrigin, startPath) {
        const external = (await vscode.env.asExternalUri(vscode.Uri.parse(serverOrigin))).toString(true);
        this.frameBase = external.replace(/\/+$/, '');
        if (this.panel) {
            this.panel.reveal(undefined, true);
            this.navigate(startPath);
            return;
        }
        this.panel = vscode.window.createWebviewPanel(
            'ncsMatterDocsPreview',
            this.title,
            { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
            { enableScripts: true, retainContextWhenHidden: true },
        );
        this.currentPath = startPath;
        this.panel.webview.html = this._html(this.panel.webview);
        this.panel.webview.onDidReceiveMessage((msg) => {
            if (msg.cmd === 'location') {
                this.currentPath = msg.path;
            }
            this.handlers.onMessage(msg);
        });
        this.panel.onDidDispose(() => {
            this.panel = null;
            this.handlers.onDispose();
        });
        if (this.lastState) {
            this.postState(this.lastState);
        }
    }

    navigate(pagePath) {
        this.currentPath = pagePath;
        this.panel?.webview.postMessage({ type: 'navigate', url: this.frameBase + pagePath });
    }

    postState(state) {
        this.lastState = state;
        this.panel?.webview.postMessage({ type: 'state', ...state });
    }

    dispose() {
        this.panel?.dispose();
    }

    _html(webview) {
        const nonce = crypto.randomBytes(16).toString('base64');
        const origin = new URL(this.frameBase).origin;
        const url = this.frameBase + this.currentPath;
        const csp = [
            "default-src 'none'",
            `style-src ${webview.cspSource} 'unsafe-inline'`,
            `script-src 'nonce-${nonce}'`,
            `frame-src ${origin}`,
        ].join('; ');
        return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  html, body { height: 100%; margin: 0; padding: 0; overflow: hidden; }
  body { display: flex; flex-direction: column; background: var(--vscode-editor-background);
         color: var(--vscode-foreground); font: var(--vscode-font-size) var(--vscode-font-family); }
  #bar { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; padding: 4px 8px;
         border-bottom: 1px solid var(--vscode-panel-border); }
  button { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground);
           border: 0; padding: 3px 9px; border-radius: 2px; cursor: pointer; font: inherit; }
  button:hover:not(:disabled) { background: var(--vscode-button-secondaryHoverBackground); }
  button.primary { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
  button.primary:hover:not(:disabled) { background: var(--vscode-button-hoverBackground); }
  button:disabled { opacity: .5; cursor: default; }
  label { display: flex; align-items: center; gap: 4px; cursor: pointer; }
  #status { margin-left: auto; opacity: .85; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  #status.failed { color: var(--vscode-errorForeground); }
  iframe { flex: 1; border: 0; width: 100%; background: #fff; }
</style></head>
<body>
  <div id="bar">
    <button id="project" title="Switch to the documentation of another add-on">Project</button>
    <button id="reloadEnv" title="Recreate the Python environment of this project">Reload environment</button>
    <button id="rebuild" class="primary" title="Rebuild the changed files">Rebuild changes</button>
    <button id="full" title="Clean build: re-read and re-write all pages">Full rebuild</button>
    <button id="cancel" title="Stop the running build" hidden>Cancel</button>
    <label title="Rebuild automatically when files change"><input type="checkbox" id="auto"> Auto-rebuild</label>
    <button id="source" title="Open the source of this page">Open source</button>
    <button id="external" title="Open in the default browser">Open in browser</button>
    <span id="status"></span>
  </div>
  <iframe id="frame" src="${url}"></iframe>
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  const $ = (id) => document.getElementById(id);
  const send = (cmd) => vscode.postMessage({ cmd });
  $('project').onclick = () => send('selectProject');
  $('reloadEnv').onclick = () => send('reloadEnvironment');
  $('rebuild').onclick = () => send('rebuild');
  $('full').onclick = () => send('full');
  $('cancel').onclick = () => send('cancel');
  $('source').onclick = () => send('openSource');
  $('external').onclick = () => send('openExternal');
  $('auto').onchange = (e) => vscode.postMessage({ cmd: 'setAuto', value: e.target.checked });
  window.addEventListener('message', (e) => {
    const d = e.data || {};
    if (d.source === 'ncs-matter-docs') {
      vscode.postMessage(d.type === 'external' ? { cmd: 'openLink', href: d.href } : { cmd: 'location', path: d.href });
    } else if (d.type === 'navigate') {
      $('frame').src = d.url;
    } else if (d.type === 'state') {
      const building = d.state === 'building';
      $('reloadEnv').disabled = d.envBusy;
      $('rebuild').disabled = building;
      $('full').disabled = building;
      $('cancel').hidden = !building;
      $('auto').checked = d.auto;
      $('project').textContent = 'Project: ' + d.project;
      $('rebuild').textContent = d.pending > 0 ? 'Rebuild changes (' + d.pending + ')' : 'Rebuild changes';
      $('status').className = d.state === 'failed' ? 'failed' : '';
      $('status').textContent = d.text;
    }
  });
</script></body></html>`;
    }
}

module.exports = { PreviewPanel };
