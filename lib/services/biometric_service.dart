import 'dart:math';

class BiometricService {
  // Normalized 21-keypoint feature vector (scale-invariant)
  static List<double> normalizeKeypoints(List<List<double>> pts) {
    // Shift origin to wrist (pt 0)
    final wrist = pts[0];
    final norm = pts.map((p) => [p[0]-wrist[0], p[1]-wrist[1], p[2]-wrist[2]]).toList();
    // Scale by Wrist(0) -> Middle MCP(9)
    final d = sqrt(pow(norm[9][0]-norm[0][0],2)+pow(norm[9][1]-norm[0][1],2)+pow(norm[9][2]-norm[0][2],2));
    final scale = d > 0 ? 1.0/d : 1.0;
    return norm.expand((p) => [p[0]*scale, p[1]*scale, p[2]*scale]).toList();
  }

  static List<double> pairwiseDistVector(List<List<double>> pts) {
    final dists = <double>[];
    for (int i=0;i<21;i++) {
      for (int j=i+1;j<21;j++) {
        final dx = pts[i][0]-pts[j][0], dy = pts[i][1]-pts[j][1], dz = pts[i][2]-pts[j][2];
        dists.add(sqrt(dx*dx + dy*dy + dz*dz));
      }
    }
    return dists; // 210 elements; trimmed to 21 for similarity if needed
  }

  // Cosine similarity: Sc(A,B) >= 0.90 => duplicate
  static double cosineSimilarity(List<double> a, List<double> b) {
    double dot=0, na=0, nb=0;
    for (int i=0;i<a.length && i<b.length;i++) {
      dot += a[i]*b[i]; na += a[i]*a[i]; nb += b[i]*b[i];
    }
    return (sqrt(na)*sqrt(nb)) > 0 ? dot/(sqrt(na)*sqrt(nb)) : 0.0;
  }

  static String handedness(List<double> prob) => (prob.isNotEmpty && prob[0] > 0.5) ? 'LEFT' : 'RIGHT';

  // Temporal moving average (5-10 frames) for low-FPS stability
  static List<double> temporalSmooth(List<List<double>> frameHistory) {
    if (frameHistory.isEmpty) return [];
    final avg = List<double>.filled(frameHistory[0].length, 0.0);
    final n = frameHistory.length.toDouble();
    for (var f in frameHistory) {
      for (int i = 0; i < f.length && i < avg.length; i++) {
        avg[i] += f[i];
      }
    }
    return avg.map((v) => v / n).toList();
  }

  // Adaptive confidence threshold (0.80 -> 0.45 on frame degradation)
  // Acoustic Layer: FSK 17.5-18.5 kHz; budget speaker clipping/distortion handled by amplitude normalization;
  // Microphone high-pass (>16kHz mute) triggers graceful TOTP fallback if SNR < threshold
  // AEC noise suppression in browser may attenuate tone; multi-modal cascade ensures continuity
  // Anti-spoof: depth variance must exceed static-image threshold (replay detection via z-axis fluctuation)
  static bool isDepthDynamic(List<List<double>> frameHistory, double varianceThreshold) {
    if (frameHistory.length < 3) return false;
    final zs = frameHistory.map((f) => (f.length > 3) ? f[2] : 0.0).toList();
    final avgZ = zs.reduce((a,b)=>a+b) / zs.length;
    final varZ = zs.fold(0.0, (s,z) => s + pow(z-avgZ,2)) / zs.length;
    return varZ > varianceThreshold;
  }

  static bool verifyReplayNonce(String nonce, int timestampMs, int maxAgeMs) {
    final age = DateTime.now().millisecondsSinceEpoch - timestampMs;
    return age >= 0 && age <= maxAgeMs && nonce.isNotEmpty;
  }

  static double adaptiveThreshold(double base, double motionVariance) {
    return motionVariance > 0.3 ? 0.45 : base;
  }
}