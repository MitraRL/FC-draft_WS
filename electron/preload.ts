import { contextBridge, ipcRenderer } from 'electron';
import type {
  DraftCard,
  ElectronBridgeApi,
  Fc27SyncProgress,
  Fc27SyncRequest,
  FutDbConfig,
  FutDbSyncProgress,
  FutDbSyncRequest,
  GeneratedDraftPack,
  OvrTierThresholds,
  PersistedAppData,
  SpecialCardsSyncProgress,
  StartOnlineRoomRequest,
  TierPriceThresholds,
  TunnelState,
} from '../shared/types';

const electronBridge: ElectronBridgeApi = {
  getAppInfo: () => ipcRenderer.invoke('app:getInfo'),
  startOnlineRoom: (payload: StartOnlineRoomRequest) => ipcRenderer.invoke('room:start', payload),
  stopOnlineRoom: () => ipcRenderer.invoke('room:stop'),
  getOnlineRoomInfo: () => ipcRenderer.invoke('room:getInfo'),
  setOnlineRoomPack: (customPack: GeneratedDraftPack | null) =>
    ipcRenderer.invoke('room:setPack', customPack),
  startPublicLink: provider => ipcRenderer.invoke('tunnel:start', provider),
  stopPublicLink: () => ipcRenderer.invoke('tunnel:stop'),
  getPublicLinkStatus: () => ipcRenderer.invoke('tunnel:status'),
  onTunnelUpdated: (callback: (tunnel: TunnelState) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, tunnel: TunnelState) => {
      callback(tunnel);
    };
    ipcRenderer.on('tunnel:updated', listener);
    return () => {
      ipcRenderer.removeListener('tunnel:updated', listener);
    };
  },
  openExternalUrl: (url: string) => ipcRenderer.invoke('app:openExternal', url),
  readPersistedData: () => ipcRenderer.invoke('storage:read'),
  writePersistedData: (data: PersistedAppData) => ipcRenderer.invoke('storage:write', data),
  readLocalCardsDb: () => ipcRenderer.invoke('cards:readLocalDb'),
  getDbBundleStatus: () => ipcRenderer.invoke('cards:dbBundleStatus'),
  checkDbBundleUpdate: (options?: { isDraftActive?: boolean }) =>
    ipcRenderer.invoke('cards:dbBundleCheckUpdate', options),
  applyPendingDbBundle: () => ipcRenderer.invoke('cards:dbBundleApplyPending'),
  rollbackDbBundle: () => ipcRenderer.invoke('cards:dbBundleRollback'),
  onDbBundleUpdated: (callback) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      payload: {
        status: import('../shared/types').DbBundleStatus;
        pendingApply: boolean;
        cards?: DraftCard[];
        stats?: import('../shared/types').CardsDatabaseStats;
      },
    ) => callback(payload);
    ipcRenderer.on('cards:dbBundleUpdated', listener);
    return () => {
      ipcRenderer.removeListener('cards:dbBundleUpdated', listener);
    };
  },
  clearPortraitCache: () => ipcRenderer.invoke('cards:clearPortraitCache'),
  syncSpecialCards: (request, selectMetadataFile) => ipcRenderer.invoke('cards:syncSpecial', request, selectMetadataFile),
  getFutggR2SyncStatus: () => ipcRenderer.invoke('cards:r2Status'),
  syncFutggR2Now: automatic => ipcRenderer.invoke('cards:r2Sync', automatic),
  importGgRatings: () => ipcRenderer.invoke('cards:importGgRatings'),
  stopSpecialCardsSync: () => ipcRenderer.invoke('cards:stopSpecialSync'),
  onSpecialCardsSyncProgress: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, progress: SpecialCardsSyncProgress) => callback(progress);
    ipcRenderer.on('cards:specialSyncProgress', listener);
    return () => { ipcRenderer.removeListener('cards:specialSyncProgress', listener); };
  },
  saveLocalCardsDb: (payload: {
    cards: DraftCard[];
    sourceLabel: string;
    minGoldOvr?: number;
    tierThresholds?: TierPriceThresholds;
    ovrThresholds?: OvrTierThresholds;
  }) => ipcRenderer.invoke('cards:saveLocalDb', payload),
  syncFc27Cards: (request: Fc27SyncRequest) => ipcRenderer.invoke('cards:syncFc27', request),
  stopFc27Sync: () => ipcRenderer.invoke('cards:stopSyncFc27'),
  onFc27SyncProgress: (callback: (progress: Fc27SyncProgress) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, progress: Fc27SyncProgress) => {
      callback(progress);
    };
    ipcRenderer.on('cards:syncProgress', listener);
    return () => {
      ipcRenderer.removeListener('cards:syncProgress', listener);
    };
  },
  recalculateFc27Tiers: (payload: {
    cards: DraftCard[];
    tierThresholds: TierPriceThresholds;
    ovrThresholds?: OvrTierThresholds;
    sourceLabel?: string;
    minGoldOvr?: number;
  }) => ipcRenderer.invoke('cards:recalculateTiers', payload),
  fetchOpenUrlText: (url: string) => ipcRenderer.invoke('cards:fetchOpenUrl', url),
  getFutDbConfig: () => ipcRenderer.invoke('futdb:getConfig'),
  saveFutDbConfig: (patch: Partial<FutDbConfig>) => ipcRenderer.invoke('futdb:saveConfig', patch),
  testFutDbKey: (apiKey?: string) => ipcRenderer.invoke('futdb:testKey', apiKey),
  syncFutDbCards: (request: FutDbSyncRequest) => ipcRenderer.invoke('futdb:sync', request),
  stopFutDbSync: () => ipcRenderer.invoke('futdb:stopSync'),
  resetFutDbProgress: () => ipcRenderer.invoke('futdb:resetProgress'),
  onFutDbSyncProgress: (callback: (progress: FutDbSyncProgress) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, progress: FutDbSyncProgress) => {
      callback(progress);
    };
    ipcRenderer.on('futdb:syncProgress', listener);
    return () => {
      ipcRenderer.removeListener('futdb:syncProgress', listener);
    };
  },
  onFutDbConfigUpdated: (callback: (config: FutDbConfig) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, config: FutDbConfig) => {
      callback(config);
    };
    ipcRenderer.on('futdb:configUpdated', listener);
    return () => {
      ipcRenderer.removeListener('futdb:configUpdated', listener);
    };
  },
  appendOnlineSyncLog: (line: string) => ipcRenderer.invoke('onlineLog:append', line),
  resetOnlineSyncLog: (reason?: string) => ipcRenderer.invoke('onlineLog:reset', reason),
  getOnlineSyncLogPath: () => ipcRenderer.invoke('onlineLog:getPath'),
};

contextBridge.exposeInMainWorld('electronBridge', electronBridge);
