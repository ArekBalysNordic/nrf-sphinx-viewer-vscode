'use strict';

const path = require('path');

const DIAGNOSTIC_RE = /^(.+?)(?::(\d+))?: (WARNING|ERROR|SEVERE|CRITICAL): (.*)$/;
const PROGRESS_RE = /\[\s*(\d+)%\]\s*(.*)$/;

/**
 * Parses a Sphinx warning/error line such as
 * `/abs/foo.rst:12: WARNING: Unknown target name`.
 * @param {string} line
 * @param {string} cwd base for relative paths
 * @returns {{file: string, line: number, severity: 'warning'|'error', message: string}|null}
 */
function parseDiagnostic(line, cwd) {
    const m = DIAGNOSTIC_RE.exec(line);
    if (!m) {
        return null;
    }
    const file = path.isAbsolute(m[1]) ? m[1] : path.resolve(cwd, m[1]);
    return {
        file,
        line: m[2] ? Math.max(0, Number(m[2]) - 1) : 0,
        severity: m[3] === 'WARNING' ? 'warning' : 'error',
        message: m[4],
    };
}

/**
 * Parses `reading sources... [ 42%] foo/bar` progress lines.
 * @returns {{percent: number, detail: string, phase: string}|null}
 */
function parseProgress(line) {
    const m = PROGRESS_RE.exec(line);
    if (!m) {
        return null;
    }
    const phase = line.slice(0, m.index).replace(/\.+\s*$/, '').trim();
    return { percent: Number(m[1]), detail: m[2], phase };
}

module.exports = { parseDiagnostic, parseProgress };
