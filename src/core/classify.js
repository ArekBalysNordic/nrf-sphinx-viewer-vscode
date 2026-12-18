'use strict';

const path = require('path');
const { globToRegExp } = require('./glob');

const IGNORED_SEGMENT =
    /(^|\/)(\.git|\.hg|node_modules|\.venv|venv|__pycache__|\.west|_build[^/]*|build(?:[-_][^/]*)?|out)(\/|$)/;
const TEMPORARY_FILE = /(^\.#|~$|\.sw[a-p]$|^\d+$|\.tmp$|\.pyc$)/;

/** Sources that Sphinx tracks itself (includes, images, toctrees). */
const TRACKED_EXTENSIONS = new Set([
    '.rst', '.md', '.txt', '.inc',
    '.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.bmp', '.msc', '.puml', '.csv',
]);

/**
 * @param {string} relPosix path relative to the repository root, using `/`
 */
function isIgnored(relPosix) {
    return IGNORED_SEGMENT.test(relPosix) || TEMPORARY_FILE.test(path.posix.basename(relPosix));
}

/**
 * @typedef {{kind: 'source'|'touch'|'full', touch?: string}} Classification
 *
 * - source: Sphinx detects the change itself, an incremental build is enough.
 * - touch:  Sphinx does not track this file (for example `sample.yaml` or
 *           `Kconfig` consumed by an extension). The mtime of `touch` is bumped
 *           so that the next incremental build re-reads the document.
 * - full:   The change can affect any page (extensions, configuration data).
 *
 * @param {string} relPosix path relative to the repository root
 * @param {{docsRel: string, fullTriggers: RegExp[], exists: (rel: string) => boolean}} ctx
 * @returns {Classification|null} null if the file is irrelevant
 */
function classify(relPosix, ctx) {
    if (isIgnored(relPosix)) {
        return null;
    }
    if (ctx.fullTriggers.some((re) => re.test(relPosix))) {
        return { kind: 'full' };
    }
    const ext = path.posix.extname(relPosix).toLowerCase();
    if (TRACKED_EXTENSIONS.has(ext)) {
        return { kind: 'source' };
    }
    const inDocs = relPosix === ctx.docsRel || relPosix.startsWith(ctx.docsRel + '/');
    if (inDocs) {
        return { kind: 'full' };
    }
    const sibling = path.posix.join(path.posix.dirname(relPosix), 'README.rst');
    if (ctx.exists(sibling)) {
        return { kind: 'touch', touch: sibling };
    }
    return { kind: 'full' };
}

/** @param {string[]} globs */
function compileGlobs(globs) {
    return globs.map(globToRegExp);
}

module.exports = { classify, isIgnored, compileGlobs, IGNORED_SEGMENT };
