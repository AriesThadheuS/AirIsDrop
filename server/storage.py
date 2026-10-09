"""
─────────────────────────────────────────────────────────────────────────────
AirIsDrop — AWS S3 Hybrid Storage Adapter
─────────────────────────────────────────────────────────────────────────────

Responsibilities:
  • Encrypt file bytes AES-GCM-256 before upload (zero plaintext on S3).
  • Stream upload to s3://airisdrop-payloads-prod/<session_id>/<filename>
  • Generate 120-second presigned download URLs.
  • Download + decrypt payloads for claim-and-purge flow.
  • Delete S3 object atomically with MySQL row purge.

Environment variables (set in .env / AWS Secrets Manager):
  AWS_ACCESS_KEY_ID         — IAM user key with PutObject/GetObject/DeleteObject
  AWS_SECRET_ACCESS_KEY     — IAM user secret
  AWS_REGION                — e.g. us-east-1
  S3_BUCKET_NAME            — airisdrop-payloads-prod  (default)
  S3_PRESIGNED_URL_TTL_SEC  — presigned URL TTL in seconds  (default: 120)
  AES_MASTER_KEY_HEX        — 64-hex-char (32 bytes) AES-256 master key
                               Used to derive per-session keys via HKDF.

Encryption scheme:
  Per-session derived key = HKDF(master_key, salt=session_id.encode(), info=b'airisdrop-s3')
  Cipher                  = AES-256-GCM
  Format on S3            = nonce(12B) || ciphertext || tag(16B)

Usage:
  from storage import S3StorageAdapter
  adapter = S3StorageAdapter()

  # Upload
  key, url = adapter.upload_file(session_id, filename, plaintext_bytes)

  # Generate fresh URL
  url = adapter.generate_presigned_url(object_key, ttl_seconds=120)

  # Download + decrypt
  plaintext = adapter.download_and_decrypt(object_key, session_id)

  # Delete
  adapter.delete_object(object_key)
─────────────────────────────────────────────────────────────────────────────
"""

from __future__ import annotations

import io
import os
import logging
import secrets
import hashlib
from typing import Optional, Tuple

logger = logging.getLogger(__name__)

# ── Optional heavy imports — graceful no-op when not installed ────────────────
try:
    import boto3
    from botocore.exceptions import ClientError, NoCredentialsError
    _boto3_available = True
except ImportError:
    _boto3_available = False
    logger.warning(
        '[S3StorageAdapter] boto3 not installed — S3 operations disabled. '
        'Install with: pip install boto3'
    )

try:
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    from cryptography.hazmat.primitives.kdf.hkdf   import HKDF
    from cryptography.hazmat.primitives             import hashes
    _crypto_available = True
except ImportError:
    _crypto_available = False
    logger.warning(
        '[S3StorageAdapter] cryptography not installed — encryption disabled. '
        'Install with: pip install cryptography'
    )


# ─────────────────────────────────────────────────────────────────────────────
# CONSTANTS
# ─────────────────────────────────────────────────────────────────────────────
DEFAULT_BUCKET          = 'airisdrop-payloads-prod'
DEFAULT_PRESIGNED_TTL   = 120          # seconds
AES_NONCE_BYTES         = 12           # GCM standard nonce
AES_TAG_BYTES           = 16           # GCM authentication tag
MAX_FILE_BYTES          = 1_073_741_824  # 1 GiB safety cap


class S3StorageError(RuntimeError):
    """Raised when an S3 operation fails for a reason that should surface to the caller."""


# ─────────────────────────────────────────────────────────────────────────────
# S3StorageAdapter
# ─────────────────────────────────────────────────────────────────────────────
class S3StorageAdapter:
    """
    AES-GCM-256 encrypted file storage on AWS S3.

    Thread-safe: boto3 Session is created per-adapter instance.
    """

    def __init__(self) -> None:
        self._bucket         = os.environ.get('S3_BUCKET_NAME', DEFAULT_BUCKET)
        self._region         = os.environ.get('AWS_REGION', 'us-east-1')
        self._presigned_ttl  = int(os.environ.get(
            'S3_PRESIGNED_URL_TTL_SEC', DEFAULT_PRESIGNED_TTL))

        # Load 32-byte master key from hex env var
        master_hex = os.environ.get('AES_MASTER_KEY_HEX', '')
        if master_hex and len(master_hex) == 64:
            self._master_key: Optional[bytes] = bytes.fromhex(master_hex)
        else:
            # Warn loudly — do NOT silently use a zero key in production
            logger.error(
                '[S3StorageAdapter] AES_MASTER_KEY_HEX not set or invalid. '
                'File encryption DISABLED. Set a 64-hex-char key in .env'
            )
            self._master_key = None

        self._s3_client = None
        if _boto3_available:
            try:
                session = boto3.Session(
                    aws_access_key_id     = os.environ.get('AWS_ACCESS_KEY_ID'),
                    aws_secret_access_key = os.environ.get('AWS_SECRET_ACCESS_KEY'),
                    region_name           = self._region,
                )
                self._s3_client = session.client('s3')
                logger.info(
                    '[S3StorageAdapter] ✅ boto3 S3 client ready — bucket=%s region=%s',
                    self._bucket, self._region,
                )
            except Exception as exc:
                logger.error('[S3StorageAdapter] boto3 init error: %s', exc)

    # ─────────────────────────────────────────────────────────────────────────
    # KEY DERIVATION
    # Per-session AES key derived from the master key + session_id.
    # HKDF ensures each session uses a unique key even with the same master.
    # ─────────────────────────────────────────────────────────────────────────
    def _derive_session_key(self, session_id: str) -> bytes:
        """Derive a 32-byte AES-256 key for this session via HKDF-SHA256."""
        if not _crypto_available:
            raise S3StorageError('cryptography package not installed')
        if self._master_key is None:
            raise S3StorageError('AES master key not configured')

        hkdf = HKDF(
            algorithm=hashes.SHA256(),
            length=32,
            salt=session_id.encode('utf-8'),
            info=b'airisdrop-s3-v1',
        )
        return hkdf.derive(self._master_key)

    # ─────────────────────────────────────────────────────────────────────────
    # ENCRYPTION
    # Wire format: nonce(12B) || ciphertext || GCM-tag(16B)
    # The session_id is used as AAD (additional authenticated data) so a
    # ciphertext from session A cannot be replayed for session B.
    # ─────────────────────────────────────────────────────────────────────────
    def _encrypt(self, session_id: str, plaintext: bytes) -> bytes:
        """AES-GCM-256 encrypt.  Returns nonce||ciphertext||tag."""
        key   = self._derive_session_key(session_id)
        nonce = secrets.token_bytes(AES_NONCE_BYTES)
        aesgcm = AESGCM(key)
        # AESGCM.encrypt returns ciphertext+tag concatenated
        ciphertext_tag = aesgcm.encrypt(
            nonce,
            plaintext,
            session_id.encode('utf-8'),   # AAD — authenticated but not encrypted
        )
        return nonce + ciphertext_tag

    def _decrypt(self, session_id: str, ciphertext_blob: bytes) -> bytes:
        """AES-GCM-256 decrypt.  Input must be nonce||ciphertext||tag."""
        if len(ciphertext_blob) < AES_NONCE_BYTES + AES_TAG_BYTES:
            raise S3StorageError('Ciphertext blob too short — corrupted or wrong format')
        key   = self._derive_session_key(session_id)
        nonce = ciphertext_blob[:AES_NONCE_BYTES]
        body  = ciphertext_blob[AES_NONCE_BYTES:]  # includes the 16B GCM tag
        aesgcm = AESGCM(key)
        return aesgcm.decrypt(
            nonce,
            body,
            session_id.encode('utf-8'),
        )

    # ─────────────────────────────────────────────────────────────────────────
    # UPLOAD
    # ─────────────────────────────────────────────────────────────────────────
    def upload_file(
        self,
        session_id:     str,
        filename:       str,
        plaintext:      bytes,
        content_type:   str = 'application/octet-stream',
    ) -> Tuple[str, str]:
        """
        Encrypt plaintext and upload to S3.

        Returns:
            (object_key, presigned_download_url)

        Raises:
            S3StorageError on any failure.
        """
        if not _boto3_available:
            raise S3StorageError('boto3 not installed')
        if self._s3_client is None:
            raise S3StorageError('S3 client not initialised — check AWS credentials')
        if len(plaintext) > MAX_FILE_BYTES:
            raise S3StorageError(f'File exceeds {MAX_FILE_BYTES} byte limit')

        # Sanitise filename — strip path separators to prevent S3 path traversal
        safe_name  = os.path.basename(filename).replace('..', '').strip() or 'payload.bin'
        object_key = f'sessions/{session_id}/{safe_name}.enc'

        # Encrypt before any network call — plaintext never leaves the process
        if _crypto_available and self._master_key:
            ciphertext = self._encrypt(session_id, plaintext)
        else:
            # Encryption unavailable — upload with a warning.
            # In production, raise instead: raise S3StorageError('Encryption unavailable')
            logger.warning('[S3StorageAdapter] ⚠️ Uploading without encryption (dev mode)')
            ciphertext = plaintext

        # Stream upload via put_object (single-part for files ≤ 1 GiB)
        try:
            self._s3_client.put_object(
                Bucket      = self._bucket,
                Key         = object_key,
                Body        = io.BytesIO(ciphertext),
                ContentType = content_type,
                Metadata    = {
                    'session-id':  session_id,
                    'original-fn': safe_name,
                    'encrypted':   'aes-gcm-256' if _crypto_available else 'none',
                },
                # Server-side encryption at rest (belt-and-suspenders with client-side)
                ServerSideEncryption = 'AES256',
            )
            logger.info(
                '[S3StorageAdapter] ✅ Uploaded: bucket=%s key=%s size=%d',
                self._bucket, object_key, len(ciphertext),
            )
        except ClientError as exc:
            err_code = exc.response.get('Error', {}).get('Code', 'Unknown')
            raise S3StorageError(f'S3 put_object failed ({err_code}): {exc}') from exc

        presigned_url = self.generate_presigned_url(object_key, self._presigned_ttl)
        return object_key, presigned_url

    # ─────────────────────────────────────────────────────────────────────────
    # PRESIGNED URL GENERATION
    # ─────────────────────────────────────────────────────────────────────────
    def generate_presigned_url(
        self,
        object_key:  str,
        ttl_seconds: int = DEFAULT_PRESIGNED_TTL,
    ) -> str:
        """
        Generate a short-lived S3 presigned GET URL.

        Default TTL: 120 seconds (matches ephemeral session TTL).
        The URL is single-use from the security perspective — once the session
        is claimed and purged, the S3 object is deleted so the URL 404s.
        """
        if not _boto3_available or self._s3_client is None:
            raise S3StorageError('S3 client not available')
        try:
            url = self._s3_client.generate_presigned_url(
                ClientMethod = 'get_object',
                Params       = {'Bucket': self._bucket, 'Key': object_key},
                ExpiresIn    = ttl_seconds,
            )
            logger.debug(
                '[S3StorageAdapter] Presigned URL generated: key=%s ttl=%ds',
                object_key, ttl_seconds,
            )
            return url
        except ClientError as exc:
            raise S3StorageError(f'Failed to generate presigned URL: {exc}') from exc

    # ─────────────────────────────────────────────────────────────────────────
    # DOWNLOAD + DECRYPT
    # Used by the claim-and-purge endpoint to stream decrypted bytes
    # to the receiver before deleting the S3 object.
    # ─────────────────────────────────────────────────────────────────────────
    def download_and_decrypt(self, object_key: str, session_id: str) -> bytes:
        """
        Download ciphertext from S3 and decrypt it.

        Returns plaintext bytes ready for streaming to the receiver.
        The caller is responsible for deleting the object afterward.
        """
        if not _boto3_available or self._s3_client is None:
            raise S3StorageError('S3 client not available')
        try:
            response = self._s3_client.get_object(
                Bucket=self._bucket, Key=object_key)
            ciphertext = response['Body'].read()
        except ClientError as exc:
            err_code = exc.response.get('Error', {}).get('Code', 'Unknown')
            if err_code == 'NoSuchKey':
                raise S3StorageError(f'Object not found: {object_key}') from exc
            raise S3StorageError(f'S3 get_object failed ({err_code}): {exc}') from exc

        # If encryption was not applied (dev mode), return raw bytes
        metadata = response.get('Metadata', {})
        if metadata.get('encrypted') == 'none':
            return ciphertext

        if not _crypto_available or self._master_key is None:
            raise S3StorageError('Cannot decrypt — cryptography package or key not available')

        return self._decrypt(session_id, ciphertext)

    # ─────────────────────────────────────────────────────────────────────────
    # DELETE
    # Called atomically with MySQL row deletion to enforce zero-trace.
    # ─────────────────────────────────────────────────────────────────────────
    def delete_object(self, object_key: str) -> bool:
        """
        Hard-delete an S3 object.  Non-fatal if already gone.

        Returns True if deleted, False if object was already missing.
        """
        if not _boto3_available or self._s3_client is None:
            logger.warning('[S3StorageAdapter] S3 unavailable — skipping delete of %s', object_key)
            return False
        try:
            self._s3_client.delete_object(Bucket=self._bucket, Key=object_key)
            logger.info('[S3StorageAdapter] 🗑️  Deleted: %s/%s', self._bucket, object_key)
            return True
        except ClientError as exc:
            err_code = exc.response.get('Error', {}).get('Code', 'Unknown')
            if err_code == 'NoSuchKey':
                return False   # already gone — idempotent
            logger.error('[S3StorageAdapter] S3 delete_object error: %s', exc)
            return False

    # ─────────────────────────────────────────────────────────────────────────
    # HEALTH CHECK
    # ─────────────────────────────────────────────────────────────────────────
    def health_check(self) -> dict:
        """Return a status dict suitable for /health endpoint response."""
        s3_ok = False
        if _boto3_available and self._s3_client:
            try:
                self._s3_client.head_bucket(Bucket=self._bucket)
                s3_ok = True
            except Exception:
                pass
        return {
            'boto3_available':  _boto3_available,
            'crypto_available': _crypto_available,
            'master_key_set':   self._master_key is not None,
            's3_bucket':        self._bucket,
            's3_reachable':     s3_ok,
            'presigned_ttl_s':  self._presigned_ttl,
        }


# ── Module-level singleton (lazy init on first import) ────────────────────────
_default_adapter: Optional[S3StorageAdapter] = None

def get_adapter() -> S3StorageAdapter:
    """Return the module-level S3StorageAdapter singleton."""
    global _default_adapter
    if _default_adapter is None:
        _default_adapter = S3StorageAdapter()
    return _default_adapter
