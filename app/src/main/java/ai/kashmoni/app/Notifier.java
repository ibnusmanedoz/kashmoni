package ai.kashmoni.app;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;

/**
 * "Task finished" notifications. Separate channel from the on-going "working" notification in
 * KeepAliveService, so the user can silence the finish notices without hiding the progress one.
 * Tapping a notice just opens the app (MainActivity is singleTask, so the running screen comes back).
 */
public class Notifier {
    public static final String CHANNEL = "km_finished";
    public static final int PERMISSION_REQ = 45;

    /** True when a notification posted now will actually be shown (Android 13+ needs POST_NOTIFICATIONS). */
    public static boolean allowed(Context c) {
        try {
            if (Build.VERSION.SDK_INT >= 33
                    && c.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return false;
            NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
            return nm != null && nm.areNotificationsEnabled();
        } catch (Throwable t) { return false; }
    }

    public static void done(Context c, String title, String body, String tag) {
        try {
            if (!allowed(c)) return;
            NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm.getNotificationChannel(CHANNEL) == null) {
                NotificationChannel ch = new NotificationChannel(CHANNEL, "Task finished", NotificationManager.IMPORTANCE_HIGH);
                ch.setDescription("Tells you when a task is done while Kash Moni is in the background");
                nm.createNotificationChannel(ch);
            }
            Intent open = new Intent(c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
            PendingIntent pi = PendingIntent.getActivity(c, 1, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
            String bodyText = body == null ? "" : body;
            Notification n = new Notification.Builder(c, CHANNEL)
                    .setSmallIcon(R.drawable.ic_notify)
                    .setContentTitle(title == null || title.isEmpty() ? "Kash Moni" : title)
                    .setContentText(bodyText)
                    .setStyle(new Notification.BigTextStyle().bigText(bodyText))
                    .setContentIntent(pi)
                    .setAutoCancel(true)
                    .setCategory(Notification.CATEGORY_STATUS)
                    .build();
            nm.notify(tag == null || tag.isEmpty() ? "km_task" : tag, 7, n);
        } catch (Throwable ignored) { /* a failed notice must never break the task */ }
    }
}
