# Offline Mesh

A decentralized, 100% offline, peer-to-peer Bluetooth Low Energy (BLE) multi-hop mesh messaging app built with React Native and Expo (SDK 57).

Offline Mesh operates completely disconnected from the internet, cellular networks, or central servers. Devices act simultaneously as both BLE Centrals and BLE Peripherals to automatically discover peers, connect, and relay messages across multiple physical hops ($Phone\ A \rightarrow Phone\ B \rightarrow Phone\ C$).

---

## Features

- **Decentralized Multi-Hop Relay**: Messages route through intermediate relay nodes automatically without user intervention ($A \rightarrow B \rightarrow C$).
- **Loop Prevention & Sender Exclusion**: Relayed packets exclude the immediate upstream sender and drop duplicate packet IDs.
- **TTL (Time-To-Live) Management**: Configurable hop limit (default: 5) decrements at each hop and safely drops expired packets ($TTL \le 0$).
- **100% Standalone Offline**: Self-contained JavaScript bundle and native assets embedded inside the application binary for full functionality in airplane mode or remote areas.
- **Cross-Platform BLE Stack**:
  - **Android**: Custom Kotlin Expo module with `BluetoothGattServer` advertising, MTU 512 negotiation, and `react-native-ble-plx` Central client.
  - **iOS**: Custom Swift Expo module with `CBPeripheralManager` GATT server, batch write safety, and CoreBluetooth Central client.
- **Persistent Node Identity**: Unique node identifiers (`NODE_XXXXXXXX`) generated once and permanently persisted to device storage.
- **Live Diagnostics & Visualization**: Real-time display of nearby peers, signal strength (RSSI), delivered messages, relay activity logs, and message hop paths.

---

## Packet Protocol Specification

All mesh transmissions use structured, UTF-8 JSON packets encoded in Base64 for single-frame GATT characteristic transport:

```json
{
  "id": "3e8f7b20-8a42-4f11-8e02-99ab12cd34ef",
  "source": "NODE_A1B2C3D4",
  "destination": "NODE_C3D4E5F6",
  "ttl": 5,
  "timestamp": 1724285400000,
  "payload": "HELLO THROUGH THE MESH",
  "hops": ["NODE_A1B2C3D4"]
}
```

### Relay Rules

1. **Destination Check**:
   - If `packet.destination === myNodeId` (or `broadcast`): Deliver locally, show in-app notification, and display message.
2. **TTL Decrement**:
   - If not addressed to this node: Compute `newTtl = packet.ttl - 1`.
   - If `newTtl <= 0`: Drop packet with reason `TTL expired (0)`.
3. **Sender Exclusion**:
   - Forward packet with the **same packet ID** and updated `ttl` to all connected peers **except** the device ID / MAC address it was received from.
4. **Deduplication**:
   - Drop packets that have already been seen or originated from the local node.

---

## Project Structure

```
offline-mesh/
├── android/                           # Native Android project & Gradle configs
├── ios/                               # Native iOS Xcode workspace & Swift bridge
├── modules/
│   └── ble-peripheral/                # Custom native BLE Peripheral / GATT Server module
│       ├── android/                   # Kotlin implementation (BluetoothGattServer)
│       └── ios/                       # Swift implementation (CBPeripheralManager)
├── src/
│   ├── app/                           # Expo Router application screens & UI components
│   ├── hooks/
│   │   ├── use-bluetooth-status.ts    # Hardware state and permission tracking
│   │   └── use-mesh-nodes.ts          # Reactive hook for nodes, packets & relay events
│   ├── lib/
│   │   └── ble.ts                     # Central BLE scanner / client manager (ble-plx)
│   └── mesh/
│       ├── ble.ts                     # Mesh coordinator (orchestrates Central + Peripheral)
│       ├── constants.ts               # Mesh service and characteristic UUIDs
│       ├── identity.ts                # Persistent Node ID management
│       ├── packet.ts                  # Packet serialization & Base64 encoding
│       ├── protocol.ts                # Protocol validation & hop path tracking
│       ├── relay.ts                   # Core Message Relay Engine
│       └── types.ts                   # TypeScript interfaces & types
└── package.json
```

---

## Getting Started

### Prerequisites

- Node.js (v20+) or [Bun](https://bun.sh)
- **For Android**: Android Studio, Android SDK (API 34+), and a physical Android device with Developer Options & USB Debugging enabled.
- **For iOS**: macOS with Xcode 16+ and CocoaPods installed.

### Installation

```bash
# Clone the repository
git clone https://github.com/your-username/offline-mesh.git
cd offline-mesh

# Install dependencies
bun install
```

---

## Running on Android

### 1. Standalone Offline Build (Recommended)
To run completely offline without needing a PC connection or Metro bundler:

```bash
# Build the standalone Release APK
cd android && ./gradlew assembleRelease -x lint -x test && cd ..

# Install to connected Android phone
adb install -r android/app/build/outputs/apk/release/app-release.apk
```

### 2. Live Development Mode
```bash
npx expo run:android
```

---

## Running on iOS

### 1. Build and Install on Physical iPhone
Connect your iPhone via USB and run:

```bash
npx expo run:ios --device
```

### 2. Standalone Offline Build
To embed the offline bundle and run disconnected from Metro:

```bash
npx expo run:ios --configuration Release --device
```

---

## Multi-Hop Testing Guide (3 Physical Devices)

```
Phone A (Source) ───[Direct Link]───► Phone B (Relay) ───[Direct Link]───► Phone C (Destination)
```

1. **Install and Open**: Open the app on **Phone A**, **Phone B**, and **Phone C**.
2. **Verify Node IDs**: Note the unique Node ID displayed at the top of each phone (e.g., `NODE_A`, `NODE_B`, `NODE_C`).
3. **Connect**: Ensure Bluetooth is enabled. Devices will automatically discover each other and connect.
4. **Send from Phone A**:
   - On **Phone A**, enter Phone C's Node ID in the **Destination Node ID** field.
   - Tap **`Send "HELLO THROUGH THE MESH"`**.
5. **Observe Relay on Phone B**:
   - Phone B logs: `RELAYED: Relayed from NODE_A → NODE_C (New TTL: 4)`.
   - Phone B does **not** mark the packet as delivered.
6. **Observe Delivery on Phone C**:
   - Phone C displays a green delivery toast notification.
   - Under **DELIVERED MESSAGES**, Phone C displays:
     - **Payload**: `"HELLO THROUGH THE MESH"`
     - **Hop Path**: `NODE_A → NODE_B → NODE_C`
     - **Remaining TTL**: `4`

---

## License

MIT
