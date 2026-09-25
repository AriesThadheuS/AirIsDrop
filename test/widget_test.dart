import 'package:flutter_test/flutter_test.dart';
import 'package:air_is_drop/main.dart';

void main() {
  testWidgets('AirIsDrop smoke test', (WidgetTester tester) async {
    await tester.pumpWidget(const AirIsDropApp());
    expect(find.byType(AirIsDropApp), findsOneWidget);
  });
}
