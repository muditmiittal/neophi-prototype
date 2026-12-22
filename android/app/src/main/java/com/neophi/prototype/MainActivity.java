package com.neophi.prototype;

import android.content.Intent;
import android.os.Bundle;
import android.widget.Toast;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(ShareInboxPlugin.class);
        super.onCreate(savedInstanceState);
        if (savedInstanceState == null) receiveShare(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        receiveShare(intent);
    }

    private void receiveShare(Intent intent) {
        if (intent == null || !Intent.ACTION_SEND.equals(intent.getAction())) return;
        String link = ShareInboxPlugin.linkFrom(intent);
        if (link == null) {
            Toast.makeText(this, R.string.share_no_link, Toast.LENGTH_LONG).show();
            return;
        }
        if (!ShareInboxPlugin.enqueue(this, link)) {
            Toast.makeText(this, R.string.share_save_failed, Toast.LENGTH_LONG).show();
            return;
        }
        setIntent(new Intent(this, MainActivity.class).setAction(Intent.ACTION_MAIN));
        var handle = getBridge().getPlugin("ShareInbox");
        if (handle != null && handle.getInstance() instanceof ShareInboxPlugin plugin) plugin.signal();
    }
}
