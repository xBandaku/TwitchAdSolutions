import { STATE_UI, type PlaybackState, type UiState } from './types.ts';

export interface MachineInput {
    paused: boolean;
    allowed: boolean;
    nativeHasAds: boolean;
    backupAvailable: boolean;
    archiveAvailable: boolean;
    relayAvailable: boolean;
}

export interface ChannelMachine {
    tabId: number;
    channel: string;
    state: PlaybackState;
}

export function nextState(input: MachineInput): PlaybackState {
    if (input.paused) return 'PAUSED';
    if (input.allowed) return 'ALLOWED';
    if (!input.nativeHasAds) return 'LOCAL';
    if (input.backupAvailable) return 'LOCAL_BACKUP';
    if (input.archiveAvailable) return 'LIVE_ARCHIVE';
    if (input.relayAvailable) return 'BYO_RELAY';
    return 'FALLBACK';
}

export function uiState(state: PlaybackState): UiState {
    return STATE_UI[state];
}

export class StateRegistry {
    private readonly tabs = new Map<number, ChannelMachine>();

    update(tabId: number, channel: string, state: PlaybackState): ChannelMachine {
        const machine = { tabId, channel, state };
        this.tabs.set(tabId, machine);
        return machine;
    }

    get(tabId: number): ChannelMachine | undefined {
        return this.tabs.get(tabId);
    }

    clear(tabId: number): void {
        this.tabs.delete(tabId);
    }
}
