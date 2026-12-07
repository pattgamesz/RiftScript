// RiftScript — Ironwood RPG enhancement scripts by Patt
import { injectPageBridge } from './bridge/inject.js';
import { startCaptureListener } from './bridge/captures.js';
import { initUserCache } from './core/userCache.js';
import { initGuildQuests } from './features/guildQuests.js';
import { loadGameData } from './game/data.js';
import { initPageDetector } from './game/page.js';
import { initReaders } from './game/reader.js';
import { initModeDetector } from './game/mode.js';
import { initEstimator } from './features/estimator.js';
import { initVersionCheck } from './features/versionCheck.js';
import { initMarketReader } from './game/marketReader.js';
import { initMarketFilter } from './features/marketFilter.js';
import { initMarketCompetition } from './features/marketCompetition.js';
import { initMarketPriceButtons } from './features/marketPriceButtons.js';
import { initMarketListingLimit } from './features/marketListingLimit.js';
import { initTargetAmountMarket } from './features/targetAmountMarket.js';
import { initTargetAmountCrafting } from './features/targetAmountCrafting.js';
import { initIdleBeep } from './features/idleBeep.js';
import { initLoadHealthCheck } from './features/loadHealthCheck.js';
import { initTomeDetector } from './features/tomeDetector.js';
import { initPetReader } from './game/petReader.js';
import { initPetFilter } from './features/petFilter.js';
import { initEstimatorPanel } from './ui/estimatorPanel.js';
import { initMenu } from './ui/menu.js';
import { initCombatSimPage } from './ui/combatSimPage.js';
import { initStyles } from './ui/styles.js';
import { initNavTimers } from './features/navTimers.js';
import { initAttunementPanel } from './features/attunementPanel.js';
import { initLootSummary } from './features/lootSummary.js';
import { initUpgradeCosts } from './features/upgradeCosts.js';
import { initMasteryProgress } from './features/masteryProgress.js';
import { initTraitProgress } from './features/traitProgress.js';
import { initInventoryValue } from './features/inventoryValue.js';
import { initChallengesPage } from './features/challengesPage.js';
import { initQuestHighlight } from './features/questHighlight.js';
import { initAdventureHelper } from './features/adventureHelper.js';
import { initXpBreakdown } from './features/xpBreakdown.js';
import { initBestAction } from './features/bestAction.js';
import { initCombatHelper } from './features/combatHelper.js';
import { initChecklist } from './features/checklist.js';

function domReady() {
    if (document.readyState !== 'loading') return Promise.resolve();
    return new Promise(resolve => document.addEventListener('DOMContentLoaded', resolve, { once: true }));
}

(async function RiftScript() {
    'use strict';

    // document-start: before the game's bundle runs. The page bridge observes
    // the game's own API responses (player, market, guild data) so RiftScript
    // doesn't have to request them, and exposes the game's own formulas.
    startCaptureListener();
    injectPageBridge();
    initUserCache();
    initGuildQuests();

    console.log(`[RiftScript] Starting v${RIFTSCRIPT_VERSION}${RIFTSCRIPT_DEV ? ' [DEV]' : ''}...`);

    // Everything below touches the DOM.
    await domReady();

    initStyles();
    initPageDetector();
    initModeDetector();
    initMenu();

    await loadGameData();

    initReaders();
    initMarketReader();
    initPetReader();
    initEstimator();
    initVersionCheck();
    initLoadHealthCheck();
    initTomeDetector();
    initEstimatorPanel();
    initCombatSimPage();
    initMarketFilter();
    initMarketCompetition();
    initMarketPriceButtons();
    initMarketListingLimit();
    initTargetAmountMarket();
    initTargetAmountCrafting();
    initIdleBeep();
    initPetFilter();
    initNavTimers();
    initAttunementPanel();
    initLootSummary();
    initUpgradeCosts();
    initMasteryProgress();
    initTraitProgress();
    initInventoryValue();
    initChallengesPage();
    initQuestHighlight();
    // Each helper on its own: one failing must not stop the others.
    for (const [name, init] of [['adventure helper', initAdventureHelper], ['best action', initBestAction],
        ['XP breakdown', initXpBreakdown], ['combat helper', initCombatHelper], ['checklist', initChecklist]]) {
        try { init(); } catch (e) { console.warn(`[RiftScript] ${name} failed to start:`, e); }
    }

    console.log('[RiftScript] Ready.');
})();
