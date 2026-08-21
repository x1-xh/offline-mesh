import { Platform } from 'react-native';
import { EventEmitter, requireNativeModule } from 'expo-modules-core';

export interface BlePeripheralModuleInterface {
  startAdvertising(
    serviceUuid: string,
    characteristicUuid: string,
    localName: string,
  ): boolean | Promise<boolean>;
  stopAdvertising(): boolean | Promise<boolean>;
  isAdvertising(): boolean;
  notifyConnectedCentrals?(message: string): Promise<boolean>;
}

let nativeModule: any = null;
let emitter: any = null;

if (Platform.OS === 'ios' || Platform.OS === 'android') {
  try {
    nativeModule = requireNativeModule('BlePeripheralModule');
    if (nativeModule) {
      emitter = new EventEmitter(nativeModule);
    }
  } catch (err) {
    console.warn('[BlePeripheralModule] Native module not loaded:', err);
  }
}

export interface PeripheralMessageEvent {
  data: string;
  sender: string;
}

export function addPeripheralMessageListener(
  listener: (event: PeripheralMessageEvent) => void,
): { remove: () => void } | null {
  if (!emitter) return null;
  return emitter.addListener('onMessageReceived', listener);
}

export default nativeModule as BlePeripheralModuleInterface | null;
