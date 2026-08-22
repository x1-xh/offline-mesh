import * as Notifications from 'expo-notifications';
import { PermissionsAndroid, Platform } from 'react-native';

// Configure foreground notification presentation behavior
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
    shouldShowBanner: true,
    shouldShowList: true,
    priority: Notifications.AndroidNotificationPriority.HIGH,
  }),
});

export async function setupNotificationChannels(): Promise<void> {
  if (Platform.OS === 'android') {
    try {
      await Notifications.setNotificationChannelAsync('mesh-messages', {
        name: 'Mesh Messages',
        importance: Notifications.AndroidImportance.MAX,
        vibrationPattern: [0, 250, 250, 250],
        lightColor: '#10B981',
        enableVibrate: true,
        showBadge: true,
        enableLights: true,
        lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
      });

      await Notifications.setNotificationChannelAsync('mesh-sos', {
        name: 'Emergency SOS Alerts',
        importance: Notifications.AndroidImportance.MAX,
        vibrationPattern: [0, 500, 200, 500, 200, 500],
        lightColor: '#EF4444',
        enableVibrate: true,
        bypassDnd: true,
        showBadge: true,
        enableLights: true,
        lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
      });
    } catch (err) {
      console.warn('[Mesh Notifications] Channel setup note:', err);
    }
  }
}

export async function requestNotificationPermissions(): Promise<boolean> {
  if (Platform.OS === 'web') return false;

  try {
    if (Platform.OS === 'android') {
      const apiLevel = Number(Platform.Version);
      if (apiLevel >= 33) {
        const hasPerm = await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
        if (!hasPerm) {
          const res = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
          console.log('[Mesh Notifications] POST_NOTIFICATIONS request result:', res);
        }
      }
    }

    const { status: existingStatus } = await Notifications.getPermissionsAsync();
    let finalStatus = existingStatus;

    if (existingStatus !== 'granted') {
      const { status } = await Notifications.requestPermissionsAsync();
      finalStatus = status;
    }

    await setupNotificationChannels();
    return finalStatus === 'granted';
  } catch (err) {
    console.warn('[Mesh Notifications] Permission error:', err);
    return false;
  }
}

export async function presentMeshNotification(
  senderName: string,
  messageText: string,
  chatId: string,
  isSos = false,
): Promise<void> {
  if (Platform.OS === 'web') return;

  try {
    const title = isSos ? '🚨 EMERGENCY SOS BEACON' : `💬 ${senderName}`;
    const cleanBody = messageText.replace(/\n/g, ' ').slice(0, 120);
    const targetChannelId = isSos ? 'mesh-sos' : 'mesh-messages';

    // Ensure channels are set up
    await setupNotificationChannels();

    await Notifications.scheduleNotificationAsync({
      content: {
        title,
        body: cleanBody,
        data: { chatId, isSos },
        sound: true, // Use system default notification sound
        color: isSos ? '#EF4444' : '#10B981',
        priority: isSos
          ? Notifications.AndroidNotificationPriority.MAX
          : Notifications.AndroidNotificationPriority.HIGH,
      },
      trigger: Platform.OS === 'android' ? { channelId: targetChannelId } : null,
    });
  } catch (err) {
    console.warn('[Mesh Notifications] Failed to schedule notification:', err);
  }
}

export function subscribeNotificationClicks(
  onNotificationClick: (chatId: string) => void,
): () => void {
  if (Platform.OS === 'web') return () => {};

  const subscription = Notifications.addNotificationResponseReceivedListener((response) => {
    const data = response.notification.request.content.data;
    if (data?.chatId && typeof data.chatId === 'string') {
      onNotificationClick(data.chatId);
    }
  });

  return () => {
    subscription.remove();
  };
}
