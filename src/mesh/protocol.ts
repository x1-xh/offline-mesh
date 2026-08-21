import { generateUUID } from './identity';
import { MeshPacket } from './types';

export const DEFAULT_TTL = 5;

export function createMeshPacket(
  source: string,
  destination: string,
  payload: string,
  ttl = DEFAULT_TTL,
  senderName?: string,
  recipientName?: string,
): MeshPacket {
  return {
    id: generateUUID(),
    source,
    senderName,
    destination: destination.trim(),
    recipientName,
    ttl,
    timestamp: Date.now(),
    payload,
    hops: [source],
  };
}

export function isDestinationForMe(packet: MeshPacket, myNodeId: string): boolean {
  if (!packet.destination || !myNodeId) return false;
  const destNorm = packet.destination.trim().toUpperCase();
  const myNorm = myNodeId.trim().toUpperCase();

  return (
    destNorm === myNorm ||
    destNorm === 'BROADCAST' ||
    destNorm === '*' ||
    destNorm === 'ALL'
  );
}

export function formatHopPath(packet: MeshPacket, currentRelayNodeId?: string): string {
  const hops = [...(packet.hops || [packet.source])];
  if (currentRelayNodeId && !hops.includes(currentRelayNodeId)) {
    hops.push(currentRelayNodeId);
  }
  if (!hops.includes(packet.destination) && packet.destination !== 'broadcast') {
    hops.push(packet.destination);
  }
  return hops.join(' → ');
}
