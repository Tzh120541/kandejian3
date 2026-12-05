package com.kandejian.app;

import android.Manifest;
import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import java.util.ArrayList;
import java.util.List;

public class MainActivity extends Activity {
    private static final int REQ_PROJECTION = 1001;
    private static final int REQ_PERMS = 1002;
    private static final String PREFS = "kandejian";
    private static final String KEY_SERVER = "server";

    private TextView textStatus;
    private TextView textCode;
    private TextView textCodeHint;
    private Button buttonStart;
    private Button buttonStop;
    private EditText editServer;
    private LinearLayout panelSettings;
    private TextView textSettings;

    private SharedPreferences prefs;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private boolean polling;

    private final Runnable poller = new Runnable() {
        @Override
        public void run() {
            if (!polling) return;
            renderState();
            handler.postDelayed(this, 500);
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        setContentView(R.layout.activity_main);

        textStatus = findViewById(R.id.textStatus);
        textCode = findViewById(R.id.textCode);
        textCodeHint = findViewById(R.id.textCodeHint);
        buttonStart = findViewById(R.id.buttonStart);
        buttonStop = findViewById(R.id.buttonStop);
        editServer = findViewById(R.id.editServer);
        panelSettings = findViewById(R.id.panelSettings);
        textSettings = findViewById(R.id.textSettings);

        String saved = prefs.getString(KEY_SERVER, "");
        editServer.setText(saved);
        if (saved.isEmpty()) {
            showSettings(true);
        }

        buttonStart.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                onStartClicked();
            }
        });
        buttonStop.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                stopSharing();
            }
        });
        textSettings.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                showSettings(panelSettings.getVisibility() != View.VISIBLE);
            }
        });
        textCode.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                String code = ShareState.code;
                if (code == null || code.isEmpty()) return;
                ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                cm.setPrimaryClip(ClipData.newPlainText("房间号", code));
                Toast.makeText(MainActivity.this, "号码已复制", Toast.LENGTH_SHORT).show();
            }
        });

        renderState();
    }

    @Override
    protected void onResume() {
        super.onResume();
        polling = true;
        handler.post(poller);
    }

    @Override
    protected void onPause() {
        super.onPause();
        polling = false;
        handler.removeCallbacks(poller);
    }

    private void renderState() {
        boolean running = ShareState.running;
        textStatus.setText(ShareState.status);

        String code = ShareState.code;
        boolean hasCode = running && code != null && code.length() == 6;
        if (hasCode) {
            textCode.setText(code.substring(0, 3) + " " + code.substring(3));
        } else {
            textCode.setText("");
        }
        textCode.setVisibility(hasCode ? View.VISIBLE : View.GONE);
        textCodeHint.setVisibility(hasCode ? View.VISIBLE : View.GONE);
        buttonStart.setVisibility(running ? View.GONE : View.VISIBLE);
        buttonStop.setVisibility(running ? View.VISIBLE : View.GONE);
        buttonStart.setEnabled(!running);
    }

    private void showSettings(boolean show) {
        panelSettings.setVisibility(show ? View.VISIBLE : View.GONE);
        textSettings.setText(show ? "收起服务器设置" : getString(R.string.settings));
    }

    private void onStartClicked() {
        if (ShareState.running) return;
        String server = normalizeServer(editServer.getText().toString());
        if (server.isEmpty()) {
            Toast.makeText(this, R.string.need_server, Toast.LENGTH_LONG).show();
            showSettings(true);
            return;
        }
        prefs.edit().putString(KEY_SERVER, server).apply();
        editServer.setText(server);

        List<String> needed = new ArrayList<>();
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            needed.add(Manifest.permission.RECORD_AUDIO);
        }
        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            needed.add(Manifest.permission.POST_NOTIFICATIONS);
        }
        if (!needed.isEmpty()) {
            requestPermissions(needed.toArray(new String[0]), REQ_PERMS);
            return;
        }
        startProjection();
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode != REQ_PERMS) return;
        boolean audio = true;
        for (int i = 0; i < permissions.length && i < grantResults.length; i++) {
            if (Manifest.permission.RECORD_AUDIO.equals(permissions[i])
                    && grantResults[i] != PackageManager.PERMISSION_GRANTED) {
                audio = false;
            }
        }
        if (audio) {
            startProjection();
        } else {
            Toast.makeText(this, R.string.permission_audio, Toast.LENGTH_LONG).show();
        }
    }

    private void startProjection() {
        MediaProjectionManager mpm =
                (MediaProjectionManager) getSystemService(Context.MEDIA_PROJECTION_SERVICE);
        try {
            startActivityForResult(mpm.createScreenCaptureIntent(), REQ_PROJECTION);
        } catch (Exception e) {
            Toast.makeText(this, "这个手机不支持屏幕共享", Toast.LENGTH_LONG).show();
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQ_PROJECTION) return;
        if (resultCode != RESULT_OK || data == null) {
            Toast.makeText(this, "您取消了共享", Toast.LENGTH_SHORT).show();
            return;
        }
        Intent svc = new Intent(this, ShareService.class);
        svc.setAction(ShareService.ACTION_START);
        svc.putExtra(ShareService.EXTRA_RESULT_CODE, resultCode);
        svc.putExtra(ShareService.EXTRA_DATA, data);
        svc.putExtra(ShareService.EXTRA_SERVER, editServer.getText().toString().trim());
        startForegroundService(svc);
        Toast.makeText(this, R.string.share_started, Toast.LENGTH_LONG).show();
    }

    private void stopSharing() {
        try {
            stopService(new Intent(this, ShareService.class));
        } catch (Exception ignored) {
        }
    }

    /** 允许用户输入 192.168.1.5:8787 或完整 ws/wss 地址。 */
    private static String normalizeServer(String raw) {
        String s = raw == null ? "" : raw.trim();
        if (s.isEmpty()) return "";
        while (s.endsWith("/")) s = s.substring(0, s.length() - 1);
        if (s.startsWith("http://")) {
            s = "ws://" + s.substring(7);
        } else if (s.startsWith("https://")) {
            s = "wss://" + s.substring(8);
        } else if (!s.startsWith("ws://") && !s.startsWith("wss://")) {
            String host = s;
            int cut = host.length();
            int a = host.indexOf(':');
            int b = host.indexOf('/');
            if (a >= 0) cut = Math.min(cut, a);
            if (b >= 0) cut = Math.min(cut, b);
            host = host.substring(0, cut);
            boolean local = host.equals("localhost") || host.equals("127.0.0.1")
                    || host.startsWith("192.168.") || host.startsWith("10.") || host.startsWith("172.");
            s = (local ? "ws://" : "wss://") + s;
        }
        return s;
    }
}
