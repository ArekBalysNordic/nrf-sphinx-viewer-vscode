'use strict';

const fs = require('fs');
const path = require('path');

/**
 * @typedef {{command: string, args: string[], source: string, found: boolean}} SphinxCommand
 * `found` is false for the last-resort `python3 -m sphinx`, which only works if
 * Sphinx happens to be installed for that interpreter.
 */

function isFile(p) {
    try {
        return fs.statSync(p).isFile();
    } catch {
        return false;
    }
}

function venvBin(venvDir, exe, platform) {
    return platform === 'win32'
        ? path.join(venvDir, 'Scripts', exe + '.exe')
        : path.join(venvDir, 'bin', exe);
}

function findOnPath(exe, envPath, platform) {
    const dirs = (envPath ?? '').split(platform === 'win32' ? ';' : ':').filter(Boolean);
    for (const dir of dirs) {
        const candidate = path.join(dir, platform === 'win32' ? exe + '.exe' : exe);
        if (isFile(candidate)) {
            return candidate;
        }
    }
    return null;
}

/**
 * Picks the command used to run Sphinx. Order: explicit setting, explicit
 * Python, the environment managed by the extension, the active virtual
 * environment, virtual environments near the project, `sphinx-build` on PATH,
 * the interpreter configured for the Python extension.
 *
 * @param {{sphinxBuildPath: string, pythonPath: string, docsDir: string, repoRoot: string,
 *          platform?: string, envPath?: string, virtualEnv?: string,
 *          defaultInterpreter?: string, managedEnvDir?: string}} opts
 * @returns {SphinxCommand}
 */
function resolveSphinxCommand(opts) {
    const platform = opts.platform ?? process.platform;
    if (opts.sphinxBuildPath) {
        return { command: opts.sphinxBuildPath, args: [], source: 'setting ncsMatterDocs.sphinxBuildPath', found: true };
    }
    if (opts.pythonPath) {
        return { command: opts.pythonPath, args: ['-m', 'sphinx'], source: 'setting ncsMatterDocs.pythonPath', found: true };
    }
    if (opts.managedEnvDir) {
        const candidate = venvBin(opts.managedEnvDir, 'sphinx-build', platform);
        if (isFile(candidate)) {
            return { command: candidate, args: [], source: `managed environment ${opts.managedEnvDir}`, found: true };
        }
    }
    const activeVenv = opts.virtualEnv ?? process.env.VIRTUAL_ENV;
    if (activeVenv) {
        const candidate = venvBin(activeVenv, 'sphinx-build', platform);
        if (isFile(candidate)) {
            return { command: candidate, args: [], source: `active virtual environment ${activeVenv}`, found: true };
        }
    }
    const roots = [opts.docsDir, opts.repoRoot, path.dirname(opts.repoRoot)];
    for (const root of roots) {
        for (const venv of ['.venv', 'venv']) {
            const candidate = venvBin(path.join(root, venv), 'sphinx-build', platform);
            if (isFile(candidate)) {
                return { command: candidate, args: [], source: `virtual environment ${path.join(root, venv)}`, found: true };
            }
        }
    }
    const onPath = findOnPath('sphinx-build', opts.envPath ?? process.env.PATH, platform);
    if (onPath) {
        return { command: onPath, args: [], source: 'PATH', found: true };
    }
    const interpreter = opts.defaultInterpreter;
    if (interpreter && path.isAbsolute(interpreter) && isFile(interpreter)) {
        return { command: interpreter, args: ['-m', 'sphinx'], source: 'setting python.defaultInterpreterPath', found: true };
    }
    return {
        command: platform === 'win32' ? 'python' : 'python3',
        args: ['-m', 'sphinx'],
        source: 'fallback (python -m sphinx)',
        found: false,
    };
}

/**
 * @param {{docsDir: string, outDir: string, doctreeDir: string, full: boolean, jobs: string,
 *          extraArgs: string[]}} o
 * @returns {string[]} arguments appended to the Sphinx command
 */
function buildSphinxArgs(o) {
    const args = ['-b', 'html', '-d', o.doctreeDir];
    if (o.jobs) {
        args.push('-j', o.jobs);
    }
    if (o.full) {
        args.push('-E', '-a');
    }
    args.push(...o.extraArgs, o.docsDir, o.outDir);
    return args;
}

/**
 * Removes a generated directory, but only if it sits inside `allowedRoot`.
 * @returns {boolean} true if removed
 */
function removeGeneratedDir(dir, allowedRoot) {
    const rel = path.relative(allowedRoot, dir);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
        return false;
    }
    fs.rmSync(dir, { recursive: true, force: true });
    return true;
}

module.exports = { resolveSphinxCommand, buildSphinxArgs, removeGeneratedDir, venvBin };
