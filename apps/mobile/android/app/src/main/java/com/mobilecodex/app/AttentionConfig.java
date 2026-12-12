package com.mobilecodex.app;

import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;

/** What the page told the notification service; memory only, so a killed process forgets the device token. */
final class AttentionConfig {
    static final int MAX_TARGETS = 4;
    static volatile AttentionConfig current = new AttentionConfig(null);
    static volatile boolean finished = true;
    static volatile boolean approvals = true;
    static volatile boolean offline = true;
    static volatile String viewingKey;
    static volatile boolean appVisible;

    // Only the legacy connection has a null profileId. Never fall back to the active computer.
    final Map<String, Target> targets = new LinkedHashMap<>();
    final String activeProfileId;

    AttentionConfig(String activeProfileId) {
        this.activeProfileId = activeProfileId;
    }

    void add(String profileId, String name, String endpoint, String token) {
        if (targets.size() >= MAX_TARGETS || targets.containsKey(profileId)) return;
        if ((profileId != null && profileId.isEmpty()) || endpoint.isEmpty() || token.isEmpty()) return;
        Target old = current.targets.get(profileId);
        // An old approval button must not authorize a different gateway after re-pairing.
        String binding = old != null && old.endpoint.equals(endpoint) && old.token.equals(token)
            ? old.binding : UUID.randomUUID().toString();
        targets.put(profileId, new Target(profileId, name, endpoint, token, binding));
    }

    static boolean ready() { return !current.targets.isEmpty() && (finished || approvals || offline); }

    Target forAction(String profileId, String binding) {
        Target target = targets.get(profileId);
        return target != null && (profileId == null || target.binding.equals(binding)) ? target : null;
    }

    boolean watching(Target target, String key) {
        return appVisible && key != null && key.equals(viewingKey)
            && (target.profileId == null || target.profileId.equals(activeProfileId));
    }

    static final class Target {
        final String profileId, name, endpoint, token, binding, turnHistory;

        private Target(String profileId, String name, String endpoint, String token, String binding) {
            this.profileId = profileId;
            this.name = name;
            this.endpoint = endpoint;
            this.token = token;
            this.binding = binding;
            this.turnHistory = scope(profileId, "notifiedTurns");
        }

        String url(String path) { return endpoint.replaceAll("/+$", "") + path; }
        String heading(String text) { return profileId == null ? text : "「" + name + "」" + text; }
    }

    // Scope the existing notification ids and completion history without storing the target.
    static String scope(String profileId, String key) {
        if (profileId == null) return key;
        return UUID.nameUUIDFromBytes(profileId.getBytes(StandardCharsets.UTF_8)) + "|" + key;
    }
}
