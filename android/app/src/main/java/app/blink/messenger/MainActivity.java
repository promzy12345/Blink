package app.blink.messenger;

import android.os.Bundle;
import android.view.WindowManager;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    /**
     * Hide Blink from screenshots, screen recording and the recent-apps preview. Set to false to allow them.
     * (On a rooted phone or with a camera pointed at the screen this protects nothing, and the other person can
     * always photograph what they can read.)
     */
    private static final boolean BLOCK_SCREENSHOTS = true;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Plugins must be registered before super.onCreate.
        registerPlugin(AppIconPlugin.class);
        super.onCreate(savedInstanceState);
        if (BLOCK_SCREENSHOTS) {
            getWindow().setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE);
        }
    }
}
