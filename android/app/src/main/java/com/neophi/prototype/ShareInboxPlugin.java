package com.neophi.prototype;

import android.app.Activity;
import android.content.ClipData;
import android.content.Context;
import android.content.ClipboardManager;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;
import java.util.UUID;
import java.util.regex.Pattern;
import org.json.JSONException;

@CapacitorPlugin(name = "ShareInbox")
public class ShareInboxPlugin extends Plugin {
    private static final Pattern LINK = Pattern.compile("https?://[^\\s<>\"।]+", Pattern.CASE_INSENSITIVE);

    static String linkFrom(Intent intent) {
        String link = firstLink(intent.getCharSequenceExtra(Intent.EXTRA_TEXT));
        if (link != null) return link;
        ClipData clips = intent.getClipData();
        if (clips != null) {
            for (int i = 0; i < clips.getItemCount(); i++) {
                var clip = clips.getItemAt(i);
                link = firstLink(clip.getText());
                if (link == null && clip.getUri() != null) link = firstLink(clip.getUri().toString());
                if (link != null) return link;
            }
        }
        return firstLink(intent.getDataString());
    }

    private static String firstLink(CharSequence text) {
        if (text == null) return null;
        var matches = LINK.matcher(text);
        while (matches.find()) {
            String url = matches.group().replaceFirst("[.,!?;:'’”]+$", "");
            while (url.endsWith(")") && url.replace(")", "").length() < url.replace("(", "").length()) {
                url = url.substring(0, url.length() - 1);
            }
            Uri parsed = Uri.parse(url);
            if (parsed.getHost() != null && parsed.getUserInfo() == null && url.length() <= 8192) return url;
        }
        return null;
    }

    private static SharedPreferences queue(Context context) {
        return context.getSharedPreferences("pending_shares", Context.MODE_PRIVATE);
    }

    static boolean enqueue(Context context, String url) {
        SimpleDateFormat isoDate = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.ROOT);
        isoDate.setTimeZone(TimeZone.getTimeZone("UTC"));
        JSObject share = new JSObject().put("url", url).put("createdAt", isoDate.format(new Date()));
        return queue(context).edit().putString(UUID.randomUUID().toString(), share.toString()).commit();
    }

    void signal() {
        notifyListeners("sharePending", new JSObject(), true);
    }

    @PluginMethod
    public void exportFile(PluginCall call) {
        String name = call.getString("name");
        String type = call.getString("type");
        if (name == null || !name.matches("[\\w.-]+") || type == null || call.getString("text") == null) {
            call.reject("Invalid export");
            return;
        }
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType(type);
        intent.putExtra(Intent.EXTRA_TITLE, name);
        startActivityForResult(call, intent, "writeExport");
    }

    @ActivityCallback
    private void writeExport(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK) {
            call.resolve();
            return;
        }
        Uri file = result.getData() == null ? null : result.getData().getData();
        if (file == null) {
            call.reject("Export location unavailable");
            return;
        }
        try (OutputStream stream = getContext().getContentResolver().openOutputStream(file, "wt")) {
            if (stream == null) throw new IOException("Export stream unavailable");
            stream.write(call.getString("text", "").getBytes(StandardCharsets.UTF_8));
            call.resolve();
        } catch (IOException | SecurityException error) {
            call.reject("Could not write the export", error);
        }
    }

    @PluginMethod
    public void readClipboard(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            ClipboardManager clipboard = (ClipboardManager) getContext().getSystemService(Context.CLIPBOARD_SERVICE);
            ClipData clip = clipboard == null ? null : clipboard.getPrimaryClip();
            CharSequence text = clip == null || clip.getItemCount() == 0 ? null : clip.getItemAt(0).getText();
            call.resolve(new JSObject().put("text", text == null ? "" : text.toString()));
        });
    }

    @PluginMethod
    public void pending(PluginCall call) {
        JSArray items = new JSArray();
        for (var entry : queue(getContext()).getAll().entrySet()) {
            if (!(entry.getValue() instanceof String text)) continue;
            String id = entry.getKey();
            try {
                items.put(new JSObject(text).put("id", id));
            } catch (JSONException error) {
                items.put(new JSObject().put("id", id).put("url", text));
            }
        }
        call.resolve(new JSObject().put("items", items));
    }

    @PluginMethod
    public void acknowledge(PluginCall call) {
        JSArray ids = call.getArray("ids", new JSArray());
        SharedPreferences.Editor editor = queue(getContext()).edit();
        try {
            for (int i = 0; i < ids.length(); i++) editor.remove(ids.getString(i));
        } catch (JSONException error) {
            call.reject("Invalid share IDs", error);
            return;
        }
        if (editor.commit()) call.resolve();
        else call.reject("Could not clear the share queue");
    }
}
