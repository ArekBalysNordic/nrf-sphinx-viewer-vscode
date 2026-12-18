'use strict';

const fs = require('fs');
const path = require('path');
const vscode = require('vscode');

const SECTION = 'ncsMatterDocs';

function config() {
    return vscode.workspace.getConfiguration(SECTION);
}

/**
 * Finds the Sphinx project: the workspace folder that contains `<docsDir>/conf.py`.
 * @returns {{repoRoot: string, docsDir: string}|null}
 */
function detectProject() {
    const docsSetting = config().get('docsDir', 'docs');
    for (const folder of vscode.workspace.workspaceFolders ?? []) {
        const repoRoot = folder.uri.fsPath;
        const docsDir = path.resolve(repoRoot, docsSetting);
        if (fs.existsSync(path.join(docsDir, 'conf.py'))) {
            return { repoRoot, docsDir };
        }
    }
    return null;
}

/**
 * @param {{repoRoot: string, docsDir: string}} project
 * @returns {import('./core/controller').Settings & Record<string, any>}
 */
function readSettings(project) {
    const c = config();
    const buildDir = path.resolve(project.docsDir, c.get('buildDir', '_build_sphinx'));
    return {
        repoRoot: project.repoRoot,
        docsDir: project.docsDir,
        outDir: path.join(buildDir, 'html'),
        doctreeDir: path.join(buildDir, 'doctrees'),
        autoRebuild: c.get('autoRebuild', true),
        autoRebuildDelay: Math.max(100, c.get('autoRebuildDelay', 1000)),
        watchPatterns: c.get('watchPatterns', []),
        fullRebuildTriggers: c.get('fullRebuildTriggers', []),
        fullRebuildCleans: c.get('fullRebuildCleans', true),
        runDoxygenOnFullRebuild: c.get('runDoxygenOnFullRebuild', false),
        doxygenPath: c.get('doxygenPath', 'doxygen') || 'doxygen',
        sphinxBuildPath: c.get('sphinxBuildPath', ''),
        pythonPath: c.get('pythonPath', ''),
        jobs: String(c.get('jobs', 'auto') ?? ''),
        extraArgs: c.get('extraArgs', []),
        env: c.get('env', {}),
        previewPort: c.get('previewPort', 0),
        previewFollowsEditor: c.get('previewFollowsEditor', true),
        showChangedPage: c.get('showChangedPage', true),
        openSourceOnNavigate: c.get('openSourceOnNavigate', true),
        autoOpenPreview: c.get('autoOpenPreview', false),
        clearOutputOnBuild: c.get('clearOutputOnBuild', true),
    };
}

/** Persists a setting in the workspace, so the choice stays with the repository checkout. */
function updateSetting(key, value) {
    return config().update(key, value, vscode.ConfigurationTarget.Workspace);
}

module.exports = { SECTION, detectProject, readSettings, updateSetting };
