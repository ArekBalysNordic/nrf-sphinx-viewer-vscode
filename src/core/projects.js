'use strict';

const fs = require('fs');
const path = require('path');

const MAX_SIBLINGS = 300;

/**
 * @typedef {{repoRoot: string, docsDir: string, name: string,
 *            origin: 'workspace'|'chosen'|'sibling'}} Project
 */

function hasConfig(docsDir) {
    return fs.existsSync(path.join(docsDir, 'conf.py'));
}

/**
 * Lists the Sphinx projects that can be previewed: workspace folders, folders
 * picked with the file dialog earlier, and folders next to a workspace folder
 * (add-ons of an nRF Connect SDK tree are usually siblings).
 *
 * @param {{workspaceRoots: string[], chosenRoots: string[], docsSetting: string}} o
 * @returns {Project[]}
 */
function findProjects({ workspaceRoots, chosenRoots, docsSetting }) {
    /** @type {Map<string, Project>} */
    const found = new Map();
    const add = (root, origin) => {
        const repoRoot = path.resolve(root);
        const docsDir = path.resolve(repoRoot, docsSetting);
        if (!found.has(repoRoot) && hasConfig(docsDir)) {
            found.set(repoRoot, { repoRoot, docsDir, name: path.basename(repoRoot), origin });
        }
    };
    workspaceRoots.forEach((root) => add(root, 'workspace'));
    chosenRoots.forEach((root) => add(root, 'chosen'));
    for (const root of workspaceRoots) {
        let entries = [];
        try {
            entries = fs.readdirSync(path.dirname(path.resolve(root)), { withFileTypes: true });
        } catch {
            /* unreadable parent */
        }
        entries
            .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
            .slice(0, MAX_SIBLINGS)
            .forEach((e) => add(path.join(path.dirname(path.resolve(root)), e.name), 'sibling'));
    }
    return [...found.values()];
}

/**
 * Chooses the active project: the remembered one if it is still available,
 * else the first workspace folder project, else the first chosen one.
 * @param {Project[]} projects
 * @param {string|undefined} remembered repository root
 * @returns {Project|null}
 */
function pickActive(projects, remembered) {
    return (
        projects.find((p) => p.repoRoot === remembered) ??
        projects.find((p) => p.origin === 'workspace') ??
        projects.find((p) => p.origin === 'chosen') ??
        null
    );
}

/**
 * Reads `BUILDDIR` from the Makefile that `sphinx-quickstart` generates, so
 * projects that build into `build` instead of `_build_sphinx` are found.
 * @param {string} docsDir
 * @returns {string|null}
 */
function readMakefileBuildDir(docsDir) {
    try {
        const makefile = fs.readFileSync(path.join(docsDir, 'Makefile'), 'utf8');
        const m = /^BUILDDIR\s*[?:]?=\s*(\S+)/m.exec(makefile);
        return m ? m[1].replace(/^["']|["']$/g, '') : null;
    } catch {
        return null;
    }
}

module.exports = { findProjects, pickActive, readMakefileBuildDir };
