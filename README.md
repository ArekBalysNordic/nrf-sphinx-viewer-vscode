# nRF Connect Add-on Docs Viewer

VS Code extension **nRF Connect Add-on Docs Viewer** builds the Sphinx documentation of nRF Connect SDK add-ons such as
It works with any Sphinx project that has a `docs/conf.py`. It also provides syntax highlighting for `.rst` files.

Works in VS Code 1.85 or newer and in editors built on it, such as Cursor.

## Features

- Switch between nRF Connect add-ons with one button.
- Preview tab with live reload, also available in the default browser.
- Auto-rebuild on file changes, or manual **Rebuild changes** when it is off.
- **Full rebuild** button (clean output, re-read all sources).
- Switches the preview to the page of the file you edit.
- Opens the source file of a page when you follow a link in the preview.
- Installs and reuses a Python environment per add-on in the editor's extension storage, with a reload button.
- Sphinx warnings and errors in the Problems panel.
- reStructuredText highlighting with colors per construct and per heading level.

## Install

### From a `.vsix` file

Get `nrf-sphinx-viewer-vscode-<version>.vsix` from the
[releases](https://github.com/ArekBalysNordic/nrf-sphinx-viewer-vscode/releases)
or [build it yourself](#build-the-extension), then install it in VS Code or
Cursor with one of these methods:

- **Drag and drop:** open the Extensions view (`Ctrl+Shift+X`) and drag the
  `.vsix` file from your file manager into the Extensions panel.
- **Menu:** in the Extensions view choose `…` and **Install from VSIX…**, then
  select the file.
- **Command line:**

  ```bash
  code --install-extension nrf-sphinx-viewer-vscode-0.1.0.vsix      # VS Code
  cursor --install-extension nrf-sphinx-viewer-vscode-0.1.0.vsix    # Cursor
  ```

Reload the window afterwards.

A new icon appears on the left sidebar and you can pin it.

### Python environment

The extension runs Sphinx, which needs the documentation requirements of the
project. You do not have to set anything up: when a project is selected and no
Sphinx installation is found, the extension creates a Python environment for it
and installs `docs/requirements-doc.txt` (or `docs/requirements.txt`). See
[Python environment](#python-environment).

## Build the extension

Requires Node.js 18 or newer.

```bash
npm ci               # installs @vscode/vsce, the packaging tool
npm test             # unit tests, no VS Code needed
npm run package      # creates nrf-sphinx-viewer-vscode-<version>.vsix
```

Share the resulting `.vsix` file. The recipient can drag it into the Extensions view or install it as described above.
`npm run package:install` builds the file and installs it into VS Code; use `npm run package:install -- cursor` for Cursor.

To publish a release, push a tag such as `v0.1.0`. The
[workflow](.github/workflows/build.yml) runs the tests, builds the `.vsix` and
attaches it to a GitHub release. Pushes and pull requests build the file as a
workflow artifact. Remember to increase `version` in `package.json` first.

## Development

Open this folder in VS Code and press `F5` (**Run Extension**). In the new
window open a folder that contains `docs/conf.py`.

| Path | Content |
| --- | --- |
| `extension.js` | Activation, commands, wiring of the parts below |
| `src/core/` | Logic without a `vscode` dependency: build controller, process runner, preview server, include index, file classification |
| `src/*.js` | VS Code UI: settings, status bar, sidebar tree, preview panel, semantic tokens |
| `syntaxes/`, `language-configuration.json` | reStructuredText grammar and editor behavior |
| `test/` | `node --test` suites; `extension.test.js` loads the extension against a fake `vscode` API |

## Switching between add-ons

One window can show the documentation of any add-on. Run **nRF Add-on Docs:
Select Project (Add-on)**, or use the root-folder icon in the sidebar view, the
**Project** button of the preview toolbar, or the status bar menu. The list
contains:

- the workspace folders that have a `docs/conf.py`,
- the folders next to them with a `docs/conf.py` (for example `ncs-zigbee`,
  `ncs-knx-iot` and `ncs-door-lock-app` next to `ncs-matter`),
- **Browse for another folder...**, whose choice is remembered for the workspace.

After you choose a project the extension watches only that project, opens its
preview and runs an incremental build to catch up with changes made while it
was not watched. The choice is remembered per workspace. The build directory
comes from `BUILDDIR` in the project's `docs/Makefile` (for example `build` in
`ncs-door-lock-app`), unless `ncsMatterDocs.buildDir` is set. Every project
has its own Python environment, which is installed when the project is first
selected.

## Use

| Action | Where |
| --- | --- |
| Open the preview | Editor title button on `.rst` files, activity bar view, status bar menu, or command `nRF Add-on Docs: Open Preview` |
| **Rebuild Changes** (incremental) | Preview toolbar, activity bar view, status bar (`Rebuild (N)`, shown when auto-rebuild is off), command palette |
| **Full Rebuild** (clean, re-read everything) | Preview toolbar, activity bar view, status bar `$(refresh)`, command palette |
| Auto-rebuild on/off | Checkbox in the preview toolbar, eye icon in the activity bar view, setting `ncsMatterDocs.autoRebuild` |

The activity bar view (book icon) lists the files changed since the last
successful build. Build output goes to the `nRF Connect Add-on Docs Viewer` output channel.

### How rebuilding works

- File changes on disk (saves, `git checkout`, external edits) are collected.
  With auto-rebuild on, a build starts `ncsMatterDocs.autoRebuildDelay` ms after
  the last change. With it off, the changes stay pending until you press
  **Rebuild Changes**.
- An incremental build runs `sphinx-build` with the same build directory as
  `make html`, so Sphinx re-reads only changed sources and everything that
  includes them (a typical one-file change takes about two seconds).
- Sphinx does not know about files that the project's own extensions read, such
  as `sample.yaml` and `Kconfig`. When one of them changes, the extension bumps
  the modification time of the sibling `README.rst` so that Sphinx re-reads it.
- Changes to Sphinx extensions (`docs/_extensions`), `west.yml`, or unknown file
  types inside `docs/` (`.py`, `.yaml`, `.json`) upgrade the next rebuild to a
  full one.
- A full rebuild deletes the HTML output and the doctrees, then runs
  `sphinx-build -E -a`. It can also run Doxygen first
  (`ncsMatterDocs.runDoxygenOnFullRebuild`).
- After a rebuild the preview reloads. If the changed file belongs to another
  page than the one displayed, the preview switches to that page
  (`ncsMatterDocs.showChangedPage`). Sources that live outside `docs/`, such as
  sample READMEs, are mapped to their pages by following `.. include::`
  directives.
- Switching to a source file in the editor shows its page
  (`ncsMatterDocs.previewFollowsEditor`).
- Following a link in the preview opens the source file of the new page in the
  editor, without taking focus from the preview
  (`ncsMatterDocs.openSourceOnNavigate`). Pages that the extension showed by
  itself, anchors and reloads do not open files.

Links to other sites, for example `:kconfig:option:` links to
docs.nordicsemi.com, cannot be shown inside the preview frame. They open in
your default browser instead (only `http`, `https` and `mailto` links).

The preview is served from `127.0.0.1` only.

## Python environment

Each project gets its own virtual environment in the extension storage folder
that the editor keeps for this extension (`globalStorage`), for example
`~/.config/Cursor/User/globalStorage/<extension id>/envs/<project>-<hash>` in
Cursor and `~/.config/Code/User/globalStorage/...` in VS Code. Nothing is
written into the project folder.

- **Selecting a project** installs the environment if it does not exist and no
  Sphinx is found by the lookup below. An existing environment is reused.
  The progress is shown in a notification and in the output channel, and builds
  that are requested meanwhile start when the installation ends.
- **Reload Environment** (button in the preview toolbar, icon in the sidebar
  view, command palette) deletes the environment and installs it again. Use it
  after changing `requirements-doc.txt`; the extension also offers it when it
  notices that the file changed since the installation.
- **Set Up Python Environment** installs the environment on demand when
  `autoSetupEnvironment` is off.
- Settings: `ncsMatterDocs.autoSetupEnvironment` (default on),
  `ncsMatterDocs.basePython` (interpreter used to create the environment,
  default `python3`).

The Sphinx command is chosen in this order:

1. `ncsMatterDocs.sphinxBuildPath`
2. `ncsMatterDocs.pythonPath` (runs `python -m sphinx`)
3. The environment managed by the extension
4. The active virtual environment (`VIRTUAL_ENV`, set when the editor is started from an activated shell)
5. `.venv` or `venv` in `docs/`, the project folder, or its parent folder
6. `sphinx-build` on `PATH`
7. `python.defaultInterpreterPath` of the Python extension, as `python -m sphinx`
8. `python3 -m sphinx`

If something from 1 to 6 is found, no environment is installed automatically. The
output channel prints the command that was used.

If a build fails because Sphinx or one of its extensions (for example
`sphinx_ncs_theme`) is not installed, the error message names the missing
module and the command that was used, and offers **Set Up Environment**. Every
failed build that you start yourself (button or command) shows its error;
automatic rebuilds show only the first failure until a build succeeds.

## Syntax highlighting for `.rst`

The extension registers the `restructuredtext` language with its own grammar
and default colors, applied to `.rst` files only:

- directives (`.. note::`), roles (`:ref:`, `:kconfig:option:`), inline
  literals, bold/italic, links, substitutions, targets, fields and options
  each get their own color;
- `.. code-block:: c|cpp|python|bash|yaml|json|cmake|...` bodies are highlighted
  as that language;
- section titles are colored by level (the first underline style in the file is
  level 1, and so on) through semantic highlighting, which the extension turns
  on for `.rst` files;
- the include files `docs/includes/**/*.txt`, `docs/links.txt` and
  `docs/shortcuts.txt` are treated as reStructuredText.

To change a color, add a rule to your own settings, for example:

```json
"[restructuredtext]": {
  "editor.tokenColorCustomizations": {
    "textMateRules": [{ "scope": "keyword.control.directive.rst", "settings": { "foreground": "#ff8800" } }]
  },
  "editor.semanticTokenColorCustomizations": { "rules": { "rstHeading1": "#ff8800" } }
}
```

If another reStructuredText extension is installed, both grammars compete for
the same language id; disable one of them.

## Settings

All settings are under `ncsMatterDocs.*`; see the Settings UI for descriptions.
The most useful ones:

| Setting | Default | Purpose |
| --- | --- | --- |
| `autoRebuild` | `true` | Rebuild automatically on changes |
| `autoRebuildDelay` | `1000` | Debounce in ms |
| `watchPatterns` | docs, sample READMEs, `sample.yaml`, `Kconfig`, `west.yml` | What marks the docs as outdated |
| `fullRebuildTriggers` | `west.yml`, `docs/_extensions/**` | Changes that require a full rebuild |
| `extraArgs` | `[]` | For example `["-W", "--keep-going"]` |
| `jobs` | `auto` | `sphinx-build -j` |

Recommended workspace setting, so VS Code does not watch the generated HTML:

```json
"files.watcherExclude": { "**/_build_*/**": true }
```

## License

Apache License 2.0, see [LICENSE](LICENSE).
