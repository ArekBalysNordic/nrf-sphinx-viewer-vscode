'use strict';

const fs = require('fs');
const path = require('path');
const vscode = require('vscode');
const { BuildController } = require('./src/core/controller');
const { BuildRunner } = require('./src/core/buildRunner');
const { IncludeIndex } = require('./src/core/includeIndex');
const { PreviewServer } = require('./src/core/previewServer');
const { resolveSphinxCommand } = require('./src/core/environment');
const { envDirFor, isReady, isStale, createEnvironment } = require('./src/core/managedEnv');
const { pickActive } = require('./src/core/projects');
const { listProjects, readSettings, updateSetting, SECTION } = require('./src/settings');
const { StatusBar } = require('./src/statusBar');
const { DocsTree } = require('./src/treeView');
const { PreviewPanel } = require('./src/previewPanel');
const { registerHeadingTokens } = require('./src/semanticTokens');

const OUTPUT_TAIL_LINES = 60;

class DocsExtension {
    /** @param {vscode.ExtensionContext} context */
    constructor(context) {
        this.context = context;
        this.output = vscode.window.createOutputChannel('nRF Connect Add-on Docs Viewer');
        this.diagnostics = vscode.languages.createDiagnosticCollection('ncs-matter-docs');
        this.project = null;
        this.settings = null;
        this.watchers = [];
        this.watchKey = '';
        this.outputTail = [];
        this.buildDiagnostics = new Map();
        this.lastBroadcast = '';
        this.failureNotified = false;
        /** Page the preview shows because of the extension or the last sync with the editor. */
        this.syncedPage = '';

        this.runner = new BuildRunner();
        this.envRunner = new BuildRunner();
        this.envBusy = null;
        this.envProjectRoot = null;
        this.envPromise = Promise.resolve();
        this.staleOffered = new Set();
        this.deps = {
            getSettings: () => this.settings,
            runner: this.runner,
            resolveSphinx: () => this.resolveSphinx(),
            index: null,
        };
        this.controller = new BuildController(this.deps);
        this.server = new PreviewServer(() => this.settings.outDir);
        this.panel = new PreviewPanel({
            onMessage: (msg) => this.onPanelMessage(msg),
            onDispose: () => this.refreshUi(),
        });
        this.statusBar = new StatusBar(
            this.controller,
            () => this.project?.name ?? '',
            () => this.envBusy,
        );
        this.tree = new DocsTree(
            this.controller,
            () => (this.server.running ? this.server.origin : null),
            () => this.project?.name ?? '',
            () => this.describeEnvironment(),
        );
    }

    init() {
        const c = this.context;
        c.subscriptions.push(
            this,
            vscode.window.registerTreeDataProvider('ncsMatterDocs.view', this.tree),
            vscode.workspace.onDidChangeConfiguration((e) => {
                if (e.affectsConfiguration(SECTION)) {
                    this.reconfigure();
                }
            }),
            vscode.workspace.onDidChangeWorkspaceFolders(() => this.reconfigure()),
            vscode.window.onDidChangeActiveTextEditor((editor) => this.followEditor(editor)),
        );
        this.registerCommands();
        this.wireController();
        this.reconfigure();
        if (this.settings?.autoOpenPreview) {
            this.openPreview();
        }
    }

    // ---- configuration -------------------------------------------------

    chosenRoots() {
        return this.context.workspaceState.get('chosenRoots', []);
    }

    availableProjects() {
        return listProjects(this.chosenRoots());
    }

    reconfigure() {
        const project = pickActive(this.availableProjects(), this.context.workspaceState.get('activeRoot'));
        const wasAuto = this.settings?.autoRebuild;
        const docsChanged = project?.docsDir !== this.project?.docsDir;
        const rootChanged = project?.repoRoot !== this.project?.repoRoot;
        this.project = project;
        vscode.commands.executeCommand('setContext', 'ncsMatterDocs.hasProject', project !== null);
        if (!project) {
            this.settings = null;
            this.disposeWatchers();
            this.statusBar.hide();
            return;
        }
        this.settings = readSettings(project);
        if (docsChanged) {
            this.deps.index = new IncludeIndex(project.docsDir);
        }
        if (rootChanged) {
            this.panel.setTitle(`Docs: ${project.name}`);
            this.checkEnvironment();
        }
        const key = JSON.stringify([project.repoRoot, this.settings.watchPatterns]);
        if (key !== this.watchKey) {
            this.createWatchers();
            this.watchKey = key;
        }
        if (this.settings.autoRebuild && !wasAuto && this.controller.pending.size > 0) {
            this.controller.scheduleAuto();
        } else if (!this.settings.autoRebuild) {
            this.controller.cancelScheduled();
        }
        vscode.commands.executeCommand('setContext', 'ncsMatterDocs.autoRebuild', this.settings.autoRebuild);
        this.statusBar.show();
        this.refreshUi();
    }

    createWatchers() {
        this.disposeWatchers();
        const folder = vscode.Uri.file(this.project.repoRoot);
        for (const pattern of this.settings.watchPatterns) {
            const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, pattern));
            watcher.onDidCreate((uri) => this.controller.recordChange(uri.fsPath, 'created'));
            watcher.onDidChange((uri) => this.controller.recordChange(uri.fsPath, 'changed'));
            watcher.onDidDelete((uri) => this.controller.recordChange(uri.fsPath, 'deleted'));
            this.watchers.push(watcher);
        }
    }

    disposeWatchers() {
        for (const w of this.watchers) {
            w.dispose();
        }
        this.watchers = [];
        this.watchKey = '';
    }

    resolveSphinx() {
        const s = this.settings;
        return resolveSphinxCommand({
            sphinxBuildPath: s.sphinxBuildPath,
            pythonPath: s.pythonPath,
            docsDir: s.docsDir,
            repoRoot: s.repoRoot,
            defaultInterpreter: vscode.workspace.getConfiguration('python').get('defaultInterpreterPath', ''),
            managedEnvDir: this.project ? this.envDir() : undefined,
        });
    }

    // ---- controller events -----------------------------------------------

    wireController() {
        const c = this.controller;
        c.on('output', (line) => {
            this.output.appendLine(line);
            this.outputTail.push(line);
            if (this.outputTail.length > OUTPUT_TAIL_LINES) {
                this.outputTail.shift();
            }
        });
        c.on('diagnostic', (d) => this.collectDiagnostic(d));
        c.on('pending', () => this.refreshUi());
        c.on('state', (state) => {
            if (state === 'building' && this.lastBroadcast !== 'building') {
                this.onBuildStarted();
            }
            if (state !== this.lastBroadcast) {
                this.lastBroadcast = state;
                this.server.broadcast(state);
            }
            this.refreshUi();
        });
        c.on('finished', (result) => this.onBuildFinished(result));
    }

    onBuildStarted() {
        this.buildDiagnostics = new Map();
        this.outputTail = [];
        if (this.settings.clearOutputOnBuild) {
            this.output.clear();
        }
        const mode = this.controller.currentMode === 'full' ? 'Full rebuild' : 'Incremental build';
        this.output.appendLine(`--- ${mode} started ${new Date().toLocaleTimeString()} ---`);
    }

    collectDiagnostic(d) {
        const range = new vscode.Range(d.line, 0, d.line, Number.MAX_SAFE_INTEGER);
        const severity = d.severity === 'error' ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning;
        const diagnostic = new vscode.Diagnostic(range, d.message, severity);
        diagnostic.source = 'sphinx';
        const list = this.buildDiagnostics.get(d.file) ?? [];
        list.push(diagnostic);
        this.buildDiagnostics.set(d.file, list);
    }

    publishDiagnostics(result) {
        if (result.mode === 'full') {
            this.diagnostics.clear();
        } else {
            for (const file of result.changedSources) {
                this.diagnostics.delete(vscode.Uri.file(file));
            }
        }
        for (const [file, list] of this.buildDiagnostics) {
            this.diagnostics.set(vscode.Uri.file(file), list);
        }
    }

    onBuildFinished(result) {
        if (result.cancelled) {
            this.output.appendLine('--- Build cancelled ---');
            return;
        }
        this.publishDiagnostics(result);
        const seconds = (result.durationMs / 1000).toFixed(1);
        if (result.ok) {
            this.failureNotified = false;
            this.output.appendLine(
                `--- ${result.mode} build finished in ${seconds}s (${result.warnings} warnings, ${result.errors} errors) ---`,
            );
            this.server.broadcast('reload');
            this.revealChangedPage(result);
        } else {
            this.output.appendLine(`--- Build failed after ${seconds}s ---`);
            if (result.manual || !this.failureNotified) {
                this.notifyFailure(result);
            }
        }
    }

    notifyFailure(result) {
        this.failureNotified = true;
        const used = result.sphinx ? `${result.sphinx.command} (${result.sphinx.source})` : 'unknown command';
        const tail = this.outputTail.join('\n');
        const missingModule = result.missingModule ?? (/No module named '?(sphinx\w*)/.exec(tail)?.[1] ?? null);
        let message;
        if (result.error?.code === 'ENOENT') {
            message = `Cannot start ${result.error.path ?? 'the build command'}. Install the documentation requirements or set ncsMatterDocs.sphinxBuildPath / pythonPath.`;
        } else if (missingModule) {
            message = `Python module "${missingModule}" is missing in the environment used for the build: ${used}.`;
        } else {
            message = `Documentation build failed (${result.tool}, exit code ${result.code}). Command: ${used}.`;
        }
        const actions = missingModule || result.error?.code === 'ENOENT'
            ? ['Set Up Environment', 'Open Settings', 'Show Output']
            : ['Show Output'];
        vscode.window.showErrorMessage(message, ...actions).then((choice) => {
            if (choice === 'Set Up Environment') {
                vscode.commands.executeCommand('ncsMatterDocs.setupEnvironment');
            } else if (choice === 'Open Settings') {
                vscode.commands.executeCommand('ncsMatterDocs.openSettings');
            } else if (choice === 'Show Output') {
                this.output.show(true);
            }
        });
    }

    // ---- preview -------------------------------------------------------

    pageUrlFor(page) {
        return '/' + page.split('/').map(encodeURIComponent).join('/');
    }

    currentPage() {
        return decodeURIComponent(this.panel.currentPath.split(/[?#]/)[0]).replace(/^\/+/, '') || 'index.html';
    }

    /** Navigates the preview to the page of `file` unless that page is already shown. */
    showPageOf(file) {
        if (!this.panel.visible || !file) {
            return;
        }
        const pages = this.deps.index.pagesFor(file);
        if (pages.length > 0 && !pages.includes(this.currentPage())) {
            this.syncedPage = pages[0];
            this.panel.navigate(this.pageUrlFor(pages[0]));
        }
    }

    /**
     * The user followed a link in the preview: show the source of the new page.
     * Pages that the extension navigated to itself are skipped, so the editor
     * does not jump away from the file being edited.
     */
    onPreviewLocation(href) {
        const page = decodeURIComponent(href.split(/[?#]/)[0]).replace(/^\/+/, '') || 'index.html';
        if (page === this.syncedPage) {
            return;
        }
        this.syncedPage = page;
        if (!this.settings?.openSourceOnNavigate) {
            return;
        }
        const file = this.deps.index.sourceForPage(page);
        if (file) {
            const column = vscode.window.visibleTextEditors?.[0]?.viewColumn ?? vscode.ViewColumn.One;
            vscode.window.showTextDocument(vscode.Uri.file(file), { viewColumn: column, preserveFocus: true, preview: true });
        }
    }

    revealChangedPage(result) {
        if (!this.settings.showChangedPage || result.mode === 'full' || result.changedSources.length === 0) {
            return;
        }
        const target = result.changedSources.includes(result.lastChangedSource)
            ? result.lastChangedSource
            : result.changedSources[result.changedSources.length - 1];
        this.showPageOf(target);
    }

    followEditor(editor) {
        if (!this.settings?.previewFollowsEditor || editor?.document.uri.scheme !== 'file') {
            return;
        }
        this.showPageOf(editor.document.uri.fsPath);
    }

    async openPreview() {
        if (!this.settings) {
            vscode.window.showWarningMessage('No Sphinx project (docs/conf.py) found in the workspace.');
            return;
        }
        try {
            if (!this.server.running) {
                await this.server.start(this.settings.previewPort);
            }
        } catch (error) {
            vscode.window.showErrorMessage(`Cannot start the preview server: ${error.message}`);
            return;
        }
        const editor = vscode.window.activeTextEditor;
        const pages = editor?.document.uri.scheme === 'file' ? this.deps.index.pagesFor(editor.document.uri.fsPath) : [];
        const start = pages.length > 0 ? this.pageUrlFor(pages[0]) : '/index.html';
        this.syncedPage = pages[0] ?? 'index.html';
        await this.panel.show(this.server.origin, start);
        this.refreshUi();
        if (!fs.existsSync(path.join(this.settings.outDir, 'index.html')) && this.controller.state !== 'building') {
            this.controller.build('full', { manual: true });
        }
    }

    onPanelMessage(msg) {
        switch (msg.cmd) {
            case 'rebuild':
                return this.controller.build('incremental', { manual: true });
            case 'full':
                return this.controller.build('full', { manual: true });
            case 'cancel':
                return this.controller.cancel();
            case 'setAuto':
                return this.setAutoRebuild(Boolean(msg.value));
            case 'location':
                return this.onPreviewLocation(msg.path);
            case 'selectProject':
                return this.selectProject();
            case 'reloadEnvironment':
                return this.installEnvironment({ recreate: true });
            case 'openLink':
                return this.openExternalLink(msg.href);
            case 'openSource':
                return this.openCurrentSource();
            case 'openExternal':
                return this.openInBrowser();
            default:
        }
    }

    /** Opens a link that cannot be shown in the preview. Only web and mail links are allowed. */
    openExternalLink(href) {
        let url;
        try {
            url = new URL(String(href));
        } catch {
            return undefined;
        }
        if (!['http:', 'https:', 'mailto:'].includes(url.protocol)) {
            return undefined;
        }
        return vscode.env.openExternal(vscode.Uri.parse(url.href));
    }

    openInBrowser() {
        if (!this.server.running) {
            return this.openPreview();
        }
        return vscode.env.openExternal(vscode.Uri.parse(this.server.origin + this.panel.currentPath));
    }

    async openCurrentSource() {
        if (!this.settings) {
            return;
        }
        const file = this.deps.index.sourceForPage(this.currentPage());
        if (!file) {
            vscode.window.showInformationMessage('No source file found for this page.');
            return;
        }
        await vscode.window.showTextDocument(vscode.Uri.file(file), { viewColumn: vscode.ViewColumn.One });
    }

    // ---- UI ------------------------------------------------------------

    refreshUi() {
        const c = this.controller;
        this.statusBar.update();
        this.tree.refresh();
        if (!this.settings) {
            return;
        }
        let text;
        if (c.state === 'building') {
            text = `Building${c.progress ? `: ${c.progress.percent}% ${c.progress.phase}` : '...'}`;
        } else if (c.state === 'failed') {
            text = 'Build failed. See the Output panel.';
        } else if (c.pending.size > 0) {
            text = `${c.pending.size} change${c.pending.size === 1 ? '' : 's'} not built yet`;
        } else if (c.lastResult?.ok) {
            text = `Up to date (${c.lastResult.mode}, ${(c.lastResult.durationMs / 1000).toFixed(1)}s, ${c.lastResult.warnings} warnings)`;
        } else {
            text = 'Idle';
        }
        this.panel.postState({
            state: c.state,
            pending: c.pending.size,
            project: this.project.name,
            envBusy: Boolean(this.envBusy),
            auto: this.settings.autoRebuild,
            text,
        });
    }

    async setAutoRebuild(value) {
        await updateSetting('autoRebuild', value);
    }

    /** Lets the user pick the add-on whose documentation is shown, then opens its preview. */
    async selectProject() {
        const origins = { workspace: 'workspace folder', chosen: 'chosen folder', sibling: 'next to the workspace folder' };
        const items = this.availableProjects().map((project) => ({
            label: `${project.repoRoot === this.project?.repoRoot ? '$(check)' : '$(book)'} ${project.name}`,
            description: origins[project.origin],
            detail: project.repoRoot,
            project,
        }));
        items.push({ label: '$(folder-opened) Browse for another folder...', browse: true });
        const picked = await vscode.window.showQuickPick(items, {
            placeHolder: 'Select the documentation project to preview',
            matchOnDetail: true,
        });
        if (!picked) {
            return;
        }
        let project = picked.project;
        if (picked.browse) {
            project = await this.browseForProject();
        }
        if (project) {
            await this.switchProject(project);
        }
    }

    async browseForProject() {
        const [folder] =
            (await vscode.window.showOpenDialog({
                canSelectFolders: true,
                canSelectFiles: false,
                canSelectMany: false,
                openLabel: 'Select project folder',
                defaultUri: this.project ? vscode.Uri.file(path.dirname(this.project.repoRoot)) : undefined,
            })) ?? [];
        if (!folder) {
            return null;
        }
        const docsDir = vscode.workspace.getConfiguration(SECTION).get('docsDir', 'docs');
        if (!fs.existsSync(path.join(folder.fsPath, docsDir, 'conf.py'))) {
            vscode.window.showErrorMessage(`${path.join(folder.fsPath, docsDir, 'conf.py')} does not exist.`);
            return null;
        }
        const chosen = new Set(this.chosenRoots());
        chosen.add(folder.fsPath);
        await this.context.workspaceState.update('chosenRoots', [...chosen]);
        return this.availableProjects().find((p) => p.repoRoot === path.resolve(folder.fsPath)) ?? null;
    }

    async switchProject(project) {
        const changed = project.repoRoot !== this.project?.repoRoot;
        if (changed) {
            await this.context.workspaceState.update('activeRoot', project.repoRoot);
            this.controller.reset();
            this.diagnostics.clear();
            this.buildDiagnostics = new Map();
            this.syncedPage = '';
            this.failureNotified = false;
            this.lastBroadcast = '';
            this.reconfigure();
            this.output.appendLine(`--- Project: ${project.name} (${project.docsDir}) ---`);
        }
        await this.openPreview();
        const built = fs.existsSync(path.join(this.settings.outDir, 'index.html'));
        if (changed && built && this.controller.state !== 'building') {
            this.controller.build('incremental');
        }
    }

    async showMenu() {
        const c = this.controller;
        const auto = this.settings?.autoRebuild;
        const entries = [
            { label: '$(preview) Open preview', run: 'openPreview' },
            { label: `$(root-folder) Switch project (now: ${this.project?.name ?? 'none'})`, run: 'selectProject' },
            { label: `$(sync) Rebuild changes${c.pending.size ? ` (${c.pending.size})` : ''}`, run: 'rebuildChanges' },
            { label: '$(refresh) Full rebuild', run: 'rebuildAll' },
            { label: auto ? '$(eye-closed) Turn auto-rebuild off' : '$(eye) Turn auto-rebuild on', run: 'toggleAutoRebuild' },
            ...(c.state === 'building' ? [{ label: '$(debug-stop) Cancel build', run: 'cancelBuild' }] : []),
            { label: '$(output) Show output', run: 'showOutput' },
            { label: '$(tools) Set up Python environment', run: 'setupEnvironment' },
            { label: '$(package) Reload Python environment', run: 'reloadEnvironment' },
            { label: '$(gear) Settings', run: 'openSettings' },
        ];
        const picked = await vscode.window.showQuickPick(entries, { placeHolder: 'nRF Connect Add-on Docs Viewer' });
        if (picked) {
            vscode.commands.executeCommand(`ncsMatterDocs.${picked.run}`);
        }
    }

    // ---- Python environment -------------------------------------------

    /** Environment of the active project, in the storage folder the editor keeps for this extension. */
    envDir() {
        return envDirFor(this.context.globalStorageUri.fsPath, this.project.repoRoot);
    }

    /** Short description of the environment that builds will use. */
    describeEnvironment() {
        if (this.envBusy) {
            return { label: 'installing...', tooltip: `Installing the Python environment for ${this.envBusy}` };
        }
        if (!this.settings) {
            return { label: '', tooltip: '' };
        }
        const sphinx = this.resolveSphinx();
        const label = sphinx.found ? sphinx.source.replace(/ \/.*$/, '') : 'not found';
        return { label, tooltip: sphinx.found ? `${sphinx.command}\n${sphinx.source}` : 'No Sphinx found. Run Set Up Python Environment.' };
    }

    /**
     * Runs when a project becomes active. Uses the managed environment if it
     * exists, installs it if Sphinx cannot be found anywhere else.
     */
    async checkEnvironment() {
        if (this.envBusy && this.envProjectRoot !== this.project?.repoRoot) {
            this.envRunner.cancel();
            await this.envPromise;
        }
        const s = this.settings;
        if (!s || s.sphinxBuildPath || s.pythonPath) {
            return;
        }
        const dir = this.envDir();
        if (isReady(dir)) {
            if (isStale(dir, s.docsDir) && !this.staleOffered.has(s.repoRoot)) {
                this.staleOffered.add(s.repoRoot);
                vscode.window
                    .showInformationMessage(
                        `The documentation requirements of ${this.project.name} changed since its Python environment was installed.`,
                        'Reload Environment',
                    )
                    .then((choice) => choice && vscode.commands.executeCommand('ncsMatterDocs.reloadEnvironment'));
            }
            return;
        }
        if (s.autoSetupEnvironment && !this.resolveSphinx().found) {
            await this.installEnvironment({ recreate: false });
        }
    }

    /** Creates the environment of the active project, or recreates it from scratch. */
    installEnvironment({ recreate }) {
        if (this.envBusy || !this.settings) {
            return this.envPromise;
        }
        const project = this.project;
        const s = this.settings;
        this.envBusy = project.name;
        this.envProjectRoot = project.repoRoot;
        this.controller.hold = true;
        this.refreshUi();
        this.envPromise = (async () => {
            let result;
            try {
                await vscode.window.withProgress(
                    {
                        location: vscode.ProgressLocation.Notification,
                        title: `${recreate ? 'Reloading' : 'Installing'} the documentation environment for ${project.name}`,
                        cancellable: true,
                    },
                    async (_progress, token) => {
                        token.onCancellationRequested(() => this.envRunner.cancel());
                        this.output.appendLine(`--- Python environment for ${project.name}: ${this.envDirOf(project)} ---`);
                        result = await createEnvironment({
                            storageRoot: this.context.globalStorageUri.fsPath,
                            dir: this.envDirOf(project),
                            docsDir: project.docsDir,
                            basePython: s.basePython || (process.platform === 'win32' ? 'python' : 'python3'),
                            recreate,
                            runner: this.envRunner,
                            log: (line) => this.output.appendLine(line),
                            env: s.env,
                        });
                    },
                );
            } catch (error) {
                result = { ok: false, reason: 'internal', error };
            }
            this.envBusy = null;
            this.envProjectRoot = null;
            this.reportEnvironment(result, project);
            const heldBuild = this.controller.heldMode !== null;
            this.controller.release();
            if (result.ok && !heldBuild && this.project?.repoRoot === project.repoRoot) {
                const built = fs.existsSync(path.join(this.settings.outDir, 'index.html'));
                this.controller.build(built ? 'incremental' : 'full', { manual: true });
            }
            this.refreshUi();
        })();
        return this.envPromise;
    }

    envDirOf(project) {
        return envDirFor(this.context.globalStorageUri.fsPath, project.repoRoot);
    }

    reportEnvironment(result, project) {
        if (result.ok) {
            this.failureNotified = false;
            const overridden = this.settings.sphinxBuildPath || this.settings.pythonPath;
            vscode.window.showInformationMessage(
                `Documentation environment of ${project.name} is ready.` +
                    (overridden ? ' Note: ncsMatterDocs.sphinxBuildPath / pythonPath override it.' : ''),
            );
            return;
        }
        if (result.reason === 'cancelled') {
            this.output.appendLine('--- Environment setup cancelled ---');
            return;
        }
        const messages = {
            'no-requirements': `No requirements-doc.txt or requirements.txt found in ${project.docsDir}. Install Sphinx yourself and set ncsMatterDocs.pythonPath.`,
            'python-missing': 'Python was not found. Install Python 3 or set ncsMatterDocs.basePython.',
            'venv-failed': 'Creating the virtual environment failed. On Debian or Ubuntu install the python3-venv package.',
            'pip-failed': 'Installing the documentation requirements failed (network access?).',
            'sphinx-missing': 'The requirements were installed but they do not contain Sphinx.',
            internal: `Setting up the environment failed: ${result.error?.message}`,
        };
        vscode.window
            .showErrorMessage(messages[result.reason] ?? 'Setting up the environment failed.', 'Show Output', 'Open Settings')
            .then((choice) => {
                if (choice === 'Show Output') {
                    this.output.show(true);
                } else if (choice === 'Open Settings') {
                    vscode.commands.executeCommand('ncsMatterDocs.openSettings');
                }
            });
    }

    async setupEnvironment() {
        if (!this.settings) {
            return;
        }
        if (isReady(this.envDir())) {
            const choice = await vscode.window.showInformationMessage(
                `The environment of ${this.project.name} is ready: ${this.envDir()}`,
                'Reload Environment',
            );
            if (choice) {
                await this.installEnvironment({ recreate: true });
            }
            return;
        }
        await this.installEnvironment({ recreate: false });
    }

    registerCommands() {
        const cmd = (name, fn) =>
            this.context.subscriptions.push(vscode.commands.registerCommand(`ncsMatterDocs.${name}`, fn));
        const needsProject = (fn) => () => {
            if (!this.settings) {
                vscode.window.showWarningMessage('No Sphinx project (docs/conf.py) found in the workspace.');
                return undefined;
            }
            return fn();
        };
        cmd('openPreview', () => this.openPreview());
        cmd('selectProject', () => this.selectProject());
        cmd('reloadEnvironment', needsProject(() => this.installEnvironment({ recreate: true })));
        cmd('rebuildChanges', needsProject(() => this.controller.build('incremental', { manual: true })));
        cmd('rebuildAll', needsProject(() => this.controller.build('full', { manual: true })));
        cmd('toggleAutoRebuild', needsProject(() => this.setAutoRebuild(!this.settings.autoRebuild)));
        cmd('enableAutoRebuild', () => this.setAutoRebuild(true));
        cmd('disableAutoRebuild', () => this.setAutoRebuild(false));
        cmd('cancelBuild', () => this.controller.cancel());
        cmd('openInBrowser', () => this.openInBrowser());
        cmd('openCurrentSource', () => this.openCurrentSource());
        cmd('showOutput', () => this.output.show(true));
        cmd('showMenu', () => this.showMenu());
        cmd('setupEnvironment', () => this.setupEnvironment());
        cmd('openSettings', () => vscode.commands.executeCommand('workbench.action.openSettings', SECTION));
    }

    dispose() {
        this.controller.dispose();
        this.server.stop();
        this.panel.dispose();
        this.disposeWatchers();
        this.statusBar.dispose();
        this.tree.dispose();
        this.diagnostics.dispose();
        this.output.dispose();
    }
}

/** @param {vscode.ExtensionContext} context */
function activate(context) {
    registerHeadingTokens(context);
    new DocsExtension(context).init();
}

function deactivate() {}

module.exports = { activate, deactivate };
