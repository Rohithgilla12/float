import React from 'react';
import { ArrowLeft } from 'lucide-react';

export const LEGAL_UPDATED = '2026-12-09';
const CONTACT_URL = 'https://github.com/Rohithgilla12/float/issues';

interface LegalPageProps {
  onBackToHome: () => void;
}

const Section: React.FC<{ id: string; title: string; children: React.ReactNode }> = ({ id, title, children }) => (
  <section id={id} className="scroll-mt-24">
    <h2 className="text-2xl font-bold tracking-tight text-white">{title}</h2>
    <div className="mt-4 space-y-4 text-[15px] text-white/65 leading-relaxed">{children}</div>
  </section>
);

export const LegalPage: React.FC<LegalPageProps> = ({ onBackToHome }) => (
  <div className="min-h-screen bg-[#0C0D0E] text-[#ECEFF4] font-sans antialiased">
    <header className="sticky top-0 z-40 backdrop-blur-md bg-[#0C0D0E]/80 border-b border-white/5">
      <div className="max-w-3xl mx-auto px-6 h-16 flex items-center justify-between">
        <a
          href="/"
          onClick={e => {
            if (!e.metaKey && !e.ctrlKey && e.button === 0) {
              e.preventDefault();
              onBackToHome();
            }
          }}
          className="flex items-center gap-2.5"
        >
          <img src="/favicon.png" alt="" className="w-7 h-7 rounded-lg border border-white/10" />
          <span className="font-bold text-white">Float</span>
        </a>
        <a
          href="/"
          onClick={e => {
            if (!e.metaKey && !e.ctrlKey && e.button === 0) {
              e.preventDefault();
              onBackToHome();
            }
          }}
          className="text-[13px] text-white/60 hover:text-white inline-flex items-center gap-1.5"
        >
          <ArrowLeft className="w-3.5 h-3.5" /> Home
        </a>
      </div>
    </header>

    <main className="max-w-3xl mx-auto px-6 py-16 space-y-16">
      <div>
        <h1 className="text-4xl font-extrabold tracking-tight text-white">Privacy, terms, and refunds</h1>
        <p className="mt-3 text-[14px] text-white/40">Last updated {LEGAL_UPDATED}. Plain language on purpose.</p>
        <nav className="mt-6 flex gap-5 text-[14px] text-amber-400">
          <a href="#privacy">Privacy</a>
          <a href="#terms">Terms</a>
          <a href="#refunds">Refunds</a>
        </nav>
      </div>

      <Section id="privacy" title="Privacy">
        <p>Float has no accounts and no servers of its own. Your notes are written as Markdown files to a folder on your Mac that you choose. The app never uploads them anywhere.</p>
        <p>The app makes two kinds of network request. When it starts, and when you choose Check for updates, it asks GitHub whether a newer version exists, and it downloads an update from GitHub only when you install one. If you activate a licence, it validates the key with Dodo Payments and rechecks it about once a week; that request contains the key and a device name. Neither request contains anything from your notes. Its fonts are built in, so it does not contact a font service.</p>
        <p>This website sets no cookies. It counts page views and clicks on the Download and Buy buttons with Umami, a cookieless analytics tool I host myself. Umami records the page, the referring site, the browser, the device type, and an approximate location, and it does not store your IP address. Browsers that send Do Not Track are not counted.</p>
        <p>The site serves its own fonts, video, and images. The home page asks GitHub's public API for the star count and the latest download link, so GitHub sees your IP address for those two requests. The live demo on the home page keeps what you type in your browser's local storage and never sends it anywhere.</p>
        <p>If you buy, Dodo Payments collects the details needed to take payment and issue a receipt under their own privacy policy, and shares your email and order with me so I can send the licence key and support you.</p>
      </Section>

      <Section id="terms" title="Terms">
        <p>Float is free to download and use. Buying Float Pro gives you a personal, non-transferable licence key that unlocks the Pro features on the Macs you own. Please buy a key per person for a team.</p>
        <p>The source code is available under the MIT licence on GitHub. Buying Pro supports the project and gets you the Pro features without building anything yourself.</p>
        <p>Float is provided as is. I work hard on it, but I cannot promise it is free of bugs, and I am not liable for lost notes. Your notes are plain files, so please back up the folder like any other documents.</p>
        <p>Dodo Payments Inc. is the merchant of record for all purchases and handles payment processing and tax.</p>
      </Section>

      <Section id="refunds" title="Refunds">
        <p>If Float Pro is not for you, ask within 14 days of purchase and you get a full refund, no questions asked.</p>
        <p>To request one, reply to your Dodo Payments receipt email or <a href={CONTACT_URL} className="text-amber-400 hover:text-amber-300">open an issue on GitHub</a> with your order number. Refunds are returned to the original payment method.</p>
      </Section>
    </main>
  </div>
);
