package com.mobilecodex.app;

/** Plain JVM regression checks, with no Android runtime or gateway access. */
public final class AttentionConfigTest {
    private static void check(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
    }

    public static void main(String[] args) {
        AttentionConfig.appVisible = true;
        AttentionConfig.viewingKey = "live:same";
        AttentionConfig legacy = new AttentionConfig(null);
        legacy.add(null, "", "https://legacy.invalid/", "fake-legacy");
        AttentionConfig.current = legacy;
        AttentionConfig.Target single = legacy.forAction(null, null);
        check(AttentionConfig.ready() && single != null, "legacy endpoint and token");
        check(legacy.watching(single, "live:same"), "legacy viewing");
        check(single.heading("done").equals("done"), "legacy title");
        check(single.turnHistory.equals("notifiedTurns"), "legacy turn history");

        AttentionConfig multiple = new AttentionConfig("Aa");
        AttentionConfig.current = multiple;
        check(!AttentionConfig.ready(), "empty list must not reuse the last connection");
        multiple.add("", "Unknown", "https://unknown.invalid", "fake");
        multiple.add("missing", "Incomplete", "https://missing.invalid", "");
        multiple.add("Aa", "Alpha", "https://alpha.invalid", "fake-a");
        multiple.add("BB", "Beta", "https://beta.invalid/", "fake-b");
        multiple.add("BB", "Duplicate", "https://other.invalid", "fake-other");
        for (int i = 0; i < 3; i++) multiple.add("extra" + i, "Extra", "https://extra.invalid", "fake-extra");
        check(multiple.targets.size() == 4 && multiple.targets.containsKey("extra1") && !multiple.targets.containsKey("extra2"), "four valid distinct profiles");
        AttentionConfig.Target a = multiple.targets.get("Aa"), b = multiple.targets.get("BB");
        check(multiple.watching(a, "live:same") && !multiple.watching(b, "live:same"), "only active profile is muted");
        check(!multiple.watching(a, "live:other"), "different session");
        AttentionConfig.appVisible = false;
        check(!multiple.watching(a, "live:same"), "background is never muted");
        check(b.heading("done").equals("「Beta」done"), "title prefix");
        check(!a.turnHistory.equals(b.turnHistory), "same turn on different computers");
        // Aa and BB deliberately collide under String.hashCode().
        for (String key : new String[] { "open|live:same", "open|gateway", "42|allow", "notifiedTurns" }) {
            check(AttentionConfig.scope("Aa", key).hashCode() != AttentionConfig.scope("BB", key).hashCode(), key);
        }
        check(multiple.forAction(null, null) == null && multiple.forAction("Aa", b.binding) == null, "no fallback");
        AttentionConfig.Target action = multiple.forAction("BB", b.binding);
        check(action.url("/api/attention/respond").equals("https://beta.invalid/api/attention/respond") && action.token.equals("fake-b"), "source credentials");

        AttentionConfig switched = new AttentionConfig("BB");
        switched.add("BB", "Renamed", b.endpoint, b.token);
        AttentionConfig.appVisible = true;
        check(switched.watching(b, "live:same") && !switched.watching(a, "live:same"), "switch viewing");
        check(switched.forAction("BB", b.binding).name.equals("Renamed"), "rename preserves approvals");
        check(switched.forAction("Aa", a.binding) == null, "removed profile");
        AttentionConfig rotated = new AttentionConfig(null);
        rotated.add("BB", "Beta", b.endpoint, "fake-replacement");
        check(rotated.forAction("BB", b.binding) == null, "stale approval after token rotation");
        check(!rotated.watching(b, "live:same"), "no active profile");
        System.out.println("AttentionConfig checks passed");
    }
}
