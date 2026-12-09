package app.blink.messenger;

import android.content.ComponentName;
import android.content.Context;
import android.content.pm.PackageManager;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Switches the home-screen icon and name between Blink and the disguises (Calculator, Weather, Calendar) by enabling
 * one launcher alias and disabling the others (see AndroidManifest.xml).
 *
 * Limits worth knowing: the launcher can take a few seconds to redraw, a few launchers briefly close the app when
 * the alias it was started from is disabled, and the name in Settings → Apps and in recent apps stays "Blink".
 */
@CapacitorPlugin(name = "AppIcon")
public class AppIconPlugin extends Plugin {

    private static final String[] KINDS = {"blink", "calculator", "weather", "calendar"};
    private static final String[] ALIASES = {".IconBlink", ".IconCalculator", ".IconWeather", ".IconCalendar"};

    private static int indexOf(String kind) {
        if (kind == null) {
            return -1;
        }
        for (int i = 0; i < KINDS.length; i++) {
            if (KINDS[i].equals(kind)) {
                return i;
            }
        }
        return -1;
    }

    private ComponentName alias(Context context, int index) {
        String pkg = getClass().getPackage().getName();
        return new ComponentName(context.getPackageName(), pkg + ALIASES[index]);
    }

    @PluginMethod
    public void setIcon(PluginCall call) {
        int wanted = indexOf(call.getString("kind"));
        if (wanted < 0) {
            call.reject("Unknown icon");
            return;
        }
        Context context = getContext();
        PackageManager pm = context.getPackageManager();
        try {
            // Turn the new icon on first, so there is always a launcher entry.
            pm.setComponentEnabledSetting(
                alias(context, wanted), PackageManager.COMPONENT_ENABLED_STATE_ENABLED, PackageManager.DONT_KILL_APP);
            for (int i = 0; i < KINDS.length; i++) {
                if (i != wanted) {
                    pm.setComponentEnabledSetting(
                        alias(context, i), PackageManager.COMPONENT_ENABLED_STATE_DISABLED, PackageManager.DONT_KILL_APP);
                }
            }
            JSObject result = new JSObject();
            result.put("kind", KINDS[wanted]);
            call.resolve(result);
        } catch (RuntimeException e) {
            call.reject("Could not change the icon");
        }
    }

    @PluginMethod
    public void getIcon(PluginCall call) {
        Context context = getContext();
        PackageManager pm = context.getPackageManager();
        int active = 0;
        for (int i = 0; i < KINDS.length; i++) {
            int state = pm.getComponentEnabledSetting(alias(context, i));
            boolean on = state == PackageManager.COMPONENT_ENABLED_STATE_ENABLED
                || (state == PackageManager.COMPONENT_ENABLED_STATE_DEFAULT && i == 0);
            if (on) {
                active = i;
                break;
            }
        }
        JSObject result = new JSObject();
        result.put("kind", KINDS[active]);
        call.resolve(result);
    }
}
