package com.yuvaraj.iolscanner;

import android.os.Bundle;
import android.view.WindowManager;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(BtKeyboardPlugin.class);
        super.onCreate(savedInstanceState);
        // keep the screen on while scanning, like a handheld scanner
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    }
}
