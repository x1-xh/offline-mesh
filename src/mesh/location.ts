import * as Location from 'expo-location';
import { Platform } from 'react-native';

export interface GpsCoordinates {
  latitude: number;
  longitude: number;
  altitude: number | null;
  accuracy: number | null;
}

export async function requestLocationPermissions(): Promise<boolean> {
  if (Platform.OS === 'web') return false;

  try {
    const { status } = await Location.requestForegroundPermissionsAsync();
    return status === Location.PermissionStatus.GRANTED;
  } catch (err) {
    console.warn('[Mesh Location] Permission request error:', err);
    return false;
  }
}

export async function getCurrentGpsLocation(): Promise<GpsCoordinates | null> {
  if (Platform.OS === 'web') return null;

  try {
    const hasPermission = await requestLocationPermissions();
    if (!hasPermission) {
      console.warn('[Mesh Location] Location permission not granted');
      return null;
    }

    const loc = await Location.getCurrentPositionAsync({
      accuracy: Location.Accuracy.High,
    });

    return {
      latitude: loc.coords.latitude,
      longitude: loc.coords.longitude,
      altitude: loc.coords.altitude,
      accuracy: loc.coords.accuracy,
    };
  } catch (err) {
    console.warn('[Mesh Location] Error obtaining GPS position:', err);
    try {
      // Fallback with balanced accuracy if high accuracy timed out
      const fallback = await Location.getLastKnownPositionAsync();
      if (fallback) {
        return {
          latitude: fallback.coords.latitude,
          longitude: fallback.coords.longitude,
          altitude: fallback.coords.altitude,
          accuracy: fallback.coords.accuracy,
        };
      }
    } catch {}
    return null;
  }
}

export function formatGpsString(coords: GpsCoordinates | null): string {
  if (!coords) return 'GPS Unavailable';
  return `${coords.latitude.toFixed(5)}°, ${coords.longitude.toFixed(5)}°`;
}

export function formatGoogleMapsUrl(coords: GpsCoordinates): string {
  return `https://maps.google.com/?q=${coords.latitude.toFixed(6)},${coords.longitude.toFixed(6)}`;
}
