'use strict';

// Builds <repository name>-<version>.vsix. The file name is independent of the
// extension id ("name" in package.json), so renaming the file does not make
// VS Code treat the extension as a different one.

const path = require('path');
const { spawnSync } = require('child_process');
const pkg = require('../package.json');

const root = path.resolve(__dirname, '..');
const repository = path.basename(pkg.repository.url, '.git');
const out = `${repository}-${pkg.version}.vsix`;

const vsce = path.join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'vsce.cmd' : 'vsce');
const result = spawnSync(vsce, ['package', '--out', out], { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
if (result.status !== 0) {
    process.exit(result.status ?? 1);
}
console.log(`\nBuilt ${out}`);
