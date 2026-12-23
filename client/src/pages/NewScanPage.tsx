import { CreateScanRequestSchema } from '@seo/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { queryKeys, scansApi } from '../api/endpoints';
import { Field } from '../components/Field';
import { FormError } from '../components/States';
import { sentence } from '../lib/forms';
import { useDocumentTitle } from '../lib/useDocumentTitle';

/** Seconds since `running` became true (for the "this can take a while" message). */
function useElapsedSeconds(running: boolean): number {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!running) return;
    const started = Date.now();
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => {
      clearInterval(timer);
      setSeconds(0);
    };
  }, [running]);
  return seconds;
}

export function NewScanPage() {
  useDocumentTitle('New scan');
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [url, setUrl] = useState('');
  const [urlError, setUrlError] = useState<string | null>(null);

  // The API runs the scan synchronously: the request resolves when the scan has finished,
  // completed or failed. Both are saved, so both open the detail page.
  const scan = useMutation({
    mutationFn: scansApi.create,
    onSuccess: (created) => {
      queryClient.setQueryData(queryKeys.scan(created.id), created);
      void queryClient.invalidateQueries({ queryKey: ['scans'] });
      navigate(`/scans/${created.id}`);
    },
  });
  const elapsed = useElapsedSeconds(scan.isPending);

  function submit(event: FormEvent) {
    event.preventDefault();
    const parsed = CreateScanRequestSchema.safeParse({ url });
    if (!parsed.success) {
      setUrlError(sentence(parsed.error.issues[0]?.message ?? 'Enter a valid URL'));
      return;
    }
    setUrlError(null);
    scan.mutate(parsed.data.url);
  }

  return (
    <>
      <h1>New scan</h1>
      <form onSubmit={submit} noValidate className="card stack" aria-busy={scan.isPending}>
        <Field
          label="Page URL"
          type="url"
          inputMode="url"
          placeholder="https://example.com/page"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          error={urlError}
          disabled={scan.isPending}
          hint="A public http(s) address. The page is downloaded and analyzed by our server."
          required
        />
        <FormError error={scan.error} />
        <div>
          <button type="submit" className="btn btn--primary" disabled={scan.isPending}>
            {scan.isPending ? 'Scanning…' : 'Scan page'}
          </button>
        </div>
        {scan.isPending && (
          <div className="state" role="status">
            <span className="spinner" aria-hidden="true" />
            <span>
              Scanning the page and checking its links. This usually takes a few seconds
              {elapsed >= 2 ? ` (${elapsed} s so far)` : ''}.
            </span>
          </div>
        )}
      </form>
    </>
  );
}
