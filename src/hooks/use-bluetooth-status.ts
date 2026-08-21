import { useCallback, useEffect, useState } from 'react';
import { Platform } from 'react-native';
import {
  checkBlePermissions,
  getBluetoothState,
  openDeviceSettings,
  promptEnableBluetooth,
  requestBlePermissions,
  State,
  subscribeBluetoothState,
} from '@/lib/ble';

export type BluetoothStatusType = State | 'WebUnsupported' | 'WebSupported';

export function useBluetoothStatus() {
  const [bluetoothState, setBluetoothState] = useState<BluetoothStatusType>(
    State.Unknown,
  );
  const [permissionGranted, setPermissionGranted] = useState<boolean | null>(
    null,
  );
  const [loading, setLoading] = useState(true);

  const checkStatus = useCallback(async () => {
    setLoading(true);
    try {
      if (Platform.OS !== 'web') {
        let granted = await checkBlePermissions();
        if (!granted) {
          granted = await requestBlePermissions();
        }
        setPermissionGranted(granted);
      } else {
        setPermissionGranted(true);
      }

      const currentState = await getBluetoothState();
      setBluetoothState(currentState);
    } catch (err) {
      console.warn('Error reading bluetooth state:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    checkStatus();

    const unsubscribe = subscribeBluetoothState((state) => {
      setBluetoothState(state);
      setLoading(false);
    });

    return () => {
      unsubscribe();
    };
  }, [checkStatus]);

  const requestPermissions = async () => {
    const granted = await requestBlePermissions();
    setPermissionGranted(granted);
    const currentState = await getBluetoothState();
    setBluetoothState(currentState);
    return granted;
  };

  const enableBluetooth = async () => {
    if (Platform.OS === 'android') {
      const enabled = await promptEnableBluetooth();
      if (!enabled) {
        await openDeviceSettings();
      }
    } else {
      await openDeviceSettings();
    }
  };

  const isEnabled = bluetoothState === State.PoweredOn;

  return {
    bluetoothState,
    isEnabled,
    permissionGranted,
    loading,
    refreshStatus: checkStatus,
    requestPermissions,
    enableBluetooth,
    openSettings: openDeviceSettings,
  };
}
