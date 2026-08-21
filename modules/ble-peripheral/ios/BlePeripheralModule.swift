import ExpoModulesCore
import CoreBluetooth

class PeripheralDelegateHandler: NSObject, CBPeripheralManagerDelegate {
  weak var module: BlePeripheralModule?

  init(module: BlePeripheralModule) {
    self.module = module
    super.init()
  }

  func peripheralManagerDidUpdateState(_ peripheral: CBPeripheralManager) {
    module?.handleStateUpdate(peripheral)
  }

  func peripheralManager(_ peripheral: CBPeripheralManager, didAdd service: CBService, error: Error?) {
    if let error = error {
      print("[BlePeripheral] Failed to add service: \(error.localizedDescription)")
    } else {
      print("[BlePeripheral] Service added successfully: \(service.uuid)")
    }
  }

  func peripheralManagerDidStartAdvertising(_ peripheral: CBPeripheralManager, error: Error?) {
    module?.handleAdvertisingStarted(error: error)
  }

  func peripheralManager(_ peripheral: CBPeripheralManager, didReceiveRead request: CBATTRequest) {
    if let char = module?.messageCharacteristic, request.characteristic.uuid == char.uuid {
      request.value = "{}".data(using: .utf8)
      peripheral.respond(to: request, withResult: .success)
    } else {
      peripheral.respond(to: request, withResult: .attributeNotFound)
    }
  }

  func peripheralManager(_ peripheral: CBPeripheralManager, didReceiveWrite requests: [CBATTRequest]) {
    guard !requests.isEmpty else { return }

    for request in requests {
      if let value = request.value, let messageStr = String(data: value, encoding: .utf8) {
        let sender = request.central.identifier.uuidString
        DispatchQueue.main.async { [weak self] in
          self?.module?.handleIncomingWrite(message: messageStr, sender: sender)
        }
      }
    }

    if let firstRequest = requests.first {
      peripheral.respond(to: firstRequest, withResult: .success)
    }
  }

  func peripheralManager(_ peripheral: CBPeripheralManager, central: CBCentral, didSubscribeTo characteristic: CBCharacteristic) {
    print("[BlePeripheral] Central subscribed: \(central.identifier.uuidString)")
  }

  func peripheralManager(_ peripheral: CBPeripheralManager, central: CBCentral, didUnsubscribeFrom characteristic: CBCharacteristic) {
    print("[BlePeripheral] Central unsubscribed: \(central.identifier.uuidString)")
  }
}

public class BlePeripheralModule: Module {
  internal var messageCharacteristic: CBMutableCharacteristic?
  private var peripheralManager: CBPeripheralManager?
  private var delegateHandler: PeripheralDelegateHandler?
  private var isAdv: Bool = false
  private var shouldAdvertise: Bool = false
  private var targetServiceUuid: CBUUID?
  private var targetCharUuid: CBUUID?
  private var targetLocalName: String = "MeshNode"

  public func definition() -> ModuleDefinition {
    Name("BlePeripheralModule")

    Events("onMessageReceived")

    Function("startAdvertising") { (serviceUuid: String, characteristicUuid: String, localName: String) -> Bool in
      print("[BlePeripheral] startAdvertising called: service=\(serviceUuid) char=\(characteristicUuid) name=\(localName)")

      self.targetServiceUuid = CBUUID(string: serviceUuid)
      self.targetCharUuid = CBUUID(string: characteristicUuid)
      self.targetLocalName = localName
      self.shouldAdvertise = true

      if self.delegateHandler == nil {
        self.delegateHandler = PeripheralDelegateHandler(module: self)
      }

      if self.peripheralManager == nil {
        print("[BlePeripheral] Creating CBPeripheralManager...")
        self.peripheralManager = CBPeripheralManager(
          delegate: self.delegateHandler,
          queue: DispatchQueue.main,
          options: [CBPeripheralManagerOptionShowPowerAlertKey: false]
        )
      } else if self.peripheralManager?.state == .poweredOn {
        print("[BlePeripheral] Already PoweredOn, starting immediately")
        self.beginAdvertising()
      } else {
        print("[BlePeripheral] Waiting for PoweredOn state (current: \(self.peripheralManager?.state.rawValue ?? -1))")
      }

      return true
    }

    Function("stopAdvertising") { () -> Bool in
      print("[BlePeripheral] stopAdvertising called")
      self.shouldAdvertise = false
      if let pm = self.peripheralManager {
        pm.stopAdvertising()
        pm.removeAllServices()
      }
      self.messageCharacteristic = nil
      self.isAdv = false
      return true
    }

    Function("isAdvertising") { () -> Bool in
      return self.isAdv
    }

    Function("notifyConnectedCentrals") { (message: String) -> Bool in
      guard let pm = self.peripheralManager, let char = self.messageCharacteristic else {
        return false
      }
      if let data = message.data(using: .utf8) {
        return pm.updateValue(data, for: char, onSubscribedCentrals: nil)
      }
      return false
    }
  }

  internal func handleStateUpdate(_ peripheral: CBPeripheralManager) {
    let stateStr: String
    switch peripheral.state {
    case .poweredOn: stateStr = "PoweredOn"
    case .poweredOff: stateStr = "PoweredOff"
    case .unauthorized: stateStr = "Unauthorized"
    case .unsupported: stateStr = "Unsupported"
    case .resetting: stateStr = "Resetting"
    case .unknown: stateStr = "Unknown"
    @unknown default: stateStr = "Other(\(peripheral.state.rawValue))"
    }
    print("[BlePeripheral] CBPeripheralManager state: \(stateStr)")

    if peripheral.state == .poweredOn && self.shouldAdvertise {
      self.beginAdvertising()
    } else if peripheral.state != .poweredOn {
      self.isAdv = false
    }
  }

  private func beginAdvertising() {
    guard let pm = self.peripheralManager, pm.state == .poweredOn,
          let serviceUuid = self.targetServiceUuid,
          let charUuid = self.targetCharUuid else {
      print("[BlePeripheral] beginAdvertising: preconditions not met")
      return
    }

    print("[BlePeripheral] Setting up GATT service and starting advertising...")

    pm.stopAdvertising()
    pm.removeAllServices()

    let characteristic = CBMutableCharacteristic(
      type: charUuid,
      properties: [.read, .write, .writeWithoutResponse, .notify],
      value: nil,
      permissions: [.readable, .writeable]
    )

    let service = CBMutableService(type: serviceUuid, primary: true)
    service.characteristics = [characteristic]
    pm.add(service)
    self.messageCharacteristic = characteristic

    let advertisementData: [String: Any] = [
      CBAdvertisementDataServiceUUIDsKey: [serviceUuid],
      CBAdvertisementDataLocalNameKey: self.targetLocalName
    ]

    pm.startAdvertising(advertisementData)
    print("[BlePeripheral] pm.startAdvertising() called")
  }

  internal func handleAdvertisingStarted(error: Error?) {
    if let error = error {
      print("[BlePeripheral] ❌ Advertising FAILED: \(error.localizedDescription)")
      self.isAdv = false
    } else {
      print("[BlePeripheral] ✅ Advertising CONFIRMED active")
      self.isAdv = true
    }
  }

  internal func handleIncomingWrite(message: String, sender: String) {
    print("[BlePeripheral] Received GATT write from \(sender): \(message)")
    sendEvent("onMessageReceived", [
      "data": message,
      "sender": sender
    ])
  }
}
