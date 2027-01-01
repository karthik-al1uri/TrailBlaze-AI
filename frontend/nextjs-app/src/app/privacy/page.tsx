import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Privacy notice | TrailBlaze AI",
  description: "What TrailBlaze stores, why, and who can see it.",
};

const H2 = "mt-8 text-lg font-semibold text-text";
const P = "mt-2 text-base text-text";
const UL = "mt-2 list-disc space-y-1 pl-5 text-base text-text";

export default function PrivacyPage() {
  return (
    <div className="min-h-dvh bg-bg text-text">
      <main className="mx-auto max-w-2xl px-4 py-8 md:py-12">
        <Link href="/" className="inline-flex min-h-11 items-center text-sm font-semibold text-accent underline">
          Back to TrailBlaze
        </Link>
        <h1 className="mt-2 text-xl font-semibold text-text">Privacy notice</h1>
        <p className="mt-1 text-sm text-muted">Last updated December 2026</p>
        <p className={P}>
          TrailBlaze works without an account. You only sign in to write reviews, rate Ask AI answers and use Ask AI.
          This page explains in plain words what we keep when you do.
        </p>

        <h2 className={H2}>What we store</h2>
        <ul className={UL}>
          <li>Your Google account name, email address and profile photo, when you sign in.</li>
          <li>The reviews you write.</li>
          <li>Your Ask AI questions, the answers, and the thumbs up or down you give them.</li>
          <li>Anonymous usage counts, such as how many times a trail was opened. These are not tied to you.</li>
          <li>
            Error reports from the app, kept for 30 days. A report has the error message, the page address without
            anything you typed, the app version, your browser name and version, the screen size, and the last few
            things you did in the app by name only (for example &quot;opened the Map tab&quot; or &quot;searched&quot;).
            It never has your name, email, search words, questions or reviews. Repeats of the same error are counted
            together. The service logs also keep a scrambled (hashed) code instead of your account id to help us find
            problems.
          </li>
          <li>
            Messages you send with Report a problem. They are not linked to your account, so Delete my account does
            not remove them. We keep them until we have reviewed them.
          </li>
          <li>
            Daily counters that enforce usage limits, such as the Ask AI limit. They use a scrambled (hashed) version of your network
            address, never the address itself. We do not delete these counters automatically.
          </li>
        </ul>
        <p className={P}>Saved trails and your fitness profile stay on your own device. We never receive them.</p>

        <h2 className={H2}>Why we store it</h2>
        <ul className={UL}>
          <li>To sign you in and keep your reviews and chats yours.</li>
          <li>To keep Ask AI fair, with a daily limit for each person.</li>
          <li>To improve answers using your thumbs, and to fix errors.</li>
          <li>To check reviews and remove abuse.</li>
        </ul>

        <h2 className={H2}>Who can see it</h2>
        <p className={P}>
          Only the TrailBlaze admin can see your account details and your Ask AI history. Your name and email are
          never shown publicly and never shared. Your reviews appear to other hikers as &quot;Verified hiker&quot;,
          with the date and no name.
        </p>

        <h2 className={H2}>Other companies that help run TrailBlaze</h2>
        <ul className={UL}>
          <li>Google Firebase Authentication handles Google sign-in.</li>
          <li>OpenAI processes your Ask AI questions to write answers.</li>
          <li>MongoDB Atlas hosts our database.</li>
          <li>Vercel and Google Cloud host the website and the service behind it.</li>
        </ul>

        <h2 className={H2}>Delete my account</h2>
        <p className={P}>
          Open the Me tab, then choose Delete my account. This removes your name, email, photo, reviews, Ask AI
          questions and answers and thumbs, and deletes your sign-in. It cannot be undone.
        </p>

        <h2 className={H2}>Contact</h2>
        <p className={P}>Use Report a problem in the app (Me tab).</p>

        <p className="mt-8 text-sm text-muted">
          This notice describes how the app works. It is not legal advice.
        </p>
        <Link href="/" className="mt-4 inline-flex min-h-11 items-center text-sm font-semibold text-accent underline">
          Back to TrailBlaze
        </Link>
      </main>
    </div>
  );
}
