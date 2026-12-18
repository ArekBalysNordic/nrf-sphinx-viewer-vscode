'use strict';

// Installs the .vsix built by `npm run package` into VS Code (or the editor
// given as the first argument, for example `cursor`).

const path = require('path');
const { spawnSync } = require('child_process');
const pkg = require('../package.json');

const editor = process.argv[2] ?? 'code';
const repository = path.basename(pkg.repository.url, '.git');
const file = path.resolve(__dirname, '..', `${repository}-${pkg.version}.vsix`);
const result = spawnSync(editor, ['--install-extension', file], { stdio: 'inherit', shell: process.platform === 'win32' });
process.exit(result.status ?? 1);
