"""
─────────────────────────────────────────────────────────────────────────────
Biometric Matcher Service — Receiver Gesture Verification
Cloud MySQL Backend for AES-256-GCM Transfer Authorization

Purpose:
  Module 5 receiver gesture matching: Validates that incoming receiver
  hand biometric (close→open gesture) matches registered profile with
  cosine similarity threshold (≥0.95 for tight security).

Pipeline:
  1. Receiver submits close-hand gesture landmarks
  2. Extract finger ratio vector from landmarks (5-D feature space)
  3. Query MySQL: user_hand_biometrics table for registered profile
  4. Compute cosine similarity(live_vector, registered_vector)
  5. Return match result + similarity score
  6. If matched: Receiver granted AES-256-GCM decryption key access

Performance Target: < 50ms per match (sub-gesture-frame latency)
Accuracy Target: ≥0.95 cosine similarity for same person, <0.80 for different
─────────────────────────────────────────────────────────────────────────────
"""

import json
import numpy as np
import logging
from typing import Dict, List, Tuple, Optional
from datetime import datetime
from dataclasses import dataclass
import time

logger = logging.getLogger(__name__)


# ─────────────────────────────────────────────────────────────────────────────
# Data Models
# ─────────────────────────────────────────────────────────────────────────────

@dataclass
class BiometricMatchRequest:
    """Incoming match request from receiver"""
    user_id: str
    landmarks: List[Dict]  # 21-point MediaPipe hand landmarks
    gesture_type: str      # 'CLOSED_HAND', 'OPEN_HAND', 'DUAL_GESTURE'
    session_id: str        # Transfer session ID
    timestamp_ms: int      # Client-side timestamp for latency measurement


@dataclass
class BiometricMatchResult:
    """Match verification result"""
    is_match: bool
    similarity_score: float      # 0.0 to 1.0
    threshold: float             # Threshold used for comparison
    gesture_type: str
    user_id: str
    verification_duration_ms: float
    confidence_level: str        # 'HIGH', 'MEDIUM', 'LOW'
    message: str


# ─────────────────────────────────────────────────────────────────────────────
# Hand Landmark Indices (MediaPipe 21-point model)
# ─────────────────────────────────────────────────────────────────────────────

class HandLandmarkIndex:
    """MediaPipe hand landmark indices"""
    WRIST = 0
    THUMB_TIP = 4
    INDEX_TIP = 8
    MIDDLE_TIP = 12
    RING_TIP = 16
    PINKY_TIP = 20
    MIDDLE_MCP = 9  # Middle MCP for palm distance baseline


# ─────────────────────────────────────────────────────────────────────────────
# Cosine Similarity Engine
# ─────────────────────────────────────────────────────────────────────────────

class CosineSimilarityEngine:
    """Fast cosine similarity computation for biometric vectors"""

    @staticmethod
    def compute_cosine_similarity(vec1: List[float], vec2: List[float]) -> float:
        """
        Compute cosine similarity between two feature vectors
        
        Args:
            vec1: First vector (typically registered profile)
            vec2: Second vector (typically live gesture)
        
        Returns:
            Cosine similarity: 0.0 (opposite) to 1.0 (identical)
            Returns 0.0 if either vector is near-zero
        
        Formula: similarity = dot(v1, v2) / (||v1|| × ||v2||)
        """
        try:
            arr1 = np.array(vec1, dtype=np.float32)
            arr2 = np.array(vec2, dtype=np.float32)
            
            # Compute L2 norms
            norm1 = np.linalg.norm(arr1)
            norm2 = np.linalg.norm(arr2)
            
            # Handle zero vectors
            if norm1 < 1e-6 or norm2 < 1e-6:
                logger.warning(f"Near-zero vector: norm1={norm1:.2e}, norm2={norm2:.2e}")
                return 0.0
            
            # Cosine similarity
            dot_product = np.dot(arr1, arr2)
            similarity = dot_product / (norm1 * norm2)
            
            # Clamp to [0, 1]
            return float(np.clip(similarity, 0.0, 1.0))
        
        except Exception as e:
            logger.error(f"Cosine similarity computation failed: {e}")
            return 0.0

    @staticmethod
    def compute_batch_similarity(
        reference: List[float],
        candidates: List[List[float]]
    ) -> List[float]:
        """
        Compute cosine similarity of reference vector against multiple candidates
        
        Args:
            reference: Reference vector
            candidates: List of candidate vectors
        
        Returns:
            List of similarity scores (same length as candidates)
        """
        return [
            CosineSimilarityEngine.compute_cosine_similarity(reference, cand)
            for cand in candidates
        ]


# ─────────────────────────────────────────────────────────────────────────────
# Feature Extraction (Synchronized with biometric_registration.py)
# ─────────────────────────────────────────────────────────────────────────────

class FeatureExtractor:
    """Extract hand biometric features from MediaPipe landmarks"""

    @staticmethod
    def _compute_distance_3d(lm1: Dict, lm2: Dict) -> float:
        """Euclidean distance between two 3D landmarks"""
        dx = lm1['x'] - lm2['x']
        dy = lm1['y'] - lm2['y']
        dz = lm1.get('z', 0) - lm2.get('z', 0)
        return float(np.sqrt(dx*dx + dy*dy + dz*dz))

    @staticmethod
    def compute_finger_ratios(landmarks: List[Dict]) -> Optional[List[float]]:
        """
        Compute 5 normalized finger length ratios
        
        Ratio for each finger = distance(tip, wrist) / distance(wrist, middle_mcp)
        
        Returns: [thumb_ratio, index_ratio, middle_ratio, ring_ratio, pinky_ratio]
                 or None if extraction fails
        """
        try:
            if len(landmarks) < 21:
                logger.warning(f"Expected 21 landmarks, got {len(landmarks)}")
                return None
            
            # Palm distance (normalization baseline)
            palm_distance = FeatureExtractor._compute_distance_3d(
                landmarks[HandLandmarkIndex.WRIST],
                landmarks[HandLandmarkIndex.MIDDLE_MCP]
            )
            
            if palm_distance < 0.001:
                logger.warning("Palm distance too small, cannot normalize")
                return None
            
            # Compute ratios for 5 finger tips
            tip_indices = [
                HandLandmarkIndex.THUMB_TIP,
                HandLandmarkIndex.INDEX_TIP,
                HandLandmarkIndex.MIDDLE_TIP,
                HandLandmarkIndex.RING_TIP,
                HandLandmarkIndex.PINKY_TIP,
            ]
            
            ratios = []
            wrist = landmarks[HandLandmarkIndex.WRIST]
            
            for tip_idx in tip_indices:
                tip = landmarks[tip_idx]
                distance = FeatureExtractor._compute_distance_3d(wrist, tip)
                ratio = distance / palm_distance
                ratios.append(float(ratio))
            
            return ratios
        
        except Exception as e:
            logger.error(f"Feature extraction failed: {e}")
            return None


# ─────────────────────────────────────────────────────────────────────────────
# Database Bridge (MySQL)
# ─────────────────────────────────────────────────────────────────────────────

class BiometricDatabase:
    """MySQL connection layer for biometric profile queries"""

    def __init__(self, db_pool=None):
        """
        Initialize database bridge
        
        Args:
            db_pool: aiomysql.Pool instance (shared connection pool)
        """
        self.db_pool = db_pool

    async def get_registered_profile(self, user_id: str) -> Optional[Dict]:
        """
        Query user's registered hand biometric profile from MySQL
        
        Args:
            user_id: User ID to look up
        
        Returns:
            {
                'user_id': str,
                'chirality': str,
                'open_hand_ratios': [float, ...],
                'close_hand_ratios': [float, ...],
                'biometric_sha256': str,
                'confidence_threshold': float,
                'registered_at': str (ISO 8601)
            }
            or None if not found
        """
        if not self.db_pool:
            logger.error("Database pool not configured")
            return None
        
        try:
            async with self.db_pool.acquire() as conn:
                async with conn.cursor() as cursor:
                    # Query the user_hand_biometrics table
                    query = """
                        SELECT
                            user_id,
                            chirality,
                            open_hand_ratio_vector,
                            close_hand_ratio_vector,
                            biometric_sha256,
                            biometric_confidence,
                            registered_at
                        FROM user_hand_biometrics
                        WHERE user_id = %s
                        LIMIT 1
                    """
                    await cursor.execute(query, (user_id,))
                    row = await cursor.fetchone()
                    
                    if not row:
                        logger.warning(f"No registered profile for user_id={user_id}")
                        return None
                    
                    return {
                        'user_id': row[0],
                        'chirality': row[1],
                        'open_hand_ratios': json.loads(row[2]) if row[2] else [],
                        'close_hand_ratios': json.loads(row[3]) if row[3] else [],
                        'biometric_sha256': row[4],
                        'confidence_threshold': float(row[5]) if row[5] else 0.95,
                        'registered_at': row[6].isoformat() if row[6] else None,
                    }
        
        except Exception as e:
            logger.error(f"Database query failed: {e}")
            return None

    async def log_verification_attempt(
        self,
        user_id: str,
        is_verified: bool,
        similarity_score: float,
        gesture_type: str,
        session_id: Optional[str] = None,
    ) -> bool:
        """
        Log biometric verification attempt for audit trail
        
        Args:
            user_id: User who was verified
            is_verified: Match result
            similarity_score: Cosine similarity value
            gesture_type: Type of gesture verified
            session_id: Transfer session ID (optional)
        
        Returns:
            True if logged successfully, False otherwise
        """
        if not self.db_pool:
            return False
        
        try:
            async with self.db_pool.acquire() as conn:
                async with conn.cursor() as cursor:
                    await cursor.execute(
                        """
                        INSERT INTO hand_biometric_verification_log
                        (user_id, is_verified, similarity_score, gesture_type, session_id, timestamp)
                        VALUES (%s, %s, %s, %s, %s, NOW())
                        """,
                        (user_id, is_verified, similarity_score, gesture_type, session_id)
                    )
                    await conn.commit()
            
            logger.info(
                f"[AuditLog] user_id={user_id}, verified={is_verified}, "
                f"similarity={similarity_score:.3f}, gesture={gesture_type}"
            )
            return True
        
        except Exception as e:
            logger.error(f"Failed to log verification: {e}")
            return False


# ─────────────────────────────────────────────────────────────────────────────
# Biometric Matcher (Main Service)
# ─────────────────────────────────────────────────────────────────────────────

class BiometricMatcher:
    """
    Complete biometric matching service for receiver gesture verification
    
    Public API:
      - match_gesture() → BiometricMatchResult
      - batch_match() → List[BiometricMatchResult]
    """

    # Cosine similarity threshold for acceptance (configurable)
    SIMILARITY_THRESHOLD_STRICT = 0.95      # Receiver gesture matching
    SIMILARITY_THRESHOLD_STANDARD = 0.92    # General hand biometrics

    def __init__(self, db_pool=None):
        """
        Initialize matcher service
        
        Args:
            db_pool: MySQL aiomysql.Pool instance
        """
        self.db = BiometricDatabase(db_pool)
        self.similarity_engine = CosineSimilarityEngine()
        self.feature_extractor = FeatureExtractor()

    async def match_gesture(
        self,
        request: BiometricMatchRequest,
        threshold: Optional[float] = None,
    ) -> BiometricMatchResult:
        """
        Match a single receiver gesture against registered biometric profile
        
        Args:
            request: BiometricMatchRequest with user_id, landmarks, gesture_type
            threshold: Custom similarity threshold (default: 0.95 for strict matching)
        
        Returns:
            BiometricMatchResult with match status and similarity score
        
        Workflow:
          1. Extract finger ratios from landmarks
          2. Query MySQL for registered profile
          3. Compute cosine similarity
          4. Compare against threshold
          5. Log verification attempt
          6. Return result
        """
        start_time = time.perf_counter()
        
        # Default strict threshold for receiver gesture matching
        if threshold is None:
            threshold = self.SIMILARITY_THRESHOLD_STRICT
        
        try:
            # Step 1: Extract features
            live_ratios = self.feature_extractor.compute_finger_ratios(request.landmarks)
            if not live_ratios:
                logger.error(f"Failed to extract features for user_id={request.user_id}")
                return BiometricMatchResult(
                    is_match=False,
                    similarity_score=0.0,
                    threshold=threshold,
                    gesture_type=request.gesture_type,
                    user_id=request.user_id,
                    verification_duration_ms=(time.perf_counter() - start_time) * 1000,
                    confidence_level='LOW',
                    message='Feature extraction failed'
                )
            
            # Step 2: Query registered profile
            profile = await self.db.get_registered_profile(request.user_id)
            if not profile:
                logger.warning(f"No registered profile for user_id={request.user_id}")
                return BiometricMatchResult(
                    is_match=False,
                    similarity_score=0.0,
                    threshold=threshold,
                    gesture_type=request.gesture_type,
                    user_id=request.user_id,
                    verification_duration_ms=(time.perf_counter() - start_time) * 1000,
                    confidence_level='LOW',
                    message='User profile not found'
                )
            
            # Step 3: Compute cosine similarity
            # For receiver gesture, compare against close-hand profile (fist state)
            registered_ratios = (
                profile['close_hand_ratios']
                if request.gesture_type == 'CLOSED_HAND'
                else profile['open_hand_ratios']
            )
            
            if not registered_ratios:
                logger.warning(f"No registered {request.gesture_type} ratios for user_id={request.user_id}")
                return BiometricMatchResult(
                    is_match=False,
                    similarity_score=0.0,
                    threshold=threshold,
                    gesture_type=request.gesture_type,
                    user_id=request.user_id,
                    verification_duration_ms=(time.perf_counter() - start_time) * 1000,
                    confidence_level='LOW',
                    message=f'No registered {request.gesture_type} profile'
                )
            
            similarity = self.similarity_engine.compute_cosine_similarity(
                registered_ratios,
                live_ratios
            )
            
            # Step 4: Compare against threshold
            is_match = similarity >= threshold
            
            # Determine confidence level
            if similarity >= threshold:
                confidence_level = 'HIGH'
            elif similarity >= threshold - 0.05:  # Within 5% of threshold
                confidence_level = 'MEDIUM'
            else:
                confidence_level = 'LOW'
            
            # Step 5: Log verification attempt
            duration_ms = (time.perf_counter() - start_time) * 1000
            await self.db.log_verification_attempt(
                user_id=request.user_id,
                is_verified=is_match,
                similarity_score=similarity,
                gesture_type=request.gesture_type,
                session_id=request.session_id,
            )
            
            # Step 6: Build result
            message = (
                f"Match confirmed (similarity: {similarity:.3f})"
                if is_match
                else f"No match (similarity: {similarity:.3f} < threshold: {threshold:.3f})"
            )
            
            logger.info(
                f"[BiometricMatcher] user_id={request.user_id}, "
                f"similarity={similarity:.3f}, threshold={threshold:.3f}, "
                f"is_match={is_match}, duration={duration_ms:.1f}ms"
            )
            
            return BiometricMatchResult(
                is_match=is_match,
                similarity_score=similarity,
                threshold=threshold,
                gesture_type=request.gesture_type,
                user_id=request.user_id,
                verification_duration_ms=duration_ms,
                confidence_level=confidence_level,
                message=message
            )
        
        except Exception as e:
            logger.exception(f"Unexpected error in match_gesture: {e}")
            duration_ms = (time.perf_counter() - start_time) * 1000
            return BiometricMatchResult(
                is_match=False,
                similarity_score=0.0,
                threshold=threshold,
                gesture_type=request.gesture_type,
                user_id=request.user_id,
                verification_duration_ms=duration_ms,
                confidence_level='LOW',
                message=f'Error: {str(e)}'
            )

    async def batch_match(
        self,
        requests: List[BiometricMatchRequest],
        threshold: Optional[float] = None,
    ) -> List[BiometricMatchResult]:
        """
        Match multiple gestures in parallel
        
        Args:
            requests: List of BiometricMatchRequest objects
            threshold: Custom similarity threshold
        
        Returns:
            List of BiometricMatchResult objects (same order as input)
        """
        results = []
        for request in requests:
            result = await self.match_gesture(request, threshold)
            results.append(result)
        return results

    @staticmethod
    def result_to_dict(result: BiometricMatchResult) -> Dict:
        """Convert BiometricMatchResult to JSON-serializable dict"""
        return {
            'isMatch': result.is_match,
            'similarityScore': round(result.similarity_score, 4),
            'threshold': round(result.threshold, 4),
            'gestureType': result.gesture_type,
            'userId': result.user_id,
            'verificationDurationMs': round(result.verification_duration_ms, 1),
            'confidenceLevel': result.confidence_level,
            'message': result.message,
            'timestamp': datetime.utcnow().isoformat(),
        }
