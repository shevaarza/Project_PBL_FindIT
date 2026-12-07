import type { Metadata } from 'next';
import { Footer, PublicNav } from '@/components/ui';
import { fiSiteInfo } from '@/lib/site-info';

export const metadata: Metadata = { title: 'About | FindIT' };

// Static information page. It does not need the database.
export default async function AboutPage() {
  const info = fiSiteInfo();

  return (
    <>
      <PublicNav user={null} active="about" />
      <main className="fi-main" id="main">
        <div className="fi-container">
          <div className="fi-narrow">
            <section className="fi-panel fi-prose">
              <p className="fi-panel-kicker">About</p>
              <h1 className="fi-panel-title">What is FindIT?</h1>

              <p>
                FindIT is a lost-and-found information system for students of the Information Technology Department (JTI) at Politeknik
                Negeri Malang. Students can report items they found, search for belongings they lost, and submit ownership claims that an
                administrator verifies before anything is handed over.
              </p>

              <h2>Who builds it</h2>
              <p>
                FindIT is an <strong>independent student project</strong> built for a campus project course. It is <strong>not</strong> an
                official Polinema website and is not run by the campus IT office.
              </p>
              <ul>
                {info.team !== '' && <li>Team: {info.team}</li>}
                {info.advisor !== '' && <li>Supervising lecturer: {info.advisor}</li>}
                <li>
                  Contact: see the <a href="/privacy#contact">contact section</a>.
                </li>
              </ul>

              <h2>How sign-in works</h2>
              <p>
                You create a FindIT account with your student email (NIM@student.polinema.ac.id) and a password that is used only on FindIT.
                Please choose a password that is different from your campus email password. FindIT will never ask you for your campus email
                password, and the team will never ask for it by chat or email.
              </p>

              <h2>Your data</h2>
              <p>
                Read what we store and why on the <a href="/privacy">Privacy page</a>.
              </p>
            </section>
          </div>
        </div>
      </main>
      <Footer />
    </>
  );
}
