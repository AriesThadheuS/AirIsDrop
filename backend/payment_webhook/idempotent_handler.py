# Skeleton: Idempotent Stripe/Razorpay webhook handler (zero-knowledge, no PII in logs)
import hashlib
WEBHOOK_DEDUPE_KEYS = set()  # In production: Redis / MySQL idempotent-key table
def handle_webhook(event_id: str, payload_bytes: bytes) -> bool:
    key = hashlib.sha256(event_id.encode() + payload_bytes).hexdigest()
    if key in WEBHOOK_DEDUPE_KEYS:
        return False  # Already processed — prevent double-charge
    WEBHOOK_DEDUPE_KEYS.add(key)
    # Process subscription/state update (no decryption of user payload here)
    return True
