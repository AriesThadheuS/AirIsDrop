import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:air_is_drop/core/services/ftp_transfer_engine.dart';

void main() {
  test('diagnose 34-erasure decode', () {
    final gf = GaloisField()..initialize();
    final encoder = ReedSolomonEncoder(galoisField: gf);
    final decoder = ReedSolomonDecoder(galoisField: gf);

    const run = 0;
    final dataBlock = Uint8List(rsDataSize);
    for (int i = 0; i < dataBlock.length; i++) {
      dataBlock[i] = (run * 256 + i) % 256;
    }
    final encoded = encoder.encode(dataBlock);
    // verify deg-aware syndromes zero
    final s = degSynd(encoded, gf);
    print('perfect-block deg syndromes all zero: ${s.every((v) => v == 0)}');

    final erasureLocations = <int>[];
    for (int i = 0; i < 34; i++) {
      erasureLocations.add((i * 7 + run) % rsBlockSize);
    }
    print('erasure locations: $erasureLocations');
    final dataErs = erasureLocations.where((p) => p < rsDataSize).toList()..sort();
    final parErs = erasureLocations.where((p) => p >= rsDataSize).toList()..sort();
    print('data erasures: ${dataErs.length} $dataErs');
    print('parity erasures: ${parErs.length} $parErs');

    for (final pos in erasureLocations) {
      encoded[pos] = 0;
    }

    final decoded = decoder.decode(encoded, erasureLocations);
    print('decoded == null: ${decoded == null}');
    if (decoded != null) {
      bool match = true;
      for (int i = 0; i < rsDataSize; i++) {
        if (decoded[i] != dataBlock[i]) {
          print('mismatch at $i: got ${decoded[i]} want ${dataBlock[i]}');
          match = false;
          break;
        }
      }
      print('match: $match');
    }
    expect(decoded == null || decoded == dataBlock, isTrue); // 34 erasures exceeds MDS cap (32) -> graceful null or full recovery
  });
}

List<int> degSynd(List<int> r, GaloisField gf) {
  final out = <int>[];
  for (int k = 0; k < rsParitySize; k++) {
    int s = 0;
    for (int j = 0; j < r.length; j++) {
      s = gf.add(s, gf.multiply(r[j], gf.exp[(k * (rsBlockSize - 1 - j)) % 255]));
    }
    out.add(s);
  }
  return out;
}
