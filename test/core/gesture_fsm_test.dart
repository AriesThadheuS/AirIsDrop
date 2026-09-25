import 'package:flutter_test/flutter_test.dart';
import 'package:air_is_drop/core/gesture_fsm.dart';
import 'package:air_is_drop/core/normalization.dart';

/// Synthetic landmark generator for an Open Palm (wide inner palm spread, innerPalmRatio > 1.35)
List<Landmark3D> createOpenPalmLandmarks() {
  final wrist = Landmark3D(0.5, 0.5, 0.0);
  final landmarks = List.generate(21, (i) {
    if (i == 0) return wrist;
    if (i == 1) return Landmark3D(0.0, 0.2, 0.0);   // Thumb CMC spread very wide
    if (i == 5) return Landmark3D(0.2, 0.3, 0.0);   // Index MCP
    if (i == 9) return Landmark3D(0.5, 0.4, 0.0);   // Middle MCP (base width = 0.1)
    if (i == 13) return Landmark3D(0.8, 0.3, 0.0);  // Ring MCP
    if (i == 17) return Landmark3D(1.0, 0.2, 0.0);  // Pinky MCP spread very wide

    // Tips and PIPs extended far away
    if (i == 8 || i == 12 || i == 16 || i == 20) {
      return Landmark3D(0.1 + (i / 20) * 0.8, 0.0, 0.0);
    }
    return Landmark3D(0.5, 0.4, 0.0);
  });
  return landmarks;
}

/// Synthetic landmark generator for a Closed Fist (innerPalmRatio < 1.15 and folded fingers)
List<Landmark3D> createFistLandmarks() {
  final wrist = Landmark3D(0.5, 0.8, 0.0);
  final landmarks = List.generate(21, (i) {
    if (i == 0) return wrist;
    // MCPs tight around center
    if (i == 1) return Landmark3D(0.49, 0.41, 0.0);  // Thumb CMC
    if (i == 5) return Landmark3D(0.495, 0.405, 0.0); // Index MCP
    if (i == 9) return Landmark3D(0.5, 0.4, 0.0);    // Middle MCP
    if (i == 13) return Landmark3D(0.505, 0.405, 0.0);// Ring MCP
    if (i == 17) return Landmark3D(0.51, 0.41, 0.0);  // Pinky MCP

    // Folded fingers close to wrist
    if (i == 8 || i == 12 || i == 16 || i == 20) {
      return Landmark3D(0.5, 0.75, 0.0);
    }
    return Landmark3D(0.5, 0.5, 0.0);
  });
  return landmarks;
}

void main() {
  group('GestureFSM Integration Tests', () {
    test('Verify Open Palm landmark metrics', () {
      final openPalm = createOpenPalmLandmarks();
      final ratio = GestureFSM.calculateInnerPalmRatio(openPalm);
      expect(ratio > GestureFSM.tOpenRatio, true);
      expect(GestureFSM.isOpenPalm(ratio), true);
    });

    test('Verify Fist landmark metrics', () {
      final fist = createFistLandmarks();
      final ratio = GestureFSM.calculateInnerPalmRatio(fist);
      expect(ratio < GestureFSM.tFistRatio, true);
      expect(GestureFSM.isFist(fist, ratio), true);
    });

    test('Sender Sequence: WAITING -> OPEN_PALM_DETECTED -> FIST_LOCKED', () {
      final fsm = GestureFSM(mode: GestureMode.sender);

      expect(fsm.state, GestureState.waiting);
      expect(fsm.isLocked, false);

      final openPalm = createOpenPalmLandmarks();
      final fist = createFistLandmarks();

      // Step 1: Feed Open Palm frame
      bool locked = fsm.processFrame(openPalm);
      expect(fsm.state, GestureState.openPalmDetected);
      expect(fsm.isOpenPalmDetected, true);
      expect(locked, false);

      // Step 2: Feed Fist frame #1 (minFistFrames = 2)
      locked = fsm.processFrame(fist);
      expect(fsm.state, GestureState.openPalmDetected);
      expect(locked, false);

      // Step 3: Feed Fist frame #2 -> triggers PARTIAL_CLOSE_GRAB
      locked = fsm.processFrame(fist);
      expect(fsm.state, GestureState.partialCloseGrab);
      expect(fsm.isFistLocked, true);
      expect(fsm.isLocked, true);
      expect(locked, true);
    });

    test('Sender Sequence Rejection: Fist-First staying in WAITING', () {
      final fsm = GestureFSM(mode: GestureMode.sender);

      expect(fsm.state, GestureState.waiting);

      final fist = createFistLandmarks();

      // Feed Fist frame while in WAITING -> must be rejected and stay in WAITING
      bool locked = fsm.processFrame(fist);
      expect(fsm.state, GestureState.waiting);
      expect(fsm.isLocked, false);
      expect(locked, false);
    });

    test('Receiver Sequence: WAITING -> FIST_DETECTED -> OPEN_PALM_RELEASE', () {
      final fsm = GestureFSM(mode: GestureMode.receiver);

      expect(fsm.state, GestureState.waiting);

      final openPalm = createOpenPalmLandmarks();
      final fist = createFistLandmarks();

      // Step 1: Feed Fist frame
      bool locked = fsm.processFrame(fist);
      expect(fsm.state, GestureState.fistDetected);
      expect(fsm.isFistDetected, true);
      expect(locked, false);

      // Step 2: Feed Open Palm frame #1 (minOpenFrames = 2)
      locked = fsm.processFrame(openPalm);
      expect(fsm.state, GestureState.fistDetected);
      expect(locked, false);

      // Step 3: Feed Open Palm frame #2 -> triggers OPEN_PALM_RELEASE
      locked = fsm.processFrame(openPalm);
      expect(fsm.state, GestureState.openPalmRelease);
      expect(fsm.isOpenPalmLocked, true);
      expect(fsm.isLocked, true);
      expect(locked, true);
    });

    test('Receiver Sequence Rejection: Open-Palm-First staying in WAITING', () {
      final fsm = GestureFSM(mode: GestureMode.receiver);

      expect(fsm.state, GestureState.waiting);

      final openPalm = createOpenPalmLandmarks();

      // Feed Open Palm frame while in WAITING -> must be rejected and stay in WAITING
      bool locked = fsm.processFrame(openPalm);
      expect(fsm.state, GestureState.waiting);
      expect(fsm.isLocked, false);
      expect(locked, false);
    });

    test('Reset clears state back to WAITING', () {
      final fsm = GestureFSM(mode: GestureMode.sender);
      final openPalm = createOpenPalmLandmarks();

      fsm.processFrame(openPalm);
      expect(fsm.state, GestureState.openPalmDetected);

      fsm.reset();
      expect(fsm.state, GestureState.waiting);
      expect(fsm.isLocked, false);
    });
  });
}