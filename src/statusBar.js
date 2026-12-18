'use strict';

const vscode = require('vscode');

/** Three status bar items: state (opens menu), "rebuild changes", "full rebuild". */
class StatusBar {
    /**
     * @param {import('./core/controller').BuildController} controller
     * @param {() => string} getProjectName
     * @param {() => string|null} getEnvironmentBusy name of the project whose Python environment is being installed
     */
    constructor(controller, getProjectName, getEnvironmentBusy) {
        this.controller = controller;
        this.getProjectName = getProjectName;
        this.getEnvironmentBusy = getEnvironmentBusy;
        const L = vscode.StatusBarAlignment.Left;
        this.state = vscode.window.createStatusBarItem(L, 40);
        this.state.command = 'ncsMatterDocs.showMenu';
        this.rebuild = vscode.window.createStatusBarItem(L, 39);
        this.rebuild.command = 'ncsMatterDocs.rebuildChanges';
        this.full = vscode.window.createStatusBarItem(L, 38);
        this.full.command = 'ncsMatterDocs.rebuildAll';
        this.full.text = '$(refresh)';
        this.full.tooltip = 'nRF Add-on Docs: full rebuild (clean, re-read all sources)';
        this.items = [this.state, this.rebuild, this.full];
    }

    show() {
        for (const item of this.items) {
            item.show();
        }
        this.update();
    }

    hide() {
        for (const item of this.items) {
            item.hide();
        }
    }

    update() {
        const c = this.controller;
        const n = c.pending.size;
        const auto = c.settings.autoRebuild;
        const warn = new vscode.ThemeColor('statusBarItem.warningBackground');
        const err = new vscode.ThemeColor('statusBarItem.errorBackground');
        this.state.backgroundColor = undefined;
        this.rebuild.backgroundColor = undefined;

        if (this.getEnvironmentBusy()) {
            this.state.text = `$(sync~spin) ${this.getProjectName()}: installing environment`;
            this.state.tooltip = 'Installing the Python environment for the documentation build';
        } else if (c.state === 'building') {
            const p = c.progress ? ` ${c.progress.percent}%` : '';
            this.state.text = `$(sync~spin) ${this.getProjectName()}: building${p}`;
            this.state.tooltip = c.progress ? `${c.progress.phase}: ${c.progress.detail}` : 'Sphinx is running';
        } else if (c.state === 'failed') {
            this.state.text = `$(error) ${this.getProjectName()}: build failed`;
            this.state.tooltip = 'Click for actions. Output channel has the details.';
            this.state.backgroundColor = err;
        } else {
            const last = c.lastResult;
            const suffix = last?.warnings ? ` $(warning) ${last.warnings}` : '';
            this.state.text = `$(book) ${this.getProjectName()}: ${n > 0 ? `${n} pending` : 'up to date'}${suffix}`;
            this.state.tooltip = `Auto-rebuild is ${auto ? 'on' : 'off'}. Click for actions.`;
        }

        const showRebuild = n > 0 && c.state !== 'building' && !auto;
        if (showRebuild) {
            this.rebuild.text = `$(sync) Rebuild (${n})`;
            this.rebuild.tooltip = 'nRF Add-on Docs: rebuild the changed files';
            this.rebuild.backgroundColor = warn;
            this.rebuild.show();
        } else if (c.state === 'failed') {
            this.rebuild.text = '$(sync) Retry';
            this.rebuild.tooltip = 'nRF Add-on Docs: retry the build';
            this.rebuild.show();
        } else {
            this.rebuild.hide();
        }
    }

    dispose() {
        for (const item of this.items) {
            item.dispose();
        }
    }
}

module.exports = { StatusBar };
