import { Device, State, Subscription as BleSubscription } from 'react-native-ble-plx';
import { Platform } from 'react-native';
import blePeripheral, { addPeripheralMessageListener } from '../../modules/ble-peripheral';
import { bleManager, checkBlePermissions, getBluetoothState, promptEnableBluetooth, requestBlePermissions, subscribeBluetoothState } from '../lib/ble';
import { DEFAULT_NODE_NAME, MESSAGE_CHARACTERISTIC_UUID, MESH_SERVICE_UUID } from './constants';
import { getLocalNodeId, getUsername } from './identity';
import { decodeMeshPacket, encodeMeshPacket } from './packet';
import { createMeshPacket } from './protocol';
import { meshRelay } from './relay';
import { MeshEventListener, MeshNode, MeshPacket, MeshPacketListener, RelayActivityListener } from './types';

function normalizeUuid(uuid: string): string {
  return uuid.toLowerCase().replace(/[^a-f0-9]/g, '');
}

function withTimeout<T>(promise: Promise<T>, ms: number, errMsg: string): Promise<T> {
  let timer: any;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(errMsg)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function matchesMeshDevice(device: Device): boolean {
  const targetUuidNorm = normalizeUuid(MESH_SERVICE_UUID);

  // 1. Check direct serviceUUIDs
  if (device.serviceUUIDs) {
    for (const u of device.serviceUUIDs) {
      if (normalizeUuid(u) === targetUuidNorm) return true;
    }
  }

  // 2. Check solicited serviceUUIDs
  if (device.solicitedServiceUUIDs) {
    for (const u of device.solicitedServiceUUIDs) {
      if (normalizeUuid(u) === targetUuidNorm) return true;
    }
  }

  // 3. Check overflow serviceUUIDs (common on iOS)
  if (device.overflowServiceUUIDs) {
    for (const u of device.overflowServiceUUIDs) {
      if (normalizeUuid(u) === targetUuidNorm) return true;
    }
  }

  // 4. Check serviceData keys
  if (device.serviceData) {
    for (const key of Object.keys(device.serviceData)) {
      if (normalizeUuid(key) === targetUuidNorm) return true;
    }
  }

  // 5. Check names
  if (
    device.name === DEFAULT_NODE_NAME ||
    device.localName === DEFAULT_NODE_NAME ||
    (device.name && device.name.includes('Mesh')) ||
    (device.localName && device.localName.includes('Mesh'))
  ) {
    return true;
  }

  // 6. Check rawScanRecord byte payload
  if (device.rawScanRecord && typeof atob === 'function') {
    try {
      const binaryString = atob(device.rawScanRecord);
      let hex = '';
      for (let i = 0; i < binaryString.length; i++) {
        hex += binaryString.charCodeAt(i).toString(16).padStart(2, '0');
      }
      const targetLittleEndian = 'bc9a78563412019e2a4c5b8f01002a7d';
      if (hex.includes(targetUuidNorm) || hex.includes(targetLittleEndian)) {
        return true;
      }
    } catch {}
  }

  return false;
}

class MeshBleCoordinator {
  private localNodeId = 'NODE_INITIALIZING';
  private localUsername: string | null = null;
  private nodes: Map<string, MeshNode> = new Map();
  private connectedDevices: Map<string, Device> = new Map();
  private charSubscriptions: Map<string, BleSubscription> = new Map();
  private listeners: Set<MeshEventListener> = new Set();
  private isScanning = false;
  private isAdvertising = false;
  private isRunning = false;
  private stateUnsubscribe: (() => void) | null = null;
  private peripheralSub: { remove: () => void } | null = null;
  private debugLog: string[] = [];

  constructor() {
    this.initLocalIdentity();

    // Wire the relay forwarding transport callback
    meshRelay.setForwarder((packet, excludeSenderId) =>
      this.forwardPacketToPeers(packet, excludeSenderId),
    );

    if (Platform.OS !== 'web') {
      this.stateUnsubscribe = subscribeBluetoothState(async (state) => {
        console.log(`[Mesh BLE] Bluetooth hardware state: ${state}`);
        if (state === State.PoweredOn) {
          if (this.isRunning) {
            const hasPerms = await checkBlePermissions();
            if (hasPerms) {
              await this.startAdvertising();
              this.startScanning();
            }
          }
        } else if (state !== State.Resetting) {
          this.stopScanning();
          this.stopAdvertising();
        }
      });

      // Listen for incoming messages written to our local GATT Server (Peripheral mode)
      this.peripheralSub = addPeripheralMessageListener((event) => {
        this.addDebug(`GATT write from ${event.sender}`);
        this.handleIncomingRawData(event.data, event.sender);
      });
    }
  }

  private async initLocalIdentity() {
    try {
      this.localNodeId = await getLocalNodeId();
      this.localUsername = await getUsername();
      meshRelay.setNodeId(this.localNodeId);
      this.addDebug(`Local Node: ${this.localUsername || this.localNodeId}`);
      this.notify();
    } catch (err) {
      console.warn('[Mesh BLE] Failed to load local identity:', err);
    }
  }

  public async setLocalUsername(name: string) {
    this.localUsername = name.trim();
    this.addDebug(`Updated name: ${this.localUsername}`);
    if (this.isAdvertising) {
      await this.stopAdvertising();
      await this.startAdvertising();
    }
    // Broadcast updated identity to connected peers
    this.sendMeshMessage('broadcast', '__HELLO_IDENTITY__', 1, this.localUsername);
  }

  public getNodeId(): string {
    return this.localNodeId;
  }

  public getUsername(): string | null {
    return this.localUsername;
  }

  public subscribe(listener: MeshEventListener): () => void {
    this.listeners.add(listener);
    listener(this.getDiscoveredNodes());
    return () => {
      this.listeners.delete(listener);
    };
  }

  public subscribeDelivered(listener: MeshPacketListener): () => void {
    return meshRelay.subscribeDelivered(listener);
  }

  public subscribeRelayActivity(listener: RelayActivityListener): () => void {
    return meshRelay.subscribeActivity(listener);
  }

  private notify() {
    const list = this.getDiscoveredNodes();
    for (const listener of this.listeners) {
      listener(list);
    }
  }

  public getDiscoveredNodes(): MeshNode[] {
    return Array.from(this.nodes.values()).sort((a, b) => b.lastSeenAt - a.lastSeenAt);
  }

  public getDeliveredPackets(): MeshPacket[] {
    return meshRelay.getDeliveredPackets().filter((p) => p.payload !== '__HELLO_IDENTITY__');
  }

  public getRelayActivities() {
    return meshRelay.getActivities().filter((a) => a.packet.payload !== '__HELLO_IDENTITY__');
  }

  public async startMesh(): Promise<boolean> {
    if (Platform.OS === 'web') {
      console.log('[Mesh BLE] Web platform: Bluetooth mesh operations are simulated or limited.');
      return false;
    }

    console.log('[Mesh BLE] Starting Mesh BLE Coordinator...');

    let permissionGranted = await checkBlePermissions();
    if (!permissionGranted) {
      permissionGranted = await requestBlePermissions();
    }

    if (!permissionGranted) {
      console.warn('[Mesh BLE] Bluetooth permissions not granted. Cannot start mesh.');
      this.isRunning = false;
      this.addDebug('Perms denied');
      this.notify();
      return false;
    }

    let state = await getBluetoothState();
    console.log(`[Mesh BLE] Bluetooth state: ${state}`);

    // If state is Unknown/Resetting on initial launch, wait briefly for hardware state to settle
    if (state === State.Unknown || state === State.Resetting) {
      for (let i = 0; i < 6; i++) {
        await new Promise((r) => setTimeout(r, 200));
        state = await getBluetoothState();
        if (state === State.PoweredOn) break;
      }
    }

    if (state === State.PoweredOff && Platform.OS === 'android') {
      await promptEnableBluetooth();
      state = await getBluetoothState();
    }

    if (state !== State.PoweredOn) {
      console.warn(`[Mesh BLE] Bluetooth is not PoweredOn (${state}). Waiting for state change.`);
      this.isRunning = false;
      this.addDebug(`BT state: ${state}`);
      this.notify();
      return false;
    }

    this.isRunning = true;
    await this.startAdvertising();
    await this.startScanning();
    this.notify();

    return true;
  }

  public async stopMesh(): Promise<void> {
    console.log('[Mesh BLE] Stopping Mesh BLE Coordinator...');
    this.isRunning = false;
    this.stopScanning();
    await this.stopAdvertising();

    for (const [id, sub] of this.charSubscriptions) {
      try {
        sub.remove();
      } catch (err) {
        console.warn(`[Mesh BLE] Error removing sub for ${id}:`, err);
      }
    }
    this.charSubscriptions.clear();

    for (const [id, device] of this.connectedDevices) {
      try {
        await device.cancelConnection();
      } catch (err) {
        console.warn(`[Mesh BLE] Error disconnecting device ${id}:`, err);
      }
    }
    this.connectedDevices.clear();
    this.notify();
  }

  public async startAdvertising(): Promise<boolean> {
    if (this.isAdvertising || Platform.OS === 'web' || !blePeripheral) {
      return false;
    }

    const hasPerms = await checkBlePermissions();
    if (!hasPerms) {
      console.warn('[Mesh BLE] startAdvertising aborted: permissions not granted');
      return false;
    }

    try {
      const advName = this.localUsername ? `Mesh_${this.localUsername}` : DEFAULT_NODE_NAME;
      this.addDebug(`Adv start: ${advName}`);
      await Promise.resolve(
        blePeripheral.startAdvertising(
          MESH_SERVICE_UUID,
          MESSAGE_CHARACTERISTIC_UUID,
          advName,
        ),
      );
      this.isAdvertising = true;
      this.notify();
      return true;
    } catch (err: any) {
      const msg = err?.message || String(err);
      this.addDebug(`Adv fail: ${msg}`);
      this.isAdvertising = false;
      this.notify();
      return false;
    }
  }

  public async stopAdvertising(): Promise<void> {
    if (!this.isAdvertising || Platform.OS === 'web' || !blePeripheral) return;
    try {
      await Promise.resolve(blePeripheral.stopAdvertising());
      console.log('[Mesh BLE] Advertising stopped.');
    } catch (err) {
      console.warn('[Mesh BLE] Error stopping advertising:', err);
    } finally {
      this.isAdvertising = false;
      this.notify();
    }
  }

  public async startScanning(): Promise<boolean> {
    if (this.isScanning || Platform.OS === 'web' || !bleManager) return false;

    const hasPerms = await checkBlePermissions();
    if (!hasPerms) {
      console.warn('[Mesh BLE] startScanning aborted: permissions not granted');
      return false;
    }

    try {
      this.addDebug(`Scan start`);
      this.isScanning = true;
      this.notify();

      const serviceFilter = Platform.OS === 'ios' ? [MESH_SERVICE_UUID] : null;
      const scanOptions = { allowDuplicates: true, scanMode: 2 };

      bleManager.startDeviceScan(
        serviceFilter,
        scanOptions,
        (error, scannedDevice) => {
          if (error) {
            console.warn('[Mesh BLE] Scan error:', error.message);
            this.addDebug(`Scan err: ${error.message.slice(0, 16)}`);
            this.isScanning = false;
            this.notify();
            return;
          }

          if (!scannedDevice) return;

          if (matchesMeshDevice(scannedDevice)) {
            this.handleDiscoveredDevice(scannedDevice);
          }
        },
      );
      return true;
    } catch (err: any) {
      console.warn('[Mesh BLE] Exception during startDeviceScan:', err?.message || err);
      this.addDebug(`Scan exc: ${err?.message?.slice(0, 16) || 'Err'}`);
      this.isScanning = false;
      this.notify();
      return false;
    }
  }

  public stopScanning(): void {
    if (!this.isScanning || Platform.OS === 'web' || !bleManager) return;
    try {
      bleManager.stopDeviceScan();
      console.log('[Mesh BLE] Scan stopped.');
    } catch (err) {
      console.warn('[Mesh BLE] Error stopping device scan:', err);
    } finally {
      this.isScanning = false;
      this.notify();
    }
  }

  private handleDiscoveredDevice(device: Device) {
    const existing = this.nodes.get(device.id);
    const now = Date.now();
    const rawName = device.name || device.localName || null;
    const cleanName = rawName ? rawName.replace(/^Mesh(Node)?[_-]?/i, '').trim() || null : null;
    const displayName = cleanName || rawName;

    if (!existing) {
      console.log(
        `[Mesh BLE] Device discovered: ${device.id} (${displayName || 'Nearby Peer'}) RSSI: ${device.rssi}`,
      );
      this.addDebug(`Disc: ${displayName || device.id.slice(0, 6)}`);

      const newNode: MeshNode = {
        id: device.id,
        name: displayName,
        rssi: device.rssi,
        discoveredAt: now,
        lastSeenAt: now,
        status: 'disconnected',
      };

      this.nodes.set(device.id, newNode);
      this.notify();

      this.connectToNode(device);
    } else {
      existing.lastSeenAt = now;
      if (device.rssi) existing.rssi = device.rssi;
      if (displayName && (!existing.name || existing.name === DEFAULT_NODE_NAME)) {
        existing.name = displayName;
      }
      this.notify();

      if (existing.status === 'disconnected' || existing.status === 'failed') {
        this.connectToNode(device);
      }
    }
  }

  public async connectToNode(device: Device): Promise<void> {
    const node = this.nodes.get(device.id);
    if (!node || node.status === 'connecting' || node.status === 'connected') {
      return;
    }

    node.status = 'connecting';
    this.notify();

    console.log(`[Mesh BLE] Connection started to: ${node.name || device.id}`);
    this.addDebug(`Connecting ${node.name || device.id.slice(0, 6)}...`);

    try {
      const connectedDevice = await device.connect({ autoConnect: false, timeout: 8000 });
      console.log(`[Mesh BLE] Connection successful to: ${device.id}`);

      // Request MTU 512 on Android so complete JSON packet fits in single ATT frame
      if (Platform.OS === 'android') {
        try {
          await connectedDevice.requestMTU(512);
          console.log(`[Mesh BLE] MTU negotiated to 512 for ${device.id}`);
        } catch (mtuErr) {
          console.log(`[Mesh BLE] MTU request fallback:`, mtuErr);
        }
      }

      // Discover GATT services and characteristics
      await connectedDevice.discoverAllServicesAndCharacteristics();
      console.log(`[Mesh BLE] Discovered services/characteristics on: ${device.id}`);

      this.connectedDevices.set(device.id, connectedDevice);
      node.status = 'connected';
      node.error = undefined;
      this.notify();
      this.addDebug(`Connected: ${node.name || device.id.slice(0, 6)}`);

      // Set up notification monitor for incoming packets from this peer
      this.setupCharacteristicMonitor(connectedDevice);

      // Instantly announce our username to this new peer
      if (this.localUsername) {
        this.sendMeshMessage('broadcast', '__HELLO_IDENTITY__', 1, this.localUsername);
      }

      // Handle disconnection
      connectedDevice.onDisconnected((error, dev) => {
        console.log(`[Mesh BLE] Node disconnected: ${dev.id}`, error ? `- ${error.message}` : '');
        this.addDebug(`Disconnected: ${dev.id.slice(0, 6)}`);
        this.connectedDevices.delete(dev.id);

        const sub = this.charSubscriptions.get(dev.id);
        if (sub) {
          try {
            sub.remove();
          } catch {}
          this.charSubscriptions.delete(dev.id);
        }

        const current = this.nodes.get(dev.id);
        if (current) {
          current.status = 'disconnected';
          this.notify();
        }
      });
    } catch (err: any) {
      const errMsg = err?.message || 'Connection failed';
      console.warn(`[Mesh BLE] Connection failed to ${device.id}: ${errMsg}`);
      this.addDebug(`Conn fail: ${device.id.slice(0, 6)}`);
      node.status = 'failed';
      node.error = errMsg;
      this.notify();
    }
  }

  private setupCharacteristicMonitor(device: Device) {
    try {
      const existingSub = this.charSubscriptions.get(device.id);
      if (existingSub) {
        try {
          existingSub.remove();
        } catch {}
      }

      const subscription = device.monitorCharacteristicForService(
        MESH_SERVICE_UUID,
        MESSAGE_CHARACTERISTIC_UUID,
        (error, characteristic) => {
          if (error) {
            console.warn(`[Mesh BLE] Monitor characteristic error for ${device.id}:`, error.message);
            return;
          }

          if (characteristic?.value) {
            this.handleIncomingRawData(characteristic.value, device.id);
          }
        },
      );

      this.charSubscriptions.set(device.id, subscription);
      console.log(`[Mesh BLE] Subscribed to notifications on ${device.id}`);
    } catch (err: any) {
      console.warn(`[Mesh BLE] Failed to setup monitor on ${device.id}:`, err?.message || err);
    }
  }

  /**
   * Decodes incoming packet, updates sender name, and passes to Relay Engine.
   */
  public async handleIncomingRawData(rawData: string, immediateSenderId: string) {
    const packet = decodeMeshPacket(rawData);
    if (!packet) {
      console.warn(`[Mesh BLE] Received unparseable data from ${immediateSenderId}:`, rawData);
      return;
    }

    // Update peer name if senderName is present
    if (packet.source && packet.senderName && packet.senderName !== DEFAULT_NODE_NAME) {
      const existingNode = this.nodes.get(packet.source);
      if (existingNode) {
        existingNode.name = packet.senderName;
      }
      const senderDev = this.nodes.get(immediateSenderId);
      if (senderDev && (!senderDev.name || senderDev.name === DEFAULT_NODE_NAME)) {
        senderDev.name = packet.senderName;
      }
    }

    // Process through the Message Relay Engine
    await meshRelay.handleIncomingPacket(packet, immediateSenderId);
    this.notify();
  }

  /**
   * Forwards a relayed packet to connected mesh peers EXCLUDING the immediate sender.
   */
  public async forwardPacketToPeers(
    packet: MeshPacket,
    excludeSenderId?: string,
  ): Promise<number> {
    const { json, base64 } = encodeMeshPacket(packet);
    let forwardedCount = 0;

    const normalizedExclude = excludeSenderId?.toLowerCase();

    // 1. Forward to all connected Central devices except the immediate sender
    for (const [deviceId, device] of this.connectedDevices) {
      const normDevId = deviceId.toLowerCase();
      if (normalizedExclude && (normDevId === normalizedExclude || normDevId.includes(normalizedExclude))) {
        // Exclude previous sender
        continue;
      }

      try {
        await withTimeout(
          device.writeCharacteristicWithoutResponseForService(
            MESH_SERVICE_UUID,
            MESSAGE_CHARACTERISTIC_UUID,
            base64,
          ),
          2000,
          'Relay write timeout',
        );
        forwardedCount++;
      } catch (err: any) {
        console.warn(`[Mesh Relay] Failed to write to peer ${deviceId}:`, err?.message);
        try {
          await withTimeout(
            device.writeCharacteristicWithResponseForService(
              MESH_SERVICE_UUID,
              MESSAGE_CHARACTERISTIC_UUID,
              base64,
            ),
            2000,
            'Relay fallback write timeout',
          );
          forwardedCount++;
        } catch (fallbackErr: any) {
          console.warn(`[Mesh Relay] Fallback write also failed for ${deviceId}:`, fallbackErr?.message);
        }
      }
      // Small pause between peer transmissions to maintain radio stability
      await new Promise((r) => setTimeout(r, 20));
    }

    // 2. Also notify connected Centrals via GATT server if no direct Central writes occurred
    if (forwardedCount === 0 && blePeripheral && typeof blePeripheral.notifyConnectedCentrals === 'function') {
      try {
        await Promise.resolve(blePeripheral.notifyConnectedCentrals(json));
        forwardedCount++;
      } catch (notifyErr: any) {
        console.warn('[Mesh Relay] Notify connected centrals note:', notifyErr?.message || notifyErr);
      }
    }

    return forwardedCount;
  }

  /**
   * Originates a new MeshPacket targeted to a specific destination node ID (e.g. NODE_C).
   */
  public async sendMeshMessage(
    destinationNodeId: string,
    messagePayload: string,
    ttl = 5,
    senderName?: string,
    recipientName?: string,
  ): Promise<{ success: boolean; packet?: MeshPacket; error?: string }> {
    if (this.connectedDevices.size === 0) {
      return {
        success: false,
        error: 'No connected peers. Wait for at least one peer to connect.',
      };
    }

    const packet = createMeshPacket(
      this.localNodeId,
      destinationNodeId,
      messagePayload,
      ttl,
      senderName || this.localUsername || undefined,
      recipientName,
    );

    // Register our own packet ID so reflections/echoes are ignored immediately
    meshRelay.registerOriginatedPacketId(packet.id);

    const { json, base64 } = encodeMeshPacket(packet);

    console.log(`[Mesh BLE] Originating mesh packet to ${destinationNodeId}:`, packet);
    if (packet.payload !== '__HELLO_IDENTITY__') {
      this.addDebug(`Tx: "${packet.payload.slice(0, 16)}" -> ${recipientName || destinationNodeId.slice(0, 8)}`);
    }

    let sentCount = 0;

    for (const [deviceId, device] of this.connectedDevices) {
      try {
        await withTimeout(
          device.writeCharacteristicWithoutResponseForService(
            MESH_SERVICE_UUID,
            MESSAGE_CHARACTERISTIC_UUID,
            base64,
          ),
          2000,
          'Write without response timeout',
        );
        sentCount++;
      } catch (writeErr: any) {
        try {
          await withTimeout(
            device.writeCharacteristicWithResponseForService(
              MESH_SERVICE_UUID,
              MESSAGE_CHARACTERISTIC_UUID,
              base64,
            ),
            2000,
            'Write with response timeout',
          );
          sentCount++;
        } catch (fallbackErr: any) {
          console.warn(`[Mesh BLE] Write failed to ${deviceId}:`, fallbackErr?.message);
        }
      }
      // Small pause between consecutive peer writes
      await new Promise((r) => setTimeout(r, 20));
    }

    if (sentCount === 0 && blePeripheral && typeof blePeripheral.notifyConnectedCentrals === 'function') {
      try {
        await Promise.resolve(blePeripheral.notifyConnectedCentrals(json));
        sentCount++;
      } catch (notifyErr: any) {
        console.warn('[Mesh BLE] Notify connected centrals note:', notifyErr?.message);
      }
    }

    if (sentCount > 0) {
      return { success: true, packet };
    } else {
      const err = 'Failed to transmit packet to any connected peer.';
      return { success: false, packet, error: err };
    }
  }

  public getStatus() {
    return {
      nodeId: this.localNodeId,
      username: this.localUsername,
      isRunning: this.isRunning,
      isScanning: this.isScanning,
      isAdvertising: this.isAdvertising,
      nodeCount: this.nodes.size,
      connectedCount: this.connectedDevices.size,
      deliveredPacketCount: this.getDeliveredPackets().length,
      activityCount: this.getRelayActivities().length,
      debugLog: this.debugLog.slice(-6).join('\n'),
    };
  }

  private addDebug(msg: string) {
    console.log(`[Mesh BLE] ${msg}`);
    this.debugLog.push(`${new Date().toLocaleTimeString().split(' ')[0]}: ${msg}`);
    if (this.debugLog.length > 25) this.debugLog.shift();
  }
}

export const meshCoordinator = new MeshBleCoordinator();
