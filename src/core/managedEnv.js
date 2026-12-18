'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { venvBin, removeGeneratedDir } = require('./environment');

const MARKER = '.docs-viewer-env.json';
const REQUIREMENT_FILES = ['requirements-doc.txt', 'requirements.txt'];

/**
 * Directory of the Python environment of a project, inside the storage folder
 * that the editor reserves for the extension. The path hash keeps projects with
 * the same folder name apart.
 */
function envDirFor(storageRoot, repoRoot) {
    const hash = crypto.createHash('sha1').update(path.resolve(repoRoot)).digest('hex').slice(0, 8);
    return path.join(storageRoot, 'envs', `${path.basename(repoRoot)}-${hash}`);
}

/** @returns {string|null} absolute path of the documentation requirements */
function requirementsFile(docsDir) {
    const found = REQUIREMENT_FILES.map((f) => path.join(docsDir, f)).find((f) => fs.existsSync(f));
    return found ?? null;
}

function fileHash(file) {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function readMarker(dir) {
    try {
        return JSON.parse(fs.readFileSync(path.join(dir, MARKER), 'utf8'));
    } catch {
        return null;
    }
}

function sphinxBuildIn(dir, platform) {
    return venvBin(dir, 'sphinx-build', platform);
}

/** True if the environment was installed completely and contains Sphinx. */
function isReady(dir, platform = process.platform) {
    return readMarker(dir) !== null && fs.existsSync(sphinxBuildIn(dir, platform));
}

/** True if the requirements file changed after the environment was installed. */
function isStale(dir, docsDir) {
    const marker = readMarker(dir);
    const file = requirementsFile(docsDir);
    return Boolean(marker && file && marker.requirementsHash !== fileHash(file));
}

/**
 * Creates (or recreates) the environment: `python -m venv` and `pip install -r`.
 *
 * @param {{storageRoot: string, dir: string, docsDir: string, basePython: string, recreate: boolean,
 *          runner: import('./buildRunner').BuildRunner, log: (line: string) => void,
 *          env?: Record<string,string>, platform?: string}} o
 * @returns {Promise<{ok: true, requirements: string} |
 *   {ok: false, reason: 'no-requirements'|'python-missing'|'venv-failed'|'pip-failed'|'sphinx-missing'|'cancelled', code?: number|null}>}
 */
async function createEnvironment(o) {
    const platform = o.platform ?? process.platform;
    const requirements = requirementsFile(o.docsDir);
    if (!requirements) {
        return { ok: false, reason: 'no-requirements' };
    }
    const onLine = (line) => o.log(line);
    o.runner.on('line', onLine);
    try {
        if (o.recreate || !isReady(o.dir, platform)) {
            removeGeneratedDir(o.dir, o.storageRoot);
        }
        fs.mkdirSync(path.dirname(o.dir), { recursive: true });
        const python = venvBin(o.dir, 'python', platform);
        const step = async (command, args, cwd) => {
            o.log(`$ ${[command, ...args].join(' ')}`);
            return o.runner.run({ command, args, cwd, env: o.env });
        };

        if (!fs.existsSync(python)) {
            const venv = await step(o.basePython, ['-m', 'venv', o.dir], o.docsDir);
            if (venv.cancelled) {
                return { ok: false, reason: 'cancelled' };
            }
            if (venv.error) {
                return { ok: false, reason: 'python-missing' };
            }
            if (venv.code !== 0) {
                return { ok: false, reason: 'venv-failed', code: venv.code };
            }
        }
        const pip = await step(python, ['-m', 'pip', 'install', '-r', requirements], o.docsDir);
        if (pip.cancelled) {
            return { ok: false, reason: 'cancelled' };
        }
        if (pip.error || pip.code !== 0) {
            return { ok: false, reason: 'pip-failed', code: pip.code };
        }
        if (!fs.existsSync(sphinxBuildIn(o.dir, platform))) {
            return { ok: false, reason: 'sphinx-missing' };
        }
        fs.writeFileSync(
            path.join(o.dir, MARKER),
            JSON.stringify({ requirements, requirementsHash: fileHash(requirements), installedAt: new Date().toISOString() }, null, 2),
        );
        return { ok: true, requirements };
    } finally {
        o.runner.removeListener('line', onLine);
    }
}

module.exports = { envDirFor, requirementsFile, isReady, isStale, createEnvironment, readMarker, MARKER };
