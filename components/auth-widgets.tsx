'use client';

/**
 * The few inline `oninput` / `onclick` handlers that the PHP pages wrote straight into the HTML.
 * React does not accept string handlers, so they are small client components with the same behaviour.
 */

export function CaptchaRefresh() {
  return (
    <button
      type="button"
      className="btn btn-outline-secondary btn-sm"
      onClick={() => {
        const img = document.getElementById('captcha-image') as HTMLImageElement | null;
        if (img) img.src = '/captcha?t=' + Date.now();
      }}
    >
      Refresh
    </button>
  );
}

/** Text input that only keeps digits (oninput="this.value = this.value.replace(/[^0-9]/g, '')"). */
export function DigitsInput(props: React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...props}
      onInput={(e) => {
        const el = e.currentTarget;
        el.value = el.value.replace(/[^0-9]/g, '');
      }}
    />
  );
}
