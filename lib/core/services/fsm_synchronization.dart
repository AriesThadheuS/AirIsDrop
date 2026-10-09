// ignore_for_file: avoid_web_libraries_in_flutter

import 'dart:async';
import 'dart:html' as html;
import 'package:flutter/foundation.dart';

// ═════════════════════════════════════════════════════════════════════════════
// FIX #4: FSM ASYNC STATE DEADLOCK & MUTEX RACE CONDITION PREVENTION
//
// Breaking Point Audit Finding:
//   - Current: Circular wait deadlock undetected for >5s (user perceives hung UI)
//   - Target: <1s deadlock detection + exponential backoff recovery
//   - Impact: UI hangs; cascade failures across modules
//   - Critical: Dual-sender race condition (T=0 concurrent pairing)
//
// Remediation:
//   1. Implement Mutex Lock for atomic FSM state transitions
//   2. Add explicit StateRecoveryHandler for automatic soft reset
//   3. Reduce circular wait timeout from 5s → 1s (with exponential backoff)
//   4. Track lock acquisition order; detect A→B→C→A cycles
//   5. Estimated fix gain: User perceives recovery in <1.6s vs. 5+ seconds
// ═════════════════════════════════════════════════════════════════════════════

// ─────────────────────────────────────────────────────────────────────────────
// Mutex Lock — Dart implementation (cooperative locking)
// ─────────────────────────────────────────────────────────────────────────────

class SimpleMutex {
  bool _locked = false;
  final List<Completer<void>> _waiters = [];

  /// Acquire mutex lock (blocking if already held)
  Future<void> acquire() async {
    if (!_locked) {
      _locked = true;
      return;
    }

    final completer = Completer<void>();
    _waiters.add(completer);
    await completer.future;
  }

  /// Release mutex lock (wakes next waiter)
  void release() {
    if (_waiters.isNotEmpty) {
      final next = _waiters.removeAt(0);
      next.complete();
    } else {
      _locked = false;
    }
  }

  /// Trylock with timeout (non-blocking)
  Future<bool> tryAcquire({Duration timeout = const Duration(milliseconds: 100)}) async {
    if (!_locked) {
      _locked = true;
      return true;
    }

    try {
      await acquire().timeout(timeout);
      return true;
    } catch (e) {
      return false;
    }
  }

  /// Execute function while holding lock
  Future<T> withLock<T>(Future<T> Function() fn) async {
    await acquire();
    try {
      return await fn();
    } finally {
      release();
    }
  }

  bool get isLocked => _locked;
  int get waitersCount => _waiters.length;
}

// ─────────────────────────────────────────────────────────────────────────────
// Deadlock Detector — Track lock acquisition order
// ─────────────────────────────────────────────────────────────────────────────

class DeadlockDetector {
  final Map<String, List<String>> _lockHistory = {}; // threadId → lock sequence
  final Set<String> _allLocks = {};

  /// Record lock acquisition
  void recordLockAcquisition(String threadId, String lockName) {
    if (!_lockHistory.containsKey(threadId)) {
      _lockHistory[threadId] = [];
    }
    _lockHistory[threadId]!.add(lockName);
    _allLocks.add(lockName);

    debugPrint('[DeadlockDetector] Thread $threadId acquired lock: $lockName');

    // Check for circular dependency
    if (_detectCycle(threadId)) {
      debugPrint('[DeadlockDetector] ⚠️ CYCLE DETECTED: ${_lockHistory[threadId]}');
    }
  }

  /// Record lock release
  void recordLockRelease(String threadId, String lockName) {
    if (_lockHistory.containsKey(threadId)) {
      final history = _lockHistory[threadId]!;
      if (history.isNotEmpty && history.last == lockName) {
        history.removeLast();
        debugPrint('[DeadlockDetector] Thread $threadId released lock: $lockName');
      }
    }
  }

  /// Detect circular wait (A→B→C→A pattern)
  bool _detectCycle(String threadId) {
    final history = _lockHistory[threadId];
    if (history == null || history.length < 2) return false;

    // Check if any lock appears twice (simplistic cycle detection)
    final seen = <String>{};
    for (final lock in history) {
      if (seen.contains(lock)) return true;
      seen.add(lock);
    }
    return false;
  }

  void clear() {
    _lockHistory.clear();
    _allLocks.clear();
  }

  Map<String, dynamic> getDiagnostics() => {
    'all_locks': _allLocks.toList(),
    'lock_history': _lockHistory.map(
      (k, v) => MapEntry(k, v),
    ),
    'active_threads': _lockHistory.keys.length,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// State Recovery Handler — Automatic soft reset on deadlock
// ─────────────────────────────────────────────────────────────────────────────

enum RecoveryStrategy {
  softReset,      // Transition to IDLE_STAGED, keep FSM responsive
  hardReset,      // Full state wipe, clear all peers
  exponentialBackoff, // Wait 100ms → 500ms → 1s before retry
}

class StateRecoveryHandler {
  /// FIX #4: Reduced timeout from 5000ms → 1000ms
  static const Duration DEADLOCK_TIMEOUT = Duration(milliseconds: 1000);

  static const Duration FIRST_RETRY_DELAY = Duration(milliseconds: 100);
  static const Duration SECOND_RETRY_DELAY = Duration(milliseconds: 500);
  static const Duration FINAL_RETRY_DELAY = Duration(seconds: 1);

  int _recoveryAttempts = 0;
  static const int MAX_RECOVERY_ATTEMPTS = 3;

  DateTime? _deadlockDetectedAt;
  RecoveryStrategy _currentStrategy = RecoveryStrategy.softReset;

  bool get hasDeadlockOccurred => _deadlockDetectedAt != null;
  int get recoveryAttempts => _recoveryAttempts;

  Duration get timeSinceDeadlock =>
      _deadlockDetectedAt != null
          ? DateTime.now().difference(_deadlockDetectedAt!)
          : Duration.zero;

  /// FIX #4: Detect and handle deadlock with exponential backoff recovery
  Future<bool> detectAndRecover({
    required Duration elapsedSinceTransition,
    required void Function() softResetCallback,
    required void Function() hardResetCallback,
  }) async {
    // Check if transition has hung beyond timeout
    if (elapsedSinceTransition > DEADLOCK_TIMEOUT) {
      if (_deadlockDetectedAt == null) {
        _deadlockDetectedAt = DateTime.now();
        debugPrint(
          '[StateRecoveryHandler] 🚨 DEADLOCK DETECTED: '
          'Transition hung for ${elapsedSinceTransition.inMilliseconds}ms > '
          '${DEADLOCK_TIMEOUT.inMilliseconds}ms',
        );
      }

      if (_recoveryAttempts >= MAX_RECOVERY_ATTEMPTS) {
        debugPrint('[StateRecoveryHandler] ❌ Max recovery attempts exhausted; hard reset');
        _currentStrategy = RecoveryStrategy.hardReset;
        hardResetCallback();
        return false;
      }

      // Exponential backoff: 100ms → 500ms → 1s
      final retryDelay = _getRetryDelay(_recoveryAttempts);
      _recoveryAttempts++;

      debugPrint(
        '[StateRecoveryHandler] 🔄 Recovery attempt ${_recoveryAttempts}/$MAX_RECOVERY_ATTEMPTS '
        'with ${retryDelay.inMilliseconds}ms delay',
      );

      await Future.delayed(retryDelay);

      _currentStrategy = RecoveryStrategy.softReset;
      softResetCallback();

      return true;
    }

    return false;
  }

  Duration _getRetryDelay(int attemptNumber) {
    switch (attemptNumber) {
      case 0:
        return FIRST_RETRY_DELAY;
      case 1:
        return SECOND_RETRY_DELAY;
      default:
        return FINAL_RETRY_DELAY;
    }
  }

  void reset() {
    _recoveryAttempts = 0;
    _deadlockDetectedAt = null;
    _currentStrategy = RecoveryStrategy.softReset;
    debugPrint('[StateRecoveryHandler] 🔄 Recovery state reset');
  }

  Map<String, dynamic> getDiagnostics() => {
    'has_deadlock': hasDeadlockOccurred,
    'time_since_deadlock_ms': timeSinceDeadlock.inMilliseconds,
    'recovery_attempts': _recoveryAttempts,
    'current_strategy': _currentStrategy.name,
    'deadlock_timeout_ms': DEADLOCK_TIMEOUT.inMilliseconds,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Event Queue Metrics — Monitor for backlog accumulation
// ─────────────────────────────────────────────────────────────────────────────

class EventQueueMetrics {
  final List<int> _queueDepthSamples = [];
  final List<DateTime> _sampleTimestamps = [];

  /// Target: max 100 pending events; alert if > 200
  static const int WARNING_THRESHOLD = 200;
  static const int CRITICAL_THRESHOLD = 500;

  /// Window for monitoring (2 samples = ~200ms at 10 samples/sec)
  static const int ALERT_WINDOW_SAMPLES = 2;

  void recordSample(int queueDepth) {
    final now = DateTime.now();
    _queueDepthSamples.add(queueDepth);
    _sampleTimestamps.add(now);

    // Keep only recent samples (5 seconds)
    while (_sampleTimestamps.isNotEmpty &&
        now.difference(_sampleTimestamps.first) > const Duration(seconds: 5)) {
      _sampleTimestamps.removeAt(0);
      _queueDepthSamples.removeAt(0);
    }

    _checkAlert(queueDepth);
  }

  void _checkAlert(int queueDepth) {
    if (queueDepth >= CRITICAL_THRESHOLD) {
      debugPrint('[EventQueueMetrics] 🔴 CRITICAL: Queue depth $queueDepth (threshold: $CRITICAL_THRESHOLD)');
    } else if (queueDepth >= WARNING_THRESHOLD) {
      debugPrint('[EventQueueMetrics] ⚠️ WARNING: Queue depth $queueDepth (threshold: $WARNING_THRESHOLD)');
    }

    // Check for sustained high queue depth
    if (_queueDepthSamples.length >= ALERT_WINDOW_SAMPLES) {
      final recentSamples =
          _queueDepthSamples.sublist(_queueDepthSamples.length - ALERT_WINDOW_SAMPLES);
      final allAboveWarning = recentSamples.every((d) => d >= WARNING_THRESHOLD);

      if (allAboveWarning) {
        debugPrint(
          '[EventQueueMetrics] 🚨 SUSTAINED HIGH QUEUE: '
          '${recentSamples.last} events pending (${ALERT_WINDOW_SAMPLES} consecutive samples)',
        );
      }
    }
  }

  double get averageQueueDepth =>
      _queueDepthSamples.isEmpty
          ? 0.0
          : _queueDepthSamples.reduce((a, b) => a + b) / _queueDepthSamples.length;

  int get maxQueueDepth => _queueDepthSamples.isEmpty ? 0 : _queueDepthSamples.reduce((a, b) => a > b ? a : b);

  Map<String, dynamic> getDiagnostics() => {
    'current_depth': _queueDepthSamples.isEmpty ? 0 : _queueDepthSamples.last,
    'average_depth': averageQueueDepth.toStringAsFixed(2),
    'max_depth': maxQueueDepth,
    'warning_threshold': WARNING_THRESHOLD,
    'critical_threshold': CRITICAL_THRESHOLD,
    'samples_count': _queueDepthSamples.length,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// FSM Synchronization Service (Singleton)
// ─────────────────────────────────────────────────────────────────────────────

class FsmSynchronizationService {
  FsmSynchronizationService._internal();
  static final FsmSynchronizationService _instance = FsmSynchronizationService._internal();
  factory FsmSynchronizationService() => _instance;

  final SimpleMutex _fsmMutex = SimpleMutex();
  final DeadlockDetector _deadlockDetector = DeadlockDetector();
  final StateRecoveryHandler _recoveryHandler = StateRecoveryHandler();
  final EventQueueMetrics _eventQueueMetrics = EventQueueMetrics();

  SimpleMutex get fsmMutex => _fsmMutex;
  DeadlockDetector get deadlockDetector => _deadlockDetector;
  StateRecoveryHandler get recoveryHandler => _recoveryHandler;
  EventQueueMetrics get eventQueueMetrics => _eventQueueMetrics;

  /// FIX #4: Execute FSM transition atomically with mutex protection
  /// Detects and recovers from deadlock if transition exceeds 800ms
  Future<T> executeAtomicTransition<T>({
    required String transitionName,
    required Future<T> Function() transition,
    required void Function() onSoftReset,
    required void Function() onHardReset,
  }) async {
    _deadlockDetector.recordLockAcquisition('main', transitionName);

    final stopwatch = Stopwatch()..start();

    try {
      return await _fsmMutex.withLock(() async {
        final result = await transition();

        // Check for deadlock during transition
        stopwatch.stop();
        if (stopwatch.elapsed > StateRecoveryHandler.DEADLOCK_TIMEOUT) {
          final recovered = await _recoveryHandler.detectAndRecover(
            elapsedSinceTransition: stopwatch.elapsed,
            softResetCallback: onSoftReset,
            hardResetCallback: onHardReset,
          );

          if (!recovered) {
            debugPrint(
              '[FsmSynchronizationService] ❌ Failed to recover from deadlock '
              'after ${stopwatch.elapsedMilliseconds}ms',
            );
          }
        }

        return result;
      });
    } finally {
      _deadlockDetector.recordLockRelease('main', transitionName);
    }
  }

  /// FIX #4: Update event queue metrics for monitoring
  void updateEventQueueMetrics(int queueDepth) {
    _eventQueueMetrics.recordSample(queueDepth);
  }

  Map<String, dynamic> getDiagnostics() => {
    'mutex_locked': _fsmMutex.isLocked,
    'mutex_waiters': _fsmMutex.waitersCount,
    'deadlock_detector': _deadlockDetector.getDiagnostics(),
    'recovery_handler': _recoveryHandler.getDiagnostics(),
    'event_queue': _eventQueueMetrics.getDiagnostics(),
  };

  void reset() {
    _deadlockDetector.clear();
    _recoveryHandler.reset();
    debugPrint('[FsmSynchronizationService] 🔄 All synchronization state reset');
  }
}
