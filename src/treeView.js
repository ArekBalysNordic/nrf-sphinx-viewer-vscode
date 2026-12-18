'use strict';

const path = require('path');
const vscode = require('vscode');

/** Sidebar: build state, auto-rebuild switch, preview link and the list of unbuilt changes. */
class DocsTree {
    /**
     * @param {import('./core/controller').BuildController} controller
     * @param {() => string|null} getPreviewUrl
     * @param {() => string} getProjectName
     * @param {() => {label: string, tooltip: string}} getEnvironment
     */
    constructor(controller, getPreviewUrl, getProjectName, getEnvironment) {
        this.controller = controller;
        this.getPreviewUrl = getPreviewUrl;
        this.getProjectName = getProjectName;
        this.getEnvironment = getEnvironment;
        this._emitter = new vscode.EventEmitter();
        this.onDidChangeTreeData = this._emitter.event;
    }

    refresh() {
        this._emitter.fire();
    }

    getTreeItem(element) {
        return element;
    }

    getChildren(element) {
        const c = this.controller;
        if (element?.contextValue === 'pendingRoot') {
            return [...c.pending.values()]
                .sort((a, b) => a.rel.localeCompare(b.rel))
                .map((change) => {
                    const item = new vscode.TreeItem(path.basename(change.rel));
                    item.description = path.dirname(change.rel);
                    item.tooltip = `${change.rel}\n${change.event}, ${
                        change.kind === 'full' ? 'requires a full rebuild' : 'incremental'
                    }`;
                    item.iconPath = new vscode.ThemeIcon(
                        change.kind === 'full' ? 'warning' : 'edit',
                        change.kind === 'full' ? new vscode.ThemeColor('list.warningForeground') : undefined,
                    );
                    item.resourceUri = vscode.Uri.file(change.abs);
                    item.command = { command: 'vscode.open', title: 'Open', arguments: [vscode.Uri.file(change.abs)] };
                    return item;
                });
        }
        if (element) {
            return [];
        }

        const items = [];
        const project = new vscode.TreeItem(`Project: ${this.getProjectName()}`);
        project.iconPath = new vscode.ThemeIcon('root-folder');
        project.tooltip = 'Click to switch to the documentation of another add-on';
        project.command = { command: 'ncsMatterDocs.selectProject', title: 'Select Project' };
        items.push(project);
        const environment = this.getEnvironment();
        const env = new vscode.TreeItem('Python environment');
        env.description = environment.label;
        env.tooltip = environment.tooltip;
        env.iconPath = new vscode.ThemeIcon('package');
        env.command = { command: 'ncsMatterDocs.showOutput', title: 'Show Output' };
        items.push(env);
        const state = new vscode.TreeItem(
            c.state === 'building' ? 'Building' : c.state === 'failed' ? 'Build failed' : 'Idle',
        );
        state.iconPath = new vscode.ThemeIcon(
            c.state === 'building' ? 'sync~spin' : c.state === 'failed' ? 'error' : 'pass',
        );
        if (c.state === 'building' && c.progress) {
            state.description = `${c.progress.percent}% ${c.progress.phase}`;
        } else if (c.lastResult) {
            const r = c.lastResult;
            state.description = `${r.mode} ${r.ok ? 'ok' : 'failed'} in ${(r.durationMs / 1000).toFixed(1)}s` +
                `, ${r.warnings} warnings, ${r.errors} errors`;
        }
        state.command = { command: 'ncsMatterDocs.showOutput', title: 'Show Output' };
        items.push(state);

        const auto = c.settings.autoRebuild;
        const autoItem = new vscode.TreeItem(`Auto-rebuild: ${auto ? 'on' : 'off'}`);
        autoItem.iconPath = new vscode.ThemeIcon(auto ? 'eye' : 'eye-closed');
        autoItem.tooltip = 'Click to switch. When off, use the Rebuild buttons.';
        autoItem.command = { command: 'ncsMatterDocs.toggleAutoRebuild', title: 'Toggle' };
        items.push(autoItem);

        const url = this.getPreviewUrl();
        const preview = new vscode.TreeItem(url ? 'Preview running' : 'Open preview');
        preview.description = url ?? undefined;
        preview.iconPath = new vscode.ThemeIcon('preview');
        preview.command = { command: 'ncsMatterDocs.openPreview', title: 'Open Preview' };
        items.push(preview);

        const pending = new vscode.TreeItem(
            `Pending changes (${c.pending.size})`,
            c.pending.size > 0 ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.None,
        );
        pending.contextValue = 'pendingRoot';
        pending.iconPath = new vscode.ThemeIcon('git-pull-request-draft');
        items.push(pending);
        return items;
    }

    dispose() {
        this._emitter.dispose();
    }
}

module.exports = { DocsTree };
