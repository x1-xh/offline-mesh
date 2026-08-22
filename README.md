# Offline Mesh

A decentralized, 100% offline, peer-to-peer Bluetooth Low Energy (BLE) multi-hop mesh messaging app built with React Native and Expo (SDK 57).

Offline Mesh operates completely disconnected from the internet, cellular networks, or central servers. Devices act simultaneously as both BLE Centrals and BLE Peripherals to automatically discover peers, connect, and relay messages across multiple physical hops ($Phone\ A \rightarrow Phone\ B \rightarrow Phone\ C$).

Created by **[x1-xh](https://github.com/x1-xh)**.

---

## Features

- **Decentralized Multi-Hop Relay**: Messages route through intermediate relay nodes automatically without central infrastructure ($A \rightarrow B \rightarrow C$).
- **Direct & Broadcast Messaging**: Send targeted private messages to specific Node IDs or broadcast announcements to all nodes in the mesh.
- **Emergency SOS Beacon**: Instant high-priority SOS emergency broadcasts with GPS coordinates, custom emergency notes, and audible heads-up alerts.
- **Custom Display Names**: Choose custom usernames while maintaining immutable, cryptographically safe persistent Node IDs.
- **Loop Prevention & Sender Exclusion**: Relayed packets exclude the immediate upstream sender and drop duplicate or already seen packet IDs.
- **TTL (Time-To-Live) Management**: Configurable hop limit (default: 5) decrements at each hop and safely drops expired packets ($TTL \le 0$).
- **Native Heads-Up Notifications**: System push notifications and alert channels for incoming messages and SOS beacons (with Android 13+ `POST_NOTIFICATIONS` and iOS APNs local triggers).
- **100% Standalone Offline**: Self-contained JavaScript bundle and native assets embedded inside the application binary for full functionality in airplane mode or remote areas.
- **Cross-Platform BLE Stack**:
  - **Android**: Custom Kotlin Expo module with `BluetoothGattServer` advertising, CCCD descriptor subscription handling, MTU 512 negotiation, and `react-native-ble-plx` Central client.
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
  "hops": ["NODE_A1B2C3D4"],
  "senderName": "Alice",
  "recipientName": "Charlie"
}
```

### Relay Rules

1. **Destination Check**:
   - If `packet.destination === myNodeId` (or `broadcast`): Deliver locally, fire system notifications, and display message in the chat thread.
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
│   │   ├── ble.ts                     # Central BLE scanner / client manager (ble-plx)
│   │   └── location.ts                # GPS coordinate capture for SOS alerts
│   └── mesh/
│       ├── ble.ts                     # Mesh coordinator (orchestrates Central + Peripheral)
│       ├── constants.ts               # Mesh service and characteristic UUIDs
│       ├── identity.ts                # Persistent Node ID & username management
│       ├── notifications.ts           # System notifications & emergency channels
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
- **JDK 17** (Required for Android build compatibility)
- **For Android**: Android Studio, Android SDK (API 34+), and a physical Android device with Developer Options & USB Debugging enabled.
- **For iOS**: macOS with Xcode 16+ and CocoaPods installed.

### Installation

```bash
# Clone the repository
git clone https://github.com/x1-xh/offline-mesh.git
cd offline-mesh

# Install dependencies
bun install
# or
npm install
```

---

## Running on Android

### 1. Standalone Offline Build (Recommended)
To run completely offline without needing a PC connection or Metro bundler:

```bash
# Build the standalone Debug or Release APK
cd android && ./gradlew assembleDebug -x lint -x test && cd ..

# Install to connected Android phone
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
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
2. **Verify Node IDs**: Note the unique Node ID or username displayed at the top of each phone (e.g., `NODE_A`, `NODE_B`, `NODE_C`).
3. **Connect**: Ensure Bluetooth is enabled. Devices will automatically discover each other and connect.
4. **Send from Phone A**:
   - On **Phone A**, start a chat with Phone C's Node ID (or select Phone C from discovered peers).
   - Type a message (e.g., `"Hello across the mesh!"`) and tap **Send**.
5. **Observe Relay on Phone B**:
   - Phone B logs: `RELAYED: Relayed from NODE_A → NODE_C (New TTL: 4)`.
   - Phone B does **not** mark the packet as delivered locally.
6. **Observe Delivery on Phone C**:
   - Phone C displays a delivery notification and updates the chat thread.
   - Under **DELIVERED MESSAGES**, Phone C displays:
     - **Payload**: `"Hello across the mesh!"`
     - **Hop Path**: `NODE_A → NODE_B → NODE_C`
     - **Remaining TTL**: `4`

---

## Author

- **x1-xh** - [GitHub](https://github.com/x1-xh)

---

## License

MIT
