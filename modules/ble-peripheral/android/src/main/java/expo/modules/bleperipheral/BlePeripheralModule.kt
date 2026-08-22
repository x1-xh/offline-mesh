package expo.modules.bleperipheral

import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothGattDescriptor
import android.bluetooth.BluetoothGattServer
import android.bluetooth.BluetoothGattServerCallback
import android.bluetooth.BluetoothGattService
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.bluetooth.le.AdvertiseCallback
import android.bluetooth.le.AdvertiseData
import android.bluetooth.le.AdvertiseSettings
import android.bluetooth.le.BluetoothLeAdvertiser
import android.content.Context
import android.os.ParcelUuid
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

class BlePeripheralModule : Module() {
  private var isAdv = false
  private var advertiser: BluetoothLeAdvertiser? = null
  private var gattServer: BluetoothGattServer? = null
  private var advertiseCallback: AdvertiseCallback? = null
  private var messageCharacteristic: BluetoothGattCharacteristic? = null
  private val connectedCentrals = ConcurrentHashMap.newKeySet<BluetoothDevice>()

  private val context: Context
    get() = appContext.reactContext ?: throw Exception("React context not available")

  override fun definition() = ModuleDefinition {
    Name("BlePeripheralModule")

    Events("onMessageReceived")

    AsyncFunction("startAdvertising") { serviceUuid: String, characteristicUuid: String, localName: String, promise: Promise ->
      try {
        val bluetoothManager = context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager
        val bluetoothAdapter = bluetoothManager?.adapter

        if (bluetoothAdapter == null || !bluetoothAdapter.isEnabled) {
          promise.reject("BLE_OFF", "Bluetooth is not enabled", null)
          return@AsyncFunction
        }

        advertiser = bluetoothAdapter.bluetoothLeAdvertiser
        if (advertiser == null) {
          promise.reject("UNSUPPORTED", "BLE Advertising is not supported on this device", null)
          return@AsyncFunction
        }

        // Open GATT Server and register service
        gattServer?.close()
        connectedCentrals.clear()

        val gattCallback = object : BluetoothGattServerCallback() {
          override fun onConnectionStateChange(device: BluetoothDevice?, status: Int, newState: Int) {
            super.onConnectionStateChange(device, status, newState)
            if (device != null) {
              if (newState == BluetoothProfile.STATE_CONNECTED) {
                connectedCentrals.add(device)
              } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
                connectedCentrals.remove(device)
              }
            }
          }

          override fun onMtuChanged(device: BluetoothDevice?, mtu: Int) {
            super.onMtuChanged(device, mtu)
          }

          override fun onCharacteristicReadRequest(
            device: BluetoothDevice?,
            requestId: Int,
            offset: Int,
            characteristic: BluetoothGattCharacteristic?
          ) {
            super.onCharacteristicReadRequest(device, requestId, offset, characteristic)
            if (device != null) {
              try {
                val dummyBytes = "{}".toByteArray(Charsets.UTF_8)
                gattServer?.sendResponse(device, requestId, BluetoothGatt.GATT_SUCCESS, 0, dummyBytes)
              } catch (e: Exception) {
                // Ignore
              }
            }
          }

          override fun onDescriptorWriteRequest(
            device: BluetoothDevice?,
            requestId: Int,
            descriptor: BluetoothGattDescriptor?,
            preparedWrite: Boolean,
            responseNeeded: Boolean,
            offset: Int,
            value: ByteArray?
          ) {
            super.onDescriptorWriteRequest(device, requestId, descriptor, preparedWrite, responseNeeded, offset, value)
            if (responseNeeded && device != null) {
              try {
                gattServer?.sendResponse(device, requestId, BluetoothGatt.GATT_SUCCESS, 0, null)
              } catch (e: Exception) {
                // Ignore
              }
            }
          }

          override fun onDescriptorReadRequest(
            device: BluetoothDevice?,
            requestId: Int,
            offset: Int,
            descriptor: BluetoothGattDescriptor?
          ) {
            super.onDescriptorReadRequest(device, requestId, offset, descriptor)
            if (device != null) {
              try {
                val value = android.bluetooth.BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE
                gattServer?.sendResponse(device, requestId, BluetoothGatt.GATT_SUCCESS, 0, value)
              } catch (e: Exception) {
                // Ignore
              }
            }
          }

          override fun onCharacteristicWriteRequest(
            device: BluetoothDevice?,
            requestId: Int,
            characteristic: BluetoothGattCharacteristic?,
            preparedWrite: Boolean,
            responseNeeded: Boolean,
            offset: Int,
            value: ByteArray?
          ) {
            super.onCharacteristicWriteRequest(device, requestId, characteristic, preparedWrite, responseNeeded, offset, value)

            // Always immediately respond with GATT_SUCCESS to avoid Central timeout
            if (responseNeeded && device != null) {
              try {
                gattServer?.sendResponse(device, requestId, BluetoothGatt.GATT_SUCCESS, 0, null)
              } catch (e: Exception) {
                // Ignore sendResponse error
              }
            }

            if (value != null && value.isNotEmpty()) {
              val payloadStr = String(value, Charsets.UTF_8)
              val senderAddr = device?.address ?: "unknown"

              sendEvent(
                "onMessageReceived",
                mapOf(
                  "data" to payloadStr,
                  "sender" to senderAddr
                )
              )
            }
          }
        }

        gattServer = bluetoothManager.openGattServer(context, gattCallback)

        val service = BluetoothGattService(
          UUID.fromString(serviceUuid),
          BluetoothGattService.SERVICE_TYPE_PRIMARY
        )

        val characteristic = BluetoothGattCharacteristic(
          UUID.fromString(characteristicUuid),
          BluetoothGattCharacteristic.PROPERTY_READ or
              BluetoothGattCharacteristic.PROPERTY_WRITE or
              BluetoothGattCharacteristic.PROPERTY_WRITE_NO_RESPONSE or
              BluetoothGattCharacteristic.PROPERTY_NOTIFY,
          BluetoothGattCharacteristic.PERMISSION_READ or BluetoothGattCharacteristic.PERMISSION_WRITE
        )

        val cccd = android.bluetooth.BluetoothGattDescriptor(
          UUID.fromString("00002902-0000-1000-8000-00805f9b34fb"),
          android.bluetooth.BluetoothGattDescriptor.PERMISSION_READ or android.bluetooth.BluetoothGattDescriptor.PERMISSION_WRITE
        )
        characteristic.addDescriptor(cccd)

        service.addCharacteristic(characteristic)
        gattServer?.addService(service)
        messageCharacteristic = characteristic

        val settings = AdvertiseSettings.Builder()
          .setAdvertiseMode(AdvertiseSettings.ADVERTISE_MODE_LOW_LATENCY)
          .setTxPowerLevel(AdvertiseSettings.ADVERTISE_TX_POWER_HIGH)
          .setConnectable(true)
          .build()

        val data = AdvertiseData.Builder()
          .addServiceUuid(ParcelUuid.fromString(serviceUuid))
          .setIncludeDeviceName(false)
          .build()

        val scanResponse = AdvertiseData.Builder()
          .setIncludeDeviceName(false)
          .build()

        if (advertiseCallback != null && advertiser != null) {
          try {
            advertiser?.stopAdvertising(advertiseCallback)
          } catch (e: Exception) {
            // Ignore
          }
        }

        advertiseCallback = object : AdvertiseCallback() {
          override fun onStartSuccess(settingsInEffect: AdvertiseSettings?) {
            isAdv = true
            promise.resolve(true)
          }

          override fun onStartFailure(errorCode: Int) {
            if (errorCode == AdvertiseCallback.ADVERTISE_FAILED_ALREADY_STARTED) {
              isAdv = true
              promise.resolve(true)
            } else {
              isAdv = false
              promise.reject("ADV_FAILED", "Advertising failed with error code: $errorCode", null)
            }
          }
        }

        advertiser?.startAdvertising(settings, data, scanResponse, advertiseCallback)
      } catch (e: Exception) {
        isAdv = false
        promise.reject("EXCEPTION", e.message ?: "Unknown error starting advertising", e)
      }
    }

    AsyncFunction("stopAdvertising") { promise: Promise ->
      try {
        if (advertiser != null && advertiseCallback != null) {
          advertiser?.stopAdvertising(advertiseCallback)
        }
        gattServer?.close()
        gattServer = null
        messageCharacteristic = null
        connectedCentrals.clear()
        isAdv = false
        promise.resolve(true)
      } catch (e: Exception) {
        promise.resolve(false)
      }
    }

    Function("isAdvertising") {
      return@Function isAdv
    }

    AsyncFunction("notifyConnectedCentrals") { message: String, promise: Promise ->
      try {
        val server = gattServer
        val char = messageCharacteristic
        if (server == null || char == null) {
          promise.resolve(false)
          return@AsyncFunction
        }

        val bytes = message.toByteArray(Charsets.UTF_8)
        char.value = bytes
        for (dev in connectedCentrals) {
          server.notifyCharacteristicChanged(dev, char, false)
        }
        promise.resolve(true)
      } catch (e: Exception) {
        promise.reject("NOTIFY_FAILED", e.message ?: "Failed to notify centrals", e)
      }
    }
  }
}
