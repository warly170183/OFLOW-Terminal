import type { UserSettings } from '../core/types';
import { DEFAULT_TITAN_CONFIG } from '../integration/titanProtocol';

const STORAGE_KEY = 'oflow_terminal_settings_v2';

export const DEFAULT_SETTINGS: UserSettings = {
  symbol: 'BTC',
  refEx: 'okx',
  timeframe: '5m',
  footprintMode: 'bid_ask',
  chartType: 'footprint',
  unitMode: 'base',
  alignEnabled: true,
  domWindow: '5m',
  tpoShowLetters: true,
  tpoMergedGroups: [],
  enabledExchanges: {
    okx: true,
    binance: true,
    bybit: true,
    hyper: true,
  },
  horizontalLines: {
    BTC: [],
    ETH: [],
    SOL: [],
  },
  drawings: {
    BTC: [],
    ETH: [],
    SOL: [],
  },
  alerts: [],
  journalNotes: [
    'Revisar reacción en pdHigh / pdLow y absorción en el POC de sesión.',
  ],
  layout: {
    footprint: true,
    tpo: true,
    dom: true,
  },
  domStepMultiplier: 5,
  titan: DEFAULT_TITAN_CONFIG,
};

export function loadSettings(): UserSettings {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY) || window.localStorage.getItem('oflow_terminal_settings_v1');
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<UserSettings>;
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      enabledExchanges: {
        ...DEFAULT_SETTINGS.enabledExchanges,
        ...(parsed.enabledExchanges ?? {}),
      },
      horizontalLines: {
        ...DEFAULT_SETTINGS.horizontalLines,
        ...(parsed.horizontalLines ?? {}),
      },
      drawings: {
        ...DEFAULT_SETTINGS.drawings,
        ...(parsed.drawings ?? {}),
      },
      alerts: Array.isArray(parsed.alerts) ? parsed.alerts : [],
      journalNotes: Array.isArray(parsed.journalNotes) ? parsed.journalNotes : DEFAULT_SETTINGS.journalNotes,
      layout: {
        ...DEFAULT_SETTINGS.layout,
        ...(parsed.layout ?? {}),
      },
      tpoMergedGroups: Array.isArray(parsed.tpoMergedGroups) ? parsed.tpoMergedGroups : [],
      titan: {
        ...DEFAULT_TITAN_CONFIG,
        ...(parsed.titan ?? {}),
        streams: {
          ...DEFAULT_TITAN_CONFIG.streams,
          ...(parsed.titan?.streams ?? {}),
        },
        allowedOrigins: Array.isArray(parsed.titan?.allowedOrigins)
          ? parsed.titan.allowedOrigins
          : DEFAULT_TITAN_CONFIG.allowedOrigins,
      },
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveSettings(settings: UserSettings): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota or private mode errors
  }
}
