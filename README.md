# nRF Connect Add-on Docs Viewer

VS Code extension (**nRF Connect Add-on Docs Viewer**, repository `nrf-sphinx-viewer-vscode`) that
builds the Sphinx documentation of nRF Connect SDK add-ons such as
[ncs-matter](https://github.com/nrfconnect/ncs-matter) and ncs-zigbee, shows it
in a live preview tab and rebuilds it when source files change. It works with
any Sphinx project that has a `docs/conf.py`. It also provides syntax
highlighting for `.rst` files.

Works in VS Code 1.85 or newer and in editors built on it, such as Cursor.

## Features

- Switch between add-ons (`ncs-matter`, `ncs-zigbee`, ...) with one command.
- Preview tab with live reload, also available in the default browser.
- Auto-rebuild on file changes, or manual **Rebuild changes** when it is off.
- **Full rebuild** button (clean output, re-read all sources).
- Switches the preview to the page of the file you edit.
- Opens the source file of a page when you follow a link in the preview.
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

### Python environment

The extension runs Sphinx, so the documentation requirements
(`docs/requirements-doc.txt` of your project) must be installed. Run **nRF Add-on Docs:
Set Up Python Environment** to create `docs/.venv`, or point the extension
to your own environment (see [Python environment](#python-environment-lookup)).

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
`ncs-door-lock-app`), unless `ncsMatterDocs.buildDir` is set. Python
environments are looked up per project, so run **Set Up Python Environment**
once for every add-on that has no environment yet.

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

### Python environment lookup

The Sphinx command is chosen in this order:

1. `ncsMatterDocs.sphinxBuildPath`
2. `ncsMatterDocs.pythonPath` (runs `python -m sphinx`)
3. The active virtual environment (`VIRTUAL_ENV`, set when VS Code is started from an activated shell)
4. `.venv` or `venv` in `docs/`, the workspace folder, or its parent folder
5. `sphinx-build` on `PATH`
6. `python.defaultInterpreterPath` of the Python extension, as `python -m sphinx`
7. `python3 -m sphinx`

The output channel prints the command that was used.

If a build fails because Sphinx or one of its extensions (for example
`sphinx_ncs_theme`) is not installed, the error message names the missing
module and the command that was used. **Set Up Environment** runs
`python3 -m venv .venv` and `pip install -r requirements-doc.txt` in `docs/` as
a VS Code task and starts a full rebuild when it succeeds. Every failed build
that you start yourself (button or command) shows its error; automatic rebuilds
show only the first failure until a build succeeds.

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
