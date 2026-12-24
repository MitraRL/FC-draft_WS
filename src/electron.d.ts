import type { ElectronBridgeApi } from '@shared/types';

declare global {
  interface Window {
    electronBridge?: ElectronBridgeApi;
  }
}

export {};
