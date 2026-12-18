'use strict';

const fs = require('fs');
const path = require('path');
const { IGNORED_SEGMENT } = require('./classify');

const INCLUDE_RE = /^[ \t]*\.\.[ \t]+(?:include|literalinclude)::[ \t]*(\S.*?)[ \t]*$/gm;
const SCANNED_EXTENSIONS = new Set(['.rst', '.txt', '.inc', '.md']);

/**
 * Maps source files to the HTML pages that contain them.
 *
 * Sample READMEs live outside the Sphinx source directory and are pulled in by
 * small wrapper documents using `.. include::`. The index follows these
 * directives so that an edit of `samples/foo/README.rst` can be shown on the
 * page `samples/foo/README.html`.
 */
class IncludeIndex {
    /** @param {string} docsDir absolute Sphinx source directory */
    constructor(docsDir) {
        this.docsDir = path.resolve(docsDir);
        /** @type {Map<string, Set<string>>|null} target -> includers */
        this.includers = null;
    }

    invalidate() {
        this.includers = null;
    }

    ensure() {
        if (this.includers) {
            return this.includers;
        }
        const includers = new Map();
        const scanned = new Set();
        const queue = this._walkDocs();
        while (queue.length > 0) {
            const file = queue.pop();
            if (scanned.has(file)) {
                continue;
            }
            scanned.add(file);
            let text;
            try {
                text = fs.readFileSync(file, 'utf8');
            } catch {
                continue;
            }
            INCLUDE_RE.lastIndex = 0;
            let m;
            while ((m = INCLUDE_RE.exec(text)) !== null) {
                const target = this._resolveInclude(file, m[1]);
                if (!includers.has(target)) {
                    includers.set(target, new Set());
                }
                includers.get(target).add(file);
                if (!scanned.has(target) && SCANNED_EXTENSIONS.has(path.extname(target).toLowerCase())) {
                    queue.push(target);
                }
            }
        }
        this.includers = includers;
        return includers;
    }

    _resolveInclude(fromFile, target) {
        if (target.startsWith('/')) {
            return path.join(this.docsDir, target);
        }
        return path.resolve(path.dirname(fromFile), target);
    }

    _walkDocs() {
        const out = [];
        const walk = (dir) => {
            let entries;
            try {
                entries = fs.readdirSync(dir, { withFileTypes: true });
            } catch {
                return;
            }
            for (const e of entries) {
                const abs = path.join(dir, e.name);
                const rel = path.relative(this.docsDir, abs).split(path.sep).join('/');
                if (IGNORED_SEGMENT.test(rel)) {
                    continue;
                }
                if (e.isDirectory()) {
                    walk(abs);
                } else if (SCANNED_EXTENSIONS.has(path.extname(e.name).toLowerCase())) {
                    out.push(abs);
                }
            }
        };
        walk(this.docsDir);
        return out;
    }

    /**
     * HTML pages (relative to the HTML output root, `/` separated) that render
     * the given source file, directly or through includes.
     * @param {string} absSource
     * @returns {string[]}
     */
    pagesFor(absSource) {
        const includers = this.ensure();
        const start = path.resolve(absSource);
        const seen = new Set([start]);
        const queue = [start];
        const pages = [];
        while (queue.length > 0) {
            const file = queue.shift();
            const page = this._pageOf(file);
            if (page) {
                pages.push(page);
            }
            for (const parent of includers.get(file) ?? []) {
                if (!seen.has(parent)) {
                    seen.add(parent);
                    queue.push(parent);
                }
            }
        }
        return pages;
    }

    _pageOf(absFile) {
        const rel = path.relative(this.docsDir, absFile);
        if (rel.startsWith('..') || path.isAbsolute(rel) || path.extname(rel).toLowerCase() !== '.rst') {
            return null;
        }
        const posix = rel.split(path.sep).join('/');
        return posix.slice(0, -'.rst'.length) + '.html';
    }

    /**
     * Source file that should be opened for an HTML page. Follows wrapper
     * documents that only consist of labels and a single include.
     * @param {string} page e.g. `samples/light_bulb/README.html`
     * @returns {string|null} absolute path
     */
    sourceForPage(page) {
        const clean = page.split(/[?#]/)[0].replace(/^\/+/, '') || 'index.html';
        const html = clean.endsWith('/') ? clean + 'index.html' : clean;
        if (!html.endsWith('.html')) {
            return null;
        }
        let file = path.join(this.docsDir, html.slice(0, -'.html'.length) + '.rst');
        if (!fs.existsSync(file)) {
            return null;
        }
        for (let depth = 0; depth < 4; depth++) {
            const next = this._soleInclude(file);
            if (!next) {
                break;
            }
            file = next;
        }
        return file;
    }

    _soleInclude(file) {
        let text;
        try {
            text = fs.readFileSync(file, 'utf8');
        } catch {
            return null;
        }
        const body = text
            .split(/\r?\n/)
            .filter((l) => l.trim() !== '' && !/^\.\. _[^:]+:\s*$/.test(l));
        if (body.length !== 1) {
            return null;
        }
        INCLUDE_RE.lastIndex = 0;
        const m = INCLUDE_RE.exec(body[0]);
        if (!m) {
            return null;
        }
        const target = this._resolveInclude(file, m[1]);
        return fs.existsSync(target) ? target : null;
    }
}

module.exports = { IncludeIndex };
