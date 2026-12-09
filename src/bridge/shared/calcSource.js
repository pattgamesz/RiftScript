// Source helpers for rebuilding a game component method at runtime.
//
// The game client is a webpack bundle. Its skill-page component methods
// (calcEstimates, calcSurvival, …) are not exported, but webpack keeps every
// module factory in `require.m`, and a factory's toString() is the minified
// source. From that source we:
//   1. find the method definition by name (`calcEstimates(t,o,a){`),
//   2. slice its body with a brace matcher that understands strings,
//      template literals, regex literals and comments,
//   3. list the identifiers the body reads but does not declare,
//   4. map each of them to a module-level require alias of that module
//      (`$=v(9471)` style; the require parameter name is read from the
//      factory's own parameter list, nothing is hard-coded),
// so the method can be rebuilt with `new Function(alias…, body)`.
//
// Pure and dependency-free: used by the page-world bridge and by the node
// tests. Nothing here knows a module id or a minified name.

const KEYWORDS = new Set([
    'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default', 'delete', 'do', 'else', 'export',
    'extends', 'false', 'finally', 'for', 'function', 'if', 'import', 'in', 'instanceof', 'let', 'new', 'null', 'of',
    'return', 'super', 'switch', 'this', 'throw', 'true', 'try', 'typeof', 'var', 'void', 'while', 'with', 'yield',
    'async', 'await', 'static', 'get', 'set', 'undefined', 'arguments', 'NaN', 'Infinity',
]);

// Globals a game formula may use. Anything else that is not declared in the
// body and not a module alias makes discovery fail (rather than silently
// binding to some page global).
export const KNOWN_GLOBALS = new Set([
    'Object', 'Math', 'Number', 'String', 'Boolean', 'Array', 'JSON', 'Date', 'isNaN', 'isFinite', 'parseInt',
    'parseFloat', 'Symbol', 'Map', 'Set', 'WeakMap', 'WeakSet', 'Error', 'TypeError', 'RangeError', 'Promise',
    'Reflect', 'BigInt', 'Float64Array', 'Float32Array', 'Int32Array', 'Uint32Array', 'Uint8Array', 'Int8Array',
    'Uint16Array', 'Int16Array',
]);

// Keywords after which a `/` starts a regex literal, not a division.
const REGEX_AFTER_WORD = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await']);

const isIdStart = c => /[A-Za-z_$]/.test(c);
const isIdChar = c => /[\w$]/.test(c);

// Tokenizes `src` from `start`. Stops after the `}` that closes the `{` at
// `start` when `untilClose` is set (that index is returned as `end`).
// Tokens: { t: 'id' | 'num' | 'str' | 'tpl' | 're' | 'p', v, i }.
export function tokenize(src, start = 0, untilClose = false) {
    const tokens = [];
    const n = src.length;
    // Brace stack: '{' for code braces, '${' for template substitutions.
    const stack = [];
    let i = start;
    let last = null; // last significant token

    const push = tok => { tokens.push(tok); last = tok; };

    // Scans template text from j (just after '`' or after a substitution's
    // closing '}'); returns the index after the closing '`', or the index
    // after '${' (and pushes the substitution onto the stack).
    const scanTemplate = j => {
        const from = j;
        while (j < n) {
            const c = src[j];
            if (c === '\\') { j += 2; continue; }
            if (c === '`') { push({ t: 'tpl', v: src.slice(from, j), i: from }); return { at: j + 1, open: false }; }
            if (c === '$' && src[j + 1] === '{') {
                push({ t: 'tpl', v: src.slice(from, j), i: from });
                stack.push('${');
                push({ t: 'p', v: '${', i: j });
                return { at: j + 2, open: true };
            }
            j++;
        }
        throw new Error('unterminated template literal');
    };

    const regexAllowed = () => {
        if (!last) return true;
        if (last.t === 'num' || last.t === 'str' || last.t === 'tpl' || last.t === 're') return false;
        if (last.t === 'id') return REGEX_AFTER_WORD.has(last.v);
        return !(last.v === ')' || last.v === ']' || last.v === '}');
    };

    while (i < n) {
        const c = src[i];
        if (c === ' ' || c === '\n' || c === '\t' || c === '\r') { i++; continue; }
        if (c === '/' && src[i + 1] === '/') { const e = src.indexOf('\n', i); i = e < 0 ? n : e + 1; continue; }
        if (c === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); if (e < 0) throw new Error('unterminated comment'); i = e + 2; continue; }
        if (c === '"' || c === "'") {
            let j = i + 1;
            while (j < n && src[j] !== c) { if (src[j] === '\\') j++; j++; }
            if (j >= n) throw new Error('unterminated string');
            push({ t: 'str', v: src.slice(i, j + 1), i });
            i = j + 1;
            continue;
        }
        if (c === '`') { i = scanTemplate(i + 1).at; continue; }
        if (c === '/' && regexAllowed()) {
            let j = i + 1, inClass = false;
            while (j < n) {
                const d = src[j];
                if (d === '\\') { j += 2; continue; }
                if (d === '[') inClass = true;
                else if (d === ']') inClass = false;
                else if (d === '/' && !inClass) break;
                else if (d === '\n') throw new Error('unterminated regex');
                j++;
            }
            j++;
            while (j < n && /[a-z]/i.test(src[j])) j++;
            push({ t: 're', v: src.slice(i, j), i });
            i = j;
            continue;
        }
        if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] || ''))) {
            let j = i + 1;
            while (j < n && (/[\w.]/.test(src[j]) || ((src[j] === '+' || src[j] === '-') && /[eE]/.test(src[j - 1]) && !/^0[xX]/.test(src.slice(i, j))))) j++;
            push({ t: 'num', v: src.slice(i, j), i });
            i = j;
            continue;
        }
        if (isIdStart(c)) {
            let j = i + 1;
            while (j < n && isIdChar(src[j])) j++;
            push({ t: 'id', v: src.slice(i, j), i });
            i = j;
            continue;
        }
        // Punctuation (multi-char operators that matter to us first).
        const three = src.slice(i, i + 3);
        const two = src.slice(i, i + 2);
        let p = c;
        if (three === '...' || three === '===' || three === '!==' || three === '**=' || three === '>>>' || three === '&&=' || three === '||=' || three === '??=') p = three;
        else if (['=>', '?.', '==', '!=', '<=', '>=', '&&', '||', '??', '++', '--', '+=', '-=', '*=', '/=', '%=', '**', '<<', '>>', '&=', '|=', '^='].includes(two)) p = two;
        // `?.` followed by a digit is a ternary with a number (a?.5:1).
        if (p === '?.' && /[0-9]/.test(src[i + 2] || '')) p = '?';
        if (p === '{') stack.push('{');
        if (p === '}') {
            const top = stack.pop();
            if (top === undefined) throw new Error('unbalanced }');
            if (top === '${') {
                push({ t: 'p', v: '}', i });
                i = scanTemplate(i + 1).at;
                continue;
            }
            push({ t: 'p', v: '}', i });
            i++;
            if (untilClose && stack.length === 0) return { tokens, end: i - 1 };
            continue;
        }
        push({ t: 'p', v: p, i });
        i += p.length;
    }
    if (untilClose) throw new Error('no matching }');
    return { tokens, end: n };
}

// Index of the `}` that closes the `{` at `open`.
export function matchBrace(src, open) {
    if (src[open] !== '{') throw new Error('matchBrace: no { at ' + open);
    return tokenize(src, open, true).end;
}

// Method definitions `name(a,b,c){…}` (class or object methods, not call
// sites: those are preceded by `.`). Returns [{ params, body, start, end }].
export function findMethodDefs(src, name) {
    const esc = name.replace(/[$]/g, '\\$');
    const re = new RegExp('(^|[^\\w$.])' + esc + '\\(\\s*([\\w$]+(?:\\s*,\\s*[\\w$]+)*)?\\s*\\)\\s*\\{', 'g');
    const out = [];
    let m;
    while ((m = re.exec(src))) {
        const open = m.index + m[0].length - 1;
        let close;
        try { close = matchBrace(src, open); } catch (e) { continue; }
        out.push({
            name,
            params: m[2] ? m[2].split(',').map(x => x.trim()) : [],
            body: src.slice(open + 1, close),
            start: m.index + m[1].length,
            end: close + 1,
        });
        re.lastIndex = close + 1;
    }
    return out;
}

// Parameter names of a module factory (`(e,t,n)=>{…}` or `function(e,t,n){…}`).
export function parseFactoryParams(src) {
    const m = /^\s*(?:function\s*[\w$]*\s*)?\(\s*([\w$]+(?:\s*,\s*[\w$]+)*)?\s*\)\s*(?:=>)?\s*\{/.exec(src);
    return m && m[1] ? m[1].split(',').map(s => s.trim()) : null;
}

// Module-level aliases `X=req(1234)` in a factory. Names bound to more than
// one id are left out (they are ambiguous, so not safe to bind).
export function parseRequireAliases(src, requireName) {
    if (!requireName) return {};
    const esc = requireName.replace(/[$]/g, '\\$');
    const re = new RegExp('(?:^|[^\\w$.])([\\w$]+)\\s*=\\s*' + esc + '\\((\\d+)\\)', 'g');
    const seen = {};
    let m;
    while ((m = re.exec(src))) {
        const [, alias, id] = m;
        if (!(alias in seen)) seen[alias] = id;
        else if (seen[alias] !== id) seen[alias] = null;
    }
    const out = {};
    for (const [k, v] of Object.entries(seen)) if (v !== null) out[k] = v;
    return out;
}

// Collects identifiers in a destructuring pattern / parameter list starting at
// tokens[k]; returns the index after the pattern. Declared names go to `into`.
function readPattern(tokens, k, into) {
    const tok = tokens[k];
    if (!tok) return k;
    if (tok.t === 'id') { into.add(tok.v); return k + 1; }
    if (tok.v === '...') return readPattern(tokens, k + 1, into);
    if (tok.v !== '{' && tok.v !== '[') return k + 1;
    const close = tok.v === '{' ? '}' : ']';
    const isObj = tok.v === '{';
    k++;
    while (k < tokens.length && tokens[k].v !== close) {
        if (tokens[k].v === ',') { k++; continue; }
        if (isObj) {
            // key[:pattern][=default] | ...rest | [computed]:pattern
            if (tokens[k].v === '...') { k = readPattern(tokens, k + 1, into); continue; }
            let keyTok = tokens[k];
            if (keyTok.v === '[') { k = skipBalanced(tokens, k); keyTok = null; } else k++;
            if (tokens[k] && tokens[k].v === ':') k = readPattern(tokens, k + 1, into);
            else if (keyTok && keyTok.t === 'id') into.add(keyTok.v);
        } else {
            k = readPattern(tokens, k, into);
        }
        if (tokens[k] && tokens[k].v === '=') k = skipExpression(tokens, k + 1);
    }
    return k + 1;
}

// Skips a balanced (...) / [...] / {...} group starting at tokens[k].
function skipBalanced(tokens, k) {
    let depth = 0;
    for (; k < tokens.length; k++) {
        const v = tokens[k].v;
        if (tokens[k].t !== 'p') continue;
        if (v === '(' || v === '[' || v === '{' || v === '${') depth++;
        else if (v === ')' || v === ']' || v === '}') { depth--; if (depth === 0) return k + 1; }
    }
    return k;
}

// Skips an initializer until a `,` / `;` at depth 0 or a closer that ends the
// enclosing group; returns the index of that stopping token.
function skipExpression(tokens, k) {
    let depth = 0;
    for (; k < tokens.length; k++) {
        const tok = tokens[k];
        if (tok.t !== 'p') {
            if (depth === 0 && tok.t === 'id' && (tok.v === 'of' || tok.v === 'in')) return k;
            continue;
        }
        const v = tok.v;
        if (v === '(' || v === '[' || v === '{' || v === '${') depth++;
        else if (v === ')' || v === ']' || v === '}') { if (depth === 0) return k; depth--; }
        else if (depth === 0 && (v === ',' || v === ';')) return k;
    }
    return k;
}

// Analyses a method body: identifiers it reads but does not declare, member
// names it reads off each of them, and whether it uses `this`.
export function analyseBody(body, params = []) {
    const { tokens } = tokenize(body);
    const declared = new Set(params);
    const refs = new Set();
    const members = {};
    let usesThis = false;

    for (let k = 0; k < tokens.length; k++) {
        const tok = tokens[k];
        if (tok.t !== 'id') {
            // Arrow function parameters: `(a,b)=>` and destructured forms.
            if (tok.v === '=>') {
                const prev = tokens[k - 1];
                if (prev && prev.t === 'id') declared.add(prev.v);
                else if (prev && prev.v === ')') {
                    let depth = 0, j = k - 1;
                    for (; j >= 0; j--) {
                        const v = tokens[j].v;
                        if (tokens[j].t !== 'p') continue;
                        if (v === ')' || v === ']' || v === '}') depth++;
                        else if (v === '(' || v === '[' || v === '{' || v === '${') { depth--; if (depth === 0) break; }
                    }
                    for (let q = j + 1; q < k - 1;) {
                        if (tokens[q].v === ',') { q++; continue; }
                        q = readPattern(tokens, q, declared);
                        if (tokens[q] && tokens[q].v === '=') q = skipExpression(tokens, q + 1);
                    }
                }
            }
            continue;
        }
        const v = tok.v;
        const prev = tokens[k - 1];
        const next = tokens[k + 1];
        if (v === 'this') { usesThis = true; continue; }
        if (v === 'const' || v === 'let' || v === 'var') {
            let q = k + 1;
            for (;;) {
                q = readPattern(tokens, q, declared);
                if (tokens[q] && tokens[q].v === '=') q = skipExpression(tokens, q + 1);
                if (tokens[q] && tokens[q].v === ',') { q++; continue; }
                break;
            }
            continue;
        }
        if (v === 'function') {
            let q = k + 1;
            if (tokens[q] && tokens[q].t === 'id') { declared.add(tokens[q].v); q++; }
            if (tokens[q] && tokens[q].v === '(') {
                q++;
                while (q < tokens.length && tokens[q].v !== ')') {
                    if (tokens[q].v === ',') { q++; continue; }
                    q = readPattern(tokens, q, declared);
                    if (tokens[q] && tokens[q].v === '=') q = skipExpression(tokens, q + 1);
                }
            }
            continue;
        }
        if (v === 'catch' && next && next.v === '(') { readPattern(tokens, k + 2, declared); continue; }
        if (KEYWORDS.has(v)) continue;
        // Property access (a.b, a?.b) and object keys ({b:…} / ,b:…).
        if (prev && (prev.v === '.' || prev.v === '?.')) continue;
        if (next && next.v === ':' && prev && (prev.v === '{' || prev.v === ',')) continue;
        refs.add(v);
        if (next && (next.v === '.' || next.v === '?.') && tokens[k + 2] && tokens[k + 2].t === 'id') {
            (members[v] = members[v] || new Set()).add(tokens[k + 2].v);
        }
    }
    const free = [...refs].filter(r => !declared.has(r));
    return { free, declared, members, usesThis };
}

// Everything needed to rebuild `name` from a module factory's source:
// { params, body, aliases: { name: moduleId }, members: { alias: [prop] } }.
// Throws with a reason when the method is missing, ambiguous, uses `this`, or
// reads an identifier that is neither declared, a known global nor an alias.
export function describeMethod(factorySrc, name) {
    const defs = findMethodDefs(factorySrc, name);
    if (defs.length !== 1) throw new Error(`${name}: expected 1 definition, found ${defs.length}`);
    const def = defs[0];
    const params = parseFactoryParams(factorySrc);
    const requireName = params && params[2];
    if (!requireName) throw new Error(`${name}: module factory has no require parameter`);
    const aliasMap = parseRequireAliases(factorySrc, requireName);
    const { free, members, usesThis } = analyseBody(def.body, def.params);
    if (usesThis) throw new Error(`${name}: uses this`);
    const aliases = {};
    const unresolved = [];
    for (const id of free) {
        if (id in aliasMap) aliases[id] = aliasMap[id];
        else if (!KNOWN_GLOBALS.has(id)) unresolved.push(id);
    }
    if (unresolved.length) throw new Error(`${name}: unresolved identifiers ${unresolved.join(',')}`);
    const memberList = {};
    for (const a of Object.keys(aliases)) memberList[a] = members[a] ? [...members[a]] : [];
    return { name, params: def.params, body: def.body, aliases, members: memberList };
}

// Builds the method as a plain function. `requireFn(id)` returns a module's
// exports. Checks every member the body reads exists on its module.
export function buildMethod(desc, requireFn) {
    const names = Object.keys(desc.aliases);
    const mods = names.map(n => {
        const ex = requireFn(desc.aliases[n]);
        if (!ex || (typeof ex !== 'object' && typeof ex !== 'function')) throw new Error(`${desc.name}: module ${desc.aliases[n]} has no exports`);
        for (const prop of desc.members[n] || []) {
            if (!(prop in ex)) throw new Error(`${desc.name}: ${n}.${prop} missing on module ${desc.aliases[n]}`);
        }
        return ex;
    });
    // eslint-disable-next-line no-new-func
    const factory = new Function(...names, `"use strict";return function ${desc.name}(${desc.params.join(',')}){${desc.body}}`);
    return factory(...mods);
}

// Table references the component makes when it reads its route params, e.g.
// `this.skillData=ae.gh[this.skillId]`. Returns { alias, prop } or null.
export function findTableRef(src, field, keyField) {
    const re = new RegExp('this\\.' + field + '\\s*=\\s*([\\w$]+)\\.([\\w$]+)\\[this\\.' + keyField + '\\]', 'g');
    const found = new Set();
    let m;
    while ((m = re.exec(src))) found.add(m[1] + '.' + m[2]);
    if (found.size !== 1) return null;
    const [alias, prop] = [...found][0].split('.');
    return { alias, prop };
}

// Utility functions a component binds as fields, e.g.
// `this.calcCombatLoot=Q.F5$`. Returns every distinct { alias, prop } found.
export function findBoundExports(src, name) {
    const esc = name.replace(/[$]/g, '\\$');
    const re = new RegExp('this\\.' + esc + '\\s*=\\s*([\\w$]+)\\.([\\w$]+)\\s*[,;})]', 'g');
    const found = new Set();
    let m;
    while ((m = re.exec(src))) found.add(m[1] + '\u0000' + m[2]);
    return [...found].map(k => { const [alias, prop] = k.split('\u0000'); return { alias, prop }; });
}
