'use strict';

// Loads extension.js against a small fake of the vscode API. This catches wiring
// errors (typos, missing commands); behaviour is covered by core.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const { EventEmitter } = require('events');

const pkg = require('../package.json');

const extensionRoot = path.resolve(__dirname, '..');

const tmpDirs = [];

function tmpDir() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ncsdocs-ext-'));
    tmpDirs.push(dir);
    return dir;
}

test.after(() => {
    for (const dir of tmpDirs) {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

function makeVscode(workspaceRoot) {
    const registered = new Map();
    const settings = new Map();
    const created = { statusBar: [], watchers: [], panels: [], shown: [], external: [], contexts: new Map(), treeProviders: new Map() };
    const noop = () => {};
    const disposable = { dispose: noop };
    const event = () => disposable;

    class Uri {
        constructor(fsPath) {
            this.fsPath = fsPath;
            this.scheme = 'file';
        }
        static file(p) {
            return new Uri(p);
        }
        static parse(s) {
            const u = new Uri(s);
            u.scheme = s.split(':')[0];
            u.toString = () => s;
            return u;
        }
    }

    const vscode = {
        Uri,
        StatusBarAlignment: { Left: 1, Right: 2 },
        ThemeColor: class { constructor(id) { this.id = id; } },
        ThemeIcon: class { constructor(id, color) { this.id = id; this.color = color; } },
        TreeItem: class { constructor(label, state) { this.label = label; this.collapsibleState = state; } },
        TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
        EventEmitter: class {
            constructor() { this.e = new EventEmitter(); this.event = (fn) => { this.e.on('x', fn); return disposable; }; }
            fire(v) { this.e.emit('x', v); }
            dispose() {}
        },
        Range: class { constructor(a, b, c, d) { Object.assign(this, { a, b, c, d }); } },
        Diagnostic: class { constructor(range, message, severity) { Object.assign(this, { range, message, severity }); } },
        DiagnosticSeverity: { Error: 0, Warning: 1 },
        RelativePattern: class { constructor(base, pattern) { this.base = base; this.pattern = pattern; } },
        ViewColumn: { One: 1, Beside: -2 },
        ConfigurationTarget: { Workspace: 2 },
        commands: {
            registerCommand: (id, fn) => { registered.set(id, fn); return disposable; },
            executeCommand: async (id, ...args) => {
                if (id === 'setContext') { created.contexts.set(args[0], args[1]); return undefined; }
                return registered.get(id)?.(...args);
            },
        },
        env: {
            asExternalUri: async (u) => u,
            openExternal: async (uri) => { created.external.push(uri.toString()); return true; },
        },
        ProgressLocation: { Notification: 15 },
        SemanticTokensLegend: class { constructor(types, modifiers) { Object.assign(this, { types, modifiers }); } },
        SemanticTokensBuilder: class {
            constructor() { this.tokens = []; }
            push(...t) { this.tokens.push(t); }
            build() { return this.tokens; }
        },
        languages: {
            createDiagnosticCollection: () => ({ set: noop, delete: noop, clear: noop, dispose: noop }),
            registerDocumentSemanticTokensProvider: (selector, provider) => {
                created.semantic = { selector, provider };
                return disposable;
            },
        },
        window: {
            createOutputChannel: () => ({ appendLine: noop, clear: noop, show: noop, dispose: noop }),
            createStatusBarItem: () => {
                const item = { show: noop, hide: noop, dispose: noop };
                created.statusBar.push(item);
                return item;
            },
            registerTreeDataProvider: (id, provider) => { created.treeProviders.set(id, provider); return disposable; },
            createWebviewPanel: (_type, title) => {
                const panel = {
                    title,
                    posted: [],
                    webview: {
                        cspSource: 'csp',
                        html: '',
                        postMessage: async (m) => { panel.posted.push(m); return true; },
                        onDidReceiveMessage: (fn) => { panel.receive = fn; return disposable; },
                    },
                    onDidDispose: event, reveal: noop, dispose: noop,
                };
                created.panels.push(panel);
                return panel;
            },
            onDidChangeActiveTextEditor: (fn) => { created.editorChanged = fn; return disposable; },
            activeTextEditor: undefined,
            visibleTextEditors: [],
            showTextDocument: async (uri, options) => { created.shown.push({ file: uri.fsPath, options }); },
            showQuickPick: async () => undefined,
            showOpenDialog: async () => undefined,
            withProgress: async (_options, task) => task({ report() {} }, { onCancellationRequested: () => disposable }),
            showWarningMessage: async () => undefined,
            showErrorMessage: async () => undefined,
            showInformationMessage: async () => undefined,
        },
        workspace: {
            workspaceFolders: [{ uri: Uri.file(workspaceRoot) }],
            getConfiguration: () => ({
                get: (key, dflt) => (settings.has(key) ? settings.get(key) : defaults[key] ?? dflt),
                update: async (key, value) => { settings.set(key, value); },
            }),
            onDidChangeConfiguration: event,
            onDidChangeWorkspaceFolders: event,
            createFileSystemWatcher: (pattern) => {
                const w = { pattern, onDidCreate: noop, onDidChange: noop, onDidDelete: noop, dispose: noop };
                created.watchers.push(w);
                return w;
            },
        },
    };
    const defaults = {};
    for (const [key, spec] of Object.entries(pkg.contributes.configuration.properties)) {
        defaults[key.replace('ncsMatterDocs.', '')] = spec.default;
    }
    return { vscode, registered, created, settings };
}

function makeContext() {
    const state = new Map();
    return {
        subscriptions: [],
        extensionPath: __dirname,
        globalStorageUri: { fsPath: tmpDir() },
        workspaceState: {
            get: (key, dflt) => (state.has(key) ? state.get(key) : dflt),
            update: async (key, value) => { state.set(key, value); },
        },
    };
}

function load(vscode) {
    const original = Module._load;
    Module._load = function (request, ...rest) {
        return request === 'vscode' ? vscode : original.call(this, request, ...rest);
    };
    try {
        for (const key of Object.keys(require.cache)) {
            if (key.startsWith(extensionRoot) && !key.includes('node_modules') && !key.startsWith(path.join(extensionRoot, 'test'))) {
                delete require.cache[key];
            }
        }
        return require('../extension.js');
    } finally {
        Module._load = original;
    }
}

test('every contributed command is registered and activation wires up the project', async () => {
    const root = tmpDir();
    fs.mkdirSync(path.join(root, 'docs'));
    fs.writeFileSync(path.join(root, 'docs', 'conf.py'), '');
    const { vscode, registered, created } = makeVscode(root);
    const extension = load(vscode);
    const context = makeContext();

    extension.activate(context);

    for (const { command } of pkg.contributes.commands) {
        assert.ok(registered.has(command), `${command} is not registered`);
    }
    assert.equal(created.contexts.get('ncsMatterDocs.hasProject'), true);
    assert.equal(created.contexts.get('ncsMatterDocs.autoRebuild'), true);
    assert.equal(created.watchers.length, pkg.contributes.configuration.properties['ncsMatterDocs.watchPatterns'].default.length);
    assert.equal(created.statusBar.length, 3);

    const doc = { lineCount: 3, lineAt: (i) => ({ text: ['Title', '#####', 'body'][i] }) };
    assert.equal(created.semantic.selector.language, 'restructuredtext');
    assert.deepEqual(created.semantic.provider.provideDocumentSemanticTokens(doc), [[0, 0, 5, 0, 0]]);

    const tree = created.treeProviders.get('ncsMatterDocs.view');
    const items = tree.getChildren();
    assert.deepEqual(items.map((i) => i.label), ['Project: ' + path.basename(root), 'Python environment', 'Idle', 'Auto-rebuild: on', 'Open preview', 'Pending changes (0)']);

    // Preview: starts the server, opens the panel and the missing output triggers the first build.
    await registered.get('ncsMatterDocs.openPreview')();
    assert.equal(created.panels.length, 1);
    assert.match(created.panels[0].webview.html, /<iframe id="frame" src="http:\/\/127\.0\.0\.1:\d+\/index\.html"/);
    assert.match(created.panels[0].webview.html, /frame-src http:\/\/127\.0\.0\.1:\d+/);

    for (const d of context.subscriptions) {
        d.dispose?.();
    }
});

test('without docs/conf.py the commands warn instead of failing', async () => {
    const root = tmpDir();
    const { vscode, registered, created } = makeVscode(root);
    const warnings = [];
    vscode.window.showWarningMessage = async (m) => warnings.push(m);
    const extension = load(vscode);
    extension.activate(makeContext());
    assert.equal(created.contexts.get('ncsMatterDocs.hasProject'), false);
    await registered.get('ncsMatterDocs.rebuildChanges')();
    assert.equal(warnings.length, 1);
});

test('every failed manual rebuild shows an error that names the missing module and the command', async () => {
    const root = tmpDir();
    fs.mkdirSync(path.join(root, 'docs'));
    fs.writeFileSync(path.join(root, 'docs', 'conf.py'), '');
    const fake = path.join(root, 'fake-sphinx-build');
    fs.writeFileSync(fake, "#!/bin/sh\necho \"ModuleNotFoundError: No module named 'sphinx_ncs_theme'\" >&2\nexit 2\n", { mode: 0o755 });

    const { vscode, registered, settings } = makeVscode(root);
    settings.set('sphinxBuildPath', fake);
    const errors = [];
    vscode.window.showErrorMessage = async (message, ...actions) => {
        errors.push({ message, actions });
        return undefined;
    };
    const extension = load(vscode);
    const context = makeContext();
    extension.activate(context);

    const waitForErrors = async (count) => {
        for (let i = 0; i < 100 && errors.length < count; i++) {
            await new Promise((r) => setTimeout(r, 20));
        }
        assert.equal(errors.length, count);
    };
    await registered.get('ncsMatterDocs.rebuildChanges')();
    await waitForErrors(1);
    await registered.get('ncsMatterDocs.rebuildChanges')();
    await waitForErrors(2);

    for (const { message, actions } of errors) {
        assert.match(message, /"sphinx_ncs_theme" is missing/);
        assert.match(message, /fake-sphinx-build \(setting ncsMatterDocs\.sphinxBuildPath\)/);
        assert.deepEqual(actions, ['Set Up Environment', 'Open Settings', 'Show Output']);
    }
    for (const d of context.subscriptions) {
        d.dispose?.();
    }
});

test('following a link in the preview opens the source of that page, extension navigation does not', async () => {
    const root = tmpDir();
    const docs = path.join(root, 'docs');
    fs.mkdirSync(path.join(docs, 'guide'), { recursive: true });
    fs.writeFileSync(path.join(docs, 'conf.py'), '');
    fs.writeFileSync(path.join(docs, 'index.rst'), 'Index\n=====\n');
    fs.writeFileSync(path.join(docs, 'guide', 'usage.rst'), 'Usage\n=====\n');
    fs.writeFileSync(path.join(docs, 'other.rst'), 'Other\n=====\n');

    const { vscode, registered, created, settings } = makeVscode(root);
    settings.set('sphinxBuildPath', '/bin/true');
    const extension = load(vscode);
    const context = makeContext();
    extension.activate(context);
    await registered.get('ncsMatterDocs.openPreview')();
    const panel = created.panels[0];

    // the initial page and reloads of it do not open anything
    panel.receive({ cmd: 'location', path: '/index.html' });
    assert.equal(created.shown.length, 0);

    panel.receive({ cmd: 'location', path: '/guide/usage.html#install' });
    assert.equal(created.shown.length, 1);
    assert.equal(created.shown[0].file, path.join(docs, 'guide', 'usage.rst'));
    assert.equal(created.shown[0].options.preserveFocus, true);

    // anchor changes and reloads of the same page are ignored
    panel.receive({ cmd: 'location', path: '/guide/usage.html#other' });
    panel.receive({ cmd: 'location', path: '/guide/usage.html' });
    assert.equal(created.shown.length, 1);

    // pages without a source (generated index) are ignored
    panel.receive({ cmd: 'location', path: '/genindex.html' });
    assert.equal(created.shown.length, 1);

    // the editor drives the preview: the resulting location report must not open a file again
    created.editorChanged({ document: { uri: { scheme: 'file', fsPath: path.join(docs, 'other.rst') } } });
    assert.ok(panel.posted.some((m) => m.type === 'navigate' && m.url.endsWith('/other.html')));
    panel.receive({ cmd: 'location', path: '/other.html' });
    assert.equal(created.shown.length, 1);

    // switched off
    settings.set('openSourceOnNavigate', false);
    context.subscriptions.find((d) => d.reconfigure)?.reconfigure();
    panel.receive({ cmd: 'location', path: '/index.html' });
    assert.equal(created.shown.length, 1);

    for (const d of context.subscriptions) {
        d.dispose?.();
    }
});

test('links that the preview cannot show are opened in the system browser, only for safe schemes', async () => {
    const root = tmpDir();
    fs.mkdirSync(path.join(root, 'docs'));
    fs.writeFileSync(path.join(root, 'docs', 'conf.py'), '');
    const { vscode, registered, created, settings } = makeVscode(root);
    settings.set('sphinxBuildPath', '/bin/true');
    const extension = load(vscode);
    const context = makeContext();
    extension.activate(context);
    await registered.get('ncsMatterDocs.openPreview')();
    const panel = created.panels[0];

    const kconfig = 'https://docs.nordicsemi.com/bundle/ncs-3.4.2/page/kconfig/index.html#!CONFIG_CHIP_CRYPTO_PSA_DAC_PRIV_KEY_FALLBACK';
    await panel.receive({ cmd: 'openLink', href: kconfig });
    await panel.receive({ cmd: 'openLink', href: 'mailto:someone@example.com' });
    await panel.receive({ cmd: 'openLink', href: 'file:///etc/passwd' });
    await panel.receive({ cmd: 'openLink', href: 'command:workbench.action.reloadWindow' });
    await panel.receive({ cmd: 'openLink', href: 'not a url' });
    assert.equal(created.external.length, 2);
    assert.match(created.external[0], /^https:\/\/docs\.nordicsemi\.com\/bundle\/ncs-3\.4\.2\/page\/kconfig\/index\.html#/);
    assert.match(created.external[0], /CONFIG_CHIP_CRYPTO_PSA_DAC_PRIV_KEY_FALLBACK/);
    assert.match(created.external[1], /^mailto:/);
    assert.equal(created.shown.length, 0, 'external links never open a source file');

    for (const d of context.subscriptions) {
        d.dispose?.();
    }
});

test('switching the project resets the state, watches the new folder and opens its preview', async () => {
    const parent = tmpDir();
    const add = (name, makefile) => {
        fs.mkdirSync(path.join(parent, name, 'docs'), { recursive: true });
        fs.writeFileSync(path.join(parent, name, 'docs', 'conf.py'), '');
        fs.writeFileSync(path.join(parent, name, 'docs', 'index.rst'), 'x\n=\n');
        if (makefile) {
            fs.writeFileSync(path.join(parent, name, 'docs', 'Makefile'), makefile);
        }
    };
    add('ncs-matter');
    add('ncs-zigbee', 'BUILDDIR = build\n');

    const { vscode, registered, created, settings } = makeVscode(path.join(parent, 'ncs-matter'));
    settings.set('sphinxBuildPath', '/bin/true');
    let quickPickItems;
    vscode.window.showQuickPick = async (items) => {
        quickPickItems = items;
        return items.find((i) => i.project?.name === 'ncs-zigbee');
    };
    const extension = load(vscode);
    const context = makeContext();
    extension.activate(context);
    const tree = created.treeProviders.get('ncsMatterDocs.view');
    assert.equal(tree.getChildren()[0].label, 'Project: ncs-matter');
    assert.equal(created.watchers[0].pattern.base.fsPath, path.join(parent, 'ncs-matter'));

    await registered.get('ncsMatterDocs.selectProject')();

    const names = quickPickItems.filter((i) => i.project).map((i) => i.project.name);
    assert.deepEqual(names, ['ncs-matter', 'ncs-zigbee']);
    assert.ok(quickPickItems.some((i) => i.browse));
    assert.equal(context.workspaceState.get('activeRoot'), path.join(parent, 'ncs-zigbee'));
    assert.equal(tree.getChildren()[0].label, 'Project: ncs-zigbee');
    const lastWatcher = created.watchers.at(-1);
    assert.equal(lastWatcher.pattern.base.fsPath, path.join(parent, 'ncs-zigbee'));
    assert.equal(created.panels.length, 1);
    assert.equal(created.panels[0].title, 'Docs: ncs-zigbee');
    assert.match(created.panels[0].webview.html, /id="project"/);
    assert.ok(created.panels[0].posted.some((m) => m.type === 'state' && m.project === 'ncs-zigbee'));

    // the choice survives a restart
    const second = makeVscode(path.join(parent, 'ncs-matter'));
    const again = load(second.vscode);
    const restarted = makeContext();
    await restarted.workspaceState.update('activeRoot', path.join(parent, 'ncs-zigbee'));
    again.activate(restarted);
    assert.equal(second.created.treeProviders.get('ncsMatterDocs.view').getChildren()[0].label, 'Project: ncs-zigbee');

    for (const d of [...context.subscriptions, ...restarted.subscriptions]) {
        d.dispose?.();
    }
});

function fakePython(dir) {
    // absolute tool paths: the test runs with a PATH that has no sphinx-build and nothing else
    const file = path.join(dir, 'fake-python');
    fs.writeFileSync(
        file,
        `#!/bin/sh
case "$1 $2" in
  "-m venv") /bin/mkdir -p "$3/bin"; /bin/cp "$0" "$3/bin/python";;
  "-m pip") printf '#!/bin/sh\\necho built >&2\\n' > "\${0%/*}/sphinx-build"; /bin/chmod +x "\${0%/*}/sphinx-build";;
esac
`,
        { mode: 0o755 },
    );
    return file;
}

async function waitFor(condition, what) {
    for (let i = 0; i < 200 && !condition(); i++) {
        await new Promise((r) => setTimeout(r, 20));
    }
    assert.ok(condition(), `timed out waiting for ${what}`);
}

test('selecting a project installs its managed environment once, reuses it and reloads on request', async () => {
    const parent = tmpDir();
    const addProject = (name) => {
        fs.mkdirSync(path.join(parent, name, 'docs'), { recursive: true });
        fs.writeFileSync(path.join(parent, name, 'docs', 'conf.py'), '');
        fs.writeFileSync(path.join(parent, name, 'docs', 'index.rst'), 'x\n=\n');
        fs.writeFileSync(path.join(parent, name, 'docs', 'requirements-doc.txt'), 'sphinx\n');
    };
    addProject('addon-a');
    addProject('addon-b');

    const { vscode, registered, created, settings } = makeVscode(path.join(parent, 'addon-a'));
    settings.set('basePython', fakePython(parent));
    // a PATH without sphinx-build, so that the lookup finds nothing
    const infos = [];
    vscode.window.showInformationMessage = async (m, ...a) => { infos.push(m); return undefined; };
    vscode.window.showQuickPick = async (items) => items.find((i) => i.project?.name === 'addon-b');
    const extension = load(vscode);
    const context = makeContext();
    const envRoot = (name) => fs.readdirSync(path.join(context.globalStorageUri.fsPath, 'envs')).filter((d) => d.startsWith(name));
    const savedPath = process.env.PATH;
    process.env.PATH = '/nonexistent';
    try {
        extension.activate(context);
        await waitFor(() => infos.some((m) => /addon-a is ready/.test(m)), 'environment of addon-a');
        assert.equal(envRoot('addon-a').length, 1);
        assert.ok(created.statusBar.length > 0);
        const tree = created.treeProviders.get('ncsMatterDocs.view');
        assert.match(tree.getChildren().find((i) => i.label === 'Python environment').description, /managed environment/);

        // switching installs the environment of the other add-on, addon-a is not touched
        await registered.get('ncsMatterDocs.selectProject')();
        await waitFor(() => infos.some((m) => /addon-b is ready/.test(m)), 'environment of addon-b');
        assert.equal(envRoot('addon-b').length, 1);

        // an existing environment is used without installing again
        infos.length = 0;
        const markerFile = path.join(context.globalStorageUri.fsPath, 'envs', envRoot('addon-b')[0], '.docs-viewer-env.json');
        const installedAt = JSON.parse(fs.readFileSync(markerFile, 'utf8')).installedAt;
        vscode.window.showQuickPick = async (items) => items.find((i) => i.project?.name === 'addon-a');
        await registered.get('ncsMatterDocs.selectProject')();
        vscode.window.showQuickPick = async (items) => items.find((i) => i.project?.name === 'addon-b');
        await registered.get('ncsMatterDocs.selectProject')();
        await new Promise((r) => setTimeout(r, 200));
        assert.equal(infos.filter((m) => /is ready/.test(m)).length, 0, 'no second installation');
        assert.equal(JSON.parse(fs.readFileSync(markerFile, 'utf8')).installedAt, installedAt);

        // the reload button recreates it
        fs.writeFileSync(path.join(path.dirname(markerFile), 'leftover'), 'x');
        await new Promise((r) => setTimeout(r, 20));
        await registered.get('ncsMatterDocs.reloadEnvironment')();
        await waitFor(() => infos.some((m) => /addon-b is ready/.test(m)), 'reload of addon-b');
        assert.ok(!fs.existsSync(path.join(path.dirname(markerFile), 'leftover')));
        assert.notEqual(JSON.parse(fs.readFileSync(markerFile, 'utf8')).installedAt, installedAt);
        assert.match(created.panels[0].webview.html, /id="reloadEnv"/);
    } finally {
        process.env.PATH = savedPath;
        for (const d of context.subscriptions) {
            d.dispose?.();
        }
    }
});

test('no environment is installed when Sphinx is configured explicitly or auto-setup is off', async () => {
    const root = tmpDir();
    fs.mkdirSync(path.join(root, 'docs'));
    fs.writeFileSync(path.join(root, 'docs', 'conf.py'), '');
    fs.writeFileSync(path.join(root, 'docs', 'requirements-doc.txt'), 'sphinx\n');
    for (const configure of [(s) => s.set('sphinxBuildPath', '/bin/true'), (s) => s.set('autoSetupEnvironment', false)]) {
        const { vscode, settings } = makeVscode(root);
        configure(settings);
        const infos = [];
        vscode.window.showInformationMessage = async (m) => { infos.push(m); };
        const extension = load(vscode);
        const context = makeContext();
        const savedPath = process.env.PATH;
        process.env.PATH = '/nonexistent';
        try {
            extension.activate(context);
            await new Promise((r) => setTimeout(r, 150));
        } finally {
            process.env.PATH = savedPath;
        }
        assert.equal(fs.existsSync(path.join(context.globalStorageUri.fsPath, 'envs')), false);
        assert.deepEqual(infos, []);
        for (const d of context.subscriptions) {
            d.dispose?.();
        }
    }
});
