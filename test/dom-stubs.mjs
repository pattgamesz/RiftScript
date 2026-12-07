// Minimal browser globals so the userscript modules can be imported in node.
// Imports must not touch the DOM at load time; these only back lazy reads.
const store = new Map();
globalThis.localStorage = {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: k => { store.delete(k); },
    key: i => [...store.keys()][i] ?? null,
    get length() { return store.size; },
    clear: () => store.clear(),
};
