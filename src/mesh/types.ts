export type NodeConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'failed';

export interface MeshNode {
  id: string; // BLE device ID / MAC address
  name: string | null;
  rssi: number | null;
  discoveredAt: number;
  lastSeenAt: number;
  status: NodeConnectionStatus;
  error?: string;
}

export interface MeshPacket {
  id: string; // Unique UUID (same across relays)
  source: string; // Originating node ID (e.g. NODE_A)
  senderName?: string; // Display name e.g. "Alice"
  destination: string; // Target node ID (e.g. NODE_C) or 'broadcast'
  recipientName?: string; // Target display name e.g. "Bob"
  ttl: number; // Hop limit (decremented at each relay)
  timestamp: number; // Creation timestamp in ms
  payload: string; // Text content
  hops?: string[]; // Optional trace path e.g. ["NODE_A", "NODE_B"]
}

export type PacketActionType = 'received' | 'delivered' | 'relayed' | 'dropped';

export interface RelayActivity {
  id: string;
  type: PacketActionType;
  packet: MeshPacket;
  reason?: string;
  immediateSender?: string;
  relayedToCount?: number;
  newTtl?: number;
  timestamp: number;
}

export type MeshEventListener = (nodes: MeshNode[]) => void;
export type MeshPacketListener = (packet: MeshPacket) => void;
export type RelayActivityListener = (activity: RelayActivity) => void;
