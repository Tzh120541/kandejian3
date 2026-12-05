package com.kandejian.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.PixelFormat;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.AudioTrack;
import android.media.MediaRecorder;
import android.media.audiofx.AcousticEchoCanceler;
import android.media.audiofx.NoiseSuppressor;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;
import android.os.Looper;
import android.os.SystemClock;
import android.util.DisplayMetrics;
import android.util.Log;
import android.view.WindowManager;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.util.Arrays;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * 前台服务：抓屏幕 + 录音 + 走 WebSocket 发送。
 * 必须在界面里拿到 MediaProjection 授权后启动。
 */
public class ShareService extends Service {
    private static final String TAG = "KdjService";

    public static final String ACTION_START = "com.kandejian.app.START";
    public static final String ACTION_STOP = "com.kandejian.app.STOP";
    public static final String EXTRA_RESULT_CODE = "resultCode";
    public static final String EXTRA_DATA = "data";
    public static final String EXTRA_SERVER = "server";

    private static final String CHANNEL_ID = "kandejian_share";
    private static final int NOTI_ID = 1001;
    private static final int FRAME_INTERVAL_MS = 110;
    private static final int MAX_SIDE = 720;
    private static final int JPEG_QUALITY = 55;

    private volatile boolean running;
    private volatile boolean stopping;
    private volatile boolean reconnectScheduled;
    private volatile boolean replacingNet;

    private MediaProjection projection;
    private VirtualDisplay virtualDisplay;
    private ImageReaderHolder readerHolder;
    private HandlerThread captureThread;
    private Handler captureHandler;
    private NetClient net;
    private String serverUrl;
    private volatile String roomCode = "";

    private Thread audioThread;
    private Thread playThread;
    private AudioRecord audioRecord;
    private AudioTrack audioTrack;
    private final ArrayBlockingQueue<byte[]> playQueue = new ArrayBlockingQueue<>(200);

    private final AtomicBoolean frameBusy = new AtomicBoolean(false);
    private volatile long lastFrameAt;
    private int capWidth;
    private int capHeight;
    private int capDensity;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    private static class ImageReaderHolder {
        android.media.ImageReader reader;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        createChannel();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            stopSelf();
            return START_NOT_STICKY;
        }
        startInForeground();

        if (intent == null) {
            stopSelf();
            return START_NOT_STICKY;
        }
        if (running) {
            return START_NOT_STICKY; // 已经在共享，忽略重复启动
        }
        serverUrl = intent.getStringExtra(EXTRA_SERVER);
        int resultCode = intent.getIntExtra(EXTRA_RESULT_CODE, 0);
        Intent data = intent.getParcelableExtra(EXTRA_DATA);

        if (Build.VERSION.SDK_INT < 29) {
            // 低版本没有前台服务类型，仍然可用
            Log.i(TAG, "old android");
        }

        MediaProjectionManager mpm =
                (MediaProjectionManager) getSystemService(Context.MEDIA_PROJECTION_SERVICE);
        try {
            projection = mpm.getMediaProjection(resultCode, data);
        } catch (Exception e) {
            Log.w(TAG, "getMediaProjection", e);
            projection = null;
        }
        if (projection == null) {
            ShareState.running = false;
            ShareState.status = "没有拿到屏幕共享权限";
            stopSelf();
            return START_NOT_STICKY;
        }
        projection.registerCallback(new MediaProjection.Callback() {
            @Override
            public void onStop() {
                mainHandler.post(new Runnable() {
                    @Override
                    public void run() {
                        if (!stopping) stopSelf();
                    }
                });
            }
        }, mainHandler);

        running = true;
        roomCode = "";
        ShareState.running = true;
        ShareState.code = "";
        ShareState.status = "正在准备…";

        captureThread = new HandlerThread("kdj-capture");
        captureThread.start();
        captureHandler = new Handler(captureThread.getLooper());
        captureHandler.post(new Runnable() {
            @Override
            public void run() {
                createDisplay();
                startAudio();
                startPlayback();
                connectNet();
            }
        });
        return START_NOT_STICKY;
    }

    // ------------------------------------------------------------ 前台通知

    private void startInForeground() {
        Notification notification = buildNotification();
        if (Build.VERSION.SDK_INT >= 29) {
            int types = ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION;
            if (Build.VERSION.SDK_INT >= 30) {
                types |= ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE;
            }
            startForeground(NOTI_ID, notification, types);
        } else {
            startForeground(NOTI_ID, notification);
        }
    }

    private void createChannel() {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID, getString(R.string.notif_channel), NotificationManager.IMPORTANCE_LOW);
        channel.setDescription(getString(R.string.notif_title));
        nm.createNotificationChannel(channel);
    }

    private Notification buildNotification() {
        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent openPi = PendingIntent.getActivity(this, 1, open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Intent stop = new Intent(this, ShareService.class);
        stop.setAction(ACTION_STOP);
        PendingIntent stopPi = PendingIntent.getService(this, 2, stop,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Notification.Builder b = new Notification.Builder(this, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat)
                .setContentTitle(getString(R.string.notif_title))
                .setContentText(getString(R.string.notif_text))
                .setOngoing(true)
                .setContentIntent(openPi)
                .addAction(0, getString(R.string.notif_stop), stopPi);
        return b.build();
    }

    // ------------------------------------------------------------ 屏幕

    private void createDisplay() {
        if (projection == null) return;
        DisplayMetrics dm = new DisplayMetrics();
        WindowManager wm = (WindowManager) getSystemService(Context.WINDOW_SERVICE);
        if (wm != null && wm.getDefaultDisplay() != null) {
            wm.getDefaultDisplay().getRealMetrics(dm);
        }
        int sw = dm.widthPixels;
        int sh = dm.heightPixels;
        if (sw <= 0 || sh <= 0) {
            dm = getResources().getDisplayMetrics();
            sw = dm.widthPixels;
            sh = dm.heightPixels;
        }
        float scale = Math.min(1f, (float) MAX_SIDE / Math.max(sw, sh));
        capWidth = Math.max(2, ((int) (sw * scale)) & ~1);
        capHeight = Math.max(2, ((int) (sh * scale)) & ~1);
        capDensity = dm.densityDpi > 0 ? dm.densityDpi : 320;

        releaseDisplay();
        try {
            ImageReaderHolder holder = new ImageReaderHolder();
            holder.reader = android.media.ImageReader.newInstance(
                    capWidth, capHeight, PixelFormat.RGBA_8888, 2);
            holder.reader.setOnImageAvailableListener(new android.media.ImageReader.OnImageAvailableListener() {
                @Override
                public void onImageAvailable(android.media.ImageReader r) {
                    onImage(r);
                }
            }, captureHandler);
            readerHolder = holder;
            virtualDisplay = projection.createVirtualDisplay(
                    "kandejian-screen", capWidth, capHeight, capDensity,
                    DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
                    holder.reader.getSurface(), null, captureHandler);
            if (virtualDisplay == null) {
                ShareState.status = "屏幕共享启动失败";
                releaseDisplay();
            }
        } catch (Exception e) {
            Log.e(TAG, "createDisplay", e);
            ShareState.status = "屏幕共享启动失败";
        }
    }

    private void releaseDisplay() {
        if (readerHolder != null && readerHolder.reader != null) {
            try {
                readerHolder.reader.setOnImageAvailableListener(null, null);
                readerHolder.reader.close();
            } catch (Exception ignored) {
            }
            readerHolder = null;
        }
        if (virtualDisplay != null) {
            try {
                virtualDisplay.release();
            } catch (Exception ignored) {
            }
            virtualDisplay = null;
        }
    }

    private void onImage(android.media.ImageReader reader) {
        android.media.Image image = null;
        try {
            image = reader.acquireLatestImage();
        } catch (Exception e) {
            return;
        }
        if (image == null) return;

        long now = SystemClock.elapsedRealtime();
        if (!running || now - lastFrameAt < FRAME_INTERVAL_MS || !frameBusy.compareAndSet(false, true)) {
            image.close();
            return;
        }
        lastFrameAt = now;
        try {
            Bitmap bitmap = imageToBitmap(image);
            if (bitmap == null) return;
            ByteArrayOutputStream bos = new ByteArrayOutputStream(64 * 1024);
            bitmap.compress(Bitmap.CompressFormat.JPEG, JPEG_QUALITY, bos);
            bitmap.recycle();
            byte[] jpg = bos.toByteArray();
            if (jpg.length > 0 && net != null) {
                byte[] packet = new byte[jpg.length + 1];
                packet[0] = 0x01;
                System.arraycopy(jpg, 0, packet, 1, jpg.length);
                net.send(packet, true);
            }
        } catch (Throwable t) {
            Log.w(TAG, "encode frame", t);
        } finally {
            frameBusy.set(false);
            image.close();
        }
    }

    private Bitmap imageToBitmap(android.media.Image image) {
        int width = image.getWidth();
        int height = image.getHeight();
        android.media.Image.Plane plane = image.getPlanes()[0];
        ByteBuffer buffer = plane.getBuffer();
        int pixelStride = plane.getPixelStride();
        int rowStride = plane.getRowStride();
        int rowPadding = rowStride - pixelStride * width;
        Bitmap padded;
        if (rowPadding <= 0) {
            padded = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888);
        } else {
            padded = Bitmap.createBitmap(width + rowPadding / pixelStride, height, Bitmap.Config.ARGB_8888);
        }
        buffer.rewind();
        padded.copyPixelsFromBuffer(buffer);
        if (padded.getWidth() != width) {
            Bitmap cropped = Bitmap.createBitmap(padded, 0, 0, width, height);
            padded.recycle();
            return cropped;
        }
        return padded;
    }

    // ------------------------------------------------------------ 语音

    private void startAudio() {
        audioThread = new Thread(new Runnable() {
            @Override
            public void run() {
                recordLoop();
            }
        }, "kdj-audio-in");
        audioThread.start();
    }

    private void recordLoop() {
        int min = AudioRecord.getMinBufferSize(16000, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
        int size = Math.max(min, 4096);
        AudioRecord record = null;
        try {
            record = new AudioRecord(MediaRecorder.AudioSource.VOICE_COMMUNICATION,
                    16000, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, size);
        } catch (Exception e) {
            Log.w(TAG, "AudioRecord VOICE_COMMUNICATION failed", e);
        }
        if (record == null || record.getState() != AudioRecord.STATE_INITIALIZED) {
            if (record != null) record.release();
            try {
                record = new AudioRecord(MediaRecorder.AudioSource.MIC,
                        16000, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, size);
            } catch (Exception e) {
                Log.e(TAG, "AudioRecord failed", e);
                record = null;
            }
        }
        if (record == null || record.getState() != AudioRecord.STATE_INITIALIZED) {
            if (record != null) record.release();
            ShareState.status = "麦克风打不开，只能共享画面";
            return;
        }
        audioRecord = record;
        try {
            if (AcousticEchoCanceler.isAvailable()) {
                AcousticEchoCanceler aec = AcousticEchoCanceler.create(record.getAudioSessionId());
                if (aec != null) aec.setEnabled(true);
            }
            if (NoiseSuppressor.isAvailable()) {
                NoiseSuppressor ns = NoiseSuppressor.create(record.getAudioSessionId());
                if (ns != null) ns.setEnabled(true);
            }
        } catch (Exception ignored) {
        }

        try {
            record.startRecording();
        } catch (Exception e) {
            Log.e(TAG, "startRecording", e);
            record.release();
            audioRecord = null;
            return;
        }

        byte[] buf = new byte[640]; // 20ms @16k mono 16bit
        while (running) {
            int n;
            try {
                n = record.read(buf, 0, buf.length);
            } catch (Exception e) {
                break;
            }
            if (n < 0) break;
            if (n == 0) continue;
            if (net == null) continue;
            byte[] packet = new byte[n + 1];
            packet[0] = 0x02;
            System.arraycopy(buf, 0, packet, 1, n);
            net.send(packet, false);
        }
        try {
            record.stop();
        } catch (Exception ignored) {
        }
        record.release();
        audioRecord = null;
    }

    private void startPlayback() {
        playThread = new Thread(new Runnable() {
            @Override
            public void run() {
                playLoop();
            }
        }, "kdj-audio-out");
        playThread.start();
    }

    private void playLoop() {
        AudioTrack track;
        try {
            int bufferSize = Math.max(6400, AudioTrack.getMinBufferSize(
                    16000, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT) * 2);
            track = new AudioTrack.Builder()
                    .setAudioAttributes(new AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_MEDIA)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                            .build())
                    .setAudioFormat(new AudioFormat.Builder()
                            .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                            .setSampleRate(16000)
                            .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                            .build())
                    .setBufferSizeInBytes(bufferSize)
                    .setTransferMode(AudioTrack.MODE_STREAM)
                    .build();
            track.play();
        } catch (Exception e) {
            Log.e(TAG, "AudioTrack", e);
            return;
        }
        audioTrack = track;
        while (running) {
            byte[] data;
            try {
                data = playQueue.take();
            } catch (InterruptedException e) {
                break;
            }
            try {
                track.write(data, 0, data.length);
            } catch (Exception e) {
                break;
            }
        }
        try {
            track.pause();
            track.flush();
            track.release();
        } catch (Exception ignored) {
        }
        audioTrack = null;
    }

    // ------------------------------------------------------------ 网络

    private void connectNet() {
        if (!running) return;
        String base = serverUrl == null ? "" : serverUrl.trim();
        while (base.endsWith("/")) base = base.substring(0, base.length() - 1);
        if (base.startsWith("https://")) base = "wss://" + base.substring(8);
        else if (base.startsWith("http://")) base = "ws://" + base.substring(7);
        else if (!base.startsWith("ws://") && !base.startsWith("wss://")) base = "wss://" + base;

        if (net != null) {
            replacingNet = true;
            NetClient old = net;
            net = null;
            old.close();
            replacingNet = false;
        }
        ShareState.status = "正在连接服务器…";
        String wsUrl = base + "/ws?role=old";
        if (roomCode != null && !roomCode.isEmpty()) {
            wsUrl += "&code=" + roomCode; // 断线重连：回到原来的房间，儿女不用重新输号码
        }
        net = new NetClient(wsUrl, new NetClient.Listener() {
            @Override
            public void onOpen() {
                ShareState.status = "已连接，正在获取号码…";
            }

            @Override
            public void onText(String text) {
                try {
                    JSONObject json = new JSONObject(text);
                    String t = json.optString("t");
                    if ("welcome".equals(t)) {
                        roomCode = json.optString("code");
                        ShareState.code = roomCode;
                        ShareState.status = "把 6 个数字告诉儿女";
                    } else if ("peer-joined".equals(t)) {
                        ShareState.viewers = json.optInt("viewers", 1);
                        ShareState.status = "儿女正在看你的屏幕";
                    } else if ("peer-left".equals(t)) {
                        ShareState.viewers = 0;
                        ShareState.status = "等待儿女连接…";
                    } else if ("peer-back".equals(t)) {
                        ShareState.status = "儿女正在看你的屏幕";
                    } else if ("closed".equals(t)) {
                        ShareState.status = "连接已结束";
                    } else if ("error".equals(t)) {
                        String code = json.optString("code");
                        if ("rate-limit".equals(code)) {
                            ShareState.status = "操作太频繁，请稍后再试";
                        } else {
                            ShareState.status = "连接出错：" + code;
                        }
                    }
                } catch (Exception ignored) {
                }
            }

            @Override
            public void onBinary(byte[] data) {
                if (data != null && data.length > 1 && data[0] == 0x02) {
                    playQueue.offer(Arrays.copyOfRange(data, 1, data.length));
                }
            }

            @Override
            public void onClosed(String reason) {
                if (replacingNet || !running || stopping) return;
                if ("replaced".equals(reason)) {
                    ShareState.status = "连接被其他设备接管，已停止";
                    stopSelf();
                    return;
                }
                NetClient current = net;
                if (current != null && !current.isClosed()) return;
                ShareState.status = "连接断开，正在重连…";
                scheduleReconnect();
            }
        });
        net.start();
    }

    private void scheduleReconnect() {
        if (reconnectScheduled || !running || stopping) return;
        reconnectScheduled = true;
        mainHandler.postDelayed(new Runnable() {
            @Override
            public void run() {
                reconnectScheduled = false;
                if (running && !stopping) connectNet();
            }
        }, 3000);
    }

    // ------------------------------------------------------------ 生命周期

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        if (running && captureHandler != null) {
            captureHandler.post(new Runnable() {
                @Override
                public void run() {
                    createDisplay();
                }
            });
        }
    }

    @Override
    public void onDestroy() {
        shutdown();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void shutdown() {
        if (stopping) return;
        stopping = true;
        running = false;
        ShareState.running = false;
        ShareState.code = "";
        ShareState.viewers = 0;
        roomCode = "";
        ShareState.status = "已结束";

        if (net != null) {
            net.close();
            net = null;
        }
        releaseDisplay();
        if (projection != null) {
            try {
                projection.stop();
            } catch (Exception ignored) {
            }
            projection = null;
        }
        if (captureThread != null) {
            captureThread.quitSafely();
            captureThread = null;
        }
        if (audioRecord != null) {
            try {
                audioRecord.stop();
            } catch (Exception ignored) {
            }
        }
        if (audioThread != null) {
            audioThread.interrupt();
            audioThread = null;
        }
        if (playThread != null) {
            playThread.interrupt();
            playThread = null;
        }
        if (audioTrack != null) {
            try {
                audioTrack.pause();
                audioTrack.release();
            } catch (Exception ignored) {
            }
        }
        playQueue.clear();
        try {
            stopForeground(true);
        } catch (Exception ignored) {
        }
    }
}
