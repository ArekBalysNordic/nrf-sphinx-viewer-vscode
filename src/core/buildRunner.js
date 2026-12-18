'use strict';

const { spawn, spawnSync } = require('child_process');
const { EventEmitter } = require('events');

/**
 * Runs one child process at a time and streams its output line by line.
 *
 * Events: `line` (string).
 */
class BuildRunner extends EventEmitter {
    constructor() {
        super();
        /** @type {import('child_process').ChildProcess|null} */
        this.child = null;
        this.cancelled = false;
    }

    get running() {
        return this.child !== null;
    }

    /**
     * @param {{command: string, args: string[], cwd: string, env?: NodeJS.ProcessEnv}} o
     * @returns {Promise<{code: number|null, cancelled: boolean, error?: NodeJS.ErrnoException}>}
     */
    run(o) {
        return new Promise((resolve) => {
            this.cancelled = false;
            let child;
            try {
                child = spawn(o.command, o.args, {
                    cwd: o.cwd,
                    env: { ...process.env, PYTHONUNBUFFERED: '1', NO_COLOR: '1', ...o.env },
                    stdio: ['ignore', 'pipe', 'pipe'],
                    detached: process.platform !== 'win32',
                });
            } catch (error) {
                resolve({ code: null, cancelled: false, error });
                return;
            }
            this.child = child;
            const buffers = { out: '', err: '' };
            const feed = (key) => (chunk) => {
                buffers[key] += chunk.toString('utf8');
                const parts = buffers[key].split(/\r\n|\r|\n/);
                buffers[key] = parts.pop() ?? '';
                for (const part of parts) {
                    this.emit('line', part);
                }
            };
            child.stdout.on('data', feed('out'));
            child.stderr.on('data', feed('err'));
            let settled = false;
            const finish = (result) => {
                if (settled) {
                    return;
                }
                settled = true;
                for (const key of ['out', 'err']) {
                    if (buffers[key]) {
                        this.emit('line', buffers[key]);
                    }
                }
                if (this.child === child) {
                    this.child = null;
                }
                resolve({ ...result, cancelled: this.cancelled });
            };
            child.on('error', (error) => finish({ code: null, error }));
            child.on('close', (code) => finish({ code }));
        });
    }

    /** Stops the running process and its children. */
    cancel() {
        const child = this.child;
        if (!child || child.pid === undefined) {
            return;
        }
        this.cancelled = true;
        if (process.platform === 'win32') {
            spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F']);
            return;
        }
        const signalGroup = (signal) => {
            try {
                process.kill(-child.pid, signal);
            } catch {
                /* already gone */
            }
        };
        signalGroup('SIGTERM');
        const timer = setTimeout(() => signalGroup('SIGKILL'), 3000);
        timer.unref();
    }
}

module.exports = { BuildRunner };
