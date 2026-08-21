import { MeshPacket } from './types';

declare const Buffer: any;

// Fast cross-platform UTF-8 / Base64 conversions for React Native Hermes & Web
export function stringToBase64(str: string): string {
  try {
    if (typeof Buffer !== 'undefined') {
      return Buffer.from(str, 'utf-8').toString('base64');
    }
    if (typeof btoa === 'function') {
      return btoa(unescape(encodeURIComponent(str)));
    }
  } catch (err) {
    console.warn('[Packet] Base64 encoding error:', err);
  }
  return '';
}

export function base64ToString(base64: string): string {
  try {
    if (typeof Buffer !== 'undefined') {
      return Buffer.from(base64, 'base64').toString('utf-8');
    }
    if (typeof atob === 'function') {
      return decodeURIComponent(escape(atob(base64)));
    }
  } catch (err) {
    console.warn('[Packet] Base64 decoding error:', err);
  }
  return '';
}

export function encodeMeshPacket(packet: MeshPacket): { json: string; base64: string } {
  const json = JSON.stringify(packet);
  const base64 = stringToBase64(json);
  return { json, base64 };
}

export function decodeMeshPacket(rawPayload: string): MeshPacket | null {
  if (!rawPayload || typeof rawPayload !== 'string') {
    return null;
  }

  const trimmed = rawPayload.trim();
  let jsonString: string = trimmed;

  // If it does not start with '{', it's likely a Base64-encoded string from react-native-ble-plx
  if (!trimmed.startsWith('{')) {
    const decoded = base64ToString(trimmed);
    if (decoded && decoded.trim().startsWith('{')) {
      jsonString = decoded.trim();
    }
  }

  try {
    const parsed = JSON.parse(jsonString);

    // Validate packet shape and field types
    if (
      typeof parsed.id === 'string' &&
      typeof parsed.source === 'string' &&
      typeof parsed.destination === 'string' &&
      typeof parsed.ttl === 'number' &&
      typeof parsed.timestamp === 'number' &&
      typeof parsed.payload === 'string'
    ) {
      return {
        id: parsed.id,
        source: parsed.source,
        destination: parsed.destination,
        ttl: parsed.ttl,
        timestamp: parsed.timestamp,
        payload: parsed.payload,
      };
    } else {
      console.warn('[Packet] Received malformed packet schema:', parsed);
      return null;
    }
  } catch (err) {
    console.warn('[Packet] Failed to parse JSON packet:', err, 'Raw was:', rawPayload);
    return null;
  }
}
