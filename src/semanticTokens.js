'use strict';

const vscode = require('vscode');
const { findHeadings, MAX_LEVEL } = require('./core/headings');

const TOKEN_TYPES = Array.from({ length: MAX_LEVEL }, (_, i) => `rstHeading${i + 1}`);
const LEGEND = new vscode.SemanticTokensLegend(TOKEN_TYPES, []);

/** Colors section titles by level; TextMate grammars cannot look at the next line. */
class HeadingTokens {
    provideDocumentSemanticTokens(document) {
        const builder = new vscode.SemanticTokensBuilder(LEGEND);
        const lines = [];
        for (let i = 0; i < document.lineCount; i++) {
            lines.push(document.lineAt(i).text);
        }
        for (const h of findHeadings(lines)) {
            builder.push(h.line, 0, h.length, h.level - 1, 0);
        }
        return builder.build();
    }
}

/** @param {vscode.ExtensionContext} context */
function registerHeadingTokens(context) {
    context.subscriptions.push(
        vscode.languages.registerDocumentSemanticTokensProvider({ language: 'restructuredtext' }, new HeadingTokens(), LEGEND),
    );
}

module.exports = { registerHeadingTokens };
