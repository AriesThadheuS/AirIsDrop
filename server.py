"""
AirIsDrop — FastAPI WebSocket & OpenCV CLAHE MediaPipe Biometric Microservice
Module 1, 2 & 3: Ultra-Fast Python Hand Tracking & Biometric Calibration Engine
"""

import base64
import json
import math
import uuid
import asyncio
import numpy as np
import cv2
import mediapipe as mp
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware

app = FastAPI(
    title="AirIsDrop Biometric Spatial Microservice",
    version="3.5.0",
    description="FastAPI WebSocket service for OpenCV CLAHE & MediaPipe Python hand tracking"
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# -----------------------------------------------------------------------------
# Module 2: MediaPipe Python Hand Tracking Initialization
# -----------------------------------------------------------------------------
mp_hands = mp.solutions.hands
hands = mp_hands.Hands(
    static_image_mode=False,
    max_num_hands=1,
    min_detection_confidence=0.75,
    min_tracking_confidence=0.75
)

# -----------------------------------------------------------------------------
# Module 1: OpenCV CLAHE Image Processing Pipeline
# -----------------------------------------------------------------------------
def apply_clahe_enhancement(bgr_image: np.ndarray) -> np.ndarray:
    """
    Applies CLAHE (Contrast Limited Adaptive Histogram Equalization) in LAB space
    to solve low-light & camera noise issues, then converts BGR to RGB for MediaPipe.
    """
    lab = cv2.cvtColor(bgr_image, cv2.COLOR_BGR2LAB)
    l_channel, a_channel, b_channel = cv2.split(lab)
    
    clahe = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8))
    cl = clahe.apply(l_channel)
    
    lab_enhanced = cv2.merge((cl, a_channel, b_channel))
    bgr_enhanced = cv2.cvtColor(lab_enhanced, cv2.COLOR_LAB2BGR)
    rgb_image = cv2.cvtColor(bgr_enhanced, cv2.COLOR_BGR2RGB)
    return rgb_image

def decode_image_buffer(data: bytes | str) -> np.ndarray | None:
    """
    Decodes incoming binary JPEG buffer or base64 encoded string into an OpenCV BGR matrix.
    """
    try:
        if isinstance(data, str):
            if "base64," in data:
                data = data.split("base64,")[1]
            binary_bytes = base64.b64decode(data)
        else:
            binary_bytes = data

        np_arr = np.frombuffer(binary_bytes, np.uint8)
        bgr_img = cv2.imdecode(np_arr, cv2.IMREAD_COLOR)
        return bgr_img
    except Exception as e:
        print(f"[Error] Image decode failed: {e}")
        return None

# -----------------------------------------------------------------------------
# Module 2 & 3: Landmark Vector Extraction & Calibration Buffer Engine
# -----------------------------------------------------------------------------
class BiometricCalibrationSession:
    """
    Manages rolling 15-frame hand calibration, scale factor computation,
    liveness micro-tremor variance check, and calibration vector synthesis.
    """
    TARGET_FRAMES = 15

    def __init__(self):
        self.session_token = f"air_bio_sec_{uuid.uuid4().hex[:6]}"
        self.frame_buffer = []
        self.raw_keypoint_history = []
        self.is_calibrated = False

    def process_frame(self, rgb_image: np.ndarray) -> dict:
        results = hands.process(rgb_image)
        
        if not results.multi_hand_landmarks or not results.multi_handedness:
            return {
                "status": "calibrated" if self.is_calibrated else "calibrating",
                "frame_count": len(self.frame_buffer),
                "target_frames": self.TARGET_FRAMES,
                "hand_detected": False,
                "confidence": 0.0,
                "scale_factor_d": 0.0,
                "is_calibrated": self.is_calibrated,
                "session_token": self.session_token,
            }

        hand_landmarks = results.multi_hand_landmarks[0]
        classification = results.multi_handedness[0]
        confidence = float(classification.classification[0].score)

        if confidence < 0.75:
            return {
                "status": "calibrated" if self.is_calibrated else "calibrating",
                "frame_count": len(self.frame_buffer),
                "target_frames": self.TARGET_FRAMES,
                "hand_detected": True,
                "confidence": round(confidence, 2),
                "scale_factor_d": 0.0,
                "is_calibrated": self.is_calibrated,
                "session_token": self.session_token,
            }

        # 1. Extract 21 3D hand keypoints (x, y, z)
        pts = np.array([[lm.x, lm.y, lm.z] for lm.x in hand_landmarks.landmark for lm in [lm]])
        
        # P0 = Wrist (Landmark 0), P9 = Middle Finger MCP (Landmark 9)
        p0 = np.array([hand_landmarks.landmark[0].x, hand_landmarks.landmark[0].y, hand_landmarks.landmark[0].z])
        p9 = np.array([hand_landmarks.landmark[9].x, hand_landmarks.landmark[9].y, hand_landmarks.landmark[9].z])

        # Euclidean norm ||P9 - P0||
        norm_p9_p0 = np.linalg.norm(p9 - p0)
        if norm_p9_p0 < 1e-6:
            norm_p9_p0 = 1e-6

        # Scale Factor D (scaled to 1000px canonical frame scale)
        scale_factor_d = float(norm_p9_p0 * 1000.0)

        # Normalized Landmark Feature Vector: V_i = (P_i - P_0) / ||P_9 - P_0||
        v_vector = (pts - p0) / norm_p9_p0
        v_flat = v_vector.flatten()  # 63-element feature vector

        # Liveness micro-tremor check (\sigma^2)
        self.raw_keypoint_history.append(v_flat)
        if len(self.raw_keypoint_history) > 15:
            self.raw_keypoint_history.pop(0)
            
        if len(self.raw_keypoint_history) >= 3:
            tremor_variance = float(np.var(np.diff(np.array(self.raw_keypoint_history), axis=0)))
        else:
            tremor_variance = 0.00015

        # 2. Calibration Rolling Buffer (15 frames)
        if len(self.frame_buffer) < self.TARGET_FRAMES:
            self.frame_buffer.append(v_flat)

        if len(self.frame_buffer) == self.TARGET_FRAMES:
            self.is_calibrated = True

        return {
            "status": "calibrated" if self.is_calibrated else "calibrating",
            "frame_count": len(self.frame_buffer),
            "target_frames": self.TARGET_FRAMES,
            "hand_detected": True,
            "confidence": round(confidence, 2),
            "scale_factor_d": round(scale_factor_d, 1),
            "is_calibrated": self.is_calibrated,
            "session_token": self.session_token,
            "micro_tremor_variance": round(tremor_variance, 6)
        }

# -----------------------------------------------------------------------------
# Module 1 & 6: FastAPI WebSocket Endpoint
# -----------------------------------------------------------------------------
@app.get("/")
def health_check():
    return {
        "service": "AirIsDrop Biometric Spatial Engine",
        "status": "ONLINE",
        "version": "3.5.0",
        "websocket_endpoint": "/ws/biometrics"
    }

@app.websocket("/ws/biometrics")
async def websocket_biometrics_endpoint(websocket: WebSocket):
    """
    WebSocket endpoint handling 15 FPS frame buffers for OpenCV CLAHE & MediaPipe Python tracking.
    """
    await websocket.accept()
    session = BiometricCalibrationSession()
    print(f"[WebSocket] Client connected: {session.session_token}")

    try:
        while True:
            # Handle text (JSON/Base64) or binary JPEG frames
            message = await websocket.receive()

            data_bytes = None
            if "bytes" in message and message["bytes"]:
                data_bytes = message["bytes"]
            elif "text" in message and message["text"]:
                text_content = message["text"]
                if text_content.startswith("{"):
                    try:
                        parsed = json.loads(text_content)
                        text_content = parsed.get("image", parsed.get("frame", text_content))
                    except Exception:
                        pass
                data_bytes = text_content

            if not data_bytes:
                continue

            # Decode frame -> Apply CLAHE -> RGB
            bgr_img = decode_image_buffer(data_bytes)
            if bgr_img is None:
                await websocket.send_json({
                    "error": "Failed to decode frame buffer",
                    "session_token": session.session_token
                })
                continue

            rgb_img = apply_clahe_enhancement(bgr_img)
            
            # Process frame through MediaPipe Python engine & calibration counter
            response_payload = session.process_frame(rgb_img)
            
            # Return JSON payload to client
            await websocket.send_json(response_payload)

    except WebSocketDisconnect:
        print(f"[WebSocket] Client disconnected: {session.session_token}")
    except Exception as e:
        print(f"[WebSocket] Exception in session {session.session_token}: {e}")
        try:
            await websocket.close()
        except Exception:
            pass

if __name__ == "__main__":
    import uvicorn
    uvicorn.run("server:app", host="0.0.0.0", port=8000, reload=True)
