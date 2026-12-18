'use strict';

/**
 * Converts a VS Code style glob (`**`, `*`, `?`, `{a,b}`) to a RegExp that is
 * matched against POSIX relative paths.
 * @param {string} glob
 * @returns {RegExp}
 */
function globToRegExp(glob) {
    let re = '';
    let braceDepth = 0;
    for (let i = 0; i < glob.length; i++) {
        const c = glob[i];
        if (c === '*') {
            if (glob[i + 1] === '*') {
                i++;
                if (glob[i + 1] === '/') {
                    i++;
                    re += '(?:.*/)?';
                } else {
                    re += '.*';
                }
            } else {
                re += '[^/]*';
            }
        } else if (c === '?') {
            re += '[^/]';
        } else if (c === '{') {
            braceDepth++;
            re += '(?:';
        } else if (c === '}' && braceDepth > 0) {
            braceDepth--;
            re += ')';
        } else if (c === ',' && braceDepth > 0) {
            re += '|';
        } else if ('\\^$.|+()[]{}'.includes(c)) {
            re += '\\' + c;
        } else {
            re += c;
        }
    }
    return new RegExp('^' + re + '$');
}

module.exports = { globToRegExp };
