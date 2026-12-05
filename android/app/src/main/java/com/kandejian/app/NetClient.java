package com.kandejian.app;

import android.util.Base64;
import android.util.Log;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.security.SecureRandom;
import java.util.ArrayDeque;

import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;

/**
 * 极简 WebSocket 客户端（RFC 6455 子集），只依赖 Android 系统 API。
 * 用法：new NetClient(url, listener).start()，然后 send(bytes, isVideo)。
 */
public class NetClient {
    private static final String TAG = "KdjNet";
    private static final int MAX_MESSAGE = 8 * 1024 * 1024;

    public interface Listener {
        void onOpen();
        void onText(String text);
        void onBinary(byte[] data);
        void onClosed(String reason);
    }

    private final String url;
    private final Listener listener;
    private final SecureRandom random = new SecureRandom();
    private final Object lock = new Object();
    private final ArrayDeque<byte[]> queue = new ArrayDeque<>();

    private Socket socket;
    private InputStream in;
    private OutputStream out;
    private volatile boolean closed;
    private boolean notified;

    public NetClient(String url, Listener listener) {
        this.url = url;
        this.listener = listener;
    }

    public void start() {
        Thread t = new Thread(this::run, "kdj-net");
        t.setDaemon(true);
        t.start();
    }

    public boolean isClosed() {
        return closed;
    }

    /** 视频帧允许丢弃，语音帧优先保证。 */
    public void send(byte[] data, boolean video) {
        if (data == null || data.length == 0) return;
        synchronized (lock) {
            if (closed) return;
            int limit = video ? 10 : 80;
            if (queue.size() >= limit) {
                if (video) return;
                queue.pollFirst();
            }
            queue.addLast(data);
            lock.notifyAll();
        }
    }

    public void close() {
        notifyClosed("已关闭");
        synchronized (lock) {
            lock.notifyAll();
        }
    }

    // ------------------------------------------------------------------ 内部

    private void run() {
        try {
            connect();
        } catch (Exception e) {
            Log.w(TAG, "connect failed", e);
            notifyClosed("连接失败：" + e.getMessage());
            return;
        }
        listener.onOpen();
        Thread writer = new Thread(this::writeLoop, "kdj-writer");
        writer.setDaemon(true);
        writer.start();
        readLoop();
    }

    private void connect() throws Exception {
        URL u = new URL(url);
        boolean tls = "wss".equalsIgnoreCase(u.getProtocol()) || "https".equalsIgnoreCase(u.getProtocol());
        String host = u.getHost();
        int port = u.getPort() > 0 ? u.getPort() : (tls ? 443 : 80);
        String path = u.getPath();
        if (path == null || path.isEmpty()) path = "/";
        if (u.getQuery() != null) path = path + "?" + u.getQuery();

        Socket raw = new Socket();
        raw.connect(new InetSocketAddress(host, port), 15000);
        raw.setTcpNoDelay(true);
        if (tls) {
            SSLSocket ssl = (SSLSocket) ((SSLSocketFactory) SSLSocketFactory.getDefault())
                    .createSocket(raw, host, port, true);
            ssl.startHandshake();
            socket = ssl;
        } else {
            socket = raw;
        }
        socket.setSoTimeout(60000);
        in = socket.getInputStream();
        out = socket.getOutputStream();

        byte[] nonce = new byte[16];
        random.nextBytes(nonce);
        String key = Base64.encodeToString(nonce, Base64.NO_WRAP);
        String hostHeader = host;
        if (port != 80 && port != 443) hostHeader = host + ":" + port;
        String req = "GET " + path + " HTTP/1.1\r\n"
                + "Host: " + hostHeader + "\r\n"
                + "Upgrade: websocket\r\n"
                + "Connection: Upgrade\r\n"
                + "Sec-WebSocket-Key: " + key + "\r\n"
                + "Sec-WebSocket-Version: 13\r\n\r\n";
        out.write(req.getBytes("UTF-8"));
        out.flush();

        String status = readLine(in);
        if (status == null || status.indexOf(" 101") < 0) {
            throw new IOException("握手失败：" + status);
        }
        while (true) {
            String line = readLine(in);
            if (line == null || line.isEmpty()) break;
        }
        in = new BufferedInputStream(in, 16 * 1024);
    }

    private void readLoop() {
        try {
            while (!closed) {
                int b0 = in.read();
                if (b0 < 0) break;
                int b1 = in.read();
                if (b1 < 0) break;
                boolean fin = (b0 & 0x80) != 0;
                int opcode = b0 & 0x0F;
                boolean masked = (b1 & 0x80) != 0;
                long len = b1 & 0x7F;
                if (len == 126) {
                    len = ((long) readByte() << 8) | readByte();
                } else if (len == 127) {
                    len = 0;
                    for (int i = 0; i < 8; i++) len = (len << 8) | readByte();
                }
                if (len < 0 || len > MAX_MESSAGE) {
                    notifyClosed("消息过大");
                    return;
                }
                byte[] mask = masked ? readN(4) : null;
                byte[] payload = readN((int) len);
                if (masked && mask != null) {
                    for (int i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
                }
                switch (opcode) {
                    case 0x1:
                        listener.onText(new String(payload, "UTF-8"));
                        break;
                    case 0x2:
                        listener.onBinary(payload);
                        break;
                    case 0x9:
                        writeFrame(0xA, payload);
                        break;
                    case 0xA:
                        break;
                    case 0x8: {
                        int closeCode = payload.length >= 2
                                ? ((payload[0] & 0xff) << 8) | (payload[1] & 0xff) : 1000;
                        notifyClosed(closeCode == 4006 ? "replaced" : "对方关闭");
                        return;
                    }
                    default:
                        break;
                }
            }
        } catch (SocketTimeoutException e) {
            notifyClosed("网络超时");
        } catch (Exception e) {
            notifyClosed(closed ? "已关闭" : "连接断开");
        }
    }

    private void writeLoop() {
        while (!closed) {
            byte[] msg;
            synchronized (lock) {
                while (queue.isEmpty() && !closed) {
                    try {
                        lock.wait(500);
                    } catch (InterruptedException e) {
                        return;
                    }
                }
                if (closed) return;
                msg = queue.pollFirst();
            }
            if (msg == null) continue;
            try {
                writeFrame(0x2, msg);
            } catch (IOException e) {
                notifyClosed("发送失败");
                return;
            }
        }
    }

    private void writeFrame(int opcode, byte[] payload) throws IOException {
        int len = payload.length;
        byte[] mask = new byte[4];
        random.nextBytes(mask);
        int extra = len < 126 ? 0 : (len < 65536 ? 2 : 8);
        byte[] frame = new byte[2 + extra + 4 + len];
        int p = 0;
        frame[p++] = (byte) (0x80 | opcode);
        if (len < 126) {
            frame[p++] = (byte) (0x80 | len);
        } else if (len < 65536) {
            frame[p++] = (byte) (0x80 | 126);
            frame[p++] = (byte) (len >>> 8);
            frame[p++] = (byte) len;
        } else {
            frame[p++] = (byte) (0x80 | 127);
            long l = len;
            for (int i = 7; i >= 0; i--) frame[p++] = (byte) (l >>> (8 * i));
        }
        System.arraycopy(mask, 0, frame, p, 4);
        p += 4;
        for (int i = 0; i < len; i++) frame[p + i] = (byte) (payload[i] ^ mask[i & 3]);
        synchronized (out) {
            out.write(frame);
            out.flush();
        }
    }

    private int readByte() throws IOException {
        int b = in.read();
        if (b < 0) throw new IOException("EOF");
        return b;
    }

    private byte[] readN(int n) throws IOException {
        byte[] buf = new byte[n];
        int off = 0;
        while (off < n) {
            int r = in.read(buf, off, n - off);
            if (r < 0) throw new IOException("EOF");
            off += r;
        }
        return buf;
    }

    private static String readLine(InputStream is) throws IOException {
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        int c;
        while ((c = is.read()) != -1) {
            if (c == '\n') break;
            if (c != '\r') buf.write(c);
        }
        if (c == -1 && buf.size() == 0) return null;
        return buf.toString("UTF-8");
    }

    private void notifyClosed(String reason) {
        synchronized (lock) {
            if (closed && notified) return;
            closed = true;
            notified = true;
            lock.notifyAll();
        }
        try {
            if (socket != null) socket.close();
        } catch (Exception ignored) {
        }
        try {
            listener.onClosed(reason);
        } catch (Exception ignored) {
        }
    }
}
