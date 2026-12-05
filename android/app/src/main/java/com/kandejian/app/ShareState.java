package com.kandejian.app;

/** 老人端与界面之间共享的简单状态（界面每 500ms 读取一次） */
public final class ShareState {
    private ShareState() {}

    public static volatile boolean running = false;
    public static volatile String code = "";
    public static volatile String status = "还没有开始";
    public static volatile int viewers = 0;
}
