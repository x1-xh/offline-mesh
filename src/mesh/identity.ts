import { File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';

export function generateUUID(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

let cachedNodeId: string | null = null;
let cachedUsername: string | null = null;

export async function getLocalNodeId(): Promise<string> {
  if (cachedNodeId) return cachedNodeId;

  // 1. Web localStorage
  if (Platform.OS === 'web') {
    try {
      const stored = localStorage.getItem('mesh_node_id');
      if (stored) {
        cachedNodeId = stored;
        return stored;
      }
      const newId = `NODE_${generateUUID().slice(0, 8).toUpperCase()}`;
      localStorage.setItem('mesh_node_id', newId);
      cachedNodeId = newId;
      return newId;
    } catch {
      const fallback = `NODE_${generateUUID().slice(0, 8).toUpperCase()}`;
      cachedNodeId = fallback;
      return fallback;
    }
  }

  // 2. Native FileSystem (Persistent in Document Directory)
  try {
    const nodeFile = new File(Paths.document, 'mesh_node_id.txt');
    if (nodeFile.exists) {
      const text = await nodeFile.text();
      if (text && text.trim().length > 0) {
        const existingId = text.trim();
        cachedNodeId = existingId;
        return existingId;
      }
    }

    const newId = `NODE_${generateUUID().slice(0, 8).toUpperCase()}`;
    try {
      if (!nodeFile.exists) {
        await nodeFile.create();
      }
      await nodeFile.write(newId);
    } catch (writeErr) {
      console.log('[Mesh Identity] File create/write note:', writeErr);
    }
    cachedNodeId = newId;
    return newId;
  } catch (err) {
    console.warn('[Mesh Identity] FileSystem storage fallback to memory ID:', err);
    if (!cachedNodeId) {
      cachedNodeId = `NODE_${generateUUID().slice(0, 8).toUpperCase()}`;
    }
    return cachedNodeId;
  }
}

export async function getUsername(): Promise<string | null> {
  if (cachedUsername) return cachedUsername;

  if (Platform.OS === 'web') {
    try {
      const stored = localStorage.getItem('mesh_username');
      if (stored && stored.trim()) {
        cachedUsername = stored.trim();
        return cachedUsername;
      }
    } catch {}
    return null;
  }

  try {
    const nameFile = new File(Paths.document, 'mesh_username.txt');
    if (nameFile.exists) {
      const text = await nameFile.text();
      if (text && text.trim().length > 0) {
        cachedUsername = text.trim();
        return cachedUsername;
      }
    }
  } catch (err) {
    console.log('[Mesh Identity] Read username note:', err);
  }
  return null;
}

export async function setUsername(name: string): Promise<void> {
  const cleanName = name.trim();
  cachedUsername = cleanName;

  if (Platform.OS === 'web') {
    try {
      localStorage.setItem('mesh_username', cleanName);
    } catch {}
    return;
  }

  try {
    const nameFile = new File(Paths.document, 'mesh_username.txt');
    if (!nameFile.exists) {
      await nameFile.create();
    }
    await nameFile.write(cleanName);
  } catch (err) {
    console.warn('[Mesh Identity] Save username note:', err);
  }
}
