package ai.kashmoni.app;

import android.content.Context;
import android.graphics.*;
import android.view.*;

/** Bottom glow panel: moves with your voice, shows state and captions. Tap = interrupt, X = close. */
class KMOrb extends View {
    private final Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final int[] colors = {0xFF4285F4, 0xFF9B72F2, 0xFF22C7D6};
    String state = "Listening", words = "";
    float level;
    private float smooth;

    KMOrb(Context c) { super(c); }

    @Override protected void onDraw(Canvas c) {
        float w = getWidth(), h = getHeight(), d = getResources().getDisplayMetrics().density;
        float t = android.os.SystemClock.uptimeMillis() / 1000f;
        float target = state.equals("Listening") ? level : state.equals("Speaking") ? 0.5f + 0.4f * (float) Math.sin(t * 9) : 0.15f;
        smooth += (target - smooth) * 0.2f;
        p.setShader(new LinearGradient(0, 0, 0, h, 0x00101018, 0xF2101018, Shader.TileMode.CLAMP));
        c.drawRect(0, 0, w, h, p);
        for (int i = 0; i < 3; i++) {
            float x = w * (0.2f + 0.3f * i) + (float) Math.sin(t * (1.3f + i * 0.4f) + i) * w * 0.12f;
            float r = w * (0.28f + smooth * 0.22f + 0.03f * (float) Math.sin(t * 2 + i * 2));
            p.setShader(new RadialGradient(x, h, r, colors[i] & 0xCCFFFFFF, colors[i] & 0x00FFFFFF, Shader.TileMode.CLAMP));
            c.drawCircle(x, h, r, p);
        }
        p.setShader(null);
        p.setColor(Color.WHITE);
        p.setTextAlign(Paint.Align.CENTER);
        p.setTextSize(18 * d);
        c.drawText(state, w / 2, h * 0.45f, p);
        p.setTextSize(14 * d);
        String s = words.length() > 44 ? "..." + words.substring(words.length() - 44) : words;
        c.drawText(s, w / 2, h * 0.62f, p);
        p.setTextSize(22 * d);
        c.drawText("\u2715", w - 30 * d, h * 0.3f, p);
        postInvalidateOnAnimation();
    }

    @Override public boolean onTouchEvent(MotionEvent e) {
        if (e.getAction() == MotionEvent.ACTION_UP) {
            float d = getResources().getDisplayMetrics().density;
            if (e.getX() > getWidth() - 60 * d && e.getY() < getHeight() / 2f) WakeService.dismiss();
            else WakeService.talk();
        }
        return true;
    }
}
