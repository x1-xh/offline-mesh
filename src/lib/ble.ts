import { BleManager, State } from 'react-native-ble-plx';
import { Linking, PermissionsAndroid, Platform } from 'react-native';

export { State };

export const bleManager: BleManager | null =
  Platform.OS !== 'web' ? new BleManager() : null;

export async function checkBlePermissions(): Promise<boolean> {
  if (Platform.OS === 'ios') {
    if (!bleManager) return true;
    try {
      const state = await bleManager.state();
      return state !== State.Unauthorized;
    } catch {
      return false;
    }
  }

  if (Platform.OS !== 'android') {
    return true;
  }

  try {
    const apiLevel = Number(Platform.Version);
    if (apiLevel >= 31) {
      const scan = await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN);
      const connect = await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT);
      const adv = await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.BLUETOOTH_ADVERTISE);
      return scan && connect && adv;
    } else {
      const fine = await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION);
      return fine;
    }
  } catch (error) {
    console.warn('Error checking BLE permissions:', error);
    return false;
  }
}

export async function requestBlePermissions(): Promise<boolean> {
  if (Platform.OS === 'ios') {
    if (!bleManager) return true;
    try {
      const state = await bleManager.state();
      return state !== State.Unauthorized;
    } catch {
      return false;
    }
  }

  if (Platform.OS !== 'android') {
    return true;
  }

  try {
    const apiLevel = Number(Platform.Version);
    const permissions =
      apiLevel >= 31
        ? [
            PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN,
            PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT,
            PermissionsAndroid.PERMISSIONS.BLUETOOTH_ADVERTISE,
            PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
          ]
        : [
            PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
            PermissionsAndroid.PERMISSIONS.ACCESS_COARSE_LOCATION,
          ];

    console.log('[BLE Permissions] Requesting permissions:', permissions);
    const results = await PermissionsAndroid.requestMultiple(permissions);
    console.log('[BLE Permissions] Request results:', results);

    if (apiLevel >= 31) {
      const scanGranted = results[PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN] === PermissionsAndroid.RESULTS.GRANTED;
      const connectGranted = results[PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT] === PermissionsAndroid.RESULTS.GRANTED;
      const advGranted = results[PermissionsAndroid.PERMISSIONS.BLUETOOTH_ADVERTISE] === PermissionsAndroid.RESULTS.GRANTED;
      return scanGranted && connectGranted && advGranted;
    } else {
      return results[PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION] === PermissionsAndroid.RESULTS.GRANTED;
    }
  } catch (error) {
    console.warn('Error requesting BLE permissions:', error);
    return false;
  }
}

export async function getBluetoothState(): Promise<State | 'WebUnsupported' | 'WebSupported'> {
  if (Platform.OS === 'web') {
    if (typeof navigator !== 'undefined' && 'bluetooth' in navigator) {
      try {
        const available = await (navigator as any).bluetooth.getAvailability?.();
        return available ? State.PoweredOn : State.PoweredOff;
      } catch {
        return 'WebUnsupported';
      }
    }
    return 'WebUnsupported';
  }

  if (!bleManager) return State.Unknown;
  try {
    return await bleManager.state();
  } catch {
    return State.Unknown;
  }
}

export function subscribeBluetoothState(
  callback: (state: State) => void,
): () => void {
  if (Platform.OS === 'web' || !bleManager) {
    return () => {};
  }

  const subscription = bleManager.onStateChange((state) => {
    callback(state);
  }, true);

  return () => {
    subscription.remove();
  };
}

export async function promptEnableBluetooth(): Promise<boolean> {
  if (Platform.OS === 'android' && bleManager) {
    try {
      await bleManager.enable();
      return true;
    } catch (err) {
      console.warn('Could not enable bluetooth automatically:', err);
    }
  }
  return false;
}

export async function openDeviceSettings(): Promise<void> {
  try {
    await Linking.openSettings();
  } catch (err) {
    console.warn('Could not open settings:', err);
  }
}
