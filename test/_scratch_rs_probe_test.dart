import 'package:flutter/foundation.dart';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';

import 'package:air_is_drop/core/services/ftp_transfer_engine.dart';

/// Degree-aware syndrome: codeword polynomial C(x) = Σ c_j x^{254-j} (data at
/// high degrees, parity at low degrees), evaluated at α^i.
List<int> syndromeDeg(Uint8List block, GaloisField gf, List<int> exponents) {
  final out = <int>[];
  for (final i in exponents) {
    int s = 0;
    for (int j = 0; j < block.length; j++) {
      s = gf.add(s, gf.multiply(block[j], gf.exp[(i * (254 - j)) % 255]));
    }
    out.add(s);
  }
  return out;
}

/// Solve for unknown values u (one per position in `positions`) such that the
/// corrected block has zero syndromes at `exponents`: GF(256) Gaussian elim.
List<int>? solveErasures(
  Uint8List received,
  GaloisField gf,
  List<int> erasurePositions,
  List<int> exponents, {
  bool degAware = false,
}) {
  final unknowns = erasurePositions.where((p) => p < rsDataSize).toList();
  if (unknowns.length > exponents.length) return null;
  List<int> rhs;
  if (degAware) {
    rhs = syndromeDeg(received, gf, exponents);
  } else {
    rhs = <int>[];
    for (final i in exponents) {
      int s = 0;
      for (int j = 0; j < received.length; j++) {
        s = gf.add(s, gf.multiply(received[j], gf.exp[(j * i) % 255]));
      }
      rhs.add(s);
    }
  }

  final n = unknowns.length;
  final rows = <List<int>>[];
  for (int e = 0; e < exponents.length; e++) {
    final i = exponents[e];
    final row = List<int>.generate(
      n,
      (k) => gf.exp[(i * (degAware ? 254 - unknowns[k] : unknowns[k])) % 255],
    );
    row.add(rhs[e]);
    rows.add(row);
  }

  // Elimination
  int pivotRow = 0;
  for (int col = 0; col < n && pivotRow < rows.length; col++) {
    int sel = -1;
    for (int r = pivotRow; r < rows.length; r++) {
      if (rows[r][col] != 0) {
        sel = r;
        break;
      }
    }
    if (sel == -1) continue;
    final tmp = rows[pivotRow];
    rows[pivotRow] = rows[sel];
    rows[sel] = tmp;

    final pivot = rows[pivotRow][col];
    for (int r = 0; r < rows.length; r++) {
      if (r == pivotRow || rows[r][col] == 0) continue;
      final factor = gf.divide(rows[r][col], pivot);
      for (int c = col; c <= n; c++) {
        rows[r][c] = gf.add(rows[r][c], gf.multiply(factor, rows[pivotRow][c]));
      }
    }
    pivotRow++;
  }

  // Consistency: any row with all-zero coefficients but nonzero rhs → no sol.
  for (final row in rows) {
    bool allZero = true;
    for (int c = 0; c < n; c++) {
      if (row[c] != 0) {
        allZero = false;
        break;
      }
    }
    if (allZero && row[n] != 0) return null;
  }

  // Back-substitution
  final u = List<int>.filled(n, 0);
  for (int r = 0; r < n; r++) {
    final row = rows[r];
    // find pivot col
    int col = 0;
    while (col < n && row[col] == 0) {
      col++;
    }
    if (col == n) continue;
    // rhs - sum(other coefficients * known later u)
    int acc = row[n];
    for (int c = col + 1; c < n; c++) {
      if (row[c] != 0 && u[c] != 0) {
        acc = gf.add(acc, gf.multiply(row[c], u[c]));
      }
    }
    u[col] = gf.divide(acc, row[col]);
  }
  return u;
}

void main() {
  test('scratch: which root convention + erasure solve', () {
    final gf = GaloisField()..initialize();
    final enc = ReedSolomonEncoder(galoisField: gf);

    final data = Uint8List(rsDataSize);
    for (int i = 0; i < data.length; i++) {
      data[i] = (i * 13) % 256;
    }
    final encoded = enc.encode(data);
    // Systematic check
    expect(encoded.sublist(0, rsDataSize), equals(data));

    final s132 = syndromeDeg(encoded, gf, List.generate(32, (i) => i + 1));
    final s031 = syndromeDeg(encoded, gf, List.generate(32, (i) => i));
    debugPrint('deg-aware syndromes i=1..32 all zero: ${s132.every((s) => s == 0)}');
    debugPrint('deg-aware syndromes i=0..31 all zero: ${s031.every((s) => s == 0)}');

    // Single erasure at 100 (expected value 1300 % 256 = 20)
    final corroded = Uint8List.fromList(encoded);
    corroded[100] = 0;

    final u132 = solveErasures(corroded, gf, [100], List.generate(32, (i) => i + 1), degAware: true);
    debugPrint('deg-aware solve with i=1..32 -> ${u132 == null ? 'null' : u132[0]} (expect 20)');

    final u031 = solveErasures(corroded, gf, [100], List.generate(32, (i) => i), degAware: true);
    debugPrint('deg-aware solve with i=0..31 -> ${u031 == null ? 'null' : u031[0]} (expect 20)');

    // Known-error sanity check between encoder and decoder for 32 erasures
    // 32 erasures 0..210 step 7 (data region)
    final locs32 = List.generate(32, (i) => (i * 7) % 255);
    final c32 = Uint8List.fromList(encoded);
    for (final p in locs32) {
      c32[p] = 0;
    }
    final u32 = solveErasures(c32, gf, locs32, List.generate(rsMaxErasures, (i) => i + 1), degAware: true);
    if (u32 == null) {
      debugPrint('32-erasure solve: null');
    } else {
      bool ok = true;
      for (int k = 0; k < locs32.length; k++) {
        if (u32[k] != data[locs32[k]]) ok = false;
      }
      debugPrint('32-erasure solve all match: $ok');
    }

    // 34 erasures (i*7+run) for run 0..9 — verify per-run solvability
    for (int run = 0; run < 10; run++) {
      final locs = <int>[];
      for (int i = 0; i < 34; i++) {
        locs.add((i * 7 + run) % rsBlockSize);
      }
      final c = Uint8List.fromList(encoded);
      for (final p in locs) {
        c[p] = 0;
      }
      final u = solveErasures(c, gf, locs, List.generate(rsMaxErasures, (i) => i + 1), degAware: true);
      final nData = locs.where((p) => p < rsDataSize).length;
      String verdict;
      if (u == null) {
        verdict = 'null';
      } else {
        bool ok = true;
        final dataUnknowns = locs.where((p) => p < rsDataSize).toList();
        for (int k = 0; k < dataUnknowns.length; k++) {
          if (u[k] != data[dataUnknowns[k]]) ok = false;
        }
        verdict = ok ? 'all-match' : 'WRONG-VALUES';
      }
      debugPrint('run=$run dataErasures=$nData -> $verdict');
    }
  });
}
