'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { EventEmitter } = require('events');

const { globToRegExp } = require('../src/core/glob');
const { classify, compileGlobs, isIgnored } = require('../src/core/classify');
const { IncludeIndex } = require('../src/core/includeIndex');
const { parseDiagnostic, parseProgress } = require('../src/core/sphinxOutput');
const { resolveSphinxCommand, buildSphinxArgs, removeGeneratedDir } = require('../src/core/environment');
const vm = require('vm');
const { PreviewServer } = require('../src/core/previewServer');
const { BuildController } = require('../src/core/controller');

const tmpDirs = [];

function tmpDir() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ncsdocs-'));
    tmpDirs.push(dir);
    return dir;
}

test.after(() => {
    for (const dir of tmpDirs) {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

function write(file, text = '') {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
}

test('glob: **, *, ?, braces', () => {
    assert.ok(globToRegExp('docs/**').test('docs/a/b.rst'));
    assert.ok(!globToRegExp('docs/**').test('other/a.rst'));
    assert.ok(globToRegExp('samples/**/*.rst').test('samples/light_bulb/README.rst'));
    assert.ok(globToRegExp('samples/**/*.rst').test('samples/README.rst'));
    assert.ok(!globToRegExp('samples/**/*.rst').test('samples/a/b.txt'));
    assert.ok(globToRegExp('**/*.{rst,md}').test('x/y.md'));
    assert.ok(globToRegExp('a?c').test('abc'));
    assert.ok(globToRegExp('west.yml').test('west.yml'));
    assert.ok(!globToRegExp('west.yml').test('westxyml'));
});

const ctx = (exists = () => false) => ({
    docsRel: 'docs',
    fullTriggers: compileGlobs(['west.yml', 'docs/_extensions/**']),
    exists,
});

test('classify: ignored paths', () => {
    for (const p of [
        'docs/_build_sphinx/html/index.html',
        'samples/a/build/zephyr/x.rst',
        'samples/a/build_nrf/x.rst',
        'docs/.venv/lib/x.rst',
        '.git/HEAD',
        'docs/.#index.rst',
        'docs/index.rst~',
        'docs/.index.rst.swp',
    ]) {
        assert.ok(isIgnored(p), p);
        assert.equal(classify(p, ctx()), null, p);
    }
    assert.ok(!isIgnored('docs/building_and_running/x.rst'));
});

test('classify: kinds', () => {
    assert.deepEqual(classify('docs/index.rst', ctx()), { kind: 'source' });
    assert.deepEqual(classify('docs/images/a.png', ctx()), { kind: 'source' });
    assert.deepEqual(classify('samples/x/README.rst', ctx()), { kind: 'source' });
    assert.deepEqual(classify('docs/_extensions/a.py', ctx()), { kind: 'full' });
    assert.deepEqual(classify('west.yml', ctx()), { kind: 'full' });
    assert.deepEqual(classify('docs/conf.py', ctx()), { kind: 'full' });
    assert.deepEqual(classify('docs/tags.yml', ctx()), { kind: 'full' });
    assert.deepEqual(
        classify('samples/x/sample.yaml', ctx((r) => r === 'samples/x/README.rst')),
        { kind: 'touch', touch: 'samples/x/README.rst' },
    );
    assert.deepEqual(classify('subsys/y/Kconfig', ctx()), { kind: 'full' });
});

test('include index: wrapper pages, chains and source lookup', () => {
    const root = tmpDir();
    const docs = path.join(root, 'docs');
    write(path.join(docs, 'index.rst'), 'Index\n=====\n');
    write(
        path.join(docs, 'samples', 'a', 'README.rst'),
        '.. _label:\n\n.. include:: ../../../samples/a/README.rst\n',
    );
    write(path.join(root, 'samples', 'a', 'README.rst'), 'A\n=\n\n.. include:: /includes/common.txt\n');
    write(path.join(docs, 'includes', 'common.txt'), 'common\n');
    write(path.join(docs, 'other.rst'), 'Other\n\n.. include:: /includes/common.txt\n');

    const index = new IncludeIndex(docs);
    assert.deepEqual(index.pagesFor(path.join(docs, 'index.rst')), ['index.html']);
    assert.deepEqual(index.pagesFor(path.join(root, 'samples', 'a', 'README.rst')), ['samples/a/README.html']);
    assert.deepEqual(
        index.pagesFor(path.join(docs, 'includes', 'common.txt')).sort(),
        ['other.html', 'samples/a/README.html'],
    );
    assert.deepEqual(index.pagesFor(path.join(root, 'nothing.rst')), []);
    assert.equal(index.sourceForPage('samples/a/README.html#top'), path.join(root, 'samples', 'a', 'README.rst'));
    assert.equal(index.sourceForPage('index.html'), path.join(docs, 'index.rst'));
    assert.equal(index.sourceForPage('missing.html'), null);
    assert.equal(index.sourceForPage('_static/x.css'), null);
});

test('include index: real ncs-matter docs tree', { skip: !fs.existsSync(path.resolve(__dirname, '../../../docs/conf.py')) }, () => {
    const repo = path.resolve(__dirname, '../../..');
    const index = new IncludeIndex(path.join(repo, 'docs'));
    const readme = path.join(repo, 'samples', 'light_bulb', 'README.rst');
    assert.deepEqual(index.pagesFor(readme), ['samples/light_bulb/README.html']);
    assert.equal(index.sourceForPage('samples/light_bulb/README.html'), readme);
    assert.deepEqual(index.pagesFor(path.join(repo, 'docs', 'index.rst')), ['index.html']);
});

test('sphinx output parsing', () => {
    assert.deepEqual(parseDiagnostic('/a/b.rst:12: WARNING: Unknown target name: "x"', '/cwd'), {
        file: '/a/b.rst',
        line: 11,
        severity: 'warning',
        message: 'Unknown target name: "x"',
    });
    assert.deepEqual(parseDiagnostic('rel/b.rst: ERROR: boom', '/cwd'), {
        file: '/cwd/rel/b.rst',
        line: 0,
        severity: 'error',
        message: 'boom',
    });
    assert.equal(parseDiagnostic('reading sources... [ 10%] foo', '/cwd'), null);
    assert.deepEqual(parseProgress('reading sources... [ 10%] samples/foo/README'), {
        percent: 10,
        detail: 'samples/foo/README',
        phase: 'reading sources',
    });
    assert.deepEqual(parseProgress('writing output... [100%] index'), { percent: 100, detail: 'index', phase: 'writing output' });
    assert.equal(parseProgress('build succeeded.'), null);
});

test('environment: command resolution order and args', () => {
    const root = tmpDir();
    const docs = path.join(root, 'docs');
    fs.mkdirSync(docs);
    const base = { sphinxBuildPath: '', pythonPath: '', docsDir: docs, repoRoot: root, platform: 'linux', envPath: '' };

    assert.equal(resolveSphinxCommand({ ...base, sphinxBuildPath: '/x/sphinx-build' }).command, '/x/sphinx-build');
    assert.deepEqual(resolveSphinxCommand({ ...base, pythonPath: '/py' }).args, ['-m', 'sphinx']);
    assert.deepEqual(resolveSphinxCommand(base).args, ['-m', 'sphinx']);

    const bin = path.join(root, '.venv', 'bin', 'sphinx-build');
    write(bin);
    assert.equal(resolveSphinxCommand(base).command, bin);
    const nearer = path.join(docs, '.venv', 'bin', 'sphinx-build');
    write(nearer);
    assert.equal(resolveSphinxCommand(base).command, nearer);

    const pathDir = path.join(root, 'p');
    write(path.join(pathDir, 'sphinx-build'));
    fs.rmSync(path.join(root, '.venv'), { recursive: true });
    fs.rmSync(path.join(docs, '.venv'), { recursive: true });
    assert.equal(resolveSphinxCommand({ ...base, envPath: pathDir }).source, 'PATH');

    const active = path.join(root, 'active');
    write(path.join(active, 'bin', 'sphinx-build'));
    assert.equal(resolveSphinxCommand({ ...base, virtualEnv: active }).command, path.join(active, 'bin', 'sphinx-build'));
    assert.match(resolveSphinxCommand({ ...base, virtualEnv: active }).source, /active virtual environment/);
    assert.equal(
        resolveSphinxCommand({ ...base, virtualEnv: path.join(root, 'nothing') }).source,
        'fallback (python -m sphinx)',
    );
    const interpreter = path.join(root, 'py', 'python');
    write(interpreter);
    assert.deepEqual(resolveSphinxCommand({ ...base, defaultInterpreter: interpreter }).args, ['-m', 'sphinx']);
    assert.equal(resolveSphinxCommand({ ...base, defaultInterpreter: interpreter }).command, interpreter);
    assert.equal(resolveSphinxCommand({ ...base, defaultInterpreter: 'python' }).command, 'python3');

    assert.deepEqual(
        buildSphinxArgs({ docsDir: '/d', outDir: '/o', doctreeDir: '/t', full: false, jobs: 'auto', extraArgs: ['-W'] }),
        ['-b', 'html', '-d', '/t', '-j', 'auto', '-W', '/d', '/o'],
    );
    assert.deepEqual(
        buildSphinxArgs({ docsDir: '/d', outDir: '/o', doctreeDir: '/t', full: true, jobs: '', extraArgs: [] }),
        ['-b', 'html', '-d', '/t', '-E', '-a', '/d', '/o'],
    );
});

test('environment: removeGeneratedDir refuses paths outside the root', () => {
    const root = tmpDir();
    const inside = path.join(root, 'docs', '_build');
    write(path.join(inside, 'x'));
    assert.equal(removeGeneratedDir(root, root), false);
    assert.equal(removeGeneratedDir(path.dirname(root), root), false);
    assert.ok(fs.existsSync(root));
    assert.equal(removeGeneratedDir(inside, root), true);
    assert.ok(!fs.existsSync(inside));
});

function get(port, urlPath) {
    return new Promise((resolve, reject) => {
        http.get({ host: '127.0.0.1', port, path: urlPath }, (res) => {
            let body = '';
            res.on('data', (d) => (body += d));
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
        }).on('error', reject);
    });
}

test('preview server: serving, script injection, traversal, events', async () => {
    const root = tmpDir();
    const html = path.join(root, 'html');
    write(path.join(html, 'index.html'), '<html><body>hi</body></html>');
    write(path.join(html, 'sub', 'index.html'), '<html><body>sub</body></html>');
    write(path.join(html, '_static', 'a.css'), 'a{}');
    write(path.join(root, 'secret.txt'), 'secret');

    const server = new PreviewServer(() => html);
    const port = await server.start(0);
    try {
        const index = await get(port, '/');
        assert.equal(index.status, 200);
        assert.match(index.body, /hi<script>/);
        assert.match(index.body, /EventSource/);
        assert.equal((await get(port, '/sub/')).status, 200);
        const css = await get(port, '/_static/a.css');
        assert.equal(css.headers['content-type'], 'text/css; charset=utf-8');
        assert.equal(css.body, 'a{}');
        const missing = await get(port, '/nope.html');
        assert.equal(missing.status, 404);
        assert.match(missing.body, /EventSource/);
        const traversal = await get(port, '/..%2Fsecret.txt');
        assert.notEqual(traversal.body, 'secret');
        const traversal2 = await get(port, '/%2e%2e/secret.txt');
        assert.notEqual(traversal2.body, 'secret');

        const events = await new Promise((resolve) => {
            http.get({ host: '127.0.0.1', port, path: '/__ncs_docs/events' }, (res) => {
                let data = '';
                res.on('data', (d) => {
                    data += d;
                    if (data.includes('event: idle') && !data.includes('event: reload')) {
                        server.broadcast('reload');
                    }
                    if (data.includes('event: reload')) {
                        res.destroy();
                        resolve(data);
                    }
                });
            });
        });
        assert.match(events, /event: idle/);
        assert.match(events, /event: reload/);
    } finally {
        server.stop();
    }
});

class FakeRunner extends EventEmitter {
    constructor() {
        super();
        this.runs = [];
        this.pendingResolvers = [];
        this.autoFinish = true;
        this.nextCode = 0;
    }

    run(o) {
        this.runs.push(o);
        return new Promise((resolve) => {
            const done = () => resolve({ code: this.nextCode, cancelled: this.cancelledFlag === true });
            this.cancelledFlag = false;
            if (this.autoFinish) {
                setImmediate(done);
            } else {
                this.pendingResolvers.push(done);
            }
        });
    }

    cancel() {
        this.cancelledFlag = true;
        this.pendingResolvers.splice(0).forEach((r) => r());
    }
}

function makeController(overrides = {}) {
    const root = tmpDir();
    const docs = path.join(root, 'docs');
    write(path.join(docs, 'index.rst'), 'x');
    write(path.join(root, 'samples', 'a', 'README.rst'), 'x');
    write(path.join(root, 'samples', 'a', 'sample.yaml'), 'x');
    const settings = {
        repoRoot: root,
        docsDir: docs,
        outDir: path.join(docs, '_build_sphinx', 'html'),
        doctreeDir: path.join(docs, '_build_sphinx', 'doctrees'),
        autoRebuild: false,
        autoRebuildDelay: 20,
        jobs: 'auto',
        extraArgs: [],
        env: {},
        fullRebuildTriggers: ['docs/_extensions/**'],
        fullRebuildCleans: false,
        runDoxygenOnFullRebuild: false,
        doxygenPath: 'doxygen',
        ...overrides,
    };
    const runner = new FakeRunner();
    const controller = new BuildController({
        getSettings: () => settings,
        runner,
        resolveSphinx: () => ({ command: 'sphinx-build', args: [], source: 'test' }),
        index: new IncludeIndex(docs),
    });
    return { root, docs, settings, runner, controller };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('controller: manual mode collects changes and rebuilds on request', async () => {
    const { docs, runner, controller } = makeController();
    controller.recordChange(path.join(docs, 'index.rst'), 'changed');
    controller.recordChange(path.join(docs, 'index.rst'), 'changed');
    controller.recordChange(path.join(docs, '_build_sphinx', 'html', 'x.rst'), 'changed');
    assert.equal(controller.pending.size, 1);
    await sleep(60);
    assert.equal(runner.runs.length, 0, 'no automatic build when auto-rebuild is off');

    const finished = new Promise((r) => controller.once('finished', r));
    await controller.build('incremental');
    const result = await finished;
    assert.ok(result.ok);
    assert.equal(result.mode, 'incremental');
    assert.deepEqual(result.changedSources, [path.join(docs, 'index.rst')]);
    assert.equal(controller.pending.size, 0);
    assert.ok(!runner.runs[0].args.includes('-E'));
});

test('controller: auto mode debounces into one incremental build', async () => {
    const { docs, runner, controller } = makeController({ autoRebuild: true });
    for (let i = 0; i < 5; i++) {
        controller.recordChange(path.join(docs, 'index.rst'), 'changed');
        await sleep(5);
    }
    await sleep(120);
    assert.equal(runner.runs.length, 1);
    assert.equal(controller.pending.size, 0);
    assert.equal(controller.state, 'idle');
});

test('controller: change during a build triggers a follow-up build', async () => {
    const { docs, runner, controller } = makeController({ autoRebuild: true });
    runner.autoFinish = false;
    controller.recordChange(path.join(docs, 'index.rst'), 'changed');
    await sleep(60);
    assert.equal(controller.state, 'building');
    controller.recordChange(path.join(docs, 'other.rst'), 'changed');
    runner.pendingResolvers.splice(0).forEach((r) => r());
    runner.autoFinish = true;
    await sleep(120);
    assert.equal(runner.runs.length, 2);
    assert.equal(controller.pending.size, 0);
});

test('controller: extension changes upgrade the rebuild to a full one', async () => {
    const { docs, runner, controller } = makeController();
    controller.recordChange(path.join(docs, '_extensions', 'x.py'), 'changed');
    assert.ok(controller.fullNeeded);
    await controller.build('incremental');
    assert.ok(runner.runs[0].args.includes('-E'));
    assert.ok(runner.runs[0].args.includes('-a'));
    assert.ok(!controller.fullNeeded);
});

test('controller: untracked sample files bump the README mtime', async () => {
    const { root, runner, controller } = makeController();
    const readme = path.join(root, 'samples', 'a', 'README.rst');
    fs.utimesSync(readme, new Date(2000, 0, 1), new Date(2000, 0, 1));
    controller.recordChange(path.join(root, 'samples', 'a', 'sample.yaml'), 'changed');
    assert.equal(controller.pending.values().next().value.kind, 'touch');
    await controller.build('incremental');
    assert.ok(fs.statSync(readme).mtimeMs > Date.now() - 10000);
    assert.equal(runner.runs.length, 1);
});

test('controller: failed build keeps pending changes and reports the failure', async () => {
    const { docs, runner, controller } = makeController();
    runner.nextCode = 2;
    controller.recordChange(path.join(docs, 'index.rst'), 'changed');
    const finished = new Promise((r) => controller.once('finished', r));
    await controller.build('incremental');
    const result = await finished;
    assert.equal(result.ok, false);
    assert.equal(result.code, 2);
    assert.equal(controller.state, 'failed');
    assert.equal(controller.pending.size, 1);
});

test('controller: full rebuild requested while building replaces the running build', async () => {
    const { docs, runner, controller } = makeController();
    runner.autoFinish = false;
    controller.recordChange(path.join(docs, 'index.rst'), 'changed');
    controller.build('incremental');
    await sleep(20);
    assert.equal(controller.state, 'building');
    controller.build('full');
    await sleep(20);
    assert.equal(runner.runs.length, 2);
    assert.ok(runner.runs[1].args.includes('-E'));
    runner.pendingResolvers.splice(0).forEach((r) => r());
    await sleep(20);
    assert.equal(controller.state, 'idle');
    assert.equal(controller.pending.size, 0);
});

test('controller: output lines produce progress and diagnostics', async () => {
    const { docs, runner, controller } = makeController();
    const diagnostics = [];
    const progress = [];
    controller.on('diagnostic', (d) => diagnostics.push(d));
    controller.on('state', (_s, p) => p && progress.push(p.percent));
    const origRun = runner.run.bind(runner);
    runner.run = (o) => {
        const p = origRun(o);
        setImmediate(() => {
            runner.emit('line', 'reading sources... [ 50%] index');
            runner.emit('line', `${path.join(docs, 'index.rst')}:3: WARNING: bad`);
        });
        return p;
    };
    runner.autoFinish = false;
    const done = controller.build('incremental');
    await sleep(20);
    runner.pendingResolvers.splice(0).forEach((r) => r());
    await done;
    await sleep(10);
    assert.deepEqual(progress, [50]);
    assert.equal(diagnostics.length, 1);
    assert.equal(controller.lastResult.warnings, 1);
});

test('controller: failure reports the missing module, the command used and the manual flag', async () => {
    const { runner, controller } = makeController();
    runner.nextCode = 2;
    const origRun = runner.run.bind(runner);
    runner.run = (o) => {
        runner.emit('line', "Could not import extension sphinx_ncs_theme (exception: No module named 'sphinx_ncs_theme')");
        return origRun(o);
    };
    const finished = new Promise((r) => controller.once('finished', r));
    await controller.build('incremental', { manual: true });
    const result = await finished;
    assert.equal(result.ok, false);
    assert.equal(result.manual, true);
    assert.equal(result.missingModule, 'sphinx_ncs_theme');
    assert.equal(result.sphinx.command, 'sphinx-build');
    assert.equal(result.sphinx.source, 'test');

    const second = new Promise((r) => controller.once('finished', r));
    await controller.build('incremental');
    assert.equal((await second).manual, false);
});

test('preview page script sends links to other sites to the parent frame and keeps local links', async () => {
    const root = tmpDir();
    write(path.join(root, 'index.html'), '<html><body>x</body></html>');
    const server = new PreviewServer(() => root);
    const port = await server.start(0);
    let html;
    try {
        html = (await get(port, '/')).body;
    } finally {
        server.stop();
    }
    const script = /<script>([\s\S]*)<\/script>/.exec(html)[1];

    const run = ({ embedded }) => {
        const posted = [];
        const listeners = {};
        const win = {};
        win.window = win;
        win.parent = embedded ? { postMessage: (m) => posted.push(m) } : win;
        win.postMessage = (m) => posted.push(m);
        win.addEventListener = () => {};
        win.location = { origin: 'http://127.0.0.1:5000', href: 'http://127.0.0.1:5000/a/b.html', pathname: '/a/b.html', hash: '' };
        win.document = { addEventListener: (type, fn) => (listeners[type] = fn), createElement: () => ({ style: {} }), body: { appendChild() {} } };
        win.EventSource = class { addEventListener() {} };
        win.URL = URL;
        vm.runInNewContext(script, win);
        const click = (href, extra = {}) => {
            const event = { target: { tagName: 'A', href, parentNode: null }, button: 0, defaultPrevented: false, prevented: false,
                preventDefault() { this.prevented = true; }, ...extra };
            listeners.click(event);
            return event;
        };
        return { posted, click };
    };

    const page = run({ embedded: true });
    const external = page.click('https://docs.nordicsemi.com/bundle/ncs-3.4.2/page/kconfig/index.html#!CONFIG_X');
    assert.equal(external.prevented, true);
    assert.deepEqual(JSON.parse(JSON.stringify(page.posted.at(-1))), {
        source: 'ncs-matter-docs',
        type: 'external',
        href: 'https://docs.nordicsemi.com/bundle/ncs-3.4.2/page/kconfig/index.html#!CONFIG_X',
    });
    const before = page.posted.length;
    assert.equal(page.click('http://127.0.0.1:5000/c.html#x').prevented, false);
    assert.equal(page.click('javascript:void(0)').prevented, false);
    assert.equal(page.click('https://example.com/', { button: 1 }).prevented, false);
    assert.equal(page.click('https://example.com/', { defaultPrevented: true }).prevented, false);
    assert.equal(page.posted.length, before);

    const child = { tagName: 'SPAN', parentNode: { tagName: 'A', href: 'https://example.com/x', parentNode: null } };
    assert.equal(page.click('', { target: child }).prevented, true);

    const standalone = run({ embedded: false });
    assert.equal(standalone.click('https://example.com/').prevented, false);
});

test('projects: workspace, chosen and sibling folders, active project and Makefile build dir', () => {
    const { findProjects, pickActive, readMakefileBuildDir } = require('../src/core/projects');
    const parent = tmpDir();
    const make = (name, makefile) => {
        write(path.join(parent, name, 'docs', 'conf.py'));
        if (makefile) {
            write(path.join(parent, name, 'docs', 'Makefile'), makefile);
        }
    };
    make('ncs-matter', 'SOURCEDIR     = .\nBUILDDIR      = _build_sphinx\n');
    make('ncs-door-lock-app', 'SPHINXBUILD ?= sphinx-build\nBUILDDIR      = build\n');
    make('ncs-zigbee');
    write(path.join(parent, 'not-a-project', 'README.md'));
    write(path.join(parent, '.hidden', 'docs', 'conf.py'));
    const outside = tmpDir();
    write(path.join(outside, 'docs', 'conf.py'));

    const projects = findProjects({
        workspaceRoots: [path.join(parent, 'ncs-matter')],
        chosenRoots: [outside, path.join(outside, 'missing')],
        docsSetting: 'docs',
    });
    assert.deepEqual(
        projects.map((p) => [p.name === path.basename(outside) ? 'outside' : p.name, p.origin]),
        [
            ['ncs-matter', 'workspace'],
            ['outside', 'chosen'],
            ['ncs-door-lock-app', 'sibling'],
            ['ncs-zigbee', 'sibling'],
        ],
    );
    assert.equal(projects[0].docsDir, path.join(parent, 'ncs-matter', 'docs'));

    assert.equal(pickActive(projects, path.join(parent, 'ncs-zigbee')).name, 'ncs-zigbee');
    assert.equal(pickActive(projects, '/gone').name, 'ncs-matter');
    assert.equal(pickActive(projects.filter((p) => p.origin === 'chosen'), undefined).origin, 'chosen');
    assert.equal(pickActive(projects.filter((p) => p.origin === 'sibling'), undefined), null);

    assert.equal(readMakefileBuildDir(path.join(parent, 'ncs-matter', 'docs')), '_build_sphinx');
    assert.equal(readMakefileBuildDir(path.join(parent, 'ncs-door-lock-app', 'docs')), 'build');
    assert.equal(readMakefileBuildDir(path.join(parent, 'ncs-zigbee', 'docs')), null);
});

test('controller: reset drops pending changes and ignores the result of a running build', async () => {
    const { docs, runner, controller } = makeController();
    runner.autoFinish = false;
    controller.recordChange(path.join(docs, 'index.rst'), 'changed');
    const finishedEvents = [];
    controller.on('finished', (r) => finishedEvents.push(r));
    controller.build('incremental');
    await sleep(20);
    assert.equal(controller.state, 'building');

    controller.reset();
    assert.equal(controller.state, 'idle');
    assert.equal(controller.pending.size, 0);
    assert.equal(controller.lastResult, null);

    runner.pendingResolvers.splice(0).forEach((r) => r());
    await sleep(20);
    assert.equal(finishedEvents.length, 0, 'the old build must not report into the new project');
    assert.equal(controller.lastResult, null);
    assert.equal(controller.state, 'idle');

    runner.autoFinish = true;
    await controller.build('incremental');
    assert.equal(controller.lastResult.ok, true);
});

test('managed environment: location, requirements, staleness and creation', async () => {
    const { envDirFor, requirementsFile, isReady, isStale, createEnvironment, readMarker } = require('../src/core/managedEnv');
    const { BuildRunner } = require('../src/core/buildRunner');
    const storage = tmpDir();
    const repoA = path.join(tmpDir(), 'ncs-zigbee');
    const repoB = path.join(tmpDir(), 'ncs-zigbee');

    const dirA = envDirFor(storage, repoA);
    assert.ok(dirA.startsWith(path.join(storage, 'envs', 'ncs-zigbee-')));
    assert.equal(dirA, envDirFor(storage, repoA), 'stable');
    assert.notEqual(dirA, envDirFor(storage, repoB), 'same folder name, different path');

    const docs = path.join(repoA, 'docs');
    write(path.join(docs, 'requirements.txt'), 'sphinx\n');
    assert.equal(requirementsFile(docs), path.join(docs, 'requirements.txt'));
    write(path.join(docs, 'requirements-doc.txt'), 'sphinx\nbreathe\n');
    assert.equal(requirementsFile(docs), path.join(docs, 'requirements-doc.txt'), 'requirements-doc.txt wins');
    assert.equal(requirementsFile(path.join(repoA, 'nothing')), null);

    // a fake "python" that creates a venv layout and pretends to install Sphinx
    const fake = path.join(storage, 'fake-python');
    fs.writeFileSync(
        fake,
        `#!/bin/sh
case "$1 $2" in
  "-m venv") mkdir -p "$3/bin"; cp "$0" "$3/bin/python"; echo "venv $3";;
  "-m pip") mkdir -p "$(dirname "$0")"; printf '#!/bin/sh\\n' > "$(dirname "$0")/sphinx-build"; chmod +x "$(dirname "$0")/sphinx-build"; echo "pip $*";;
esac
`,
        { mode: 0o755 },
    );
    const runner = new BuildRunner();
    const lines = [];
    const args = { storageRoot: storage, dir: dirA, docsDir: docs, basePython: fake, recreate: false, runner, log: (l) => lines.push(l) };

    assert.equal(isReady(dirA), false);
    const created = await createEnvironment(args);
    assert.equal(created.ok, true, JSON.stringify(created));
    assert.equal(isReady(dirA), true);
    assert.equal(isStale(dirA, docs), false);
    assert.ok(lines.some((l) => l.startsWith('$ ') && l.includes('-m venv')));
    assert.ok(lines.some((l) => l.includes('pip install -r') && l.includes('requirements-doc.txt')));
    assert.equal(readMarker(dirA).requirements, path.join(docs, 'requirements-doc.txt'));

    fs.appendFileSync(path.join(docs, 'requirements-doc.txt'), 'sphinx-tabs\n');
    assert.equal(isStale(dirA, docs), true, 'changed requirements are detected');

    lines.length = 0;
    fs.writeFileSync(path.join(dirA, 'leftover'), 'x');
    await createEnvironment({ ...args, recreate: true });
    assert.ok(!fs.existsSync(path.join(dirA, 'leftover')), 'reload starts from a clean directory');
    assert.equal(isStale(dirA, docs), false);

    assert.deepEqual(await createEnvironment({ ...args, docsDir: path.join(repoA, 'nothing') }), { ok: false, reason: 'no-requirements' });
    assert.deepEqual(
        await createEnvironment({ ...args, recreate: true, basePython: path.join(storage, 'missing-python') }),
        { ok: false, reason: 'python-missing' },
    );
    fs.writeFileSync(path.join(storage, 'broken-python'), '#!/bin/sh\nexit 3\n', { mode: 0o755 });
    assert.deepEqual(
        await createEnvironment({ ...args, recreate: true, basePython: path.join(storage, 'broken-python') }),
        { ok: false, reason: 'venv-failed', code: 3 },
    );
});

test('environment lookup: managed environment comes after explicit settings and before the others', () => {
    const root = tmpDir();
    const docs = path.join(root, 'docs');
    fs.mkdirSync(docs);
    const managed = path.join(root, 'managed');
    write(path.join(managed, 'bin', 'sphinx-build'));
    write(path.join(docs, '.venv', 'bin', 'sphinx-build'));
    const base = { sphinxBuildPath: '', pythonPath: '', docsDir: docs, repoRoot: root, platform: 'linux', envPath: '', managedEnvDir: managed };

    const resolved = resolveSphinxCommand(base);
    assert.equal(resolved.command, path.join(managed, 'bin', 'sphinx-build'));
    assert.match(resolved.source, /^managed environment/);
    assert.equal(resolved.found, true);
    assert.equal(resolveSphinxCommand({ ...base, pythonPath: '/py' }).command, '/py');
    assert.equal(resolveSphinxCommand({ ...base, managedEnvDir: path.join(root, 'absent') }).command, path.join(docs, '.venv', 'bin', 'sphinx-build'));
    assert.equal(resolveSphinxCommand({ ...base, managedEnvDir: path.join(root, 'absent'), docsDir: root, repoRoot: path.join(root, 'x') }).found, false);
});

test('controller: builds requested while on hold run once after release', async () => {
    const { docs, runner, controller } = makeController();
    controller.hold = true;
    controller.recordChange(path.join(docs, 'index.rst'), 'changed');
    await controller.build('incremental');
    await controller.build('full', { manual: true });
    await controller.build('incremental');
    assert.equal(runner.runs.length, 0);
    assert.equal(controller.heldMode, 'full');

    const finished = new Promise((r) => controller.once('finished', r));
    controller.release();
    const result = await finished;
    assert.equal(controller.hold, false);
    assert.equal(result.mode, 'full');
    assert.equal(result.manual, true);
    assert.equal(runner.runs.length, 1);
    assert.equal(controller.release(), undefined, 'nothing held, nothing runs');
});
