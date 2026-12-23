import { CreateKeywordRequestSchema, MAX_KEYWORDS_PER_USER } from '@seo/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useId, useMemo, useState, type FormEvent } from 'react';
import { keywordsApi, queryKeys } from '../../api/endpoints';
import { Field } from '../../components/Field';
import { FormError } from '../../components/States';
import { fieldErrors } from '../../lib/forms';
import { countryOptions } from './countries';

/** Add a keyword. Disabled at the per-user limit (the server enforces it as well). */
export function KeywordForm({ count }: { count: number }) {
  const queryClient = useQueryClient();
  const countryId = useId();
  const countries = useMemo(() => countryOptions(), []);
  const [term, setTerm] = useState('');
  const [targetDomain, setTargetDomain] = useState('');
  const [country, setCountry] = useState('us');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [added, setAdded] = useState<string | null>(null);
  const atLimit = count >= MAX_KEYWORDS_PER_USER;

  const create = useMutation({
    mutationFn: keywordsApi.create,
    onSuccess: (keyword) => {
      setAdded(keyword.term);
      setTerm('');
      setTargetDomain('');
      void queryClient.invalidateQueries({ queryKey: queryKeys.keywords });
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    setAdded(null);
    const parsed = CreateKeywordRequestSchema.safeParse({ term, targetDomain, country });
    if (!parsed.success) {
      setErrors(fieldErrors(parsed.error));
      return;
    }
    setErrors({});
    create.mutate(parsed.data);
  }

  if (atLimit) {
    return (
      <p className="notice" role="status">
        You are tracking {MAX_KEYWORDS_PER_USER} of {MAX_KEYWORDS_PER_USER} keywords, the most
        allowed. Delete one to add another.
      </p>
    );
  }

  return (
    <form onSubmit={submit} noValidate className="card stack" aria-labelledby="add-keyword">
      <h2 id="add-keyword">Track a keyword</h2>
      <p className="muted">
        {count} of {MAX_KEYWORDS_PER_USER} keywords used. The first check runs right away.
      </p>
      <div className="form-row">
        <Field
          label="Keyword"
          placeholder="best running shoes"
          value={term}
          onChange={(e) => setTerm(e.target.value)}
          error={errors.term}
          maxLength={100}
          required
        />
        <Field
          label="Your domain"
          placeholder="example.com"
          value={targetDomain}
          onChange={(e) => setTargetDomain(e.target.value)}
          error={errors.targetDomain}
          hint="A hostname only, without https:// or a path."
          required
        />
        <div className="field">
          <label htmlFor={countryId}>Country</label>
          <select id={countryId} value={country} onChange={(e) => setCountry(e.target.value)}>
            {countries.map((c) => (
              <option key={c.code} value={c.code}>
                {c.name} ({c.code.toUpperCase()})
              </option>
            ))}
          </select>
          {errors.country && <p className="field__error">{errors.country}</p>}
        </div>
      </div>
      <FormError error={create.error} />
      {added && (
        <p className="notice notice--ok" role="status">
          Now tracking “{added}”. Its first check is running.
        </p>
      )}
      <div>
        <button type="submit" className="btn btn--primary" disabled={create.isPending}>
          {create.isPending ? 'Adding…' : 'Add keyword'}
        </button>
      </div>
    </form>
  );
}
