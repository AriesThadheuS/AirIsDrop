import 'dart:math';
import 'package:flutter_test/flutter_test.dart';
import 'package:air_is_drop/core/gesture_fsm.dart';
import 'package:air_is_drop/core/normalization.dart';

void main() {
  group('MATRIX 1: GESTURE FSM & LANDMARK VECTOR MATH', () {
    late GestureFSM senderFsm;
    late GestureFSM receiverFsm;

    setUp(() {
      senderFsm = GestureFSM(mode: GestureMode.sender);
      receiverFsm = GestureFSM(mode: GestureMode.receiver);
    });

    List<Landmark3D> createLandmarks(double fingertipDist) {
      final list = List<Landmark3D>.generate(21, (_) => const Landmark3D(0, 0, 0));
      list[0] = const Landmark3D(0, 0, 0); // Wrist
      list[9] = const Landmark3D(0, 1.0, 0); // Middle MCP
      list[8] = Landmark3D(0, fingertipDist, 0); // Index Tip
      list[12] = Landmark3D(0, fingertipDist, 0); // Middle Tip
      list[16] = Landmark3D(0, fingertipDist, 0); // Ring Tip
      list[20] = Landmark3D(0, fingertipDist, 0); // Pinky Tip
      return list;
    }

    test('1.1: verify curl ratio math with synthetic 21 landmark 3D vectors', () {
      final openPalmLandmarks = createLandmarks(1.4);
      final ratio = GestureFSM.calculateCurlRatio(openPalmLandmarks);
      expect(ratio, greaterThanOrEqualTo(1.30));
    });

    test('1.2: Sender sequence OPEN_PALM -> PARTIAL_CLOSE triggers ON_DATA_GRABBED', () {
      // Step 1: Open palm frame
      final openPalm = createLandmarks(1.4);
      senderFsm.processFrame(openPalm);
      expect(senderFsm.state, GestureState.openPalmDetected);
      expect(senderFsm.isGrabbed, isFalse);

      // Step 2: Partial close grab frame (ratio ~ 1.20)
      final partialClose = createLandmarks(1.20);
      senderFsm.processFrame(partialClose);
      senderFsm.processFrame(partialClose); // Requires minGrabFrames = 2
      expect(senderFsm.isGrabbed, isTrue);
      expect(senderFsm.state, GestureState.partialCloseGrab);
    });

    test('1.3: Receiver sequence FIST_CLOSED -> OPEN_PALM triggers ON_DATA_RELEASED', () {
      // Step 1: Fist closed frame (ratio ~ 0.8)
      final fistClosed = createLandmarks(0.80);
      receiverFsm.processFrame(fistClosed);
      expect(receiverFsm.state, GestureState.fistDetected);
      expect(receiverFsm.isReleased, isFalse);

      // Step 2: Open palm release frame (ratio ~ 1.40)
      final openRelease = createLandmarks(1.40);
      receiverFsm.processFrame(openRelease);
      receiverFsm.processFrame(openRelease); // Requires minReleaseFrames = 2
      expect(receiverFsm.isReleased, isTrue);
      expect(receiverFsm.state, GestureState.openPalmRelease);
    });
  });

  group('MATRIX 3: 3D HAVERSINE SPATIAL GEOFENCING MATH', () {
    double calculateHaversineMeters(double lat1, double lon1, double lat2, double lon2) {
      const double r = 6371000.0; // Earth radius in meters
      final dLat = (lat2 - lat1) * (pi / 180.0);
      final dLon = (lon2 - lon1) * (pi / 180.0);

      final a = sin(dLat / 2) * sin(dLat / 2) +
          cos(lat1 * (pi / 180.0)) * cos(lat2 * (pi / 180.0)) * sin(dLon / 2) * sin(dLon / 2);

      final c = 2 * atan2(sqrt(a), sqrt(1 - a));
      return r * c;
    }

    test('3.1: Distance d = 5.2m is within 10m threshold', () {
      final dist = calculateHaversineMeters(37.7749, -122.4194, 37.774947, -122.4194);
      expect(dist, lessThanOrEqualTo(10.0));
    });

    test('3.2: Distance d = 10.1m exceeds 10m spatial constraint', () {
      final dist = calculateHaversineMeters(37.7749, -122.4194, 37.7750, -122.4194);
      expect(dist, greaterThan(10.0));
    });
  });
}