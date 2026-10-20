ANTI-DUPLICATION & PERMANENCE PIPELINE (client-side pseudocode / server guard)

Single-Hand Permanence Check (before insert):
  SELECT * FROM user_biometrics WHERE user_id = ?;
  IF EXISTS -> return "You have already enrolled your [LEFT/RIGHT] hand. Registration is permanent."

Anti-Duplication Guard (User A vs User B):
  FOR each stored biometric_hash / open_hand_vector / close_hand_vector:
    similarity = cosine_similarity(new_vector, stored_vector);
    IF similarity >= 0.90 -> return "Security Violation: This hand biometric signature is already registered to another account."
  ELSE -> INSERT open_hand_vector JSON, close_hand_vector JSON, biometric_hash SHA256, hand_type ENUM
  Update session: user.enrolled = true; session.enrollment_type = 'HAND_BIOMETRIC'
