import type { Metadata } from 'next';
import { Footer, PublicNav } from '@/components/ui';
import { fiSiteInfo } from '@/lib/site-info';

export const metadata: Metadata = { title: 'Privacy | FindIT' };

// Static information page. It does not need the database.
export default async function PrivacyPage() {
  const info = fiSiteInfo();
  // WhatsApp wants digits only with the country code: 0812... becomes 62812...
  const digits = info.phone.replace(/\D/g, '');
  const waNumber = digits.startsWith('0') ? `62${digits.slice(1)}` : digits.startsWith('62') ? digits : `62${digits}`;

  return (
    <>
      <PublicNav user={null} active="privacy" />
      <main className="fi-main" id="main">
        <div className="fi-container">
          <div className="fi-narrow">
            <section className="fi-panel fi-prose">
              <p className="fi-panel-kicker">Privacy</p>
              <h1 className="fi-panel-title">Privacy policy</h1>

              <p>FindIT only collects what it needs to run a campus lost-and-found service.</p>

              <h2>What we store</h2>
              <ul>
                <li>Account details: full name, student email, student ID (NIM), and phone number.</li>
                <li>Your FindIT password, stored only as a one-way hash. We cannot read it.</li>
                <li>Reports and claims you submit: item details, optional photos, and your answers on claims.</li>
                <li>Optional profile photo or avatar.</li>
              </ul>
              <p>Names, emails, phone numbers, NIM, item details, and claim answers are encrypted in the database.</p>

              <h2>What we never ask for</h2>
              <p>
                FindIT never asks for the password of your campus email or any other account. If anyone claiming to be FindIT asks for it,
                do not share it and contact us below.
              </p>

              <h2>How we use it</h2>
              <ul>
                <li>To verify that you are a campus student and to let you sign in.</li>
                <li>To match lost items with their owners and let administrators verify claims.</li>
                <li>To send emails you request: email verification and password reset.</li>
              </ul>
              <p>
                We do not sell your data, show advertisements, or share it with third parties, except the infrastructure providers needed to
                host the service (web hosting and database hosting).
              </p>

              <h2>Your choices</h2>
              <p>You can ask us to correct or delete your account and data at any time by contacting us below.</p>

              <h2 id="contact">Contact</h2>
              <ul>
                {info.email !== '' && (
                  <li>
                    Email: <a href={`mailto:${info.email}`}>{info.email}</a>
                  </li>
                )}
                {info.phone !== '' && (
                  <li>
                    WhatsApp:{' '}
                    <a href={`https://wa.me/${waNumber}`} target="_blank" rel="noopener noreferrer">
                      {info.phone}
                    </a>
                  </li>
                )}
                {info.social !== '' && <li>{info.social}</li>}
                {info.email === '' && info.phone === '' && info.social === '' && <li>Contact details have not been set yet.</li>}
              </ul>
            </section>
          </div>
        </div>
      </main>
      <Footer />
    </>
  );
}