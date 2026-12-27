import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nextState, StateRegistry, uiState } from '../src/core/state-machine.ts';

test('state machine walks LOCAL to FALLBACK and honors pause and allowlist', () => {
    assert.equal(nextState({ paused: true, allowed: false, nativeHasAds: true, backupAvailable: true, archiveAvailable: true, relayAvailable: true }), 'PAUSED');
    assert.equal(nextState({ paused: false, allowed: true, nativeHasAds: true, backupAvailable: true, archiveAvailable: true, relayAvailable: true }), 'ALLOWED');
    assert.equal(nextState({ paused: false, allowed: false, nativeHasAds: false, backupAvailable: false, archiveAvailable: false, relayAvailable: false }), 'LOCAL');
    assert.equal(nextState({ paused: false, allowed: false, nativeHasAds: true, backupAvailable: true, archiveAvailable: true, relayAvailable: true }), 'LOCAL_BACKUP');
    assert.equal(nextState({ paused: false, allowed: false, nativeHasAds: true, backupAvailable: false, archiveAvailable: true, relayAvailable: true }), 'LIVE_ARCHIVE');
    assert.equal(nextState({ paused: false, allowed: false, nativeHasAds: true, backupAvailable: false, archiveAvailable: false, relayAvailable: true }), 'BYO_RELAY');
    assert.equal(nextState({ paused: false, allowed: false, nativeHasAds: true, backupAvailable: false, archiveAvailable: false, relayAvailable: false }), 'FALLBACK');
    assert.equal(uiState('LOCAL'), 'Clean');
    assert.equal(uiState('LOCAL_BACKUP'), 'Local Backup');
    assert.equal(uiState('LIVE_ARCHIVE'), 'Live Archive');
    assert.equal(uiState('BYO_RELAY'), 'BYO Relay');
    assert.equal(uiState('PAUSED'), 'Paused');
});

test('state registry stores per-tab channel state', () => {
    const registry = new StateRegistry();
    registry.update(7, 'streamerhouse', 'LOCAL_BACKUP');
    assert.equal(registry.get(7)?.channel, 'streamerhouse');
    registry.clear(7);
    assert.equal(registry.get(7), undefined);
});
