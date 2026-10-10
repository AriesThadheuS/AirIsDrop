import 'dart:math';
import 'dart:typed_data';
import 'package:crypto/crypto.dart';

/// 3D Landmark representation matching MediaPipe Hands P_i = (x_i, y_i, z_i)
class Landmark3D {
  final double x;
  final double y;
  final double z;

  const Landmark3D(this.x, this.y, this.z);

  Landmark3D operator -(Landmark3D other) {
    return Landmark3D(x - other.x, y - other.y, z - other.z);
  }

  Landmark3D scale(double s) {
    if (s == 0) return const Landmark3D(0, 0, 0);
    return Landmark3D(x / s, y / s, z / s);
  }

  double get norm => sqrt(x * x + y * y + z * z);

  /// Convert to normalized JSON for cloud transmission
  Map<String, double> toJson() => {'x': x, 'y': y, 'z': z};

  /// Create from JSON
  factory Landmark3D.fromJson(Map<String, dynamic> json) {
    return Landmark3D(
      (json['x'] as num).toDouble(),
      (json['y'] as num).toDouble(),
      (json['z'] as num).toDouble(),
    );
  }

  /// Euclidean distance to another landmark (3D)
  double distanceTo(Landmark3D other) {
    final dx = x - other.x;
    final dy = y - other.y;
    final dz = z - other.z;
    return sqrt(dx * dx + dy * dy + dz * dz);
  }

  /// 2D distance (ignoring z-axis) for on-screen calculations
  double distance2DTo(Landmark3D other) {
    final dx = x - other.x;
    final dy = y - other.y;
    return sqrt(dx * dx + dy * dy);
  }

  @override
  String toString() => '(${x.toStringAsFixed(3)}, ${y.toStringAsFixed(3)}, ${z.toStringAsFixed(3)})';
}

/// Spatial Normalization Logic for 21 MediaPipe Hand Landmarks
class SpatialNormalizer {
  /// 1. Translation Invariance (Wrist Centering): \hat{P}_i = P_i - P_0
  /// 2. Scale Invariance: S = ||\hat{P}_9|| = sqrt(\hat{x}_9^2 + \hat{y}_9^2 + \hat{z}_9^2)
  ///    N_i = \hat{P}_i / S \forall i \in {0, ..., 20}
  /// 3. Feature Vector Extraction: 63-dimensional normalized vector V \in R^63
  static List<double> normalizeLandmarks(List<Landmark3D> rawLandmarks) {
    assert(rawLandmarks.length == 21, 'MediaPipe hand requires exactly 21 landmarks.');

    // P_0 is Wrist
    final p0 = rawLandmarks[0];

    // Centered landmarks
    final centered = rawLandmarks.map((p) => p - p0).toList();

    // S = ||\hat{P}_9|| (Middle Finger MCP)
    final double scale = centered[9].norm;
    final double s = (scale == 0) ? 1.0 : scale;

    // Scale normalization N_i = \hat{P}_i / S
    final normalized = centered.map((p) => p.scale(s)).toList();

    // Flatten into 63-dimensional vector V
    final List<double> vector63 = [];
    for (var n in normalized) {
      vector63.add(n.x);
      vector63.add(n.y);
      vector63.add(n.z);
    }
    return vector63;
  }

  /// Quantize 63D normalized vector to 8-bit signed integers (-128 to 127)
  static Uint8List quantizeVector(List<double> vector63) {
    final bytes = Uint8List(vector63.length);
    for (int i = 0; i < vector63.length; i++) {
      // Clamp between -2.5 and +2.5 and scale to byte range 0..255
      double val = vector63[i];
      int q = ((val + 2.5) / 5.0 * 255.0).clamp(0, 255).round();
      bytes[i] = q;
    }
    return bytes;
  }

  /// Generates 12-byte truncated SHA-256 Handprint_Hash
  static Uint8List generateHandprintHash(List<double> vector63) {
    final quantized = quantizeVector(vector63);
    final digest = sha256.convert(quantized);
    // Truncate SHA-256 (32 bytes) to 12 bytes as per BLE advertising spec
    return Uint8List.fromList(digest.bytes.sublist(0, 12));
  }
}
