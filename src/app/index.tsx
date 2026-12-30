import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Animated,
  BackHandler,
  KeyboardAvoidingView,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  ToastAndroid,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { BottomTabInset } from '@/constants/theme';
import { useBluetoothStatus } from '@/hooks/use-bluetooth-status';
import { useMeshNodes } from '@/hooks/use-mesh-nodes';
import { useTheme } from '@/hooks/use-theme';
import { meshCoordinator } from '@/mesh/ble';
import { MESSAGE_CHARACTERISTIC_UUID, MESH_SERVICE_UUID } from '@/mesh/constants';
import { formatGoogleMapsUrl, formatGpsString, getCurrentGpsLocation, GpsCoordinates, requestLocationPermissions } from '@/mesh/location';
import { presentMeshNotification, requestNotificationPermissions, subscribeNotificationClicks } from '@/mesh/notifications';
import { formatHopPath } from '@/mesh/protocol';

interface ChatMessage {
  id: string;
  sender: 'me' | 'peer';
  senderId: string;
  senderName?: string;
  targetId: string;
  targetName?: string;
  text: string;
  timestamp: number;
  hops?: string[];
  ttl?: number;
  isSos?: boolean;
}

interface Conversation {
  id: string; // 'broadcast' or peer Node ID
  name: string;
  nodeId: string;
  isBroadcast: boolean;
  lastMessage?: ChatMessage;
  unreadCount: number;
  isConnected: boolean;
  rssi?: number | null;
}

const AVATAR_COLORS = [
  '#3B82F6', // Blue
  '#10B981', // Emerald
  '#8B5CF6', // Purple
  '#F59E0B', // Amber
  '#EC4899', // Pink
  '#06B6D4', // Cyan
  '#F97316', // Orange
];

function getAvatarColor(key: string): string {
  let hash = 0;
  for (let i = 0; i < key.length; i++) {
    hash = key.charCodeAt(i) + ((hash << 5) - hash);
  }
  return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];
}

function getInitials(name: string): string {
  if (!name) return '?';
  const clean = name.replace(/^NODE_/, '');
  const parts = clean.trim().split(' ');
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase();
}

export default function TechnicalMeshApp() {
  const theme = useTheme();
  const { isEnabled, loading } = useBluetoothStatus();

  const {
    nodes,
    meshStatus,
    username,
    updateUsername,
    deliveredPackets,
    relayActivities,
    startMesh,
    sendMeshMessage,
  } = useMeshNodes(isEnabled);

  // Username onboarding / edit modal state
  const [showUsernameModal, setShowUsernameModal] = useState(false);
  const [usernameInput, setUsernameInput] = useState('');

  // Active chat view ('inbox' or peer node ID / 'broadcast')
  const [activeChatId, setActiveChatId] = useState<string | null>(null);

  // New Chat Modal state
  const [showNewChatModal, setShowNewChatModal] = useState(false);
  const [customNodeInput, setCustomNodeInput] = useState('');
  const [customNameInput, setCustomNameInput] = useState('');

  // SOS Emergency Modal & State
  const [showSosModal, setShowSosModal] = useState(false);
  const [isSendingSos, setIsSendingSos] = useState(false);
  const [customSosText, setCustomSosText] = useState('');
  const [currentCoords, setCurrentCoords] = useState<GpsCoordinates | null>(null);

  // Local sent messages storage
  const [sentMessages, setSentMessages] = useState<ChatMessage[]>([]);

  // Known peer display names cache: Map<NodeId, DisplayName>
  const [knownNames, setKnownNames] = useState<Record<string, string>>({});

  // Active toast banner for incoming delivered messages
  const [activeToast, setActiveToast] = useState<{ sender: string; text: string; id: string; chatId: string; isSos?: boolean } | null>(null);

  // Bottom text composer input
  const [inputText, setInputText] = useState('');
  const [isSending, setIsSending] = useState(false);

  // Telemetry drawer tab state
  const [showDiagnostics, setShowDiagnostics] = useState(false);

  const scrollViewRef = useRef<ScrollView>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // SOS Pulse Animation
  const pulseAnim = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    Animated.loop(
      Animated.sequence([
        Animated.timing(pulseAnim, {
          toValue: 1.1,
          duration: 900,
          useNativeDriver: true,
        }),
        Animated.timing(pulseAnim, {
          toValue: 1,
          duration: 900,
          useNativeDriver: true,
        }),
      ]),
    ).start();
  }, [pulseAnim]);

  // Request GPS & Notification Permissions on startup
  useEffect(() => {
    requestNotificationPermissions();
    requestLocationPermissions().then((granted) => {
      if (granted) {
        getCurrentGpsLocation().then((coords) => {
          if (coords) setCurrentCoords(coords);
        });
      }
    });

    const unsubClick = subscribeNotificationClicks((targetChatId) => {
      setActiveChatId(targetChatId);
    });

    return () => unsubClick();
  }, []);

  // Open username modal on first launch if not yet set
  useEffect(() => {
    if (!username && !loading) {
      setShowUsernameModal(true);
    }
  }, [username, loading]);

  // Update known names from incoming packets & discovered node names
  useEffect(() => {
    const updated: Record<string, string> = {};
    for (const pkt of deliveredPackets) {
      if (pkt.source && pkt.senderName && pkt.senderName !== 'MeshNode') {
        updated[pkt.source] = pkt.senderName;
      }
    }
    for (const node of nodes) {
      if (node.id && node.name && node.name !== 'MeshNode') {
        updated[node.id] = node.name;
      }
    }
    if (Object.keys(updated).length > 0) {
      setKnownNames((prev) => ({ ...prev, ...updated }));
    }
  }, [deliveredPackets, nodes]);

  // Listen for incoming delivered packets
  useEffect(() => {
    const unsub = meshCoordinator.subscribeDelivered((packet) => {
      if (packet.payload === '__HELLO_IDENTITY__') return;

      const isSos = packet.payload.includes('EMERGENCY SOS') || packet.payload.includes('🚨');
      const senderDisplayName = packet.senderName || knownNames[packet.source] || packet.source;
      const isBroadcast = packet.destination.toLowerCase() === 'broadcast' || packet.destination === '*';
      const incomingChatId = isBroadcast ? 'broadcast' : packet.source;

      // Fire Native System Notification
      presentMeshNotification(senderDisplayName, packet.payload, incomingChatId, isSos);

      if (Platform.OS === 'android' && typeof ToastAndroid !== 'undefined' && ToastAndroid?.showWithGravity) {
        try {
          ToastAndroid.showWithGravity(
            `${isSos ? '🚨 SOS' : '📩'} [${packet.source.slice(0, 8)}] ${senderDisplayName}: "${packet.payload.slice(0, 40)}"`,
            ToastAndroid.LONG,
            ToastAndroid.TOP,
          );
        } catch {}
      }

      setActiveToast({
        sender: senderDisplayName,
        text: packet.payload,
        id: packet.id,
        chatId: incomingChatId,
        isSos,
      });

      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      toastTimerRef.current = setTimeout(() => {
        setActiveToast((curr) => (curr?.id === packet.id ? null : curr));
      }, isSos ? 8000 : 4500);
    });

    return () => unsub();
  }, [knownNames]);

  useEffect(() => () => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
  }, []);

  // Android hardware back: return from a chat thread to the inbox instead of leaving the app
  useEffect(() => {
    if (!activeChatId) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setActiveChatId(null);
      return true;
    });
    return () => sub.remove();
  }, [activeChatId]);

  // Helper to format friendly contact names
  const getPeerDisplayName = (nodeId: string, customFallback?: string): string => {
    if (!nodeId) return 'Unknown Node';
    if (nodeId.toLowerCase() === 'broadcast' || nodeId === '*') return 'Broadcast (All Nodes)';
    if (meshStatus.nodeId && nodeId.toUpperCase() === meshStatus.nodeId.toUpperCase()) return `${username || 'Local Node'} (Self)`;
    if (knownNames[nodeId] && knownNames[nodeId] !== 'MeshNode') return `${knownNames[nodeId]} (${nodeId.slice(0, 8)})`;
    if (customFallback && customFallback !== 'MeshNode') return `${customFallback} (${nodeId.slice(0, 8)})`;

    const matchedNode = nodes.find((n) => n.id === nodeId);
    if (matchedNode?.name && matchedNode.name !== 'MeshNode') {
      return `${matchedNode.name} (${nodeId.slice(0, 8)})`;
    }

    return nodeId;
  };

  // Merge sent messages and delivered messages into a unified list
  const allMessages: ChatMessage[] = useMemo(() => {
    const received: ChatMessage[] = deliveredPackets
      .filter((pkt) => pkt.payload !== '__HELLO_IDENTITY__')
      .map((pkt) => ({
        id: pkt.id,
        sender: 'peer',
        senderId: pkt.source,
        senderName: pkt.senderName || knownNames[pkt.source] || pkt.source,
        targetId: pkt.destination,
        targetName: pkt.recipientName,
        text: pkt.payload,
        timestamp: pkt.timestamp,
        hops: pkt.hops,
        ttl: pkt.ttl,
        isSos: pkt.payload.includes('EMERGENCY SOS') || pkt.payload.includes('🚨'),
      }));

    return [...sentMessages, ...received].sort((a, b) => a.timestamp - b.timestamp);
  }, [sentMessages, deliveredPackets, knownNames]);

  // Group messages into distinct conversations by Node ID / Broadcast
  const conversations: Conversation[] = useMemo(() => {
    const convMap = new Map<string, Conversation>();

    // 1. Always include the "Broadcast (All Nodes)" channel
    const broadcastMsgs = allMessages.filter(
      (m) => m.targetId.toLowerCase() === 'broadcast' || m.targetId === '*',
    );
    convMap.set('broadcast', {
      id: 'broadcast',
      name: 'Broadcast Mesh (All Nodes)',
      nodeId: 'BROADCAST',
      isBroadcast: true,
      lastMessage: broadcastMsgs[broadcastMsgs.length - 1],
      unreadCount: 0,
      isConnected: nodes.some((n) => n.status === 'connected'),
    });

    // 2. Add direct conversations from messages
    for (const msg of allMessages) {
      if (msg.targetId.toLowerCase() === 'broadcast' || msg.targetId === '*') continue;

      const otherPartyId = msg.sender === 'me' ? msg.targetId : msg.senderId;
      const matchedNode = nodes.find((n) => n.id === otherPartyId);
      const isConnected = matchedNode?.status === 'connected';
      const contactName = msg.sender === 'me' ? (msg.targetName || getPeerDisplayName(otherPartyId)) : (msg.senderName || getPeerDisplayName(otherPartyId));

      const existing = convMap.get(otherPartyId);
      if (!existing) {
        convMap.set(otherPartyId, {
          id: otherPartyId,
          name: contactName,
          nodeId: otherPartyId,
          isBroadcast: false,
          lastMessage: msg,
          unreadCount: 0,
          isConnected: !!isConnected,
          rssi: matchedNode?.rssi,
        });
      } else {
        existing.lastMessage = msg;
        existing.isConnected = !!isConnected;
        if (matchedNode?.rssi !== undefined) existing.rssi = matchedNode.rssi;
      }
    }

    // 3. Also include any currently discovered nearby nodes
    for (const node of nodes) {
      if (!convMap.has(node.id)) {
        const contactName = node.name && node.name !== 'MeshNode' ? `${node.name} (${node.id.slice(0, 8)})` : node.id;
        convMap.set(node.id, {
          id: node.id,
          name: contactName,
          nodeId: node.id,
          isBroadcast: false,
          unreadCount: 0,
          isConnected: node.status === 'connected',
          rssi: node.rssi,
        });
      }
    }

    return Array.from(convMap.values()).sort((a, b) => {
      if (a.isBroadcast) return -1;
      if (b.isBroadcast) return 1;
      const timeA = a.lastMessage?.timestamp ?? 0;
      const timeB = b.lastMessage?.timestamp ?? 0;
      return timeB - timeA;
    });
  }, [allMessages, nodes, knownNames]);

  // Filter messages for the currently active chat thread
  const activeMessages = useMemo(() => {
    if (!activeChatId) return [];

    if (activeChatId === 'broadcast') {
      return allMessages.filter(
        (m) => m.targetId.toLowerCase() === 'broadcast' || m.targetId === '*',
      );
    }

    // Direct chat between Me and activeChatId
    return allMessages.filter(
      (m) =>
        (m.sender === 'me' && m.targetId === activeChatId) ||
        (m.sender === 'peer' && m.senderId === activeChatId),
    );
  }, [allMessages, activeChatId]);

  // Send message in the active chat
  const handleSendMessage = async (customText?: string, isEmergency = false) => {
    const text = (customText || inputText).trim();
    if (!text) return;

    const targetId = isEmergency ? 'broadcast' : (activeChatId || 'broadcast');
    const connectedCount = nodes.filter((n) => n.status === 'connected').length;

    if (connectedCount === 0) {
      Alert.alert(
        'GATT Transmission Error',
        'No connected Central/Peripheral peers in range. Keep app open and stay within BLE range.',
      );
      return;
    }

    setIsSending(true);
    const targetName = getPeerDisplayName(targetId);

    try {
      const res = await sendMeshMessage(
        targetId,
        text,
        5,
        username || undefined,
        targetName,
      );

      if (res.success && res.packet) {
        const newMsg: ChatMessage = {
          id: res.packet.id,
          sender: 'me',
          senderId: meshStatus.nodeId,
          senderName: username || meshStatus.nodeId,
          targetId,
          targetName,
          text,
          timestamp: Date.now(),
          hops: [meshStatus.nodeId],
          ttl: 5,
          isSos: isEmergency,
        };

        setSentMessages((prev) => [...prev, newMsg]);
        setInputText('');

        if (isEmergency && activeChatId !== 'broadcast') {
          setActiveChatId('broadcast');
        }

        setTimeout(() => {
          scrollViewRef.current?.scrollToEnd({ animated: true });
        }, 80);
      } else {
        Alert.alert('GATT Write Failure', res.error || 'Failed to transmit MeshPacket frame.');
      }
    } catch (err: any) {
      Alert.alert('BLE Exception', err?.message || 'Failed to transmit packet');
    } finally {
      setIsSending(false);
    }
  };

  // Transmit Emergency SOS Beacon with GPS Coordinates & Custom Message
  const handleTriggerSos = async () => {
    setIsSendingSos(true);

    try {
      let coords = currentCoords;
      if (!coords) {
        coords = await getCurrentGpsLocation();
        if (coords) setCurrentCoords(coords);
      }

      const timeStr = new Date().toLocaleTimeString();
      const gpsLine = coords
        ? `📍 GPS: ${coords.latitude.toFixed(6)}°, ${coords.longitude.toFixed(6)}° (±${Math.round(coords.accuracy || 0)}m)\n🗺️ ${formatGoogleMapsUrl(coords)}`
        : '📍 GPS: Coordinates unavailable (Indoor/No Fix)';

      const noteLine = customSosText.trim() ? `💬 Note: "${customSosText.trim()}"\n` : '';
      const sosPayload = `🚨 EMERGENCY SOS BEACON!\n${noteLine}👤 From: ${username || 'Node'} (${meshStatus.nodeId})\n${gpsLine}\n⏰ Time: ${timeStr}\n⚠️ Urgent assistance requested!`;

      setShowSosModal(false);
      await handleSendMessage(sosPayload, true);
      setCustomSosText('');

      Alert.alert(
        '🚨 SOS Beacon Broadcasted',
        `Your emergency distress signal and GPS location have been transmitted to all nearby mesh nodes.\n\n${coords ? `Coordinates: ${coords.latitude.toFixed(5)}, ${coords.longitude.toFixed(5)}` : ''}`,
      );
    } catch (err: any) {
      Alert.alert('SOS Error', err?.message || 'Failed to dispatch SOS beacon.');
    } finally {
      setIsSendingSos(false);
    }
  };

  const handleSaveUsername = async () => {
    if (!usernameInput.trim()) {
      Alert.alert('Identifier Required', 'Please specify a local node username.');
      return;
    }
    await updateUsername(usernameInput.trim());
    setShowUsernameModal(false);
  };

  const handleStartDirectChat = (peerId: string, peerName?: string) => {
    if (peerName) {
      setKnownNames((prev) => ({
        ...prev,
        [peerId]: peerName,
      }));
    }
    setActiveChatId(peerId);
    setShowNewChatModal(false);
  };

  const handleStartCustomNamedChat = () => {
    const targetId = customNodeInput.trim() || (customNameInput.trim() ? `NODE_${customNameInput.trim().toUpperCase()}` : '');
    if (!targetId) {
      Alert.alert('Destination Required', 'Please enter a target Node ID or Display Name.');
      return;
    }

    if (customNameInput.trim()) {
      setKnownNames((prev) => ({
        ...prev,
        [targetId]: customNameInput.trim(),
      }));
    }

    setActiveChatId(targetId);
    setShowNewChatModal(false);
    setCustomNodeInput('');
    setCustomNameInput('');
  };

  const connectedPeersCount = nodes.filter((n) => n.status === 'connected').length;
  const currentChatConv = conversations.find((c) => c.id === activeChatId);
  // A chat opened by typing a Node ID has no conversation entry until a message exists
  const activeIsBroadcast = currentChatConv?.isBroadcast ?? activeChatId === 'broadcast';
  const activeChatName = currentChatConv?.name || (activeChatId ? getPeerDisplayName(activeChatId) : 'Target Chat');
  const activeChatNodeId = currentChatConv?.nodeId || activeChatId || '';
  const meshIsActive = meshStatus.isRunning || meshStatus.isScanning || meshStatus.isAdvertising;

  return (
    <View style={[styles.mainWrapper, { backgroundColor: theme.background }]}>
      {/* Incoming Packet Toast Banner */}
      {activeToast && (
        <SafeAreaView edges={['top']} style={styles.toastSafeArea}>
          <Pressable
            style={[
              styles.toastCard,
              activeToast.isSos && { backgroundColor: '#7F1D1D', borderColor: '#EF4444', borderWidth: 2 },
            ]}
            onPress={() => {
              setActiveChatId(activeToast.chatId);
              setActiveToast(null);
            }}>
            <View style={[styles.toastAvatar, activeToast.isSos && { backgroundColor: '#DC2626' }]}>
              <ThemedText style={{ fontSize: 14 }}>{activeToast.isSos ? '🚨' : '📡'}</ThemedText>
            </View>
            <View style={styles.toastTextContainer}>
              <ThemedText
                type="smallBold"
                style={[styles.toastSender, activeToast.isSos && { color: '#FCA5A5' }]}
                numberOfLines={1}>
                {activeToast.isSos ? 'EMERGENCY SOS RECEIVED' : `DELIVERED • ${activeToast.sender}`}
              </ThemedText>
              <ThemedText type="code" style={styles.toastBody} numberOfLines={1}>
                "{activeToast.text}"
              </ThemedText>
            </View>
            <ThemedText type="code" style={[styles.toastDismiss, activeToast.isSos && { color: '#FECACA' }]}>
              [Open]
            </ThemedText>
          </Pressable>
        </SafeAreaView>
      )}

      {/* Emergency SOS Confirmation Modal with Custom Message Support */}
      <Modal
        visible={showSosModal}
        transparent
        animationType="fade"
        onRequestClose={() => setShowSosModal(false)}>
        <KeyboardAvoidingView behavior="padding" style={styles.modalOverlay}>
          <ThemedView type="backgroundElement" style={[styles.modalContent, { borderColor: '#EF4444', borderWidth: 2, maxWidth: 400 }]}>
            <View style={[styles.modalIconCircle, { backgroundColor: '#EF444425' }]}>
              <ThemedText style={{ fontSize: 30 }}>🚨</ThemedText>
            </View>
            <ThemedText type="title" style={[styles.modalTitle, { color: '#EF4444' }]}>
              TRANSMIT EMERGENCY SOS
            </ThemedText>
            <ThemedText type="small" themeColor="textSecondary" style={styles.modalSubtitle}>
              Broadcast an urgent high-priority distress beacon with live GPS coordinates to all mesh nodes.
            </ThemedText>

            {/* Live GPS Coordinates Box */}
            <View style={styles.gpsLocationPreviewBox}>
              <ThemedText type="code" style={styles.gpsBoxHeader}>
                LIVE GPS POSITION:
              </ThemedText>
              <ThemedText type="code" style={{ fontSize: 12, color: '#10B981', fontWeight: '700' }}>
                {currentCoords ? formatGpsString(currentCoords) : 'Acquiring GPS Fix...'}
              </ThemedText>
            </View>

            {/* Quick Emergency Situation Presets */}
            <View style={{ width: '100%', gap: 4, marginTop: 2 }}>
              <ThemedText type="smallBold" style={{ fontSize: 10, color: '#9CA3AF' }}>
                QUICK SITUATION PRESETS:
              </ThemedText>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 4 }}>
                {['🩺 Medical Help', '🧭 Lost / Stranded', '🚗 Broken Down', '⚠️ Danger'].map((preset) => (
                  <Pressable
                    key={preset}
                    style={[
                      styles.presetChip,
                      customSosText === preset && { backgroundColor: '#DC2626', borderColor: '#EF4444' },
                    ]}
                    onPress={() => setCustomSosText(preset)}>
                    <ThemedText type="code" style={{ fontSize: 11, color: '#FFFFFF' }}>
                      {preset}
                    </ThemedText>
                  </Pressable>
                ))}
              </View>
            </View>

            {/* Custom Distress Message Input */}
            <View style={{ width: '100%', gap: 4, marginTop: 2 }}>
              <ThemedText type="smallBold" style={{ fontSize: 10, color: '#9CA3AF' }}>
                CUSTOM DISTRESS NOTE (OPTIONAL):
              </ThemedText>
              <TextInput
                style={[
                  styles.modalTextInput,
                  {
                    color: theme.text,
                    backgroundColor: theme.backgroundSelected,
                    borderColor: '#EF444466',
                    fontSize: 12,
                    paddingVertical: 8,
                  },
                ]}
                placeholder="e.g. Injured ankle, 2 people on north ridge"
                placeholderTextColor="#9CA3AF"
                value={customSosText}
                onChangeText={setCustomSosText}
                multiline={false}
              />
            </View>

            <Pressable
              style={({ pressed }) => [
                styles.modalSosBtn,
                { opacity: pressed ? 0.85 : 1, marginTop: 6 },
              ]}
              disabled={isSendingSos}
              onPress={handleTriggerSos}>
              {isSendingSos ? (
                <ActivityIndicator size="small" color="#FFFFFF" />
              ) : (
                <ThemedText type="smallBold" style={styles.modalPrimaryBtnText}>
                  🚨 TRANSMIT SOS BEACON
                </ThemedText>
              )}
            </Pressable>

            <Pressable
              style={styles.modalCancelBtn}
              onPress={() => setShowSosModal(false)}>
              <ThemedText type="small" themeColor="textSecondary">
                Cancel
              </ThemedText>
            </Pressable>
          </ThemedView>
        </KeyboardAvoidingView>
      </Modal>

      {/* Username Setup / Edit Modal */}
      <Modal
        visible={showUsernameModal}
        transparent
        animationType="fade"
        onRequestClose={() => {
          if (username) setShowUsernameModal(false);
        }}>
        <KeyboardAvoidingView behavior="padding" style={styles.modalOverlay}>
          <ThemedView type="backgroundElement" style={styles.modalContent}>
            <View style={styles.modalIconCircle}>
              <ThemedText style={{ fontSize: 28 }}>🆔</ThemedText>
            </View>
            <ThemedText type="title" style={styles.modalTitle}>
              Node Identity Setup
            </ThemedText>
            <ThemedText type="small" themeColor="textSecondary" style={styles.modalSubtitle}>
              Configure local node username advertised across BLE GATT packets.
            </ThemedText>

            <TextInput
              style={[
                styles.modalTextInput,
                {
                  color: theme.text,
                  backgroundColor: theme.backgroundSelected,
                  borderColor: theme.backgroundSelected,
                },
              ]}
              placeholder="Username / Call-sign (e.g. Node-Alpha)"
              placeholderTextColor="#9CA3AF"
              value={usernameInput}
              onChangeText={setUsernameInput}
              autoFocus
              autoCapitalize="words"
            />

            <Pressable
              style={({ pressed }) => [
                styles.modalPrimaryBtn,
                { opacity: pressed ? 0.85 : 1 },
              ]}
              onPress={handleSaveUsername}>
              <ThemedText type="smallBold" style={styles.modalPrimaryBtnText}>
                {username ? 'Update Node Identity' : 'Register Node'}
              </ThemedText>
            </Pressable>

            {username && (
              <Pressable
                style={styles.modalCancelBtn}
                onPress={() => setShowUsernameModal(false)}>
                <ThemedText type="small" themeColor="textSecondary">
                  Cancel
                </ThemedText>
              </Pressable>
            )}
          </ThemedView>
        </KeyboardAvoidingView>
      </Modal>

      {/* New Direct Target Modal */}
      <Modal
        visible={showNewChatModal}
        transparent
        animationType="slide"
        onRequestClose={() => setShowNewChatModal(false)}>
        <KeyboardAvoidingView behavior="padding" style={styles.modalOverlay}>
          <ThemedView type="backgroundElement" style={styles.modalContent}>
            <ThemedText type="title" style={styles.modalTitle}>
              New Direct Target Link
            </ThemedText>
            <ThemedText type="small" themeColor="textSecondary" style={styles.modalSubtitle}>
              Select a discovered BLE peer or route to a specific destination Node ID.
            </ThemedText>

            {nodes.length > 0 && (
              <View style={styles.nearbyListContainer}>
                <ThemedText type="smallBold" style={{ marginBottom: 6, color: '#10B981', fontSize: 11 }}>
                  DISCOVERED GATT PEERS ({nodes.length})
                </ThemedText>
                <ScrollView style={{ maxHeight: 140 }} nestedScrollEnabled>
                {nodes.map((node) => {
                  const friendName = node.name && node.name !== 'MeshNode' ? node.name : node.id;
                  const isConn = node.status === 'connected';

                  return (
                    <Pressable
                      key={node.id}
                      style={[styles.nearbyNodeItem, { backgroundColor: theme.backgroundSelected }]}
                      onPress={() => handleStartDirectChat(node.id, friendName)}>
                      <View style={styles.nearbyNodeLeft}>
                        <View
                          style={[
                            styles.onlineDot,
                            { backgroundColor: isConn ? '#10B981' : '#9CA3AF' },
                          ]}
                        />
                        <View style={{ flex: 1 }}>
                          <ThemedText type="smallBold" style={{ fontSize: 13 }} numberOfLines={1}>
                            {friendName}
                          </ThemedText>
                          <ThemedText type="code" themeColor="textSecondary" style={{ fontSize: 10 }} numberOfLines={1}>
                            {node.id.slice(0, 14)} {node.rssi ? `• ${node.rssi} dBm` : ''}
                          </ThemedText>
                        </View>
                      </View>
                      <ThemedText type="code" style={{ fontSize: 10, color: isConn ? '#10B981' : '#9CA3AF', flexShrink: 0 }}>
                        {node.status.toUpperCase()}
                      </ThemedText>
                    </Pressable>
                  );
                })}
                </ScrollView>
              </View>
            )}

            <View style={{ width: '100%', gap: 6, marginTop: 4 }}>
              <ThemedText type="smallBold" style={{ fontSize: 11, color: '#9CA3AF' }}>
                SPECIFY DESTINATION NODE ID:
              </ThemedText>
              <TextInput
                style={[
                  styles.modalTextInput,
                  {
                    color: theme.text,
                    backgroundColor: theme.backgroundSelected,
                    borderColor: theme.backgroundSelected,
                  },
                ]}
                placeholder="Target Node ID (e.g. NODE_C3D4E5F6)"
                placeholderTextColor="#9CA3AF"
                value={customNodeInput}
                onChangeText={setCustomNodeInput}
                autoCapitalize="characters"
              />
              <TextInput
                style={[
                  styles.modalTextInput,
                  {
                    color: theme.text,
                    backgroundColor: theme.backgroundSelected,
                    borderColor: theme.backgroundSelected,
                  },
                ]}
                placeholder="Optional Target Alias (e.g. Charlie)"
                placeholderTextColor="#9CA3AF"
                value={customNameInput}
                onChangeText={setCustomNameInput}
                autoCapitalize="words"
              />
            </View>

            <Pressable
              style={({ pressed }) => [
                styles.modalPrimaryBtn,
                { opacity: pressed ? 0.85 : 1, marginTop: 6 },
              ]}
              onPress={handleStartCustomNamedChat}>
              <ThemedText type="smallBold" style={styles.modalPrimaryBtnText}>
                Open Target Conversation
              </ThemedText>
            </Pressable>

            <Pressable
              style={styles.modalCancelBtn}
              onPress={() => setShowNewChatModal(false)}>
              <ThemedText type="small" themeColor="textSecondary">
                Cancel
              </ThemedText>
            </Pressable>
          </ThemedView>
        </KeyboardAvoidingView>
      </Modal>

      {/* VIEW 1: INBOX / CONVERSATIONS & TELEMETRY LIST */}
      {!activeChatId ? (
        <SafeAreaView edges={['top', 'left', 'right']} style={styles.inboxContainer}>
          {/* Node Identity & Status Card */}
          <ThemedView type="backgroundElement" style={styles.identityCard}>
            <View style={styles.identityHeader}>
              <View style={styles.identityLeft}>
                <View
                  style={[
                    styles.avatarSquare,
                    { backgroundColor: getAvatarColor(username || meshStatus.nodeId) },
                  ]}>
                  <ThemedText style={styles.avatarSquareText}>
                    {getInitials(username || 'ME')}
                  </ThemedText>
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <View style={styles.nodeNameRow}>
                    <ThemedText type="subtitle" style={{ fontWeight: '800' }} numberOfLines={1}>
                      {username || 'Local Node'}
                    </ThemedText>
                    <Pressable
                      hitSlop={10}
                      onPress={() => {
                        setUsernameInput(username || '');
                        setShowUsernameModal(true);
                      }}>
                      <ThemedText style={{ fontSize: 13 }}>✏️</ThemedText>
                    </Pressable>
                  </View>
                  <ThemedText type="code" themeColor="textSecondary" style={{ fontSize: 11 }} numberOfLines={1}>
                    ID: {meshStatus.nodeId}
                  </ThemedText>
                </View>
              </View>

              <View style={styles.stackBadgeGroup}>
                <Pressable
                  onPress={() => startMesh()}
                  hitSlop={8}
                  style={[styles.meshActiveBadge, !meshIsActive && { backgroundColor: '#FEF3C7' }]}>
                  <View
                    style={[
                      styles.onlineDot,
                      {
                        backgroundColor:
                          connectedPeersCount > 0
                            ? '#10B981'
                            : meshIsActive
                            ? '#3B82F6'
                            : '#F59E0B',
                      },
                    ]}
                  />
                  <ThemedText type="code" style={{ color: meshIsActive ? '#065F46' : '#92400E', fontSize: 10, fontWeight: '700' }}>
                    {meshIsActive ? 'GATT RUNNING' : 'BLE IDLE · TAP TO START'}
                  </ThemedText>
                </Pressable>
              </View>
            </View>

            {/* Protocol Telemetry Mini-Strip */}
            <View style={styles.telemetryMiniStrip}>
              <View style={styles.telemetryStat}>
                <ThemedText type="code" style={styles.telemetryVal}>{connectedPeersCount}</ThemedText>
                <ThemedText type="code" themeColor="textSecondary" style={styles.telemetryLbl}>PEERS</ThemedText>
              </View>
              <View style={styles.telemetryDivider} />
              <View style={styles.telemetryStat}>
                <ThemedText type="code" style={styles.telemetryVal}>{meshStatus.deliveredPacketCount}</ThemedText>
                <ThemedText type="code" themeColor="textSecondary" style={styles.telemetryLbl}>DELIVERED</ThemedText>
              </View>
              <View style={styles.telemetryDivider} />
              <View style={styles.telemetryStat}>
                <ThemedText type="code" style={styles.telemetryVal}>{meshStatus.activityCount}</ThemedText>
                <ThemedText type="code" themeColor="textSecondary" style={styles.telemetryLbl}>RELAY</ThemedText>
              </View>
              <View style={styles.telemetryDivider} />
              <View style={styles.telemetryStat}>
                <ThemedText type="code" style={styles.telemetryVal}>
                  {currentCoords ? 'GPS FIX' : 'NO GPS'}
                </ThemedText>
                <ThemedText type="code" themeColor="textSecondary" style={styles.telemetryLbl}>LOCATION</ThemedText>
              </View>
            </View>
          </ThemedView>

          {/* Conversations Section Header */}
          <View style={styles.convHeaderRow}>
            <ThemedText type="smallBold" style={styles.sectionHeading} numberOfLines={1}>
              TARGET CONVERSATIONS ({conversations.length})
            </ThemedText>
            <Pressable
              style={[styles.newChatBtn, { backgroundColor: '#10B981' }]}
              hitSlop={8}
              onPress={() => setShowNewChatModal(true)}>
              <ThemedText style={styles.newChatBtnText}>+ New Target</ThemedText>
            </Pressable>
          </View>

          {/* Conversation List */}
          <ScrollView
            style={styles.convListScroll}
            contentContainerStyle={styles.convListContent}
            showsVerticalScrollIndicator={false}>
            {conversations.map((conv) => {
              const avatarColor = conv.isBroadcast ? '#10B981' : getAvatarColor(conv.id);
              const lastMsgText = conv.lastMessage
                ? `${conv.lastMessage.sender === 'me' ? 'Tx: ' : 'Rx: '}"${conv.lastMessage.text.replace(/\n/g, ' ')}"`
                : 'Awaiting packet frames...';

              const lastTime = conv.lastMessage
                ? new Date(conv.lastMessage.timestamp).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  })
                : '';

              return (
                <Pressable
                  key={conv.id}
                  style={({ pressed }) => [
                    styles.convCard,
                    {
                      backgroundColor: theme.backgroundElement,
                      opacity: pressed ? 0.85 : 1,
                    },
                  ]}
                  onPress={() => setActiveChatId(conv.id)}>
                  <View style={[styles.convAvatar, { backgroundColor: avatarColor }]}>
                    <ThemedText style={styles.convAvatarText}>
                      {conv.isBroadcast ? '📢' : getInitials(conv.name)}
                    </ThemedText>
                  </View>

                  <View style={styles.convCenter}>
                    <View style={styles.convTitleRow}>
                      <ThemedText type="smallBold" style={styles.convName} numberOfLines={1}>
                        {conv.name}
                      </ThemedText>
                      <ThemedText type="code" themeColor="textSecondary" style={styles.convTime}>
                        {lastTime}
                      </ThemedText>
                    </View>
                    <ThemedText
                      type="code"
                      themeColor="textSecondary"
                      style={styles.convPreview}
                      numberOfLines={1}>
                      {lastMsgText}
                    </ThemedText>
                    <ThemedText type="code" themeColor="textSecondary" style={{ fontSize: 10, marginTop: 2 }} numberOfLines={1}>
                      Target: {conv.nodeId.slice(0, 16)} {conv.rssi ? `• RSSI: ${conv.rssi} dBm` : ''}
                    </ThemedText>
                  </View>

                  {conv.isConnected && !conv.isBroadcast && (
                    <View style={styles.directConnectedBadge}>
                      <ThemedText type="code" style={{ fontSize: 9, color: '#10B981', fontWeight: '700' }}>
                        DIRECT
                      </ThemedText>
                    </View>
                  )}
                </Pressable>
              );
            })}

            {/* Mesh Telemetry & Live Diagnostics Drawer */}
            <ThemedView type="backgroundElement" style={styles.diagnosticsCard}>
              <Pressable
                style={styles.diagnosticsHeader}
                onPress={() => setShowDiagnostics(!showDiagnostics)}>
                <View style={styles.diagnosticsTitleRow}>
                  <ThemedText style={{ fontSize: 15 }}>📊</ThemedText>
                  <ThemedText type="smallBold" numberOfLines={1} style={{ flexShrink: 1 }}>
                    GATT Server & Relay Telemetry
                  </ThemedText>
                </View>
                <ThemedText type="code" themeColor="textSecondary" style={{ fontSize: 11, flexShrink: 0 }}>
                  {showDiagnostics ? '▲ COLLAPSE' : '▼ EXPAND'}
                </ThemedText>
              </Pressable>

              {showDiagnostics && (
                <View style={styles.diagnosticsBody}>
                  <View style={styles.uuidBox}>
                    <ThemedText type="code" style={styles.uuidLabel}>SERVICE UUID:</ThemedText>
                    <ThemedText type="code" style={styles.uuidValue} numberOfLines={1} ellipsizeMode="middle">
                      {MESH_SERVICE_UUID}
                    </ThemedText>
                  </View>

                  <View style={styles.uuidBox}>
                    <ThemedText type="code" style={styles.uuidLabel}>CHAR UUID:</ThemedText>
                    <ThemedText type="code" style={styles.uuidValue} numberOfLines={1} ellipsizeMode="middle">
                      {MESSAGE_CHARACTERISTIC_UUID}
                    </ThemedText>
                  </View>

                  <View style={styles.diagRow}>
                    <ThemedText type="small" themeColor="textSecondary">GPS Telemetry:</ThemedText>
                    <ThemedText type="code" style={{ color: '#10B981', fontSize: 10 }}>
                      {currentCoords ? formatGpsString(currentCoords) : 'Searching GPS...'}
                    </ThemedText>
                  </View>

                  <View style={styles.diagRow}>
                    <ThemedText type="small" themeColor="textSecondary">Relay Routing:</ThemedText>
                    <ThemedText type="code" style={{ color: '#10B981', fontSize: 11 }}>Loopback Drop + TTL Dec</ThemedText>
                  </View>

                  <ThemedText type="smallBold" style={[styles.sectionHeading, { marginTop: 10 }]}>
                    LIVE RELAY ACTIVITY LOG ({relayActivities.length})
                  </ThemedText>
                  {relayActivities.length === 0 ? (
                    <ThemedText type="code" themeColor="textSecondary" style={{ fontSize: 11 }}>
                      No relay activity yet. Forwarding events will stream here.
                    </ThemedText>
                  ) : (
                    relayActivities.slice(0, 5).map((act) => (
                      <View key={act.id} style={styles.relayLogRow}>
                        <View style={styles.relayLogHeader}>
                          <ThemedText
                            type="code"
                            style={{
                              fontSize: 10,
                              fontWeight: '700',
                              color: act.type === 'relayed' ? '#3B82F6' : act.type === 'delivered' ? '#10B981' : '#EF4444',
                            }}>
                            [{act.type.toUpperCase()}]
                          </ThemedText>
                          <ThemedText type="code" themeColor="textSecondary" style={{ fontSize: 10 }}>
                            {new Date(act.timestamp).toLocaleTimeString()}
                          </ThemedText>
                        </View>
                        <ThemedText type="code" style={{ fontSize: 10 }} numberOfLines={1}>
                          Src: {act.packet.source.slice(0, 10)} → Dest: {act.packet.destination.slice(0, 10)} (TTL: {act.newTtl ?? act.packet.ttl})
                        </ThemedText>
                      </View>
                    ))
                  )}

                  {meshStatus.debugLog ? (
                    <View style={{ marginTop: 8 }}>
                      <ThemedText type="smallBold" style={styles.sectionHeading}>
                        HARDWARE BLE LOG
                      </ThemedText>
                      <ThemedText type="code" style={{ color: '#F59E0B', fontSize: 9, marginTop: 2 }}>
                        {meshStatus.debugLog}
                      </ThemedText>
                    </View>
                  ) : null}
                </View>
              )}
            </ThemedView>
          </ScrollView>

          {/* FLOATING CIRCULAR SOS BUTTON */}
          <Animated.View
            style={[
              styles.floatingSosContainer,
              { transform: [{ scale: pulseAnim }] },
            ]}>
            <Pressable
              style={styles.floatingSosButton}
              onPress={() => setShowSosModal(true)}>
              <ThemedText style={styles.floatingSosIcon}>🚨</ThemedText>
              <ThemedText style={styles.floatingSosText}>SOS</ThemedText>
            </Pressable>
          </Animated.View>
        </SafeAreaView>
      ) : (
        /* VIEW 2: INDIVIDUAL CHAT THREAD WITH PROTOCOL TELEMETRY */
        <KeyboardAvoidingView
          style={styles.chatThreadWrapper}
          behavior="padding">
          {/* Chat Thread Header */}
          <SafeAreaView edges={['top', 'left', 'right']} style={styles.chatThreadHeader}>
            <View style={styles.chatHeaderRow}>
              <Pressable
                style={[styles.backButton, { backgroundColor: theme.backgroundElement }]}
                hitSlop={8}
                onPress={() => setActiveChatId(null)}>
                <ThemedText style={styles.backIcon}>◀</ThemedText>
                <ThemedText type="smallBold" style={{ fontSize: 12 }}>Inbox</ThemedText>
              </Pressable>

              <View style={styles.chatHeaderCenter}>
                <ThemedText type="subtitle" style={styles.chatHeaderTitle} numberOfLines={1}>
                  {activeChatName}
                </ThemedText>
                <View style={styles.chatStatusSubRow}>
                  <View
                    style={[
                      styles.onlineDot,
                      { backgroundColor: currentChatConv?.isConnected ? '#10B981' : '#9CA3AF' },
                    ]}
                  />
                  <ThemedText type="code" themeColor="textSecondary" style={{ fontSize: 10 }} numberOfLines={1}>
                    {activeIsBroadcast
                      ? 'BROADCAST • ALL NODES'
                      : `DEST: ${activeChatNodeId.slice(0, 12)} ${currentChatConv?.isConnected ? '(DIRECT)' : '(RELAYED)'}`}
                  </ThemedText>
                </View>
              </View>

              {/* Chat Header Circular SOS Shortcut */}
              <Pressable
                style={styles.chatHeaderSosBtn}
                hitSlop={6}
                onPress={() => setShowSosModal(true)}>
                <ThemedText style={{ fontSize: 12, color: '#FFFFFF', fontWeight: '900' }}>
                  SOS
                </ThemedText>
              </Pressable>
            </View>
          </SafeAreaView>

          {/* Messages Feed for This Specific Chat */}
          <ScrollView
            ref={scrollViewRef}
            style={styles.chatScroll}
            contentContainerStyle={styles.chatContent}
            showsVerticalScrollIndicator={false}
            onContentSizeChange={() => scrollViewRef.current?.scrollToEnd({ animated: true })}>
            {activeMessages.length === 0 ? (
              <View style={styles.emptyThreadContainer}>
                <View style={styles.emptyIllustration}>
                  <ThemedText style={{ fontSize: 32 }}>
                    {activeIsBroadcast ? '📢' : '📡'}
                  </ThemedText>
                </View>
                <ThemedText type="subtitle" style={styles.emptyTitle} numberOfLines={1}>
                  {activeIsBroadcast
                    ? 'Broadcast Channel'
                    : `Direct Link: ${activeChatName}`}
                </ThemedText>
                <ThemedText type="code" themeColor="textSecondary" style={styles.emptySubtitle}>
                  {activeIsBroadcast
                    ? 'Transmits JSON MeshPacket frames with destination: "broadcast" and TTL: 5.'
                    : `Isolated conversation stream for target node: ${activeChatNodeId}. Packets route multi-hop automatically.`}
                </ThemedText>

                <View style={styles.starterPromptGroup}>
                  <Pressable
                    style={[styles.starterPromptBtn, { backgroundColor: theme.backgroundElement }]}
                    onPress={() => handleSendMessage('HELLO THROUGH THE MESH')}>
                    <ThemedText type="code" style={{ fontSize: 11 }}>
                      📡 Send "HELLO THROUGH THE MESH"
                    </ThemedText>
                  </Pressable>
                  <Pressable
                    style={[styles.starterPromptBtn, { backgroundColor: theme.backgroundElement }]}
                    onPress={() => handleSendMessage('PING MESH PACKET')}>
                    <ThemedText type="code" style={{ fontSize: 11 }}>
                      ⚡ Send "PING MESH PACKET"
                    </ThemedText>
                  </Pressable>
                </View>
              </View>
            ) : (
              activeMessages.map((msg) => {
                const isMe = msg.sender === 'me';
                const senderName = isMe ? (username || meshStatus.nodeId) : (msg.senderName || msg.senderId);
                const avatarColor = msg.isSos ? '#EF4444' : getAvatarColor(msg.senderId || 'peer');

                return (
                  <View
                    key={msg.id}
                    style={[
                      styles.messageRow,
                      isMe ? styles.messageRowMe : styles.messageRowPeer,
                    ]}>
                    {!isMe && (
                      <View style={[styles.msgAvatar, { backgroundColor: avatarColor }]}>
                        <ThemedText style={styles.msgAvatarText}>
                          {msg.isSos ? '🚨' : getInitials(senderName)}
                        </ThemedText>
                      </View>
                    )}

                    <View
                      style={[
                        styles.bubble,
                        msg.isSos
                          ? styles.bubbleSos
                          : isMe
                          ? styles.bubbleMe
                          : [styles.bubblePeer, { backgroundColor: theme.backgroundElement }],
                      ]}>
                      {!isMe && (
                        <ThemedText
                          type="smallBold"
                          style={[styles.bubbleSenderName, msg.isSos && { color: '#FCA5A5' }]}
                          numberOfLines={1}>
                          {msg.isSos ? '🚨 EMERGENCY SOS' : senderName}
                        </ThemedText>
                      )}

                      <ThemedText
                        type="default"
                        style={[
                          styles.bubbleText,
                          (isMe || msg.isSos) && styles.bubbleTextMe,
                        ]}>
                        {msg.text}
                      </ThemedText>

                      {/* Protocol Diagnostics Subtitle */}
                      <View style={styles.bubbleProtocolFooter}>
                        {msg.hops && msg.hops.length > 1 && (
                          <View style={[styles.hopBadge, msg.isSos && { backgroundColor: '#7F1D1D' }]}>
                            <ThemedText style={styles.hopBadgeText}>
                              Path: {formatHopPath({ ...msg, destination: msg.targetId, source: msg.senderId, payload: msg.text, ttl: msg.ttl || 5 })}
                            </ThemedText>
                          </View>
                        )}
                        <View style={styles.bubbleMetaRow}>
                          <ThemedText
                            type="code"
                            style={[
                              styles.timestampText,
                              (isMe || msg.isSos) && styles.timestampTextMe,
                            ]}>
                            TTL: {msg.ttl ?? 5} • {new Date(msg.timestamp).toLocaleTimeString()}
                          </ThemedText>
                        </View>
                      </View>
                    </View>
                  </View>
                );
              })
            )}
          </ScrollView>

          {/* Bottom Message Composer for This Specific Chat */}
          <SafeAreaView edges={['bottom']} style={[styles.bottomBar, { backgroundColor: theme.background }]}>
            <View style={styles.inputContainer}>
              <TextInput
                style={[
                  styles.chatInput,
                  {
                    color: theme.text,
                    backgroundColor: theme.backgroundElement,
                  },
                ]}
                placeholder={
                  activeIsBroadcast
                    ? 'Broadcast packet to all mesh nodes...'
                    : `Send MeshPacket to ${activeChatName}...`
                }
                placeholderTextColor="#9CA3AF"
                value={inputText}
                onChangeText={setInputText}
                multiline={false}
                returnKeyType="send"
                onSubmitEditing={() => handleSendMessage()}
              />

              <Pressable
                style={({ pressed }) => [
                  styles.sendButton,
                  {
                    backgroundColor: inputText.trim().length > 0 ? '#10B981' : '#9CA3AF',
                    opacity: pressed ? 0.8 : 1,
                  },
                ]}
                disabled={inputText.trim().length === 0 || isSending}
                onPress={() => handleSendMessage()}>
                {isSending ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <ThemedText style={styles.sendIcon}>➤</ThemedText>
                )}
              </Pressable>
            </View>
          </SafeAreaView>
        </KeyboardAvoidingView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  mainWrapper: {
    flex: 1,
  },
  toastSafeArea: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 999,
    alignItems: 'center',
    paddingHorizontal: 12,
  },
  toastCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#064E3B',
    borderColor: '#10B981',
    borderWidth: 1.5,
    borderRadius: 12,
    paddingVertical: 8,
    paddingHorizontal: 12,
    gap: 8,
    width: '100%',
    maxWidth: 440,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 6,
    elevation: 6,
  },
  toastAvatar: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: '#047857',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  toastTextContainer: {
    flex: 1,
    minWidth: 0,
  },
  toastSender: {
    color: '#6EE7B7',
    fontSize: 10,
    letterSpacing: 0.5,
  },
  toastBody: {
    color: '#FFFFFF',
    fontSize: 12,
  },
  toastDismiss: {
    color: '#A7F3D0',
    fontSize: 10,
    fontWeight: '700',
    flexShrink: 0,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.7)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  modalContent: {
    width: '100%',
    maxWidth: 380,
    borderRadius: 18,
    padding: 20,
    alignItems: 'center',
    gap: 10,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.25,
    shadowRadius: 16,
    elevation: 10,
  },
  modalIconCircle: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: '#10B98120',
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: '800',
    textAlign: 'center',
  },
  modalSubtitle: {
    textAlign: 'center',
    fontSize: 12,
    lineHeight: 16,
    paddingHorizontal: 6,
  },
  gpsLocationPreviewBox: {
    width: '100%',
    backgroundColor: '#00000025',
    padding: 10,
    borderRadius: 10,
    alignItems: 'center',
    gap: 4,
    marginTop: 4,
  },
  gpsBoxHeader: {
    fontSize: 9,
    color: '#9CA3AF',
    fontWeight: '700',
  },
  modalTextInput: {
    width: '100%',
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 10,
    fontSize: 13,
    borderWidth: 1,
    marginTop: 2,
  },
  modalPrimaryBtn: {
    backgroundColor: '#10B981',
    width: '100%',
    paddingVertical: 12,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalSosBtn: {
    backgroundColor: '#DC2626',
    width: '100%',
    paddingVertical: 14,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 4,
  },
  presetChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: '#374151',
    borderWidth: 1,
    borderColor: '#4B5563',
  },
  modalPrimaryBtnText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '700',
  },
  modalCancelBtn: {
    paddingVertical: 4,
  },
  nearbyListContainer: {
    width: '100%',
    marginTop: 2,
  },
  nearbyNodeItem: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 8,
    marginBottom: 4,
    gap: 6,
  },
  nearbyNodeLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flex: 1,
    minWidth: 0,
  },
  inboxContainer: {
    flex: 1,
  },
  identityCard: {
    marginHorizontal: 12,
    marginTop: 6,
    marginBottom: 10,
    borderRadius: 14,
    padding: 12,
    gap: 10,
  },
  identityHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  identityLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
    minWidth: 0,
  },
  avatarSquare: {
    width: 38,
    height: 38,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  avatarSquareText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '800',
  },
  nodeNameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  stackBadgeGroup: {
    flexShrink: 0,
  },
  meshActiveBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#D1FAE5',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 10,
  },
  telemetryMiniStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    backgroundColor: '#00000015',
    paddingVertical: 6,
    paddingHorizontal: 4,
    borderRadius: 8,
  },
  telemetryStat: {
    alignItems: 'center',
  },
  telemetryVal: {
    fontSize: 13,
    fontWeight: '800',
    color: '#10B981',
  },
  telemetryLbl: {
    fontSize: 9,
    letterSpacing: 0.4,
    marginTop: 1,
  },
  telemetryDivider: {
    width: 1,
    height: 16,
    backgroundColor: '#9CA3AF33',
  },
  onlineDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  convHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingBottom: 6,
    gap: 8,
  },
  sectionHeading: {
    fontSize: 10,
    letterSpacing: 0.6,
    color: '#9CA3AF',
    flex: 1,
  },
  newChatBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 10,
    flexShrink: 0,
  },
  newChatBtnText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '700',
  },
  convListScroll: {
    flex: 1,
  },
  convListContent: {
    paddingHorizontal: 12,
    gap: 6,
    paddingBottom: BottomTabInset + 60,
  },
  convCard: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 10,
    borderRadius: 12,
    gap: 10,
  },
  convAvatar: {
    width: 38,
    height: 38,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  convAvatarText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '800',
  },
  convCenter: {
    flex: 1,
    minWidth: 0,
    gap: 1,
  },
  convTitleRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 6,
  },
  convName: {
    fontSize: 13,
    fontWeight: '700',
    flex: 1,
    minWidth: 0,
  },
  convTime: {
    fontSize: 10,
    flexShrink: 0,
  },
  convPreview: {
    fontSize: 11,
  },
  directConnectedBadge: {
    backgroundColor: '#D1FAE5',
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 4,
    flexShrink: 0,
  },
  diagnosticsCard: {
    marginTop: 8,
    borderRadius: 12,
    padding: 12,
    gap: 6,
  },
  diagnosticsHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 6,
  },
  diagnosticsTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flex: 1,
    minWidth: 0,
  },
  diagnosticsBody: {
    marginTop: 6,
    gap: 6,
  },
  uuidBox: {
    backgroundColor: '#00000018',
    padding: 6,
    borderRadius: 6,
    gap: 1,
  },
  uuidLabel: {
    fontSize: 9,
    color: '#9CA3AF',
    fontWeight: '700',
  },
  uuidValue: {
    fontSize: 10,
    color: '#10B981',
  },
  diagRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 2,
  },
  relayLogRow: {
    paddingVertical: 3,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#9CA3AF22',
  },
  relayLogHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  floatingSosContainer: {
    position: 'absolute',
    bottom: BottomTabInset + 16,
    right: 18,
    zIndex: 99,
  },
  floatingSosButton: {
    width: 62,
    height: 62,
    borderRadius: 31,
    backgroundColor: '#DC2626',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#DC2626',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.5,
    shadowRadius: 10,
    elevation: 8,
    borderWidth: 2.5,
    borderColor: '#FCA5A5',
  },
  floatingSosIcon: {
    fontSize: 16,
  },
  floatingSosText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '900',
    letterSpacing: 0.5,
  },
  chatThreadWrapper: {
    flex: 1,
  },
  chatThreadHeader: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#E5E7EB33',
    paddingBottom: 6,
  },
  chatHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingTop: 6,
    gap: 8,
  },
  backButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 10,
    flexShrink: 0,
  },
  backIcon: {
    fontSize: 10,
    color: '#10B981',
  },
  chatHeaderCenter: {
    alignItems: 'center',
    flex: 1,
    minWidth: 0,
  },
  chatHeaderTitle: {
    fontSize: 14,
    fontWeight: '700',
  },
  chatStatusSubRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 1,
    maxWidth: '100%',
  },
  chatHeaderSosBtn: {
    backgroundColor: '#DC2626',
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
    borderWidth: 1.5,
    borderColor: '#FECACA',
  },
  chatScroll: {
    flex: 1,
  },
  chatContent: {
    paddingHorizontal: 12,
    paddingTop: 12,
    paddingBottom: 16,
    gap: 10,
  },
  emptyThreadContainer: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 28,
    paddingHorizontal: 16,
    gap: 6,
  },
  emptyIllustration: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: '#10B98115',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 2,
  },
  emptyTitle: {
    fontSize: 15,
    fontWeight: '700',
    textAlign: 'center',
  },
  emptySubtitle: {
    textAlign: 'center',
    lineHeight: 15,
    fontSize: 11,
    maxWidth: 280,
  },
  starterPromptGroup: {
    marginTop: 10,
    gap: 6,
    width: '100%',
    maxWidth: 260,
  },
  starterPromptBtn: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    alignItems: 'center',
  },
  messageRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 6,
  },
  messageRowMe: {
    justifyContent: 'flex-end',
  },
  messageRowPeer: {
    justifyContent: 'flex-start',
  },
  msgAvatar: {
    width: 26,
    height: 26,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  msgAvatarText: {
    color: '#FFFFFF',
    fontSize: 9,
    fontWeight: '700',
  },
  bubble: {
    maxWidth: '82%',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 14,
    overflow: 'hidden',
  },
  bubbleMe: {
    backgroundColor: '#10B981',
    borderBottomRightRadius: 3,
  },
  bubblePeer: {
    borderBottomLeftRadius: 3,
  },
  bubbleSos: {
    backgroundColor: '#DC2626',
    borderWidth: 1.5,
    borderColor: '#FCA5A5',
  },
  bubbleSenderName: {
    fontSize: 10,
    color: '#10B981',
    marginBottom: 2,
    fontWeight: '700',
  },
  bubbleText: {
    fontSize: 13,
    lineHeight: 18,
  },
  bubbleTextMe: {
    color: '#FFFFFF',
  },
  bubbleProtocolFooter: {
    marginTop: 3,
    gap: 2,
  },
  hopBadge: {
    backgroundColor: '#00000025',
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 4,
    alignSelf: 'flex-start',
    maxWidth: '100%',
  },
  hopBadgeText: {
    fontSize: 9,
    color: '#A7F3D0',
    fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }),
    flexWrap: 'wrap',
  },
  bubbleMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
  },
  timestampText: {
    fontSize: 9,
    color: '#9CA3AF',
  },
  timestampTextMe: {
    color: '#D1FAE5',
  },
  bottomBar: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#E5E7EB33',
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  inputContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  chatInput: {
    flex: 1,
    borderRadius: 18,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 13,
    minWidth: 0,
  },
  sendButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  sendIcon: {
    color: '#FFFFFF',
    fontSize: 14,
    marginLeft: 2,
  },
});
