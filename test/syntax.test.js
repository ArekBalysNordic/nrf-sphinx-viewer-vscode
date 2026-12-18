'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { findHeadings } = require('../src/core/headings');
const pkg = require('../package.json');

const root = path.resolve(__dirname, '..');

test('headings: underline, overline and level by first appearance', () => {
    const text = [
        '.. _label:',
        '',
        'Title',
        '#####',
        '',
        'Section',
        '*******',
        '',
        '=====',
        'Over',
        '=====',
        '',
        'Back to section',
        '***************',
        '',
        'Title two',
        '#########',
    ];
    assert.deepEqual(findHeadings(text), [
        { line: 2, length: 5, level: 1 },
        { line: 5, length: 7, level: 2 },
        { line: 9, length: 4, level: 3 },
        { line: 12, length: 15, level: 2 },
        { line: 15, length: 9, level: 1 },
    ]);
});

test('headings: ignores tables, comments, indented text and transitions', () => {
    const text = [
        '=====  =====',
        'a      b',
        '=====  =====',
        '',
        '.. note::',
        '----',
        '',
        '   indented',
        '   --------',
        '',
        '----',
        '',
        'Text only',
    ];
    assert.deepEqual(findHeadings(text), []);
});

test('manifest: contributed files exist and the grammar is valid JSON', () => {
    const { languages, grammars, semanticTokenTypes, semanticTokenScopes } = pkg.contributes;
    assert.equal(languages[0].id, 'restructuredtext');
    assert.ok(fs.existsSync(path.join(root, languages[0].configuration)));
    JSON.parse(fs.readFileSync(path.join(root, languages[0].configuration), 'utf8'));
    const grammar = JSON.parse(fs.readFileSync(path.join(root, grammars[0].path), 'utf8'));
    assert.equal(grammar.scopeName, grammars[0].scopeName);
    for (const rule of grammar.patterns.filter((p) => p.include)) {
        assert.ok(grammar.repository[rule.include.slice(1)], `missing rule ${rule.include}`);
    }
    const ids = semanticTokenTypes.map((t) => t.id);
    assert.deepEqual(Object.keys(semanticTokenScopes[0].scopes), ids);
    const rules = pkg.contributes.configurationDefaults['[restructuredtext]']['editor.semanticTokenColorCustomizations'].rules;
    assert.deepEqual(Object.keys(rules), ids);
});
