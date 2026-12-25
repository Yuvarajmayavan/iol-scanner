package com.yuvaraj.iolscanner;

import android.Manifest;
import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothHidDevice;
import android.bluetooth.BluetoothHidDeviceAppQosSettings;
import android.bluetooth.BluetoothHidDeviceAppSdpSettings;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothProfile;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Makes the phone a Bluetooth keyboard (HID device), like a physical barcode scanner.
 * The PC pairs with the phone once; every scanned code is then typed where the cursor is.
 */
@SuppressLint("MissingPermission")
@CapacitorPlugin(
    name = "BtKeyboard",
    permissions = {
        @Permission(alias = "bt", strings = { Manifest.permission.BLUETOOTH_CONNECT, Manifest.permission.BLUETOOTH_ADVERTISE })
    }
)
public class BtKeyboardPlugin extends Plugin {

    // Standard keyboard report descriptor, report id 1: [modifiers, reserved, 6 keys]
    private static final byte[] DESCRIPTOR = new byte[] {
        (byte) 0x05, (byte) 0x01, (byte) 0x09, (byte) 0x06, (byte) 0xA1, (byte) 0x01, (byte) 0x85, (byte) 0x01,
        (byte) 0x05, (byte) 0x07, (byte) 0x19, (byte) 0xE0, (byte) 0x29, (byte) 0xE7, (byte) 0x15, (byte) 0x00,
        (byte) 0x25, (byte) 0x01, (byte) 0x75, (byte) 0x01, (byte) 0x95, (byte) 0x08, (byte) 0x81, (byte) 0x02,
        (byte) 0x95, (byte) 0x01, (byte) 0x75, (byte) 0x08, (byte) 0x81, (byte) 0x01,
        (byte) 0x95, (byte) 0x06, (byte) 0x75, (byte) 0x08, (byte) 0x15, (byte) 0x00, (byte) 0x25, (byte) 0x65,
        (byte) 0x05, (byte) 0x07, (byte) 0x19, (byte) 0x00, (byte) 0x29, (byte) 0x65, (byte) 0x81, (byte) 0x00,
        (byte) 0xC0
    };
    private static final byte[] RELEASE_ALL = new byte[] { 0, 0, 0, 0, 0, 0, 0, 0 };
    // L2CAP QoS for our key reports (device -> PC): asks the PC for a low-latency link.
    // Without it some PCs keep the link slow and Android silently drops keys (lost letters, stuck keys).
    private static final BluetoothHidDeviceAppQosSettings QOS_OUT = new BluetoothHidDeviceAppQosSettings(
        BluetoothHidDeviceAppQosSettings.SERVICE_BEST_EFFORT, 2000, 20, 0, 11250, 11250);
    private volatile long lastSendAt = 0, connectedAt = 0;
    private boolean registeredOnce = false;

    private BluetoothHidDevice hid;
    private BluetoothDevice host;
    private boolean registered = false;
    private PluginCall pendingStart;
    private final ExecutorService typer = Executors.newSingleThreadExecutor();
    private final ExecutorService cbExec = Executors.newSingleThreadExecutor();

    private BluetoothAdapter adapter() {
        BluetoothManager m = (BluetoothManager) getContext().getSystemService(Context.BLUETOOTH_SERVICE);
        return m == null ? null : m.getAdapter();
    }

    private SharedPreferences prefs() { return getContext().getSharedPreferences("btkeyboard", Context.MODE_PRIVATE); }

    private boolean permsOk() {
        return Build.VERSION.SDK_INT < 31 || getPermissionState("bt") == PermissionState.GRANTED;
    }

    private JSObject statusObj() {
        JSObject r = new JSObject();
        BluetoothAdapter a = adapter();
        r.put("supported", Build.VERSION.SDK_INT >= 28 && a != null);
        r.put("bluetoothOn", a != null && a.isEnabled());
        r.put("permission", permsOk());
        r.put("registered", registered);
        r.put("connected", host != null);
        String hostName = "";
        if (host != null && permsOk()) { try { hostName = host.getName(); } catch (Exception e) { hostName = host.getAddress(); } }
        r.put("hostName", hostName == null ? "" : hostName);
        String phoneName = "";
        if (a != null && permsOk()) { try { phoneName = a.getName(); } catch (Exception ignored) {} }
        r.put("phoneName", phoneName == null ? "" : phoneName);
        JSArray bonded = new JSArray();
        if (a != null && permsOk()) {
            try {
                Set<BluetoothDevice> set = a.getBondedDevices();
                if (set != null) for (BluetoothDevice d : set) {
                    JSObject o = new JSObject();
                    o.put("name", d.getName() == null ? d.getAddress() : d.getName());
                    o.put("address", d.getAddress());
                    bonded.put(o);
                }
            } catch (Exception ignored) {}
        }
        r.put("bonded", bonded);
        r.put("lastHost", prefs().getString("lastHost", ""));
        return r;
    }

    private void emit() { notifyListeners("state", statusObj()); }

    @PluginMethod
    public void status(PluginCall call) { call.resolve(statusObj()); }

    @PluginMethod
    public void start(PluginCall call) {
        if (Build.VERSION.SDK_INT < 28) { call.reject("Bluetooth keyboard needs Android 9 or newer"); return; }
        if (!permsOk()) { requestPermissionForAlias("bt", call, "permsCallback"); return; }
        doStart(call);
    }

    @PermissionCallback
    private void permsCallback(PluginCall call) {
        if (permsOk()) doStart(call); else call.reject("Allow 'Nearby devices' permission for Bluetooth keyboard");
    }

    private void doStart(PluginCall call) {
        BluetoothAdapter a = adapter();
        if (a == null) { call.reject("This phone has no Bluetooth"); return; }
        if (!a.isEnabled()) {
            try { getActivity().startActivity(new Intent(BluetoothAdapter.ACTION_REQUEST_ENABLE)); } catch (Exception ignored) {}
            call.reject("Turn on Bluetooth, then tap Start again");
            return;
        }
        if (hid != null && registered) { call.resolve(statusObj()); return; }
        pendingStart = call;
        if (hid != null) { register(); return; }
        boolean ok = a.getProfileProxy(getContext(), new BluetoothProfile.ServiceListener() {
            @Override public void onServiceConnected(int profile, BluetoothProfile proxy) {
                if (profile != BluetoothProfile.HID_DEVICE) return;
                hid = (BluetoothHidDevice) proxy;
                register();
            }
            @Override public void onServiceDisconnected(int profile) {
                if (profile != BluetoothProfile.HID_DEVICE) return;
                hid = null; registered = false; host = null; emit();
            }
        }, BluetoothProfile.HID_DEVICE);
        if (!ok) { pendingStart = null; call.reject("This phone does not allow Bluetooth keyboard mode"); }
    }

    private final BluetoothHidDevice.Callback hidCallback = new BluetoothHidDevice.Callback() {
        @Override public void onAppStatusChanged(BluetoothDevice plugged, boolean reg) {
            registered = reg;
            if (reg && pendingStart != null) { pendingStart.resolve(statusObj()); pendingStart = null; }
            if (reg) reconnectLast();
            emit();
        }
        @Override public void onConnectionStateChanged(BluetoothDevice device, int state) {
            if (state == BluetoothProfile.STATE_CONNECTED) {
                host = device;
                connectedAt = System.currentTimeMillis();
                prefs().edit().putString("lastHost", device.getAddress()).apply();
            } else if (state == BluetoothProfile.STATE_DISCONNECTED && host != null && host.equals(device)) {
                host = null;
            }
            emit();
        }
    };

    private void register() {
        final BluetoothHidDeviceAppSdpSettings sdp = new BluetoothHidDeviceAppSdpSettings(
            "IOL Scanner", "IOL Scanner Keyboard", "IOL Scanner", BluetoothHidDevice.SUBCLASS1_KEYBOARD, DESCRIPTOR);
        final android.os.Handler main = new android.os.Handler(android.os.Looper.getMainLooper());
        final PluginCall waiting = pendingStart;
        main.postDelayed(() -> {
            if (pendingStart != null && pendingStart == waiting && !registered) {
                pendingStart.reject("Could not start Bluetooth keyboard — turn Bluetooth off and on, then tap Start again");
                pendingStart = null;
            }
        }, 8000);
        // a registration left over from a previous run of the app blocks a new one: clear it first
        final boolean first = !registeredOnce;
        registeredOnce = true;
        if (first) { try { hid.unregisterApp(); } catch (Exception ignored) {} }
        final Runnable tryRegister = () -> {
            boolean ok = hid != null && hid.registerApp(sdp, null, QOS_OUT, cbExec, hidCallback);
            if (!ok) main.postDelayed(() -> {      // one retry: the old registration may still be closing
                boolean ok2 = hid != null && hid.registerApp(sdp, null, QOS_OUT, cbExec, hidCallback);
                if (!ok2 && pendingStart != null) { pendingStart.reject("Could not start Bluetooth keyboard on this phone"); pendingStart = null; }
            }, 800);
        };
        if (first) main.postDelayed(tryRegister, 400); else tryRegister.run();
    }

    private void reconnectLast() {
        String addr = prefs().getString("lastHost", "");
        BluetoothAdapter a = adapter();
        if (addr.isEmpty() || a == null || hid == null || host != null) return;
        try {
            for (BluetoothDevice d : a.getBondedDevices()) if (d.getAddress().equals(addr)) { hid.connect(d); return; }
        } catch (Exception ignored) {}
    }

    @PluginMethod
    public void connect(PluginCall call) {
        String addr = call.getString("address", "");
        BluetoothAdapter a = adapter();
        if (hid == null || !registered || a == null) { call.reject("Tap Start first"); return; }
        try {
            boolean ok = hid.connect(a.getRemoteDevice(addr));
            if (ok) call.resolve(statusObj()); else call.reject("Could not connect — on the PC, remove the phone from Bluetooth and pair again");
        } catch (Exception e) { call.reject("Could not connect: " + e.getMessage()); }
    }

    @PluginMethod
    public void disconnect(PluginCall call) {
        if (hid != null && host != null) {
            try { hid.sendReport(host, 1, RELEASE_ALL); } catch (Exception ignored) {}
            try { hid.disconnect(host); } catch (Exception ignored) {}
        }
        host = null; emit(); call.resolve(statusObj());
    }

    // Lets the PC find the phone for first-time pairing
    @PluginMethod
    public void discoverable(PluginCall call) {
        try {
            Intent i = new Intent(BluetoothAdapter.ACTION_REQUEST_DISCOVERABLE);
            i.putExtra(BluetoothAdapter.EXTRA_DISCOVERABLE_DURATION, 180);
            getActivity().startActivity(i);
            call.resolve(statusObj());
        } catch (Exception e) { call.reject("Could not make the phone visible: " + e.getMessage()); }
    }

    /**
     * Types text like a keyboard. charMs = time per character (press + release); higher = safer.
     * Scans are queued and typed one after another, never mixed.
     */
    @PluginMethod
    public void type(PluginCall call) {
        final String text = call.getString("text", "");
        final boolean enter = Boolean.TRUE.equals(call.getBoolean("enter", true));
        final int charMs = Math.max(16, Math.min(250, call.getInt("charMs", 40)));
        if (hid == null || host == null) { call.reject("Not connected to a PC"); return; }
        final BluetoothDevice target = host;
        typer.execute(() -> {
            int skipped = 0;
            final int half = charMs / 2;
            try {
                long now = System.currentTimeMillis();
                long sinceConnect = now - connectedAt;
                if (sinceConnect < 1000) Thread.sleep(1000 - sinceConnect);   // PC needs a moment after connecting
                if (System.currentTimeMillis() - lastSendAt > 1500) {          // link may be asleep: wake it first
                    send(target, RELEASE_ALL); Thread.sleep(60);
                    send(target, RELEASE_ALL); Thread.sleep(140);
                } else {
                    send(target, RELEASE_ALL); Thread.sleep(half);
                }
                for (int i = 0; i < text.length(); i++) {
                    int[] k = keyFor(text.charAt(i));
                    if (k == null) { skipped++; continue; }
                    press(target, k[0], k[1], half);
                }
                if (enter) { Thread.sleep(half); press(target, 0, 0x28, Math.max(half, 30)); }   // Enter: next row in Excel
                for (int i = 0; i < 3; i++) { send(target, RELEASE_ALL); Thread.sleep(half); }  // no key may stay pressed
                lastSendAt = System.currentTimeMillis();
                JSObject r = new JSObject(); r.put("skipped", skipped);
                call.resolve(r);
            } catch (Exception e) { call.reject("Typing failed: " + e.getMessage()); }
        });
    }

    private void press(BluetoothDevice d, int mod, int key, int half) throws Exception {
        send(d, new byte[] { (byte) mod, 0, (byte) key, 0, 0, 0, 0, 0 });
        Thread.sleep(half);
        send(d, RELEASE_ALL);
        Thread.sleep(half);
        lastSendAt = System.currentTimeMillis();
    }

    // Retry until Android accepts the report, so no press or release is lost
    private void send(BluetoothDevice d, byte[] report) throws Exception {
        for (int t = 0; t < 10; t++) {
            if (hid != null && hid.sendReport(d, 1, report)) return;
            Thread.sleep(15);
        }
        throw new Exception("PC stopped accepting keys — reconnect");
    }

    // US keyboard layout: {modifier, key code}. 0x02 = left Shift.
    private static int[] keyFor(char c) {
        if (c >= 'a' && c <= 'z') return new int[] { 0, 0x04 + (c - 'a') };
        if (c >= 'A' && c <= 'Z') return new int[] { 0x02, 0x04 + (c - 'A') };
        if (c >= '1' && c <= '9') return new int[] { 0, 0x1E + (c - '1') };
        switch (c) {
            case '0': return new int[] { 0, 0x27 };
            case '\n': return new int[] { 0, 0x28 };
            case '\t': return new int[] { 0, 0x2B };
            case ' ': return new int[] { 0, 0x2C };
            case '-': return new int[] { 0, 0x2D };
            case '=': return new int[] { 0, 0x2E };
            case '[': return new int[] { 0, 0x2F };
            case ']': return new int[] { 0, 0x30 };
            case '\\': return new int[] { 0, 0x31 };
            case ';': return new int[] { 0, 0x33 };
            case '\'': return new int[] { 0, 0x34 };
            case '`': return new int[] { 0, 0x35 };
            case ',': return new int[] { 0, 0x36 };
            case '.': return new int[] { 0, 0x37 };
            case '/': return new int[] { 0, 0x38 };
            case '!': return new int[] { 0x02, 0x1E };
            case '@': return new int[] { 0x02, 0x1F };
            case '#': return new int[] { 0x02, 0x20 };
            case '$': return new int[] { 0x02, 0x21 };
            case '%': return new int[] { 0x02, 0x22 };
            case '^': return new int[] { 0x02, 0x23 };
            case '&': return new int[] { 0x02, 0x24 };
            case '*': return new int[] { 0x02, 0x25 };
            case '(': return new int[] { 0x02, 0x26 };
            case ')': return new int[] { 0x02, 0x27 };
            case '_': return new int[] { 0x02, 0x2D };
            case '+': return new int[] { 0x02, 0x2E };
            case '{': return new int[] { 0x02, 0x2F };
            case '}': return new int[] { 0x02, 0x30 };
            case '|': return new int[] { 0x02, 0x31 };
            case ':': return new int[] { 0x02, 0x33 };
            case '"': return new int[] { 0x02, 0x34 };
            case '~': return new int[] { 0x02, 0x35 };
            case '<': return new int[] { 0x02, 0x36 };
            case '>': return new int[] { 0x02, 0x37 };
            case '?': return new int[] { 0x02, 0x38 };
            default: return null;   // control characters such as the GS separator are not typed
        }
    }

    @Override
    protected void handleOnDestroy() {
        if (hid != null) {
            try { hid.unregisterApp(); } catch (Exception ignored) {}
            BluetoothAdapter a = adapter();
            if (a != null) a.closeProfileProxy(BluetoothProfile.HID_DEVICE, hid);
        }
        super.handleOnDestroy();
    }
}
