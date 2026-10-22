import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:air_is_drop/core/services/ftp_transfer_engine.dart';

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

void main() {
  test('diagnose parity-aware system', () {
    final gf = GaloisField()..initialize();
    final encoder = ReedSolomonEncoder(galoisField: gf);

    const run = 0;
    final dataBlock = Uint8List(rsDataSize);
    for (int i = 0; i < dataBlock.length; i++) {
      dataBlock[i] = i;
    }
    final encoded = encoder.encode(dataBlock);

    final erasureLocations = <int>[];
    for (int i = 0; i < 34; i++) {
      erasureLocations.add((i * 7 + run) % rsBlockSize);
    }
    for (final pos in erasureLocations) {
      encoded[pos] = 0;
    }

    final dataPos = erasureLocations.where((p) => p < rsDataSize).toSet().toList()..sort();
    final parityPos = erasureLocations.where((p) => p >= rsDataSize).toSet().toList()..sort();
    final m = dataPos.length;
    final rhs = degSynd(encoded, gf);
    print('rhs (deg syndromes of received): ${rhs.take(6)}');

    // Build h.
    final h = <List<int>>[];
    for (int i = 0; i < rsDataSize; i++) {
      final unit = Uint8List(rsDataSize);
      unit[i] = 1;
      final encb = encoder.encode(unit);
      h.add(encb.sublist(rsDataSize));
    }

    // Linearity sanity check: parity(dataBlock) == Σ dataBlock[i]·h[i].
    final refPar = List<int>.filled(rsParitySize, 0);
    for (int i = 0; i < rsDataSize; i++) {
      for (int c = 0; c < rsParitySize; c++) {
        refPar[c] = gf.add(refPar[c], gf.multiply(dataBlock[i], h[i][c]));
      }
    }
    final truePar = encoder.encode(dataBlock).sublist(rsDataSize);
    print('parity linearity holds: ${() {
      for (int c = 0; c < rsParitySize; c++) {
        if (refPar[c] != truePar[c]) return false;
      }
      return true;
    }()}');

    final qIdx = parityPos.map((q) => q - rsDataSize).toList();
    final erasedDataSet = dataPos.toSet();

    final qCol = List.generate(
      parityPos.length,
      (qi) {
        final col = qIdx[qi];
        int acc = 0;
        for (int j = 0; j < rsDataSize; j++) {
          if (!erasedDataSet.contains(j)) {
            acc = gf.add(acc, gf.multiply(encoded[j], h[j][col]));
          }
        }
        return acc;
      },
      growable: false,
    );

    // Check: qCol[qi] + Σ_p trueData[p]·h[p][col] == truePar[col]
    for (int qi = 0; qi < parityPos.length; qi++) {
      final col = qIdx[qi];
      int lhs = qCol[qi];
      for (final p in dataPos) {
        lhs = gf.add(lhs, gf.multiply(dataBlock[p], h[p][col]));
      }
      print('qCol consistency col=$col: ${lhs == truePar[col]} (qCol=${qCol[qi]}, true=${truePar[col]})');
    }

    final shiftedRhs = List<int>.from(rhs);
    for (int qi = 0; qi < parityPos.length; qi++) {
      final q = parityPos[qi];
      for (int k = 0; k < rsParitySize; k++) {
        final a = gf.exp[(k * (rsBlockSize - 1 - q)) % 255];
        shiftedRhs[k] = gf.add(shiftedRhs[k], gf.multiply(qCol[qi], a));
      }
    }

    // Build system matrix.
    final aug = List.generate(
      rsParitySize,
      (k) {
        final row = List<int>.filled(m + 1, 0);
        for (int pi = 0; pi < m; pi++) {
          final p = dataPos[pi];
          int coeff = gf.exp[(k * (rsBlockSize - 1 - p)) % 255];
          for (int qi = 0; qi < parityPos.length; qi++) {
            coeff = gf.add(coeff, gf.multiply(h[p][qIdx[qi]], gf.exp[(k * (rsBlockSize - 1 - parityPos[qi])) % 255]));
          }
          row[pi] = coeff;
        }
        row[m] = shiftedRhs[k];
        return row;
      },
      growable: false,
    );

    // Gaussian elimination.
    for (int col = 0; col < m; col++) {
      int pivot = -1;
      for (int rowIdx = col; rowIdx < rsParitySize; rowIdx++) {
        if (aug[rowIdx][col] != 0) {
          pivot = rowIdx;
          break;
        }
      }
      if (pivot == -1) {
        print('SINGULAR at col $col');
        return;
      }
      if (pivot != col) {
        final tmp = aug[col];
        aug[col] = aug[pivot];
        aug[pivot] = tmp;
      }
      final inv = gf.invert(aug[col][col]);
      for (int c = 0; c <= m; c++) {
        aug[col][c] = gf.multiply(aug[col][c], inv);
      }
      for (int rowIdx = 0; rowIdx < rsParitySize; rowIdx++) {
        if (rowIdx != col && aug[rowIdx][col] != 0) {
          final f = aug[rowIdx][col];
          for (int c = 0; c <= m; c++) {
            aug[rowIdx][c] = gf.add(aug[rowIdx][c], gf.multiply(f, aug[col][c]));
          }
        }
      }
    }

    final solved = List.generate(m, (pi) => aug[pi][m]);
    int badCount = 0;
    for (int pi = 0; pi < m; pi++) {
      if (solved[pi] != dataBlock[dataPos[pi]]) badCount++;
    }
    print('solved wrong magnitudes: $badCount / $m');
    for (int pi = 0; pi < m && pi < 8; pi++) {
      print('  pos ${dataPos[pi]}: got ${solved[pi]} want ${dataBlock[dataPos[pi]]}');
    }

    // Verify full codeword from solved data.
    final corrected = Uint8List.fromList(encoded);
    for (int pi = 0; pi < m; pi++) {
      corrected[dataPos[pi]] = solved[pi];
    }
    for (int qi = 0; qi < parityPos.length; qi++) {
      int acc = 0;
      for (int j = 0; j < rsDataSize; j++) {
        acc = gf.add(acc, gf.multiply(corrected[j], h[j][qIdx[qi]]));
      }
      corrected[parityPos[qi]] = acc;
    }
    final vs = degSynd(corrected, gf);
    print('corrected-block deg syndromes all zero: ${vs.every((v) => v == 0)}');
    print('corrected data match: ${() {
      for (int i = 0; i < rsDataSize; i++) {
        if (corrected[i] != dataBlock[i]) return false;
      }
      return true;
    }()}');
  });
}
