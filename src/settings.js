'use strict';

const path = require('path');
const vscode = require('vscode');
const { findProjects, readMakefileBuildDir } = require('./core/projects');

const SECTION = 'ncsMatterDocs';

function config() {
    return vscode.workspace.getConfiguration(SECTION);
}

/** Projects that can be previewed; see core/projects.js. */
function listProjects(chosenRoots) {
    return findProjects({
        workspaceRoots: (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath),
        chosenRoots,
        docsSetting: config().get('docsDir', 'docs'),
    });
}

/**
 * @param {{repoRoot: string, docsDir: string}} project
 * @returns {import('./core/controller').Settings & Record<string, any>}
 */
function readSettings(project) {
    const c = config();
    const buildDir = path.resolve(
        project.docsDir,
        c.get('buildDir', '') || readMakefileBuildDir(project.docsDir) || '_build_sphinx',
    );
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
        autoSetupEnvironment: c.get('autoSetupEnvironment', true),
        basePython: c.get('basePython', ''),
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

module.exports = { SECTION, listProjects, readSettings, updateSetting };
