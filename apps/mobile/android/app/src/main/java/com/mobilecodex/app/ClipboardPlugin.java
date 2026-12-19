package com.mobilecodex.app;

import android.content.ClipData;
import android.content.ClipDescription;
import android.content.ClipboardManager;
import android.content.Context;
import android.os.Build;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "Clipboard")
public class ClipboardPlugin extends Plugin {
    @PluginMethod
    public void write(PluginCall call) {
        String text = call.getString("string");
        if (text == null) { call.reject("clipboard_text_required"); return; }
        bridge.executeOnMainThread(() -> {
            try {
                ClipboardManager clipboard = (ClipboardManager) getContext().getSystemService(Context.CLIPBOARD_SERVICE);
                if (clipboard == null) { call.reject("clipboard_unavailable"); return; }
                clipboard.setPrimaryClip(ClipData.newPlainText("Mobile Codex", text));
                call.resolve();
            } catch (RuntimeException error) {
                call.reject("clipboard_unavailable");
            }
        });
    }

    /**
     * Reads the clipboard for the inbox entries (#77). With {@code peek: true} it only reports whether there is
     * text and when it was copied, without reading it, so Android 12+ shows no "pasted" toast until a real read.
     * Android only lets the focused app read the clipboard; otherwise there is simply no text.
     */
    @PluginMethod
    public void read(PluginCall call) {
        boolean peek = Boolean.TRUE.equals(call.getBoolean("peek", false));
        bridge.executeOnMainThread(() -> {
            try {
                ClipboardManager clipboard = (ClipboardManager) getContext().getSystemService(Context.CLIPBOARD_SERVICE);
                JSObject result = new JSObject();
                ClipDescription description = clipboard == null ? null : clipboard.getPrimaryClipDescription();
                boolean hasText = description != null
                    && (description.hasMimeType(ClipDescription.MIMETYPE_TEXT_PLAIN) || description.hasMimeType(ClipDescription.MIMETYPE_TEXT_HTML)
                        || description.hasMimeType(ClipDescription.MIMETYPE_TEXT_URILIST));
                result.put("hasText", hasText);
                if (description != null && Build.VERSION.SDK_INT >= 26) result.put("timestamp", description.getTimestamp());
                else result.put("timestamp", JSObject.NULL);
                if (!peek && hasText) {
                    ClipData clip = clipboard.getPrimaryClip();
                    CharSequence text = clip == null || clip.getItemCount() == 0 ? null : clip.getItemAt(0).coerceToText(getContext());
                    result.put("text", text == null ? JSObject.NULL : text.toString());
                }
                call.resolve(result);
            } catch (RuntimeException error) {
                call.reject("clipboard_unavailable");
            }
        });
    }
}
