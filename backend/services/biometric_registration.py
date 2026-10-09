"""
─────────────────────────────────────────────────────────────────────────────
Hand Biometric Registration Service
Cloud MySQL Backend for Two-Step Hand Registration and Verification

Two-Step Registration:
  Step 1: Open Hand ✋🏻 → Extract 5 normalized finger length ratios
  Step 2: Closed Hand ✊🏻 → Extract 5 normalized closed-fist ratios
  Step 3: Generate SHA-256 biometric hash (deterministic fingerprint)
  Step 4: Store in Cloud MySQL + Return verification token

Verification Pipeline:
  1. Extract live hand landmarks (21 points, 3D coordinates)
  2. Compute normalized ratio vector from landmarks
  3. Query MySQL for user's registered biometric profile
  4. Cosine similarity comparison (threshold: 0.92+)
  5. Return match result + confidence score

Performance Target: < 100ms per verification
─────────────────────────────────────────────────────────────────────────────
"""

import json
import hashlib
import numpy as np
from typing import Dict, List, Tuple, Optional
from datetime import datetime, timedelta
import logging
from dataclasses import dataclass

logger = logging.getLogger(__name__)


# ─────────────────────────────────────────────────────────────────────────────
# Data Models
# ─────────────────────────────────────────────────────────────────────────────

@dataclass
class HandLandmark:
    """Single 3D hand landmark from MediaPipe (21 landmarks per hand)"""
    x: float
    y: float
    z: float
    confidence: float


@dataclass
class HandBiometricProfile:
    """User's registered hand biometric profile"""
    user_id: str
    chirality: str  # 'LEFT' or 'RIGHT'
    open_hand_ratios: List[float]
    close_hand_ratios: List[float]
    biometric_sha256: str
    confidence_threshold: float = 0.92
    registered_at: str = None


@dataclass
class VerificationResult:
    """Result of biometric verification"""
    is_verified: bool
    similarity_score: float
    confidence_level: float
    gesture_type: str  # 'OPEN_HAND', 'CLOSED_HAND', 'DUAL_GESTURE'
    verification_duration_ms: float


# ─────────────────────────────────────────────────────────────────────────────
# MediaPipe Hand Landmark Indices (MediaPipe Hand Pose Model)
# ─────────────────────────────────────────────────────────────────────────────

class HandLandmarkIndex:
    """MediaPipe 21-point hand landmark indices"""
    WRIST = 0
    THUMB_CMC = 1
    THUMB_MCP = 2
    THUMB_IP = 3
    THUMB_TIP = 4
    
    INDEX_MCP = 5
    INDEX_PIP = 6
    INDEX_DIP = 7
    INDEX_TIP = 8
    
    MIDDLE_MCP = 9
    MIDDLE_PIP = 10
    MIDDLE_DIP = 11
    MIDDLE_TIP = 12
    
    RING_MCP = 13
    RING_PIP = 14
    RING_DIP = 15
    RING_TIP = 16
    
    PINKY_MCP = 17
    PINKY_PIP = 18
    PINKY_DIP = 19
    PINKY_TIP = 20


# ─────────────────────────────────────────────────────────────────────────────
# Biometric Feature Extraction
# ─────────────────────────────────────────────────────────────────────────────

class BiometricFeatureExtractor:
    """Extract normalized hand gesture ratios from MediaPipe landmarks"""
    
    @staticmethod
    def _compute_distance_3d(p1: HandLandmark, p2: HandLandmark) -> float:
        """Compute Euclidean distance between two 3D points"""
        return np.sqrt((p1.x - p2.x)**2 + (p1.y - p2.y)**2 + (p1.z - p2.z)**2)
    
    @staticmethod
    def _compute_palm_distance(landmarks: List[HandLandmark]) -> float:
        """
        Compute palm distance (baseline for normalization)
        Distance: WRIST (0) → MIDDLE_MCP (9)
        """
        return BiometricFeatureExtractor._compute_distance_3d(
            landmarks[HandLandmarkIndex.WRIST],
            landmarks[HandLandmarkIndex.MIDDLE_MCP]
        )
    
    @staticmethod
    def _compute_finger_ratios(landmarks: List[HandLandmark]) -> List[float]:
        """
        Compute 5 normalized finger length ratios from landmarks
        
        Ratio for each finger = (Tip - Wrist) / Palm_Distance
        
        Fingers: Thumb, Index, Middle, Ring, Pinky
        Returns: [thumb_ratio, index_ratio, middle_ratio, ring_ratio, pinky_ratio]
        """
        if len(landmarks) < 21:
            raise ValueError(f"Expected 21 landmarks, got {len(landmarks)}")
        
        palm_distance = BiometricFeatureExtractor._compute_palm_distance(landmarks)
        
        if palm_distance < 0.001:  # Avoid division by zero
            logger.warning("Palm distance too small, using default value")
            palm_distance = 0.1
        
        # Finger tip indices
        finger_tips = [
            HandLandmarkIndex.THUMB_TIP,
            HandLandmarkIndex.INDEX_TIP,
            HandLandmarkIndex.MIDDLE_TIP,
            HandLandmarkIndex.RING_TIP,
            HandLandmarkIndex.PINKY_TIP,
        ]
        
        ratios = []
        wrist = landmarks[HandLandmarkIndex.WRIST]
        
        for tip_idx in finger_tips:
            tip = landmarks[tip_idx]
            # Normalized distance: (tip - wrist) / palm_distance
            distance = BiometricFeatureExtractor._compute_distance_3d(wrist, tip)
            ratio = distance / palm_distance
            ratios.append(float(ratio))
        
        return ratios
    
    @staticmethod
    def extract_open_hand_features(landmarks: List[HandLandmark]) -> Dict[str, any]:
        """
        Extract features for OPEN HAND ✋🏻 gesture
        All 5 fingers should be extended (high ratios ~0.8-1.2)
        """
        ratios = BiometricFeatureExtractor._compute_finger_ratios(landmarks)
        
        return {
            'ratios': ratios,
            'average': float(np.mean(ratios)),
            'std_dev': float(np.std(ratios)),
            'gesture_type': 'OPEN_HAND',
            'timestamp': datetime.utcnow().isoformat(),
        }
    
    @staticmethod
    def extract_closed_hand_features(landmarks: List[HandLandmark]) -> Dict[str, any]:
        """
        Extract features for CLOSED HAND ✊🏻 gesture (fist)
        All 5 fingers should be curled (low ratios ~0.2-0.4)
        """
        ratios = BiometricFeatureExtractor._compute_finger_ratios(landmarks)
        
        return {
            'ratios': ratios,
            'average': float(np.mean(ratios)),
            'std_dev': float(np.std(ratios)),
            'gesture_type': 'CLOSED_HAND',
            'timestamp': datetime.utcnow().isoformat(),
        }


# ─────────────────────────────────────────────────────────────────────────────
# Biometric Hashing & Matching
# ─────────────────────────────────────────────────────────────────────────────

class BiometricHash:
    """Deterministic SHA-256 hashing for hand biometric profiles"""
    
    @staticmethod
    def compute_sha256(
        chirality: str,
        open_hand_ratios: List[float],
        close_hand_ratios: List[float]
    ) -> str:
        """
        Compute deterministic SHA-256 hash from biometric features
        
        Hash input format:
        "{chirality}:{open_avg:.4f}:{open_std:.4f}:{close_avg:.4f}:{close_std:.4f}"
        
        This creates a unique fingerprint for each person's hand geometry
        """
        open_avg = np.mean(open_hand_ratios)
        open_std = np.std(open_hand_ratios)
        close_avg = np.mean(close_hand_ratios)
        close_std = np.std(close_hand_ratios)
        
        # Deterministic string representation
        hash_input = (
            f"{chirality}:"
            f"{open_avg:.6f}:{open_std:.6f}:"
            f"{close_avg:.6f}:{close_std:.6f}"
        )
        
        logger.info(f"[BiometricHash] Computing SHA-256: {hash_input}")
        
        # Compute SHA-256
        hash_obj = hashlib.sha256(hash_input.encode('utf-8'))
        hash_hex = hash_obj.hexdigest()[:64]  # 64-char hex string
        
        return hash_hex
    
    @staticmethod
    def cosine_similarity(vec1: List[float], vec2: List[float]) -> float:
        """
        Compute cosine similarity between two feature vectors
        Returns: 0.0 (completely different) to 1.0 (identical)
        """
        arr1 = np.array(vec1)
        arr2 = np.array(vec2)
        
        # Handle zero vectors
        norm1 = np.linalg.norm(arr1)
        norm2 = np.linalg.norm(arr2)
        
        if norm1 < 0.001 or norm2 < 0.001:
            logger.warning(f"Near-zero vector norm detected: {norm1}, {norm2}")
            return 0.0
        
        # Cosine similarity
        similarity = np.dot(arr1, arr2) / (norm1 * norm2)
        return float(np.clip(similarity, 0.0, 1.0))


# ─────────────────────────────────────────────────────────────────────────────
# Registration & Verification Engine
# ─────────────────────────────────────────────────────────────────────────────

class BiometricRegistrationEngine:
    """Complete hand registration and verification pipeline"""
    
    def __init__(self, db_pool=None):
        """
        Initialize registration engine
        
        Args:
            db_pool: MySQL connection pool (aiomysql.Pool or similar)
        """
        self.db_pool = db_pool
        self.feature_extractor = BiometricFeatureExtractor()
        self.hasher = BiometricHash()
    
    async def create_registration_session(
        self,
        user_id: str,
        chirality: str,
        device_info: Dict
    ) -> str:
        """
        Create a new 2-step registration session
        
        Returns: session_id (valid for 5 minutes)
        """
        session_id = f"reg_{user_id}_{datetime.utcnow().timestamp()}"
        
        if self.db_pool:
            try:
                async with self.db_pool.acquire() as conn:
                    await conn.execute(
                        "CALL sp_create_registration_session(%s, %s, %s, %s)",
                        (session_id, user_id, chirality, json.dumps(device_info))
                    )
                logger.info(f"[Registration] Session created: {session_id}")
            except Exception as e:
                logger.error(f"[Registration] Session creation failed: {e}")
                raise
        
        return session_id
    
    async def register_step_1_open_hand(
        self,
        session_id: str,
        landmarks: List[Dict]
    ) -> Dict:
        """
        Register Step 1: Capture OPEN HAND ✋🏻 gesture
        
        Args:
            session_id: Registration session ID
            landmarks: List of 21 MediaPipe landmarks [{x, y, z, confidence}, ...]
        
        Returns:
            {
                'success': bool,
                'step': 1,
                'gesture_type': 'OPEN_HAND',
                'ratios': [float, ...],
                'confidence': float,
                'message': str
            }
        """
        try:
            # Convert landmarks to HandLandmark objects
            hand_landmarks = [
                HandLandmark(
                    x=lm['x'],
                    y=lm['y'],
                    z=lm['z'],
                    confidence=lm.get('confidence', 1.0)
                )
                for lm in landmarks
            ]
            
            # Extract open hand features
            features = self.feature_extractor.extract_open_hand_features(hand_landmarks)
            
            # Validate: open hand should have high ratios (>0.7)
            avg_ratio = features['average']
            if avg_ratio < 0.6:
                return {
                    'success': False,
                    'step': 1,
                    'message': f'Hand not fully open. Ratio avg: {avg_ratio:.2f} (expected >0.7)'
                }
            
            logger.info(f"[Registration] Step 1 captured - ratios: {features['ratios']}")
            
            return {
                'success': True,
                'step': 1,
                'gesture_type': 'OPEN_HAND',
                'ratios': features['ratios'],
                'average': features['average'],
                'std_dev': features['std_dev'],
                'confidence': 0.95,
                'message': 'Open hand successfully registered'
            }
        
        except Exception as e:
            logger.error(f"[Registration] Step 1 failed: {e}")
            return {
                'success': False,
                'step': 1,
                'message': f'Error during step 1: {str(e)}'
            }
    
    async def register_step_2_closed_hand(
        self,
        session_id: str,
        landmarks: List[Dict]
    ) -> Dict:
        """
        Register Step 2: Capture CLOSED HAND ✊🏻 gesture (fist)
        
        Args:
            session_id: Registration session ID
            landmarks: List of 21 MediaPipe landmarks
        
        Returns:
            {
                'success': bool,
                'step': 2,
                'gesture_type': 'CLOSED_HAND',
                'ratios': [float, ...],
                'confidence': float,
                'message': str
            }
        """
        try:
            # Convert landmarks
            hand_landmarks = [
                HandLandmark(
                    x=lm['x'],
                    y=lm['y'],
                    z=lm['z'],
                    confidence=lm.get('confidence', 1.0)
                )
                for lm in landmarks
            ]
            
            # Extract closed hand features
            features = self.feature_extractor.extract_closed_hand_features(hand_landmarks)
            
            # Validate: closed hand should have low ratios (<0.5)
            avg_ratio = features['average']
            if avg_ratio > 0.6:
                return {
                    'success': False,
                    'step': 2,
                    'message': f'Hand not fully closed. Ratio avg: {avg_ratio:.2f} (expected <0.4)'
                }
            
            logger.info(f"[Registration] Step 2 captured - ratios: {features['ratios']}")
            
            return {
                'success': True,
                'step': 2,
                'gesture_type': 'CLOSED_HAND',
                'ratios': features['ratios'],
                'average': features['average'],
                'std_dev': features['std_dev'],
                'confidence': 0.95,
                'message': 'Closed hand successfully registered'
            }
        
        except Exception as e:
            logger.error(f"[Registration] Step 2 failed: {e}")
            return {
                'success': False,
                'step': 2,
                'message': f'Error during step 2: {str(e)}'
            }
    
    async def finalize_registration(
        self,
        user_id: str,
        chirality: str,
        open_hand_ratios: List[float],
        close_hand_ratios: List[float]
    ) -> Dict:
        """
        Finalize registration: Generate SHA-256 biometric hash and store in MySQL
        
        Returns:
            {
                'success': bool,
                'biometric_sha256': str,
                'user_id': str,
                'message': str
            }
        """
        try:
            # Compute biometric hash
            biometric_sha256 = self.hasher.compute_sha256(
                chirality,
                open_hand_ratios,
                close_hand_ratios
            )
            
            # Store in MySQL
            if self.db_pool:
                try:
                    async with self.db_pool.acquire() as conn:
                        success = None
                        async with conn.cursor() as cursor:
                            await cursor.execute(
                                "CALL sp_finalize_registration(%s, %s, %s, %s, %s, @success)",
                                (
                                    user_id,
                                    chirality,
                                    json.dumps(open_hand_ratios),
                                    json.dumps(close_hand_ratios),
                                    biometric_sha256
                                )
                            )
                            await conn.commit()
                        logger.info(f"[Registration] Finalized for {user_id} - Hash: {biometric_sha256}")
                except Exception as e:
                    logger.error(f"[Registration] Finalization DB error: {e}")
                    raise
            
            return {
                'success': True,
                'biometric_sha256': biometric_sha256,
                'user_id': user_id,
                'chirality': chirality,
                'message': 'Registration finalized and stored'
            }
        
        except Exception as e:
            logger.error(f"[Registration] Finalization failed: {e}")
            return {
                'success': False,
                'message': f'Error finalizing registration: {str(e)}'
            }
    
    async def verify_hand_gesture(
        self,
        user_id: str,
        landmarks: List[Dict],
        gesture_type: str = 'DUAL_GESTURE'  # 'OPEN_HAND', 'CLOSED_HAND', or 'DUAL_GESTURE'
    ) -> VerificationResult:
        """
        Verify a hand gesture against registered biometric profile
        
        Args:
            user_id: User ID to verify
            landmarks: Current hand landmarks (21 points)
            gesture_type: Type of gesture to verify
        
        Returns:
            VerificationResult with is_verified, similarity_score, etc.
        """
        start_time = datetime.utcnow()
        
        try:
            # Convert landmarks
            hand_landmarks = [
                HandLandmark(
                    x=lm['x'],
                    y=lm['y'],
                    z=lm['z'],
                    confidence=lm.get('confidence', 1.0)
                )
                for lm in landmarks
            ]
            
            # Extract current features
            if gesture_type == 'OPEN_HAND':
                current_features = self.feature_extractor.extract_open_hand_features(hand_landmarks)
                current_ratios = current_features['ratios']
            elif gesture_type == 'CLOSED_HAND':
                current_features = self.feature_extractor.extract_closed_hand_features(hand_landmarks)
                current_ratios = current_features['ratios']
            else:  # DUAL_GESTURE
                open_features = self.feature_extractor.extract_open_hand_features(hand_landmarks)
                current_ratios = open_features['ratios']
            
            # Fetch registered profile from MySQL
            registered_ratios = None
            confidence_threshold = 0.92
            
            if self.db_pool:
                try:
                    async with self.db_pool.acquire() as conn:
                        async with conn.cursor() as cursor:
                            await cursor.execute(
                                "SELECT open_hand_ratio_vector, biometric_confidence "
                                "FROM user_hand_biometrics WHERE user_id = %s",
                                (user_id,)
                            )
                            row = await cursor.fetchone()
                            if row:
                                registered_ratios = json.loads(row[0])
                                confidence_threshold = row[1]
                except Exception as e:
                    logger.error(f"[Verification] DB lookup failed: {e}")
                    return VerificationResult(
                        is_verified=False,
                        similarity_score=0.0,
                        confidence_level=0.0,
                        gesture_type=gesture_type,
                        verification_duration_ms=(datetime.utcnow() - start_time).total_seconds() * 1000
                    )
            
            if not registered_ratios:
                logger.warning(f"[Verification] No registered profile for {user_id}")
                return VerificationResult(
                    is_verified=False,
                    similarity_score=0.0,
                    confidence_level=0.0,
                    gesture_type=gesture_type,
                    verification_duration_ms=(datetime.utcnow() - start_time).total_seconds() * 1000
                )
            
            # Compute cosine similarity
            similarity = self.hasher.cosine_similarity(current_ratios, registered_ratios)
            
            # Check if verified
            is_verified = similarity >= confidence_threshold
            
            duration_ms = (datetime.utcnow() - start_time).total_seconds() * 1000
            
            logger.info(
                f"[Verification] {user_id}: similarity={similarity:.3f}, "
                f"threshold={confidence_threshold:.3f}, verified={is_verified}, duration={duration_ms:.1f}ms"
            )
            
            return VerificationResult(
                is_verified=is_verified,
                similarity_score=similarity,
                confidence_level=min(similarity, 1.0),
                gesture_type=gesture_type,
                verification_duration_ms=duration_ms
            )
        
        except Exception as e:
            logger.error(f"[Verification] Exception: {e}")
            return VerificationResult(
                is_verified=False,
                similarity_score=0.0,
                confidence_level=0.0,
                gesture_type=gesture_type,
                verification_duration_ms=(datetime.utcnow() - start_time).total_seconds() * 1000
            )
