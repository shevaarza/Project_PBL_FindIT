import { env } from './env';

/**
 * Public information about the site (team, contact), read straight from .env
 * so the About and Privacy pages work even when the database is down.
 *
 * Optional .env keys: APP_TEAM_NAME, APP_ADVISOR, APP_CONTACT_EMAIL, APP_CONTACT_PHONE, APP_CONTACT_SOCIAL
 */
export function fiSiteInfo(): { team: string; advisor: string; email: string; phone: string; social: string } {
  const pick = (key: string) => env(key).replace(/^[\s"']+|[\s"']+$/g, '');
  return {
    team: pick('APP_TEAM_NAME'),
    advisor: pick('APP_ADVISOR'),
    email: pick('APP_CONTACT_EMAIL'),
    phone: pick('APP_CONTACT_PHONE'),
    social: pick('APP_CONTACT_SOCIAL'),
  };
}