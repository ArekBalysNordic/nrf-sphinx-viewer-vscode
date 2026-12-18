'use strict';

const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { classify, compileGlobs } = require('./classify');
const { buildSphinxArgs, removeGeneratedDir } = require('./environment');
const { parseDiagnostic, parseProgress } = require('./sphinxOutput');

const MISSING_MODULE_RE = /No module named '?"?([\w.]+)/;

/**
 * @typedef {'incremental'|'full'} BuildMode
 * @typedef {{abs: string, rel: string, kind: 'source'|'touch'|'full', touch?: string,
 *            event: string, seq: number}} PendingChange
 * @typedef {{repoRoot: string, docsDir: string, outDir: string, doctreeDir: string,
 *            autoRebuild: boolean, autoRebuildDelay: number, jobs: string, extraArgs: string[],
 *            env: Record<string,string>, fullRebuildTriggers: string[], fullRebuildCleans: boolean,
 *            runDoxygenOnFullRebuild: boolean, doxygenPath: string}} Settings
 *
 * Events:
 *  - `state`     (state, progress)   idle | building | failed
 *  - `pending`   ()                  the list of unbuilt changes changed
 *  - `diagnostic`(diagnostic)        a Sphinx warning or error was printed
 *  - `output`    (line)              a line of build output
 *  - `finished`  (result)            a build ended
 */
class BuildController extends EventEmitter {
    /**
     * @param {{getSettings: () => Settings, runner: import('./buildRunner').BuildRunner,
     *          resolveSphinx: () => import('./environment').SphinxCommand,
     *          index: import('./includeIndex').IncludeIndex}} deps
     */
    constructor(deps) {
        super();
        this.deps = deps;
        this.state = 'idle';
        this.progress = null;
        /** @type {Map<string, PendingChange>} */
        this.pending = new Map();
        this.seq = 0;
        this.lastChangedSource = null;
        this.lastResult = null;
        this.timer = null;
        this.currentMode = null;
        /** @type {BuildMode|null} */
        this.queuedMode = null;
        this.queuedManual = false;
        this.restartForQueued = false;
        this.generation = 0;
        /** While true, builds are collected and run by release(); used while the Python environment is installed. */
        this.hold = false;
        this.heldMode = null;
        this.heldManual = false;
        deps.runner.on('line', (line) => this._onLine(line));
    }

    get settings() {
        return this.deps.getSettings();
    }

    get fullNeeded() {
        return [...this.pending.values()].some((c) => c.kind === 'full');
    }

    /** Registers a file system event for a file below the repository root. */
    recordChange(absPath, event) {
        const s = this.settings;
        const rel = path.relative(s.repoRoot, absPath).split(path.sep).join('/');
        const docsRel = path.relative(s.repoRoot, s.docsDir).split(path.sep).join('/');
        const c = classify(rel, {
            docsRel,
            fullTriggers: compileGlobs(s.fullRebuildTriggers),
            exists: (r) => fs.existsSync(path.join(s.repoRoot, r)),
        });
        if (!c) {
            return;
        }
        this.deps.index.invalidate();
        this.seq++;
        this.pending.set(absPath, { abs: absPath, rel, kind: c.kind, touch: c.touch, event, seq: this.seq });
        if (c.kind !== 'full') {
            this.lastChangedSource = c.kind === 'touch' ? path.join(s.repoRoot, c.touch) : absPath;
        }
        this.emit('pending');
        if (s.autoRebuild) {
            this.scheduleAuto();
        }
    }

    scheduleAuto() {
        clearTimeout(this.timer);
        if (this.pending.size === 0) {
            return;
        }
        this.timer = setTimeout(() => {
            this.timer = null;
            this.build(this.fullNeeded ? 'full' : 'incremental');
        }, this.settings.autoRebuildDelay);
    }

    cancelScheduled() {
        clearTimeout(this.timer);
        this.timer = null;
    }

    /**
     * Forgets everything about the current project: stops the running build,
     * clears pending changes and results. A build that was running finishes
     * silently without touching the new state.
     */
    reset() {
        this.generation++;
        this.heldMode = null;
        this.heldManual = false;
        this.cancel();
        this.pending.clear();
        this.lastResult = null;
        this.lastChangedSource = null;
        this.currentMode = null;
        this.progress = null;
        this.state = 'idle';
        this.emit('pending');
        this.emit('state', 'idle', null);
    }

    /** Ends the hold and runs the build that was requested during it, if any. */
    release() {
        this.hold = false;
        const mode = this.heldMode;
        const manual = this.heldManual;
        this.heldMode = null;
        this.heldManual = false;
        return mode ? this.build(mode, { manual }) : undefined;
    }

    /** Stops the running build and drops queued builds. */
    cancel() {
        this.queuedMode = null;
        this.restartForQueued = false;
        this.cancelScheduled();
        this.deps.runner.cancel();
    }

    /**
     * Starts a build, or queues it if one is already running. A full build
     * replaces a running incremental build.
     * @param {BuildMode} mode
     */
    async build(mode, { manual = false } = {}) {
        this.cancelScheduled();
        if (this.hold) {
            this.heldMode = this.heldMode === 'full' ? 'full' : mode;
            this.heldManual = this.heldManual || manual;
            return;
        }
        if (this.state === 'building') {
            if (mode === 'full' && this.currentMode !== 'full') {
                this.queuedMode = 'full';
                this.queuedManual = manual;
                this.restartForQueued = true;
                this.deps.runner.cancel();
            } else if (this.queuedMode !== 'full') {
                this.queuedMode = mode;
                this.queuedManual = manual;
            }
            return;
        }
        // An incremental build cannot pick up changes to extensions or data files.
        const effective = mode === 'incremental' && this.fullNeeded ? 'full' : mode;
        const startSeq = this.seq;
        const generation = this.generation;
        const snapshot = [...this.pending.values()];
        this.currentMode = effective;
        this.progress = null;
        this._setState('building');
        this._touchUntracked(snapshot);

        const result = await this._execute(effective);
        if (generation !== this.generation) {
            return;
        }
        this.currentMode = null;
        this.progress = null;

        if (result.cancelled && this.restartForQueued) {
            this.restartForQueued = false;
            this._setState('idle');
            const next = this.queuedMode ?? 'full';
            this.queuedMode = null;
            return this.build(next, { manual: manual || this.queuedManual });
        }
        if (result.ok) {
            for (const [key, change] of this.pending) {
                if (change.seq <= startSeq) {
                    this.pending.delete(key);
                }
            }
            this.emit('pending');
        }
        this.lastResult = { ...result, mode: effective, manual, finishedAt: Date.now() };
        this._setState(result.ok ? 'idle' : result.cancelled ? 'idle' : 'failed');
        this.emit('finished', {
            ...this.lastResult,
            changedSources: snapshot.filter((c) => c.kind !== 'full').map((c) => (c.kind === 'touch' ? path.join(this.settings.repoRoot, c.touch) : c.abs)),
            lastChangedSource: this.lastChangedSource,
        });

        const queued = this.queuedMode;
        this.queuedMode = null;
        if (queued && !result.cancelled) {
            return this.build(queued, { manual: this.queuedManual });
        }
        if (result.ok && this.settings.autoRebuild && this.pending.size > 0) {
            this.scheduleAuto();
        }
    }

    _touchUntracked(snapshot) {
        const now = new Date();
        for (const c of snapshot) {
            if (c.kind !== 'touch' || !c.touch) {
                continue;
            }
            try {
                fs.utimesSync(path.join(this.settings.repoRoot, c.touch), now, now);
            } catch {
                /* the README may have been removed meanwhile */
            }
        }
    }

    async _execute(mode) {
        const s = this.settings;
        const started = Date.now();
        this.warnings = 0;
        this.errors = 0;
        this.missingModule = null;
        this.sphinxCommand = null;
        const full = mode === 'full';
        try {
            if (full && s.fullRebuildCleans) {
                removeGeneratedDir(s.outDir, s.repoRoot);
                removeGeneratedDir(s.doctreeDir, s.repoRoot);
            }
            if (full && s.runDoxygenOnFullRebuild) {
                this.emit('output', `$ ${s.doxygenPath} Doxyfile`);
                const doxygen = await this.deps.runner.run({
                    command: s.doxygenPath,
                    args: ['Doxyfile'],
                    cwd: s.docsDir,
                    env: s.env,
                });
                if (doxygen.error || doxygen.code !== 0 || doxygen.cancelled) {
                    return this._failure(doxygen, started, 'doxygen');
                }
            }
            const sphinx = this.deps.resolveSphinx();
            this.sphinxCommand = sphinx;
            const args = [
                ...sphinx.args,
                ...buildSphinxArgs({
                    docsDir: s.docsDir,
                    outDir: s.outDir,
                    doctreeDir: s.doctreeDir,
                    full,
                    jobs: s.jobs,
                    extraArgs: s.extraArgs,
                }),
            ];
            this.emit('output', `$ ${[sphinx.command, ...args].join(' ')}   (found via ${sphinx.source})`);
            const run = await this.deps.runner.run({ command: sphinx.command, args, cwd: s.docsDir, env: s.env });
            if (run.error || run.code !== 0 || run.cancelled) {
                return this._failure(run, started, 'sphinx');
            }
            return {
                ok: true,
                durationMs: Date.now() - started,
                warnings: this.warnings,
                errors: this.errors,
            };
        } catch (error) {
            return { ok: false, cancelled: false, error, durationMs: Date.now() - started, warnings: this.warnings, errors: this.errors, tool: 'internal' };
        }
    }

    _failure(run, started, tool) {
        return {
            ok: false,
            cancelled: run.cancelled,
            error: run.error,
            code: run.code,
            tool,
            missingModule: this.missingModule,
            sphinx: this.sphinxCommand,
            durationMs: Date.now() - started,
            warnings: this.warnings,
            errors: this.errors,
        };
    }

    _onLine(line) {
        this.emit('output', line);
        const missing = MISSING_MODULE_RE.exec(line);
        if (missing && !this.missingModule) {
            this.missingModule = missing[1];
        }
        const progress = parseProgress(line);
        if (progress) {
            this.progress = progress;
            this.emit('state', this.state, progress);
        }
        const diagnostic = parseDiagnostic(line, this.settings.docsDir);
        if (diagnostic) {
            if (diagnostic.severity === 'warning') {
                this.warnings++;
            } else {
                this.errors++;
            }
            this.emit('diagnostic', diagnostic);
        }
    }

    _setState(state) {
        this.state = state;
        this.emit('state', state, this.progress);
    }

    dispose() {
        this.cancel();
        this.removeAllListeners();
    }
}

module.exports = { BuildController };
