import esbuild from 'esbuild';
import fs from 'fs';
import path from 'path';

const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const VERSION = pkg.version;
const isDev = process.argv.includes('--dev');
const LABEL = isDev ? ' [DEV]' : '';

const HEADER = `// ==UserScript==
// @name         Ironwood RPG - RiftScript${LABEL}
// @namespace    ${isDev ? 'https://rift-guild.com/dev' : 'https://rift-guild.com'}
// @version      ${VERSION}
// @description  Ironwood RPG enhancement scripts by Patt
// @author       Patt
// @match        https://ironwoodrpg.com/*
// @icon         https://www.google.com/s2/favicons?sz=64&domain=ironwoodrpg.com
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @connect      api-2.ironwoodrpg.com
// @connect      rift-script.web.app
// @connect      rift-script--dev-c0gp2hsh.web.app
// @connect      rift-guild.com
// @connect      firestore.googleapis.com
// @noframes
// @run-at       document-start
// @require      https://code.jquery.com/jquery-3.6.4.min.js
// ==/UserScript==
//
// @connect explained:
// - api-2.ironwoodrpg.com : RiftScript reads your player, market and guild data from the game's own responses (observed
//   in the page, never altered). Only when nothing was observed (script injected late) does it send one getUser request,
//   and one getGuild for the market's Guild tab, with your existing game session token from IndexedDB — never stored
//   or sent anywhere else.
// - rift-script.web.app : Hosts the script, Discord OAuth callback, update checks.
// - rift-guild.com : Public game data API (items, actions, drops, monsters, etc.) — extracted from ironwoodrpg main.js, CORS-open, 1h CDN-cached.
// - firestore.googleapis.com : Public read of Rift guild member list for market highlighting.
//
// Discord OAuth: Used to link your Discord account. We only request your username, avatar, and user ID.
// Your user ID is used to send DM notifications from the Rifty bot. No other Discord data is accessed.
//
// Source code: https://github.com/pattgamesz/RiftScript
`;

const watch = process.argv.includes('--watch');

// The page-world bridge (src/bridge/page/main.js) runs in the game's own page
// context, so it is bundled separately and imported by the userscript as a
// source string (`import src from 'virtual:page-bridge'`).
const PAGE_BRIDGE_ENTRY = 'src/bridge/page/main.js';
const pageBridgePlugin = {
    name: 'page-bridge',
    setup(build) {
        build.onResolve({ filter: /^virtual:page-bridge$/ }, args => ({ path: args.path, namespace: 'page-bridge' }));
        build.onLoad({ filter: /.*/, namespace: 'page-bridge' }, async () => {
            const r = await esbuild.build({
                entryPoints: [PAGE_BRIDGE_ENTRY],
                bundle: true,
                format: 'iife',
                target: 'es2020',
                write: false,
                metafile: true,
                logLevel: 'silent',
            });
            return {
                contents: `export default ${JSON.stringify(r.outputFiles[0].text)};`,
                loader: 'js',
                watchFiles: Object.keys(r.metafile.inputs).map(f => path.resolve(f)),
            };
        });
    },
};

const config = {
    entryPoints: ['src/main.js'],
    bundle: true,
    format: 'iife',
    target: 'es2020',
    outfile: 'public/riftscript.user.js',
    banner: { js: HEADER },
    define: {
        'RIFTSCRIPT_VERSION': JSON.stringify(VERSION),
        'RIFTSCRIPT_DEV': JSON.stringify(isDev),
    },
    logLevel: 'info',
    plugins: [pageBridgePlugin],
};

// Stamp the deployed userscript version into the landing page. Targets the
// <span class="version">v...</span> element specifically so it's idempotent —
// replaces either the __VERSION__ placeholder or a previous version number.
function stampIndexHtml() {
    const path = 'public/index.html';
    if (!fs.existsSync(path)) return;
    const original = fs.readFileSync(path, 'utf8');
    const stamped = original.replace(
        /<span class="version">v[^<]+<\/span>/,
        `<span class="version">v${VERSION}</span>`
    );
    if (stamped !== original) fs.writeFileSync(path, stamped);
}

if (watch) {
    const ctx = await esbuild.context(config);
    await ctx.watch();
    console.log('Watching for changes...');
} else {
    await esbuild.build(config);
    fs.copyFileSync('public/riftscript.user.js', 'plugin.js');
    stampIndexHtml();
    // Read by rift-guild.com/riftscript to show the live version (CORS header in firebase.json).
    fs.writeFileSync('public/version.json', JSON.stringify({ version: VERSION }) + '\n');
    console.log(`Built v${VERSION} → plugin.js + public/riftscript.user.js + index.html`);
}
