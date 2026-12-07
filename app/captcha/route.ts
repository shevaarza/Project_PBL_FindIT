import { captchaPng, generateCaptchaCode } from '@/lib/captcha';

export async function GET() {
  const code = await generateCaptchaCode();
  return new Response(new Uint8Array(captchaPng(code)), {
    headers: {
      'Content-Type': 'image/png',
      'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
      Pragma: 'no-cache',
    },
  });
}
