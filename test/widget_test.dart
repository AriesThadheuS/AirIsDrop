import 'package:flutter_test/flutter_test.dart';
import 'package:air_is_drop/core/gesture_fsm.dart';

void main() {
  test('AirIsDrop Gesture FSM Sanity Unit Test', () {
    final fsm = GestureFSM(mode: GestureMode.sender);
    expect(fsm.state, GestureState.waiting);
    expect(fsm.isGrabbed, isFalse);
  });
}
