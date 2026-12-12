package com.mobilecodex.app;

import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.os.Build;
import android.provider.Settings;

import androidx.core.app.NotificationManagerCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import org.json.JSONArray;
import org.json.JSONObject;

/** F1 bridge: the page configures and starts the notification service and hears which thread a tap opened. */
@CapacitorPlugin(name = "Attention", permissions = {
    @Permission(strings = { Manifest.permission.POST_NOTIFICATIONS }, alias = "notifications")
})
public class AttentionPlugin extends Plugin {
    @Override
    public void load() {
        AttentionConfig.appVisible = true;
        // Channels exist from the start, so the settings page can read and open them before the first task.
        AttentionNotifications.channels(getContext());
        MainActivity.forwardAttention(this, getActivity().getIntent());
    }

    @Override
    protected void handleOnResume() { AttentionConfig.appVisible = true; }

    @Override
    protected void handleOnPause() { AttentionConfig.appVisible = false; }

    @PluginMethod
    public void configure(PluginCall call) {
        JSONArray targets = call.getArray("targets");
        AttentionConfig config = new AttentionConfig(call.getString("activeProfileId"));
        if (targets == null) {
            config.add(null, "", call.getString("endpoint", ""), call.getString("token", ""));
        } else {
            for (int i = 0; i < targets.length() && config.targets.size() < AttentionConfig.MAX_TARGETS; i++) {
                JSONObject target = targets.optJSONObject(i);
                if (target == null) continue;
                config.add(target.optString("profileId"), target.optString("name"),
                    target.optString("endpoint"), target.optString("token"));
            }
        }
        AttentionConfig.finished = Boolean.TRUE.equals(call.getBoolean("finished", true));
        AttentionConfig.approvals = Boolean.TRUE.equals(call.getBoolean("approvals", true));
        AttentionConfig.offline = Boolean.TRUE.equals(call.getBoolean("offline", true));
        AttentionConfig.current = config;
        if (!AttentionConfig.ready()) AttentionService.stop();
        else AttentionService.settingsChanged();
        call.resolve(state());
    }

    @PluginMethod
    public void start(PluginCall call) {
        JSObject result = state();
        if (!AttentionConfig.ready()) {
            result.put("started", false);
            call.resolve(result);
            return;
        }
        try {
            AttentionService.start(getContext());
            result.put("started", true);
        } catch (IllegalStateException | SecurityException error) {
            // Android 12+ refuses foreground services started from the background; the next send retries.
            result.put("started", false);
        }
        call.resolve(result);
    }

    @PluginMethod
    public void stop(PluginCall call) {
        AttentionService.stop();
        call.resolve();
    }

    @PluginMethod
    public void setViewing(PluginCall call) {
        AttentionConfig.viewingKey = call.getString("key", null);
        call.resolve();
    }

    @PluginMethod
    public void permission(PluginCall call) { call.resolve(state()); }

    @PluginMethod
    public void requestPermission(PluginCall call) {
        if (Build.VERSION.SDK_INT < 33 || getPermissionState("notifications") == PermissionState.GRANTED) { call.resolve(state()); return; }
        requestPermissionForAlias("notifications", call, "permissionResult");
    }

    @PermissionCallback
    private void permissionResult(PluginCall call) { call.resolve(state()); }

    @PluginMethod
    public void openSettings(PluginCall call) {
        getActivity().startActivity(appSettings());
        call.resolve();
    }

    /** The "任务完成" channel's own page (pop-up, sound, vibration); the app's page where a system has none. */
    @PluginMethod
    public void openChannelSettings(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 26) {
            Intent channel = new Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
                .putExtra(Settings.EXTRA_APP_PACKAGE, getContext().getPackageName())
                .putExtra(Settings.EXTRA_CHANNEL_ID, AttentionNotifications.DONE);
            try {
                getActivity().startActivity(channel);
                call.resolve();
                return;
            } catch (ActivityNotFoundException error) {
                // Some systems have no per-channel page.
            }
        }
        getActivity().startActivity(appSettings());
        call.resolve();
    }

    private Intent appSettings() {
        return Build.VERSION.SDK_INT >= 26
            ? new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, getContext().getPackageName())
            : new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, android.net.Uri.parse("package:" + getContext().getPackageName()));
    }

    /** A notification tap: the page opens the thread; retained until a listener is attached. */
    void attentionOpen(String key, String title, String profileId) {
        JSObject open = new JSObject();
        open.put("key", key);
        open.put("title", title);
        if (profileId != null) open.put("profileId", profileId);
        notifyListeners(profileId == null ? "open" : "attentionOpen", open, true);
    }

    private JSObject state() {
        JSObject result = new JSObject();
        boolean enabled = NotificationManagerCompat.from(getContext()).areNotificationsEnabled();
        String permission;
        if (Build.VERSION.SDK_INT < 33) permission = enabled ? "granted" : "denied";
        else {
            PermissionState value = getPermissionState("notifications");
            permission = value == PermissionState.GRANTED ? (enabled ? "granted" : "denied") : value == PermissionState.DENIED ? "denied" : "prompt";
        }
        result.put("permission", permission);
        result.put("running", AttentionService.running());
        // Whether finished-task notifications can pop up and vibrate (the user can lower either per channel).
        boolean banner = true, vibrate = true;
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager manager = getContext().getSystemService(NotificationManager.class);
            NotificationChannel done = manager == null ? null : manager.getNotificationChannel(AttentionNotifications.DONE);
            if (done != null) {
                banner = done.getImportance() >= NotificationManager.IMPORTANCE_HIGH;
                vibrate = done.shouldVibrate();
            }
        }
        result.put("banner", banner);
        result.put("vibrate", vibrate);
        return result;
    }
}
