import { LinkPageRequestSchema, type Keyword } from '@seo/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { keywordsApi, queryKeys } from '../../api/endpoints';
import { Field } from '../../components/Field';
import { FormError } from '../../components/States';
import { fieldErrors } from '../../lib/forms';

interface WatchedPageProps {
  keyword: Keyword;
  /** The page that ranked last, suggested as the one to watch. */
  rankingUrl: string | null;
}

/** Chooses the page that is scanned daily, so its changes can be compared with the ranking. */
export function WatchedPage({ keyword, rankingUrl }: WatchedPageProps) {
  const queryClient = useQueryClient();
  // null until the user types, so a suggestion that loads later still shows.
  const [draft, setDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState<string | null>(null);
  const address = draft ?? rankingUrl ?? '';

  const setPage = useMutation({
    mutationFn: (url: string | null) => keywordsApi.setPage(keyword.id, url),
    onSuccess: (updated) => {
      setDraft(null);
      void queryClient.invalidateQueries({ queryKey: queryKeys.changes(updated.id) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.comparison(updated.id) });
      queryClient.setQueryData<Keyword[]>(queryKeys.keywords, (items) =>
        items?.map((item) => (item.id === updated.id ? updated : item)),
      );
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    const parsed = LinkPageRequestSchema.safeParse({ url: address });
    setInvalid(parsed.success ? null : (fieldErrors(parsed.error).url ?? null));
    if (parsed.success) setPage.mutate(parsed.data.url);
    else setPage.reset();
  }

  return (
    <section className="card stack" aria-labelledby="watched-page">
      <h2 id="watched-page">Watched page</h2>
      {keyword.pageUrl ? (
        <>
          <p className="url">{keyword.pageUrl}</p>
          <p className="muted">
            Scanned once a day to notice edits to it. Edits appear under{' '}
            <Link to="/changes">Changes</Link>, and the scans in your scan history.
          </p>
          <FormError error={setPage.error} />
          <div>
            <button
              type="button"
              className="btn"
              onClick={() => setPage.mutate(null)}
              disabled={setPage.isPending}
            >
              Stop watching
            </button>
          </div>
        </>
      ) : (
        <form onSubmit={submit} noValidate className="stack">
          <p className="muted">
            Choose the page you want to rank for this keyword. It is scanned now and then once a
            day, to notice edits to it.
          </p>
          <Field
            label="Page address"
            type="url"
            placeholder={`https://${keyword.targetDomain}/`}
            value={address}
            onChange={(e) => setDraft(e.target.value)}
            error={invalid}
            required
          />
          <FormError error={setPage.error} />
          <div>
            <button type="submit" className="btn btn--primary" disabled={setPage.isPending}>
              {setPage.isPending ? 'Saving…' : 'Watch this page'}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
