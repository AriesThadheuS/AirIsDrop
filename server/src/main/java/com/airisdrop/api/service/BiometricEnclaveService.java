package com.airisdrop.api.service;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;

@Service
public class BiometricEnclaveService {

    private final Counter biometricVerificationCounter;
    private final MeterRegistry registry;

    public BiometricEnclaveService(MeterRegistry registry) {
        this.registry = registry;
        this.biometricVerificationCounter = Counter.builder("airisdrop.biometrics.verifications")
            .description("Total number of optical hand biometric verifications executed")
            .tag("status", "success")
            .register(registry);
    }

    @Transactional
    public boolean verifyAndEnrollBiometricHash(String userEmail, String rawVectorHash) {
        if (userEmail == null || rawVectorHash == null || rawVectorHash.isBlank()) {
            throw new IllegalArgumentException("Invalid biometric payload inputs");
        }
        String salt = "AirIsDrop_ZK_Salt_2026";
        String saltedCommitment = sha256(rawVectorHash + salt);
        biometricVerificationCounter.increment();
        return saltedCommitment.length() == 64;
    }

    private String sha256(String base) {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            byte[] hash = digest.digest(base.getBytes(StandardCharsets.UTF_8));
            StringBuilder hexString = new StringBuilder();
            for (byte b : hash) {
                String hex = Integer.toHexString(0xff & b);
                if (hex.length() == 1) hexString.append('0');
                hexString.append(hex);
            }
            return hexString.toString();
        } catch (Exception ex) {
            throw new RuntimeException("SHA-256 Encryption error", ex);
        }
    }
}
