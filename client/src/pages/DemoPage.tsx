import { VERDICT_RULES, type ComparedDays, type RankingSnapshot } from '@seo/shared';
import { useState } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../auth/AuthProvider';
import { ChangeCard } from '../features/changes/ChangeCard';
import { ChangeMarkerList } from '../features/changes/ChangeMarkerList';
import { changeMarkers } from '../features/changes/changeMarkers';
import { ComparisonView } from '../features/comparison/ComparisonView';
import { DEMO_NOW, DEMO_UPDATES, demoComparison, demoKeywords } from '../features/demo/demoData';
import { updateMarkers } from '../features/keywords/algorithmUpdates';
import { RankingChart } from '../features/keywords/RankingChart';
import { UpdateList } from '../features/keywords/UpdateList';
import { formatDate } from '../lib/format';
import { useDocumentTitle } from '../lib/useDocumentTitle';

const featured = demoKeywords[0]!;
const featuredChanges = changeMarkers(featured.changes, featured.snapshots);
const featuredUpdates = updateMarkers(featured.snapshots, DEMO_UPDATES);

const cards = demoKeywords
  .flatMap((keyword) => keyword.changes.map((change) => ({ keyword, change })))
  .sort((a, b) => Date.parse(b.change.seenAt) - Date.parse(a.change.seenAt));

/** The checks a verdict compared; the app asks the API for the same range. */
function checksIn(snapshots: RankingSnapshot[], { before, after }: ComparedDays) {
  return snapshots.filter(({ checkedAt }) => checkedAt >= before.from && checkedAt <= after.to);
}

/**
 * "Did my fix work?" and "Why are they above me?" on sample data, for visitors without an
 * account. It makes no API call, so it also works while the server sleeps, and nobody can use it to
 * spend search credits.
 */
export function DemoPage() {
  useDocumentTitle('Demo');
  const { user } = useAuth();
  const [showUpdates, setShowUpdates] = useState(true);

  return (
    <>
      <header className="app-header--public">
        <span className="app-header__brand">SEO Analyzer</span>
        <nav aria-label="Account">
          {user ? (
            <Link to="/">Open the app</Link>
          ) : (
            <>
              <Link to="/login">Log in</Link>
              <Link to="/register">Create account</Link>
            </>
          )}
        </nav>
      </header>
      <main id="main" className="page">
        <h1>Did my fix work?</h1>
        <p>
          You edit a page to rank higher on Google. Weeks later the position has moved, but was it
          moving anyway? The app scans your page every day, notices each edit, and compares the{' '}
          {VERDICT_RULES.windowDays} days before it with the {VERDICT_RULES.windowDays} days after.
          When something else could explain the move, it says so.
        </p>
        <p className="notice" role="note">
          <strong>Sample data.</strong> This shop, its edits, its rankings and the pages above it
          are made up. The Google updates are real, and the verdicts are worked out by the app’s own
          rules, as of {formatDate(DEMO_NOW.toISOString())}.
        </p>

        <section className="card" aria-labelledby="demo-chart">
          <h2 id="demo-chart">Google position for “{featured.term}”</h2>
          <RankingChart
            snapshots={featured.snapshots}
            updates={showUpdates ? featuredUpdates : []}
            changes={featuredChanges}
          />
          <ChangeMarkerList markers={featuredChanges} />
          <UpdateList
            markers={featuredUpdates}
            shown={showUpdates}
            onShownChange={setShowUpdates}
          />
        </section>

        <h2>Every edit and its verdict</h2>
        <p className="muted">
          A verdict says what happened after a change, not that the change caused it.
        </p>
        {cards.map(({ keyword, change }) => (
          <ChangeCard
            key={`${keyword.term} ${change.seenAt}`}
            keyword={`“${keyword.term}”`}
            pageUrl={keyword.pageUrl}
            change={change}
            now={DEMO_NOW}
            headingLevel="h3"
            renderChart={(compared) => (
              <RankingChart snapshots={checksIn(keyword.snapshots, compared)} compared={compared} />
            )}
          />
        ))}

        <section className="card stack" aria-labelledby="demo-why">
          <h2 id="demo-why">Why are they above me?</h2>
          <p>
            What should you fix next? The app reads the top pages above yours and lists what most of
            them have that yours doesn’t. This comparison led to the new main heading above, which
            is still being measured.
          </p>
          <ComparisonView {...demoComparison} />
        </section>

        {!user && (
          <section className="card stack" aria-labelledby="demo-next">
            <h2 id="demo-next">Try it on your own page</h2>
            <p>Scan any public page for a score and a list of fixes, then watch what they do.</p>
            <p>
              <Link to="/register" className="btn btn--primary">
                Create a free account
              </Link>
            </p>
          </section>
        )}
      </main>
    </>
  );
}
