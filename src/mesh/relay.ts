import { isDestinationForMe } from './protocol';
import { MeshPacket, RelayActivity, RelayActivityListener } from './types';

export type RelayForwarder = (
  packet: MeshPacket,
  excludeSenderId?: string,
) => Promise<number>;

export class MeshRelayEngine {
  private myNodeId: string = '';
  private seenPacketIds: Set<string> = new Set();
  private deliveredPackets: MeshPacket[] = [];
  private activities: RelayActivity[] = [];
  private activityListeners: Set<RelayActivityListener> = new Set();
  private deliveryListeners: Set<(packet: MeshPacket) => void> = new Set();
  private relayForwarder: RelayForwarder | null = null;

  public setNodeId(nodeId: string) {
    this.myNodeId = nodeId;
  }

  public setForwarder(forwarder: RelayForwarder) {
    this.relayForwarder = forwarder;
  }

  public subscribeActivity(listener: RelayActivityListener): () => void {
    this.activityListeners.add(listener);
    return () => {
      this.activityListeners.delete(listener);
    };
  }

  public subscribeDelivered(listener: (packet: MeshPacket) => void): () => void {
    this.deliveryListeners.add(listener);
    return () => {
      this.deliveryListeners.delete(listener);
    };
  }

  public getDeliveredPackets(): MeshPacket[] {
    return [...this.deliveredPackets];
  }

  public getActivities(): RelayActivity[] {
    return [...this.activities];
  }

  private logActivity(activity: RelayActivity) {
    this.activities.unshift(activity);
    if (this.activities.length > 50) {
      this.activities.pop();
    }
    for (const listener of this.activityListeners) {
      try {
        listener(activity);
      } catch (err) {
        console.warn('[Relay Engine] Error in activity listener:', err);
      }
    }
  }

  public registerOriginatedPacketId(packetId: string) {
    this.seenPacketIds.add(packetId);
    if (this.seenPacketIds.size > 500) {
      const oldest = Array.from(this.seenPacketIds)[0];
      this.seenPacketIds.delete(oldest);
    }
  }

  /**
   * Main packet handler that evaluates whether to Deliver, Relay, or Drop.
   */
  public async handleIncomingPacket(
    packet: MeshPacket,
    immediateSenderId?: string,
  ): Promise<'delivered' | 'relayed' | 'dropped'> {
    const now = Date.now();

    // 1. Check for self-originated packet
    if (packet.source && this.myNodeId && packet.source.toUpperCase() === this.myNodeId.toUpperCase()) {
      this.printDropped(packet.id, 'Self-originated');
      this.logActivity({
        id: `${packet.id}_drop_self`,
        type: 'dropped',
        packet,
        reason: 'Self-originated',
        immediateSender: immediateSenderId,
        timestamp: now,
      });
      return 'dropped';
    }

    // 2. Check for duplicate packet
    if (this.seenPacketIds.has(packet.id)) {
      this.printDropped(packet.id, 'Duplicate packet');
      this.logActivity({
        id: `${packet.id}_drop_dup_${now}`,
        type: 'dropped',
        packet,
        reason: 'Duplicate packet',
        immediateSender: immediateSenderId,
        timestamp: now,
      });
      return 'dropped';
    }

    // Mark packet as seen
    this.seenPacketIds.add(packet.id);
    if (this.seenPacketIds.size > 500) {
      const oldest = Array.from(this.seenPacketIds)[0];
      this.seenPacketIds.delete(oldest);
    }

    // 3. Print required RECEIVED log
    this.printReceived(packet);

    // 4. Check if destination is this node
    const forMe = isDestinationForMe(packet, this.myNodeId);

    if (forMe) {
      this.printDelivered(packet.id);

      this.deliveredPackets.unshift(packet);
      if (this.deliveredPackets.length > 50) {
        this.deliveredPackets.pop();
      }

      this.logActivity({
        id: `${packet.id}_delivered`,
        type: 'delivered',
        packet,
        immediateSender: immediateSenderId,
        timestamp: now,
      });

      for (const listener of this.deliveryListeners) {
        try {
          listener(packet);
        } catch (err) {
          console.warn('[Relay Engine] Delivery listener error:', err);
        }
      }

      // If it's a broadcast, it should also be relayed to further peers
      const isBroadcast = packet.destination.toUpperCase() === 'BROADCAST' || packet.destination === '*';
      if (!isBroadcast) {
        return 'delivered';
      }
    }

    // 5. Not exclusively for me -> Relay to connected mesh peers
    const newTtl = packet.ttl - 1;

    if (newTtl <= 0) {
      this.printDropped(packet.id, 'TTL expired (0)');
      this.logActivity({
        id: `${packet.id}_drop_ttl`,
        type: 'dropped',
        packet,
        reason: 'TTL expired (0)',
        immediateSender: immediateSenderId,
        timestamp: now,
      });
      return 'dropped';
    }

    // Build relayed packet keeping the EXACT SAME packet ID and preserving sender names
    const hops = [...(packet.hops || [packet.source])];
    if (this.myNodeId && !hops.includes(this.myNodeId)) {
      hops.push(this.myNodeId);
    }

    const relayedPacket: MeshPacket = {
      id: packet.id, // SAME packet ID
      source: packet.source,
      senderName: packet.senderName,
      destination: packet.destination,
      recipientName: packet.recipientName,
      ttl: newTtl,
      timestamp: packet.timestamp,
      payload: packet.payload,
      hops,
    };

    // Print required RELAYING log
    this.printRelaying(relayedPacket, newTtl);

    let count = 0;
    if (this.relayForwarder) {
      count = await this.relayForwarder(relayedPacket, immediateSenderId);
    }

    this.logActivity({
      id: `${packet.id}_relay_${now}`,
      type: 'relayed',
      packet: relayedPacket,
      immediateSender: immediateSenderId,
      relayedToCount: count,
      newTtl,
      timestamp: now,
    });

    return 'relayed';
  }

  // --- Exact Required Formatted Console Logs ---

  private printReceived(packet: MeshPacket) {
    console.log(
      `RECEIVED\n` +
      `  packet ID: ${packet.id}\n` +
      `  source: ${packet.source}\n` +
      `  destination: ${packet.destination}\n` +
      `  ttl: ${packet.ttl}`
    );
  }

  private printRelaying(packet: MeshPacket, newTtl: number) {
    console.log(
      `RELAYING\n` +
      `  packet ID: ${packet.id}\n` +
      `  from: ${packet.source}\n` +
      `  to: ${packet.destination}\n` +
      `  new TTL: ${newTtl}`
    );
  }

  private printDelivered(packetId: string) {
    console.log(
      `DELIVERED\n` +
      `  packet ID: ${packetId}`
    );
  }

  private printDropped(packetId: string, reason: string) {
    console.log(
      `DROPPED\n` +
      `  packet ID: ${packetId}\n` +
      `  reason: ${reason}`
    );
  }
}

export const meshRelay = new MeshRelayEngine();
