import { ObjectId } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ensureRankIndexes, KEYWORDS_COLLECTION } from '../../src/db/mongo.js';
import {
  createKeywordRepository,
  LEASE_STALE_AFTER_MS,
  MAX_KEYWORDS_PER_USER,
  normalizeTerm,
  type KeywordDocument,
  type KeywordRepository,
  type Lease,
} from '../../src/models/keywordRepository.js';
import { rankRunIds } from '../../src/rank/slots.js';
import {
  MEMORY_MONGO_STARTUP_TIMEOUT_MS,
  startMemoryMongo,
  type MemoryMongo,
} from '../helpers/memoryMongo.js';

const CREATED = new Date('2026-11-29T05:00:00.000Z');
const SLOT_06 = new Date('2026-11-29T06:00:00.000Z');
const SLOT_12 = new Date('2026-11-29T12:00:00.000Z');
const T0 = new Date('2026-11-29T06:10:00.000Z'); // when the 06:00 run first acquires
const at = (base: Date, ms: number) => new Date(base.getTime() + ms);
const MINUTE = 60_000;

const alice = { userId: new ObjectId() };
const bob = { userId: new ObjectId() };
const KEYWORD = { term: 'Best Running Shoes', targetDomain: 'Example.com', country: 'US' };

describe('keywordRepository (in-memory MongoDB)', () => {
  let mongo: MemoryMongo;
  let repo: KeywordRepository;
  const raw = () => mongo.db.collection<KeywordDocument>(KEYWORDS_COLLECTION);
  const stored = async (id: ObjectId) => raw().findOne({ _id: id });

  beforeAll(async () => {
    mongo = await startMemoryMongo();
    await ensureRankIndexes(mongo.db);
    repo = createKeywordRepository(mongo.db, { now: () => CREATED });
  }, MEMORY_MONGO_STARTUP_TIMEOUT_MS);

  afterAll(() => mongo?.stop());

  beforeEach(async () => {
    await raw().deleteMany({});
  });

  /** A keyword of alice's with its 06:00 and 12:00 run ids. */
  async function keywordWithRuns() {
    const keyword = await repo.create(alice, KEYWORD);
    const hex = keyword._id.toHexString();
    return {
      keyword,
      run06: rankRunIds(hex, SLOT_06, 6).runId,
      run12: rankRunIds(hex, SLOT_12, 6).runId,
    };
  }

  describe('create', () => {
    it('stores the normalized keyword, due at once, with a free lease', async () => {
      const keyword = await repo.create(alice, {
        term: '  Best   Running Shoes ',
        targetDomain: ' Example.COM ',
        country: 'US',
      });
      expect(await stored(keyword._id)).toEqual({
        _id: keyword._id,
        userId: alice.userId,
        term: 'Best   Running Shoes',
        termNormalized: 'best running shoes',
        targetDomain: 'example.com',
        country: 'us',
        slot: 0,
        active: true,
        pageUrl: null,
        createdAt: CREATED,
        nextCheckAt: CREATED,
        lastCheckedAt: null,
        lastPosition: null,
        lastRunId: null,
        claimRunId: null,
        claimToken: null,
        claimedAt: null,
      });
    });

    it('normalizes terms for duplicate checks', () => {
      expect(normalizeTerm('  SEO\tTools \n Online ')).toBe('seo tools online');
    });

    it('rejects the same term, domain and country (any case or spacing) with KEYWORD_EXISTS', async () => {
      await repo.create(alice, KEYWORD);
      await expect(
        repo.create(alice, {
          term: ' best  running SHOES',
          targetDomain: 'example.com',
          country: 'us',
        }),
      ).rejects.toMatchObject({ code: 'KEYWORD_EXISTS' });
    });

    it('allows the same term for another domain, another country or another user', async () => {
      await repo.create(alice, KEYWORD);
      await repo.create(alice, { ...KEYWORD, targetDomain: 'other.com' });
      await repo.create(alice, { ...KEYWORD, country: 'gb' });
      await repo.create(bob, KEYWORD);
      expect(await raw().countDocuments()).toBe(4);
    });

    it(`allows at most ${MAX_KEYWORDS_PER_USER} keywords per user, and a deleted one frees its slot`, async () => {
      const created = [];
      for (const term of ['a', 'b', 'c'])
        created.push(await repo.create(alice, { ...KEYWORD, term }));
      await expect(repo.create(alice, { ...KEYWORD, term: 'd' })).rejects.toMatchObject({
        code: 'KEYWORD_LIMIT',
        details: { limit: MAX_KEYWORDS_PER_USER },
      });
      // Another user's limit is separate.
      await repo.create(bob, { ...KEYWORD, term: 'd' });

      expect(await repo.deleteByOwner(alice, created[1]!._id)).toBe(true);
      const replacement = await repo.create(alice, { ...KEYWORD, term: 'd' });
      expect(replacement.slot).toBe(created[1]!.slot);
    });

    it('enforces the limit under concurrency: of 8 simultaneous creates, exactly 3 succeed', async () => {
      const results = await Promise.allSettled(
        Array.from({ length: 8 }, (_, i) => repo.create(alice, { ...KEYWORD, term: `term ${i}` })),
      );
      const ok = results.filter((r) => r.status === 'fulfilled');
      const failed = results.filter((r) => r.status === 'rejected');
      expect(ok).toHaveLength(MAX_KEYWORDS_PER_USER);
      for (const r of failed) expect(r.reason).toMatchObject({ code: 'KEYWORD_LIMIT' });
      const slots = (await raw().find({ userId: alice.userId }).toArray()).map((k) => k.slot);
      expect(slots.sort()).toEqual([0, 1, 2]);
    });

    it('rejects duplicates under concurrency: of 5 simultaneous identical creates, exactly 1 succeeds', async () => {
      const results = await Promise.allSettled(
        Array.from({ length: 5 }, () => repo.create(alice, KEYWORD)),
      );
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      for (const r of results.filter((r) => r.status === 'rejected')) {
        expect(r.reason).toMatchObject({ code: 'KEYWORD_EXISTS' });
      }
      expect(await raw().countDocuments()).toBe(1);
    });
  });

  describe('owner-scoped reads and deletes', () => {
    it("lists, finds and deletes only the owner's keywords", async () => {
      const mine = await repo.create(alice, KEYWORD);
      const theirs = await repo.create(bob, KEYWORD);

      expect((await repo.listByOwner(alice)).map((k) => k._id)).toEqual([mine._id]);
      expect(await repo.findByOwner(alice, mine._id)).toMatchObject({ _id: mine._id });
      expect(await repo.findByOwner(alice, theirs._id)).toBeNull();

      expect(await repo.deleteByOwner(alice, theirs._id)).toBe(false);
      expect(await stored(theirs._id)).not.toBeNull();
      expect(await repo.deleteByOwner(alice, mine._id)).toBe(true);
      expect(await stored(mine._id)).toBeNull();
    });
  });

  describe('findDue', () => {
    it('returns active keywords whose next check has come, most overdue first', async () => {
      const a = await repo.create(alice, { ...KEYWORD, term: 'a' });
      const b = await repo.create(alice, { ...KEYWORD, term: 'b' });
      const c = await repo.create(alice, { ...KEYWORD, term: 'c' });
      const d = await repo.create(bob, { ...KEYWORD, term: 'd' });
      await raw().updateOne({ _id: a._id }, { $set: { nextCheckAt: SLOT_06 } });
      await raw().updateOne({ _id: b._id }, { $set: { nextCheckAt: at(SLOT_06, -MINUTE) } });
      await raw().updateOne({ _id: c._id }, { $set: { nextCheckAt: SLOT_12 } }); // not yet
      await raw().updateOne({ _id: d._id }, { $set: { active: false, nextCheckAt: SLOT_06 } });

      expect((await repo.findDue(SLOT_06)).map((k) => k._id)).toEqual([b._id, a._id]);
      expect(await repo.findDue(SLOT_06, 1)).toHaveLength(1);
    });
  });

  describe('acquireLease', () => {
    it('takes a free, due keyword and returns a fresh token with the keyword', async () => {
      const { keyword, run06 } = await keywordWithRuns();
      const lease = await repo.acquireLease(keyword._id, run06, T0);

      expect(lease).toMatchObject({ keywordId: keyword._id, runId: run06 });
      expect(lease?.token).toMatch(/^[0-9a-f-]{36}$/);
      expect(lease?.keyword).toMatchObject({ term: KEYWORD.term, claimRunId: run06 });
      expect(await stored(keyword._id)).toMatchObject({
        claimRunId: run06,
        claimToken: lease?.token,
        claimedAt: T0,
      });
    });

    it('refuses a keyword that is not due (unless it is a retry of the same run)', async () => {
      const { keyword, run06 } = await keywordWithRuns();
      await raw().updateOne({ _id: keyword._id }, { $set: { nextCheckAt: SLOT_12 } });
      expect(await repo.acquireLease(keyword._id, run06, T0)).toBeNull();
    });

    it('refuses an inactive keyword and an unknown id', async () => {
      const { keyword, run06 } = await keywordWithRuns();
      await raw().updateOne({ _id: keyword._id }, { $set: { active: false } });
      expect(await repo.acquireLease(keyword._id, run06, T0)).toBeNull();
      expect(await repo.acquireLease(new ObjectId(), run06, T0)).toBeNull();
    });

    it('refuses a lease another run holds, until it is more than 15 minutes old', async () => {
      const { keyword, run06, run12 } = await keywordWithRuns();
      const first = await repo.acquireLease(keyword._id, run06, T0);
      expect(first).not.toBeNull();

      // At exactly 15 minutes the lease is still active...
      expect(await repo.acquireLease(keyword._id, run12, at(T0, LEASE_STALE_AFTER_MS))).toBeNull();
      // ...1 ms later it is stale and can be taken over.
      const takeover = await repo.acquireLease(
        keyword._id,
        run12,
        at(T0, LEASE_STALE_AFTER_MS + 1),
      );
      expect(takeover).not.toBeNull();
      expect(await stored(keyword._id)).toMatchObject({
        claimRunId: run12,
        claimToken: takeover?.token,
      });
    });

    it('of 10 simultaneous acquisitions by different runs, exactly one wins', async () => {
      const keyword = await repo.create(alice, KEYWORD);
      const hex = keyword._id.toHexString();
      const runIds = Array.from(
        { length: 10 },
        (_, i) => rankRunIds(hex, at(SLOT_06, -i * 6 * 60 * MINUTE), 6).runId,
      );
      const results = await Promise.all(
        runIds.map((runId) => repo.acquireLease(keyword._id, runId, T0)),
      );

      const winners = results.filter((r) => r !== null);
      expect(winners).toHaveLength(1);
      expect(await stored(keyword._id)).toMatchObject({
        claimRunId: winners[0]!.runId,
        claimToken: winners[0]!.token,
      });
    });

    it('a retry of the same run gets a new token, which fences out the earlier attempt', async () => {
      const { keyword, run06 } = await keywordWithRuns();
      const attempt1 = (await repo.acquireLease(keyword._id, run06, T0))!;
      const attempt2 = (await repo.acquireLease(keyword._id, run06, at(T0, MINUTE)))!;
      expect(attempt2.token).not.toBe(attempt1.token);

      const later = at(T0, 2 * MINUTE);
      expect(await repo.renewLease(attempt1, later)).toBe(false);
      expect(await repo.completeRun(attempt1, completion(later))).toBe(false);
      expect(await repo.releaseLease(attempt1)).toBe(false);
      expect(await stored(keyword._id)).toMatchObject({
        claimRunId: run06,
        claimToken: attempt2.token,
        claimedAt: at(T0, MINUTE),
        lastRunId: null,
      });
      expect(await repo.renewLease(attempt2, later)).toBe(true);
    });

    it('of 10 simultaneous acquisitions by the same run, only the last token stays valid', async () => {
      const { keyword, run06 } = await keywordWithRuns();
      const leases = (
        await Promise.all(
          Array.from({ length: 10 }, () => repo.acquireLease(keyword._id, run06, T0)),
        )
      ).filter((l): l is NonNullable<typeof l> => l !== null);
      expect(new Set(leases.map((l) => l.token)).size).toBe(leases.length);

      const renewed = await Promise.all(leases.map((l) => repo.renewLease(l, at(T0, MINUTE))));
      expect(renewed.filter(Boolean)).toHaveLength(1);
      const current = leases[renewed.indexOf(true)]!;
      expect((await stored(keyword._id))?.claimToken).toBe(current.token);
    });

    it('refuses to run a finished run again', async () => {
      const { keyword, run06 } = await keywordWithRuns();
      const lease = (await repo.acquireLease(keyword._id, run06, T0))!;
      expect(await repo.completeRun(lease, completion(T0))).toBe(true);
      expect(await repo.acquireLease(keyword._id, run06, at(T0, MINUTE))).toBeNull();
    });
  });

  /** The completion of the 06:00 run, checked at `checkedAt`, found at position 4. */
  const completion = (checkedAt: Date) => ({
    slotStart: SLOT_06,
    intervalHours: 6,
    checkedAt,
    position: 4,
    now: checkedAt, // lease validation time; the same as the check time in these tests
  });

  describe('renewLease', () => {
    it('moves claimedAt forward, so a long-running holder is not treated as stale', async () => {
      const { keyword, run06, run12 } = await keywordWithRuns();
      const lease = (await repo.acquireLease(keyword._id, run06, T0))!;
      expect(await repo.renewLease(lease, at(T0, 10 * MINUTE))).toBe(true);

      // 16 minutes after acquiring, but only 6 after the renewal: still active.
      expect(await repo.acquireLease(keyword._id, run12, at(T0, 16 * MINUTE))).toBeNull();
      expect((await stored(keyword._id))?.claimedAt).toEqual(at(T0, 10 * MINUTE));
    });

    it('fails for a holder whose stale lease was taken over', async () => {
      const { keyword, run06, run12 } = await keywordWithRuns();
      const old = (await repo.acquireLease(keyword._id, run06, T0))!;
      const newer = (await repo.acquireLease(keyword._id, run12, at(T0, 20 * MINUTE)))!;

      expect(await repo.renewLease(old, at(T0, 21 * MINUTE))).toBe(false);
      expect(await stored(keyword._id)).toMatchObject({
        claimToken: newer.token,
        claimedAt: at(T0, 20 * MINUTE),
      });
    });
  });

  describe('completeRun', () => {
    it('records the result, frees the lease and schedules the next slot boundary', async () => {
      const { keyword, run06 } = await keywordWithRuns();
      const lease = (await repo.acquireLease(keyword._id, run06, T0))!;
      const lateCheck = new Date('2026-11-29T06:40:00.000Z');
      expect(await repo.renewLease(lease, lateCheck)).toBe(true); // a live lease is required

      expect(await repo.completeRun(lease, completion(lateCheck))).toBe(true);
      expect(await stored(keyword._id)).toMatchObject({
        lastCheckedAt: lateCheck,
        lastPosition: 4,
        lastRunId: run06,
        nextCheckAt: SLOT_12, // 12:00, not 12:40
        claimRunId: null,
        claimToken: null,
        claimedAt: null,
      });
    });

    it('a lease that went stale cannot complete, even if nobody took it over, until renewed', async () => {
      const { keyword, run06 } = await keywordWithRuns();
      const lease = (await repo.acquireLease(keyword._id, run06, T0))!;

      // 1 ms past 15 minutes the lease is stale, so completing fails...
      expect(await repo.completeRun(lease, completion(at(T0, LEASE_STALE_AFTER_MS + 1)))).toBe(
        false,
      );
      expect((await stored(keyword._id))?.lastRunId).toBeNull();
      // ...and after renewing (which proves the lease is still ours) it can complete.
      expect(await repo.renewLease(lease, at(T0, 16 * MINUTE))).toBe(true);
      expect(await repo.completeRun(lease, completion(at(T0, 16 * MINUTE)))).toBe(true);
    });

    it('lease freshness is judged by `now`, not by the (earlier) checkedAt', async () => {
      const { keyword, run06 } = await keywordWithRuns();
      const lease = (await repo.acquireLease(keyword._id, run06, T0))!;
      const staleNow = at(T0, LEASE_STALE_AFTER_MS + 1);

      // checkedAt is fresh, but the write happens after the lease expired: refused.
      expect(await repo.completeRun(lease, { ...completion(T0), now: staleNow })).toBe(false);
      // The reverse: an old checkedAt with a live lease is fine, and is stored as given.
      expect(await repo.renewLease(lease, staleNow)).toBe(true);
      expect(await repo.completeRun(lease, { ...completion(T0), now: staleNow })).toBe(true);
      expect((await stored(keyword._id))?.lastCheckedAt).toEqual(T0);
    });

    it('a lease exactly 15 minutes old can still complete', async () => {
      const { keyword, run06 } = await keywordWithRuns();
      const lease = (await repo.acquireLease(keyword._id, run06, T0))!;
      expect(await repo.completeRun(lease, completion(at(T0, LEASE_STALE_AFTER_MS)))).toBe(true);
    });

    it('a stale holder cannot overwrite the newer run’s result', async () => {
      const { keyword, run06, run12 } = await keywordWithRuns();
      const old = (await repo.acquireLease(keyword._id, run06, T0))!;
      const newer = (await repo.acquireLease(keyword._id, run12, at(T0, 20 * MINUTE)))!;
      expect(
        await repo.completeRun(newer, {
          ...completion(at(T0, 21 * MINUTE)),
          slotStart: SLOT_12,
          position: 1,
        }),
      ).toBe(true);
      const afterNewer = await stored(keyword._id);

      expect(await repo.completeRun(old, { ...completion(at(T0, 22 * MINUTE)), position: 9 })).toBe(
        false,
      );
      expect(await stored(keyword._id)).toEqual(afterNewer);
      expect(afterNewer).toMatchObject({ lastRunId: run12, lastPosition: 1 });
    });

    it('records "not found" as a null position', async () => {
      const { keyword, run06 } = await keywordWithRuns();
      const lease = (await repo.acquireLease(keyword._id, run06, T0))!;
      expect(await repo.completeRun(lease, { ...completion(T0), position: null })).toBe(true);
      expect((await stored(keyword._id))?.lastPosition).toBeNull();
    });
  });

  describe('releaseLease', () => {
    it('frees the lease without recording a result, so the keyword stays due', async () => {
      const { keyword, run06 } = await keywordWithRuns();
      const lease = (await repo.acquireLease(keyword._id, run06, T0))!;
      expect(await repo.releaseLease(lease)).toBe(true);
      expect(await stored(keyword._id)).toMatchObject({
        claimRunId: null,
        claimToken: null,
        claimedAt: null,
        nextCheckAt: CREATED,
        lastRunId: null,
      });
      expect(await repo.releaseLease(lease)).toBe(false); // already released
    });

    it("a stale holder cannot release another worker's active lease", async () => {
      const { keyword, run06, run12 } = await keywordWithRuns();
      const old = (await repo.acquireLease(keyword._id, run06, T0))!;
      const newer = (await repo.acquireLease(keyword._id, run12, at(T0, 20 * MINUTE)))!;

      expect(await repo.releaseLease(old)).toBe(false);
      expect(await stored(keyword._id)).toMatchObject({
        claimRunId: run12,
        claimToken: newer.token,
      });
    });

    it('a forged lease (right run, wrong token) changes nothing', async () => {
      const { keyword, run06 } = await keywordWithRuns();
      const real = (await repo.acquireLease(keyword._id, run06, T0))!;
      const forged: Lease = { keywordId: keyword._id, runId: run06, token: 'not-the-token' };
      expect(await repo.releaseLease(forged)).toBe(false);
      expect(await repo.renewLease(forged, at(T0, MINUTE))).toBe(false);
      expect((await stored(keyword._id))?.claimToken).toBe(real.token);
    });
  });

  describe('reconcile (stale lease clean-up)', () => {
    it('clears only leases older than 15 minutes', async () => {
      const stale = await repo.create(alice, { ...KEYWORD, term: 'stale' });
      const edge = await repo.create(alice, { ...KEYWORD, term: 'edge' });
      const fresh = await repo.create(alice, { ...KEYWORD, term: 'fresh' });
      const now = at(T0, 30 * MINUTE);
      const run = (id: ObjectId) => rankRunIds(id.toHexString(), SLOT_06, 6).runId;
      await repo.acquireLease(stale._id, run(stale._id), at(now, -LEASE_STALE_AFTER_MS - 1));
      await repo.acquireLease(edge._id, run(edge._id), at(now, -LEASE_STALE_AFTER_MS));
      await repo.acquireLease(fresh._id, run(fresh._id), at(now, -MINUTE));

      expect(await repo.clearStaleLeases(now)).toBe(1);
      expect((await stored(stale._id))?.claimRunId).toBeNull();
      expect((await stored(edge._id))?.claimRunId).not.toBeNull();
      expect((await stored(fresh._id))?.claimRunId).not.toBeNull();
    });

    it('the holder of a cleared lease can no longer renew or complete', async () => {
      const { keyword, run06 } = await keywordWithRuns();
      const lease = (await repo.acquireLease(keyword._id, run06, T0))!;
      expect(await repo.clearStaleLeases(at(T0, 20 * MINUTE))).toBe(1);
      expect(await repo.renewLease(lease, at(T0, 21 * MINUTE))).toBe(false);
      expect(await repo.completeRun(lease, completion(at(T0, 21 * MINUTE)))).toBe(false);
    });

    it('leaves a lease alone if it was renewed after reconcile read it', async () => {
      const { keyword, run06 } = await keywordWithRuns();
      const lease = (await repo.acquireLease(keyword._id, run06, T0))!;
      const now = at(T0, 20 * MINUTE);

      const [observed] = await repo.findStaleLeases(now);
      expect(observed).toMatchObject({ keywordId: keyword._id, claimToken: lease.token });
      expect(await repo.renewLease(lease, now)).toBe(true); // the holder renews in between

      expect(await repo.clearStaleLease(observed!, now)).toBe(false);
      expect(await stored(keyword._id)).toMatchObject({ claimToken: lease.token, claimedAt: now });
    });

    it('leaves a lease alone if another run took it over after reconcile read it', async () => {
      const { keyword, run06, run12 } = await keywordWithRuns();
      await repo.acquireLease(keyword._id, run06, T0);
      const now = at(T0, 20 * MINUTE);

      const [observed] = await repo.findStaleLeases(now);
      const takeover = (await repo.acquireLease(keyword._id, run12, now))!;

      expect(await repo.clearStaleLease(observed!, now)).toBe(false);
      expect(await stored(keyword._id)).toMatchObject({
        claimRunId: run12,
        claimToken: takeover.token,
      });
    });
  });
});
