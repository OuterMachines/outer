import CoreLocation
import Foundation

final class CurrentLocation: NSObject, CLLocationManagerDelegate {
  private let manager = CLLocationManager()
  private let output: URL
  private var located = false

  init(output: URL) {
    self.output = output
    super.init()
    manager.delegate = self
    manager.desiredAccuracy = kCLLocationAccuracyBest
  }

  func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
    switch manager.authorizationStatus {
    case .notDetermined:
      manager.requestWhenInUseAuthorization()
    case .denied:
      finish(["status": "denied"])
    case .restricted:
      finish(["status": "restricted"])
    default:
      if !located {
        located = true
        manager.requestLocation()
      }
    }
  }

  func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
    guard let location = locations.last else { return }
    finish([
      "status": "located",
      "latitude": location.coordinate.latitude,
      "longitude": location.coordinate.longitude,
      "accuracyMeters": location.horizontalAccuracy,
      "capturedAt": capturedAt(location.timestamp),
    ])
  }

  func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
    if (error as? CLError)?.code == .denied {
      finish(["status": "denied"])
    } else {
      finish(["status": "unavailable"])
    }
  }

  private func capturedAt(_ date: Date) -> String {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return formatter.string(from: date)
  }

  func finish(_ result: [String: Any]) {
    if let data = try? JSONSerialization.data(withJSONObject: result) {
      try? data.write(to: output)
    }
    exit(0)
  }
}

let arguments = CommandLine.arguments
guard arguments.count > 1 else { exit(64) }
let currentLocation = CurrentLocation(output: URL(fileURLWithPath: arguments[1]))
DispatchQueue.main.asyncAfter(deadline: .now() + 120) {
  currentLocation.finish(["status": "undetermined"])
}
RunLoop.main.run()
