import { useEffect, useState } from 'react';
import { meshCoordinator } from '../mesh/ble';
import { getUsername, setUsername as saveUsername } from '../mesh/identity';
import { MeshNode, MeshPacket, RelayActivity } from '../mesh/types';

export function useMeshNodes(autoStart = true) {
  const [nodes, setNodes] = useState<MeshNode[]>(meshCoordinator.getDiscoveredNodes());
  const [meshStatus, setMeshStatus] = useState(meshCoordinator.getStatus());
  const [username, setUsernameState] = useState<string | null>(null);
  const [deliveredPackets, setDeliveredPackets] = useState<MeshPacket[]>(
    meshCoordinator.getDeliveredPackets(),
  );
  const [relayActivities, setRelayActivities] = useState<RelayActivity[]>(
    meshCoordinator.getRelayActivities(),
  );

  useEffect(() => {
    getUsername().then((stored) => {
      if (stored) setUsernameState(stored);
    });

    const unsubNodes = meshCoordinator.subscribe((updatedNodes) => {
      setNodes(updatedNodes);
      setMeshStatus(meshCoordinator.getStatus());
      setDeliveredPackets(meshCoordinator.getDeliveredPackets());
      setRelayActivities(meshCoordinator.getRelayActivities());
    });

    const unsubDelivered = meshCoordinator.subscribeDelivered((packet) => {
      setDeliveredPackets(meshCoordinator.getDeliveredPackets());
      setRelayActivities(meshCoordinator.getRelayActivities());
      setMeshStatus(meshCoordinator.getStatus());
    });

    const unsubActivity = meshCoordinator.subscribeRelayActivity((activity) => {
      setRelayActivities(meshCoordinator.getRelayActivities());
      setMeshStatus(meshCoordinator.getStatus());
    });

    if (autoStart) {
      meshCoordinator.startMesh().then(() => {
        setMeshStatus(meshCoordinator.getStatus());
      });
    }

    return () => {
      unsubNodes();
      unsubDelivered();
      unsubActivity();
      if (autoStart) {
        meshCoordinator.stopMesh();
      }
    };
  }, [autoStart]);

  const updateUsername = async (name: string) => {
    const clean = name.trim();
    await saveUsername(clean);
    setUsernameState(clean);
    await meshCoordinator.setLocalUsername(clean);
  };

  const startMesh = async () => {
    const result = await meshCoordinator.startMesh();
    setMeshStatus(meshCoordinator.getStatus());
    return result;
  };

  const stopMesh = async () => {
    await meshCoordinator.stopMesh();
    setMeshStatus(meshCoordinator.getStatus());
  };

  const sendMeshMessage = async (
    destinationNodeId: string,
    message: string,
    ttl = 5,
    senderName?: string,
    recipientName?: string,
  ) => {
    const result = await meshCoordinator.sendMeshMessage(
      destinationNodeId,
      message,
      ttl,
      senderName || username || undefined,
      recipientName,
    );
    setMeshStatus(meshCoordinator.getStatus());
    return result;
  };

  return {
    nodes,
    meshStatus,
    username,
    updateUsername,
    deliveredPackets,
    relayActivities,
    startMesh,
    stopMesh,
    sendMeshMessage,
  };
}
