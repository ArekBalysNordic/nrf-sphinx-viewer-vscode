'use strict';

const ADORNMENT = /^([!-/:-@[-`{-~])\1{2,}[ \t]*$/;
const MAX_LEVEL = 5;

/**
 * Finds section titles in reStructuredText. A title is a line at column 0 with
 * an underline, or with an overline and an underline of the same character.
 * The level follows the order in which the adornment styles first appear, as
 * in docutils.
 *
 * @param {string[]} lines
 * @returns {{line: number, length: number, level: number}[]} level is 1..5
 */
function findHeadings(lines) {
    const styles = [];
    const headings = [];
    const levelOf = (style) => {
        let idx = styles.indexOf(style);
        if (idx < 0) {
            styles.push(style);
            idx = styles.length - 1;
        }
        return Math.min(idx + 1, MAX_LEVEL);
    };
    const isTitle = (text) => text !== undefined && /^\S/.test(text) && !ADORNMENT.test(text) && !/^\.\.(\s|$)/.test(text);

    for (let i = 0; i < lines.length; i++) {
        const over = ADORNMENT.exec(lines[i]);
        if (over && isTitle(lines[i + 1])) {
            const under = ADORNMENT.exec(lines[i + 2] ?? '');
            if (under && under[1] === over[1]) {
                headings.push({ line: i + 1, length: lines[i + 1].trimEnd().length, level: levelOf('o' + over[1]) });
                i += 2;
                continue;
            }
        }
        if (isTitle(lines[i])) {
            const under = ADORNMENT.exec(lines[i + 1] ?? '');
            if (under) {
                headings.push({ line: i, length: lines[i].trimEnd().length, level: levelOf('u' + under[1]) });
                i += 1;
            }
        }
    }
    return headings;
}

module.exports = { findHeadings, MAX_LEVEL };
