// Partners API: apply and approval, slug rules, privacy of unapproved partners, logo rules,
// team isolation, campaigns and the funding proof, announcements, rewards, analytics privacy,
// suspension and the flag. Failure paths included (ADRs 0030 to 0032).
import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { flush, runRollup } from "../src/partners/analytics";
import { runAnnouncementFanout } from "../src/partners/announcements";
import { partnersJob } from "../src/partners";
import { scopesForKey } from "../src/partners/keys";
import { runRewardPass } from "../src/partners/rewards";
import { randomAddress } from "./helpers";
import {
  activeCampaign,
  addFunding,
  addPool,
  addTickets,
  apply,
  approvedPartner,
  asAdmin,
  call,
  idOf,
  type Json,
  PNG,
  reset,
  signIn,
  uniq,
} from "./partners-helpers";

const now = () => Math.floor(Date.now() / 1000);
const body = async (r: Response) => (await r.json()) as Json;

beforeEach(async () => {
  reset();
  // One file shares one database: start every test from an empty partners world.
  await env.DB.batch(
    [
      "partners",
      "partner_members",
      "partner_audit",
      "partner_follows",
      "partner_campaigns",
      "partner_campaign_daily",
      "partner_announcements",
      "partner_key_grants",
      "partner_rewards_sent",
      "tickets",
      "chain_events",
      "pools",
      "progression_events",
    ].map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
  );
});

describe("flag", () => {
  it("answers 404 on every partner route when the flag is not on", async () => {
    const u = await signIn();
    for (const [m, p] of [
      ["POST", "/partners"],
      ["GET", "/partners/mine"],
      ["GET", "/partners/x"],
      ["GET", "/p/x"],
      ["GET", "/p/x/logo"],
      ["GET", "/p/x/go?i=0"],
      ["GET", "/admin/partners"],
    ] as const) {
      for (const off of [{}, { FEATURE_PARTNERS: "off" }, { FEATURE_PARTNERS: "true" }]) {
        expect((await call(u, m, p, undefined, off)).status, `${m} ${p}`).toBe(404);
      }
    }
  });
});

describe("apply and approval", () => {
  it("is pending and invisible until an admin approves, then public without any wallet", async () => {
    const owner = await signIn();
    const admin = await signIn();
    const { slug } = await apply(owner);
    expect((await call(null, "GET", `/p/${slug}`)).status).toBe(404);
    expect((await call(owner, "POST", `/p/${slug}/follow`)).status).toBe(404);
    expect((await call(null, "GET", `/p/${slug}/go?i=0`)).status).toBe(404);

    const mine = await body(await call(owner, "GET", "/partners/mine"));
    expect(mine.partners[0]).toMatchObject({ slug, status: "pending", role: "owner" });

    expect(
      (await asAdmin(admin, "POST", `/admin/partners/${slug}/decision`, { decision: "approve" }))
        .status,
    ).toBe(200);
    const pub = await call(null, "GET", `/p/${slug}`);
    expect(pub.status).toBe(200);
    const text = JSON.stringify(await pub.json());
    expect(text).toContain(slug);
    expect(text).not.toContain(owner.wallet);
    expect(text).not.toContain("note");
    // The decision is in the audit log.
    const id = await idOf(slug);
    const log = await env.DB.prepare(
      "SELECT action, actor FROM partner_audit WHERE partner_id = ? ORDER BY id",
    )
      .bind(id)
      .all();
    expect(log.results).toEqual([
      { action: "apply", actor: owner.wallet },
      { action: "approve", actor: admin.wallet },
    ]);
  });

  it("is admin only, and the admin area looks like it doesn't exist to everyone else", async () => {
    const owner = await signIn();
    const { slug } = await apply(owner);
    expect((await call(owner, "GET", "/admin/partners")).status).toBe(404);
    expect(
      (await call(owner, "POST", `/admin/partners/${slug}/decision`, { decision: "approve" }))
        .status,
    ).toBe(404);
    expect((await call(null, "GET", "/admin/partners")).status).toBe(401);
  });

  it("refuses reserved, official-looking and look-alike addresses", async () => {
    const owner = await signIn();
    const admin = await signIn();
    const make = (slug: string) =>
      call(owner, "POST", "/partners", { name: "Acme Labs", slug, kind: "nft" });
    expect((await make("admin")).status).toBe(400);
    expect((await make("apply")).status).toBe(400);
    expect((await make("safecrack-official")).status).toBe(400);
    expect((await make("s4fecrack")).status).toBe(400);
    expect((await make("Acme_Labs")).status).toBe(400);

    // A look-alike of an existing partner, of a community and of a claimed handle.
    const base = uniq("ju");
    const first = await call(owner, "POST", "/partners", {
      name: "Jupiter",
      slug: `${base}iter`,
      kind: "defi",
    });
    expect(first.status).toBe(201);
    await asAdmin(admin, "POST", `/admin/partners/${base}iter/decision`, { decision: "approve" });
    const second = await signIn();
    const clash = await call(second, "POST", "/partners", {
      name: "Jupiter 2",
      slug: `${base}1ter`.replace("1", "l"),
      kind: "defi",
    });
    expect(clash.status).toBe(409);
    const community = uniq("cm");
    await env.DB.prepare(
      `INSERT INTO communities (id, slug, slug_key, name, description, owner, created_at, updated_at, last_active_at)
       VALUES (?1, ?2, ?3, 'C', '', ?4, 1, 1, 1)`,
    )
      .bind(`c_${community}`, community, community, randomAddress())
      .run();
    expect(
      (await call(second, "POST", "/partners", { name: "Same", slug: community, kind: "nft" }))
        .status,
    ).toBe(409);
    await env.DB.prepare(
      "INSERT INTO profiles (wallet, handle, handle_key, created_at, updated_at) VALUES (?1, ?2, ?2, 1, 1)",
    )
      .bind(randomAddress(), "handleonly")
      .run();
    expect(
      (await call(second, "POST", "/partners", { name: "Same", slug: "handleonly", kind: "nft" }))
        .status,
    ).toBe(409);
  });

  it("allows one pending application per wallet and keeps hostile text out", async () => {
    const owner = await signIn();
    await apply(owner);
    const again = await call(owner, "POST", "/partners", {
      name: "Another",
      slug: uniq(),
      kind: "nft",
    });
    expect(again.status).toBe(409);
    const other = await signIn();
    const bad = await call(other, "POST", "/partners", {
      name: "Evil",
      slug: uniq(),
      kind: "nft",
      brand: { links: ["javascript:alert(1)"] },
    });
    expect(bad.status).toBe(400);
    const { slug } = await apply(await signIn(), {
      name: "<b>Evil</b> Labs",
      brand: { tagline: "<i>cool</i>", description: "", links: [] },
    });
    const row = await env.DB.prepare("SELECT name, tagline FROM partners WHERE slug = ?")
      .bind(slug)
      .first<Json>();
    expect(`${row.name}${row.tagline}`).not.toMatch(/[<>]/);
  });

  it("caps approvals at 20 a day and refuses a second decision", async () => {
    const admin = await signIn();
    const o = await signIn();
    const { slug } = await apply(o);
    const dec = () =>
      asAdmin(admin, "POST", `/admin/partners/${slug}/decision`, { decision: "approve" });
    expect((await dec()).status).toBe(200);
    expect((await dec()).status).toBe(409);
    // 19 more approvals today fill the day.
    await env.DB.batch(
      Array.from({ length: 19 }, () =>
        env.DB.prepare(
          "INSERT INTO partner_audit (partner_id, actor, action, at) VALUES ('x', 'a', 'approve', ?)",
        ).bind(now()),
      ),
    );
    const { slug: s2 } = await apply(await signIn());
    const r = await asAdmin(admin, "POST", `/admin/partners/${s2}/decision`, {
      decision: "approve",
    });
    expect(r.status).toBe(429);
  });
});

describe("teams", () => {
  it("one partner can't read or edit another, and strangers get the same 404 as a missing one", async () => {
    const admin = await signIn();
    const a = await signIn();
    const b = await signIn();
    const { slug: sa } = await approvedPartner(a, admin);
    const { slug: sb } = await approvedPartner(b, admin);
    for (const [m, p, x] of [
      ["GET", `/partners/${sa}`, undefined],
      ["PUT", `/partners/${sa}/brand`, { tagline: "hijacked" }],
      ["POST", `/partners/${sa}/members`, { wallet: b.wallet }],
      [
        "POST",
        `/partners/${sa}/campaigns`,
        { title: "Nope", theme: "themed", startsAt: now(), days: 3, fundingPlan: "x y z" },
      ],
      ["POST", `/partners/${sa}/announcements`, { title: "Nope", body: "Nope" }],
      ["PUT", `/partners/${sa}/logo`, PNG()],
    ] as const) {
      expect((await call(b, m, p, x)).status, `${m} ${p}`).toBe(404);
    }
    expect((await call(b, "GET", "/partners/doesnotexist")).status).toBe(404);
    const row = await env.DB.prepare("SELECT tagline FROM partners WHERE slug = ?")
      .bind(sa)
      .first<Json>();
    expect(row.tagline).not.toBe("hijacked");
    expect((await call(b, "GET", `/partners/${sb}`)).status).toBe(200);
  });

  it("only the owner adds people, and only as editors", async () => {
    const admin = await signIn();
    const owner = await signIn();
    const editor = await signIn();
    const { slug } = await approvedPartner(owner, admin);
    expect(
      (
        await call(owner, "POST", `/partners/${slug}/members`, {
          wallet: editor.wallet,
          role: "owner",
        })
      ).status,
    ).toBe(201);
    const id = await idOf(slug);
    const m = await env.DB.prepare(
      "SELECT role FROM partner_members WHERE partner_id = ? AND wallet = ?",
    )
      .bind(id, editor.wallet)
      .first<Json>();
    expect(m.role).toBe("editor");
    expect(
      (await call(editor, "POST", `/partners/${slug}/members`, { wallet: randomAddress() })).status,
    ).toBe(404);
    // An editor can edit the brand.
    expect(
      (await call(editor, "PUT", `/partners/${slug}/brand`, { tagline: "New line" })).status,
    ).toBe(200);
  });

  it("shows the team as cards and never a hidden wallet", async () => {
    const admin = await signIn();
    const owner = await signIn();
    const editor = await signIn();
    const { slug } = await approvedPartner(owner, admin);
    await call(owner, "POST", `/partners/${slug}/members`, { wallet: editor.wallet });
    await env.DB.prepare(
      "INSERT INTO profiles (wallet, handle, handle_key, wallet_visibility, created_at, updated_at) VALUES (?1, 'quietone', 'quietone', 'hidden', 1, 1)",
    )
      .bind(editor.wallet)
      .run();
    const dash = await call(owner, "GET", `/partners/${slug}`);
    const text = JSON.stringify(await dash.json());
    expect(text).toContain("quietone");
    expect(text).not.toContain(editor.wallet);
  });
});

describe("branding and logo", () => {
  it("accepts a PNG, serves it with nosniff and a fixed type, and limits uploads to one an hour", async () => {
    const admin = await signIn();
    const owner = await signIn();
    const { slug } = await approvedPartner(owner, admin);
    const up = await call(owner, "PUT", `/partners/${slug}/logo`, PNG());
    expect(up.status).toBe(200);
    const res = await call(null, "GET", `/p/${slug}/logo`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toContain("sandbox");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(PNG());
    expect((await call(owner, "PUT", `/partners/${slug}/logo`, PNG())).status).toBe(429);
    expect((await body(await call(null, "GET", `/p/${slug}`))).partner.hasLogo).toBe(true);
  });

  it("refuses wrong magic bytes (SVG, HTML, GIF) and anything over 32 KB", async () => {
    const admin = await signIn();
    const owner = await signIn();
    const { slug } = await approvedPartner(owner, admin);
    const text = (s: string) => new TextEncoder().encode(s.padEnd(64, " "));
    for (const bytes of [
      text('<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>'),
      text("<html><script>alert(1)</script></html>"),
      text("GIF89a"),
      new Uint8Array(0),
    ]) {
      expect((await call(owner, "PUT", `/partners/${slug}/logo`, bytes)).status).toBe(400);
    }
    const big = PNG();
    const huge = new Uint8Array(32 * 1024 + 1);
    huge.set(big);
    expect((await call(owner, "PUT", `/partners/${slug}/logo`, huge)).status).toBe(400);
    expect((await call(null, "GET", `/p/${slug}/logo`)).status).toBe(404);
  });

  it("refuses a chunked oversize logo that has no content-length", async () => {
    const admin = await signIn();
    const owner = await signIn();
    const { slug } = await approvedPartner(owner, admin);
    const chunk = new Uint8Array(8 * 1024);
    chunk.set(PNG());
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(ctl) {
        if (sent >= 10) return ctl.close();
        sent++;
        ctl.enqueue(chunk);
      },
    });
    expect((await call(owner, "PUT", `/partners/${slug}/logo`, stream)).status).toBe(400);
    expect((await call(null, "GET", `/p/${slug}/logo`)).status).toBe(404);
  });

  it("serves no logo for an unapproved or suspended partner", async () => {
    const admin = await signIn();
    const owner = await signIn();
    const { slug } = await apply(owner);
    await env.DB.prepare("UPDATE partners SET logo = ?, logo_type = 'image/png' WHERE slug = ?")
      .bind(PNG().buffer, slug)
      .run();
    expect((await call(null, "GET", `/p/${slug}/logo`)).status).toBe(404);
    await asAdmin(admin, "POST", `/admin/partners/${slug}/decision`, { decision: "approve" });
    expect((await call(null, "GET", `/p/${slug}/logo`)).status).toBe(200);
    await asAdmin(admin, "POST", `/admin/partners/${slug}/decision`, { decision: "suspend" });
    expect((await call(null, "GET", `/p/${slug}/logo`)).status).toBe(404);
  });

  it("uses the safe accent for a colour that vanishes on a theme, and the dashboard says why", async () => {
    const admin = await signIn();
    const owner = await signIn();
    const { slug } = await approvedPartner(owner, admin, {
      brand: { accent: "#ffff99", tagline: "Hi", description: "", links: [] },
    });
    const pub = (await body(await call(null, "GET", `/p/${slug}`))).partner;
    expect(pub.accent).toBe("#2a3140");
    const dash = await body(await call(owner, "GET", `/partners/${slug}`));
    expect(dash.partner.accentWarning).toMatch(/light/);
    await call(owner, "PUT", `/partners/${slug}/brand`, { accent: "#3B82F6" });
    expect((await body(await call(null, "GET", `/p/${slug}`))).partner.accent).toBe("#3b82f6");
  });

  it("redirects only to the partner's own listed links and counts the click", async () => {
    const admin = await signIn();
    const owner = await signIn();
    const { slug } = await approvedPartner(owner, admin);
    const ok = await call(null, "GET", `/p/${slug}/go?i=0`);
    expect(ok.status).toBe(302);
    expect(ok.headers.get("location")).toBe("https://example.com/swap");
    expect(ok.headers.get("referrer-policy")).toBe("no-referrer");
    expect((await call(null, "GET", `/p/${slug}/go?i=5`)).status).toBe(404);
    expect((await call(null, "GET", `/p/${slug}/go?i=-1`)).status).toBe(404);
    expect((await call(null, "GET", `/p/${slug}/go?to=https://evil.example`)).status).toBe(404);
    await flush(env);
    const row = await env.DB.prepare(
      "SELECT SUM(link_clicks) AS n FROM partner_campaign_daily WHERE partner_id = ?",
    )
      .bind(await idOf(slug))
      .first<Json>();
    expect(row.n).toBeGreaterThanOrEqual(1);
  });
});

describe("campaigns and the funding proof", () => {
  it("is a request until an admin makes the vault, with at most 3 open", async () => {
    const admin = await signIn();
    const owner = await signIn();
    const { slug } = await approvedPartner(owner, admin);
    const req = (n: number) =>
      call(owner, "POST", `/partners/${slug}/campaigns`, {
        title: `Week ${n}`,
        theme: "themed",
        startsAt: now() + 3600,
        days: 7,
        fundingPlan: "500 play-USDC",
      });
    const ids: string[] = [];
    for (let i = 1; i <= 3; i++) {
      const r = await req(i);
      expect(r.status).toBe(201);
      ids.push(((await r.json()) as Json).campaign.id);
    }
    expect((await req(4)).status).toBe(409);
    // A request is not public.
    expect((await body(await call(null, "GET", `/p/${slug}`))).partner.campaigns).toEqual([]);
    // Cancelling one frees a slot.
    expect((await call(owner, "POST", `/partners/${slug}/campaigns/${ids[0]}/cancel`)).status).toBe(
      200,
    );
    expect((await req(5)).status).toBe(201);
  });

  it("can't start in the far future or on an unapproved partner", async () => {
    const admin = await signIn();
    const owner = await signIn();
    const pending = await apply(owner);
    const mk = (slug: string, startsAt: number) =>
      call(owner, "POST", `/partners/${slug}/campaigns`, {
        title: "Test",
        theme: "themed",
        startsAt,
        days: 3,
        fundingPlan: "plan",
      });
    expect((await mk(pending.slug, now())).status).toBe(403);
    await asAdmin(admin, "POST", `/admin/partners/${pending.slug}/decision`, {
      decision: "approve",
    });
    expect((await mk(pending.slug, now() + 90 * 86_400)).status).toBe(400);
  });

  it("activation needs an indexed pool, and one pool can't serve two campaigns", async () => {
    const admin = await signIn();
    const owner = await signIn();
    const { slug } = await approvedPartner(owner, admin);
    const mk = async () =>
      (
        (await (
          await call(owner, "POST", `/partners/${slug}/campaigns`, {
            title: "Week",
            theme: "themed",
            startsAt: now(),
            days: 3,
            fundingPlan: "plan",
          })
        ).json()) as Json
      ).campaign.id as string;
    const [a, b] = [await mk(), await mk()];
    const dec = (id: string, pool?: string) =>
      asAdmin(admin, "POST", `/admin/partners/campaigns/${id}/decision`, {
        decision: "activate",
        pool,
      });
    expect((await dec(a)).status).toBe(400);
    expect((await dec(a, randomAddress())).status).toBe(400);
    const pool = await addPool();
    expect((await dec(a, pool)).status).toBe(200);
    expect((await dec(b, pool)).status).toBe(409);
    const pub = (await body(await call(null, "GET", `/p/${slug}`))).partner;
    expect(pub.campaigns[0]).toMatchObject({ id: a, pool, status: "active", funded: "0" });
  });

  it("credits only PotFunded from the partner's own wallets", async () => {
    const admin = await signIn();
    const owner = await signIn();
    const { slug, id, pool } = await activeCampaign(owner, admin);
    const stranger = randomAddress();
    await addFunding(pool, stranger, 9_000_000);
    expect((await body(await call(null, "GET", `/p/${slug}`))).partner.campaigns[0].funded).toBe(
      "0",
    );
    const sig = await addFunding(pool, owner.wallet, 5_000_000);
    await addFunding(pool, owner.wallet, 2_000_000);
    const pub = (await body(await call(null, "GET", `/p/${slug}`))).partner;
    expect(pub.campaigns[0].funded).toBe("7000000");
    const a = await body(await call(owner, "GET", `/partners/${slug}/campaigns/${id}/analytics`));
    expect(a.funding.total).toBe("7000000");
    expect(a.funding.rows).toHaveLength(2);
    expect(a.funding.rows.map((r: Json) => r.url).join()).toContain(sig);
    expect(JSON.stringify(a)).not.toContain(stranger);
  });

  it("does not credit an editor's wallet: adding a wallet needs no consent", async () => {
    const admin = await signIn();
    const owner = await signIn();
    const { slug, id, pool } = await activeCampaign(owner, admin);
    const gifter = randomAddress();
    expect(
      (await call(owner, "POST", `/partners/${slug}/members`, { wallet: gifter })).status,
    ).toBe(201);
    await addFunding(pool, gifter, 9_000_000);
    expect((await body(await call(null, "GET", `/p/${slug}`))).partner.campaigns[0].funded).toBe(
      "0",
    );
    const a = await body(await call(owner, "GET", `/partners/${slug}/campaigns/${id}/analytics`));
    expect(a.funding.total).toBe("0");
    expect(a.funding.rows).toHaveLength(0);
  });

  it("stops everything for a suspended partner", async () => {
    const admin = await signIn();
    const owner = await signIn();
    const { slug, id } = await activeCampaign(owner, admin);
    const key = `key_${"a".repeat(16)}`;
    expect(
      (
        await asAdmin(admin, "PUT", `/admin/partners/${slug}/keys`, {
          keyId: key,
          scopes: ["partner:campaign:read"],
        })
      ).status,
    ).toBe(200);
    expect(await scopesForKey(env, key)).toEqual(["partner:campaign:read"]);
    await asAdmin(admin, "POST", `/admin/partners/${slug}/decision`, { decision: "suspend" });
    expect((await call(null, "GET", `/p/${slug}`)).status).toBe(404);
    expect(await scopesForKey(env, key)).toEqual([]);
    expect(
      (
        await call(owner, "POST", `/partners/${slug}/campaigns`, {
          title: "Again",
          theme: "themed",
          startsAt: now(),
          days: 3,
          fundingPlan: "plan",
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await call(owner, "POST", `/partners/${slug}/announcements`, {
          title: "Hello",
          body: "Hello",
        })
      ).status,
    ).toBe(403);
    // The team still sees its own state, with the status.
    expect((await body(await call(owner, "GET", `/partners/${slug}`))).partner.status).toBe(
      "suspended",
    );
    // A suspended partner's campaigns are not rolled up or rewarded.
    expect(await runRollup(env, now())).toBe(0);
    void id;
  });

  it("rejects key grants that are not a key id or a known scope", async () => {
    const admin = await signIn();
    const owner = await signIn();
    const { slug } = await approvedPartner(owner, admin);
    expect(
      (await asAdmin(admin, "PUT", `/admin/partners/${slug}/keys`, { keyId: "nope", scopes: [] }))
        .status,
    ).toBe(400);
    expect(
      (
        await asAdmin(admin, "PUT", `/admin/partners/${slug}/keys`, {
          keyId: `key_${"b".repeat(16)}`,
          scopes: ["admin:all"],
        })
      ).status,
    ).toBe(400);
  });
});

describe("announcements", () => {
  it("are not shown or sent before approval, and only go to followers", async () => {
    const admin = await signIn();
    const owner = await signIn();
    const follower = await signIn();
    const stranger = await signIn();
    const { slug } = await approvedPartner(owner, admin);
    expect((await call(follower, "POST", `/p/${slug}/follow`)).status).toBe(200);
    expect((await call(follower, "POST", `/p/${slug}/follow`)).status).toBe(200);
    expect((await body(await call(null, "GET", `/p/${slug}`))).partner.followers).toBe(1);

    const made = await call(owner, "POST", `/partners/${slug}/announcements`, {
      title: "Big news",
      body: "Vault goes live tomorrow.",
    });
    expect(made.status).toBe(201);
    const id = ((await made.json()) as Json).announcement.id as string;
    // One a day.
    expect(
      (
        await call(owner, "POST", `/partners/${slug}/announcements`, {
          title: "Again",
          body: "Again again.",
        })
      ).status,
    ).toBe(429);

    // Pending: nothing is sent and nothing is public.
    expect(await runAnnouncementFanout(env, now())).toBe(0);
    const inbox = (w: string) =>
      env.DB.prepare(
        "SELECT COUNT(*) AS n FROM notifications WHERE wallet = ? AND kind = 'partner_announcement'",
      )
        .bind(w)
        .first<Json>();
    expect((await inbox(follower.wallet)).n).toBe(0);

    const queue = await body(await asAdmin(admin, "GET", "/admin/partners/announcements"));
    expect(queue.announcements.map((a: Json) => a.id)).toContain(id);
    expect(
      (
        await asAdmin(admin, "POST", `/admin/partners/announcements/${id}/decision`, {
          decision: "approve",
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await asAdmin(admin, "POST", `/admin/partners/announcements/${id}/decision`, {
          decision: "approve",
        })
      ).status,
    ).toBe(409);

    // Delivered once, to the follower only; a second pass does nothing more.
    await runAnnouncementFanout(env, now());
    await runAnnouncementFanout(env, now());
    await runAnnouncementFanout(env, now());
    expect((await inbox(follower.wallet)).n).toBe(1);
    expect((await inbox(stranger.wallet)).n).toBe(0);
    expect((await inbox(owner.wallet)).n).toBe(0);
  });

  it("is not sent when the partner was suspended after approval", async () => {
    const admin = await signIn();
    const owner = await signIn();
    const follower = await signIn();
    const { slug } = await approvedPartner(owner, admin);
    await call(follower, "POST", `/p/${slug}/follow`);
    const id = (
      await body(
        await call(owner, "POST", `/partners/${slug}/announcements`, {
          title: "News",
          body: "News for you.",
        }),
      )
    ).announcement.id as string;
    await asAdmin(admin, "POST", `/admin/partners/announcements/${id}/decision`, {
      decision: "approve",
    });
    await asAdmin(admin, "POST", `/admin/partners/${slug}/decision`, { decision: "suspend" });
    expect(await runAnnouncementFanout(env, now())).toBe(0);
  });
});

describe("rewards", () => {
  it("sends played and won once, and a second pass is a no-op", async () => {
    const admin = await signIn();
    const owner = await signIn();
    const { slug, id, pool } = await activeCampaign(owner, admin);
    const rw = await call(owner, "PUT", `/partners/${slug}/campaigns/${id}/rewards`, {
      played: { xp: 10, badge: "" },
      won: { xp: 50, badge: "Cracked it" },
    });
    expect(rw.status).toBe(200);
    const p1 = randomAddress();
    const p2 = randomAddress();
    await addTickets(pool, [p1, p2]);
    await addTickets(pool, [p2], { won: true });
    expect(await runRewardPass(env, now())).toBe(3);
    expect(await runRewardPass(env, now())).toBe(0);
    const ev = await env.DB.prepare(
      "SELECT id, type, wallet, data FROM progression_events WHERE id LIKE ? ORDER BY id",
    )
      .bind(`partner:${id}:%`)
      .all<Json>();
    expect(ev.results.map((e) => e.id).sort()).toEqual(
      [
        `partner:${id}:${p1}:played`,
        `partner:${id}:${p2}:played`,
        `partner:${id}:${p2}:won`,
      ].sort(),
    );
    const won = ev.results.find((e) => e.type === "partner.won");
    expect(JSON.parse(won?.data)).toMatchObject({ xp: 50, badge: "Cracked it", partner: slug });
    // Even if the "sent" marks were lost, the event ids stop a double award.
    await env.DB.prepare("DELETE FROM partner_rewards_sent").run();
    await runRewardPass(env, now());
    expect(
      (
        await env.DB.prepare("SELECT COUNT(*) AS n FROM progression_events WHERE id LIKE ?")
          .bind(`partner:${id}:%`)
          .first<Json>()
      ).n,
    ).toBe(3);
  });

  it("sends nothing for tickets outside the campaign window or on another pool", async () => {
    const admin = await signIn();
    const owner = await signIn();
    const { slug, id, pool } = await activeCampaign(owner, admin);
    await call(owner, "PUT", `/partners/${slug}/campaigns/${id}/rewards`, {
      played: { xp: 5, badge: "" },
      won: { xp: 0, badge: "" },
    });
    await addTickets(pool, [randomAddress()], { at: now() - 30 * 86_400 });
    await addTickets(await addPool(), [randomAddress()]);
    expect(await runRewardPass(env, now())).toBe(0);
  });

  it("refuses a reward over the caps", async () => {
    const admin = await signIn();
    const owner = await signIn();
    const { slug, id } = await activeCampaign(owner, admin);
    const r = await call(owner, "PUT", `/partners/${slug}/campaigns/${id}/rewards`, {
      played: { xp: 5000, badge: "" },
      won: { xp: 0, badge: "" },
    });
    expect(r.status).toBe(400);
  });
});

describe("analytics privacy", () => {
  it("hides cells under 5 players, shows them from 5, and never carries a wallet", async () => {
    const admin = await signIn();
    const owner = await signIn();
    const { slug, id, pool } = await activeCampaign(owner, admin);
    const players = Array.from({ length: 4 }, () => randomAddress());
    await addTickets(pool, [...players, players[0] as string]);
    await addFunding(pool, owner.wallet, 1_000_000);
    expect(await runRollup(env, now())).toBe(1);
    const get = async () =>
      body(await call(owner, "GET", `/partners/${slug}/campaigns/${id}/analytics`));
    let a = await get();
    expect(a.days[0]).toMatchObject({
      players: null,
      tickets: null,
      signups: null,
      potAdded: "1000000",
    });
    expect(a.totals.players).toBeNull();
    for (const w of players) expect(JSON.stringify(a)).not.toContain(w);

    await addTickets(pool, [randomAddress(), randomAddress()]);
    await runRollup(env, now());
    a = await get();
    expect(a.days[0]).toMatchObject({ players: 6, tickets: 7 });
    expect(a.days[0].signups).toBe(6);
    expect(a.totals.players).toBe(6);
    expect(JSON.stringify(a)).not.toContain(owner.wallet);
  });

  it("counts views from the public page (one flush) and nothing identifies the visitor", async () => {
    const admin = await signIn();
    const owner = await signIn();
    const { slug, id } = await activeCampaign(owner, admin);
    for (let i = 0; i < 3; i++) await call(null, "GET", `/p/${slug}`);
    await call(null, "GET", `/p/${slug}?embed=1`);
    await flush(env);
    const row = await env.DB.prepare(
      "SELECT views, embed_views FROM partner_campaign_daily WHERE campaign_id = ?",
    )
      .bind(id)
      .first<Json>();
    expect(row).toMatchObject({ embed_views: 1 });
    expect(row.views).toBeGreaterThanOrEqual(1);
    const cols = (
      await env.DB.prepare("PRAGMA table_info(partner_campaign_daily)").all<Json>()
    ).results.map((c) => c.name);
    expect(cols.join()).not.toMatch(/wallet|owner|ip|player_id/);
  });

  it("keeps the rollup to two D1 calls and one batch for a page of campaigns", async () => {
    const admin = await signIn();
    const owner = await signIn();
    await activeCampaign(owner, admin);
    await activeCampaign(await signIn(), admin);
    let calls = 0;
    const real = env.DB;
    const counting = new Proxy(real, {
      get(t, k) {
        const v = (t as unknown as Record<string | symbol, unknown>)[k];
        if (k === "prepare" || k === "batch") calls += 1;
        return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(t) : v;
      },
    });
    // prepare() runs once per statement; the rollup issues one list statement, then a batch.
    await runRollup({ ...env, DB: counting } as typeof env, now());
    const batches = calls; // prepares (1 list + 2 upserts) + 1 batch
    expect(batches).toBeLessThanOrEqual(4);
  });
});

describe("the cron job", () => {
  it("does nothing with the flag off and never throws with it on", async () => {
    const t = Date.UTC(2026, 11, 7, 0, 0, 0); // minute % 10 === 0
    await partnersJob.run({ ...env, FEATURE_PARTNERS: "off" }, {} as ExecutionContext, t);
    await partnersJob.run({ ...env, FEATURE_PARTNERS: "on" }, {} as ExecutionContext, t);
    await partnersJob.run(
      { ...env, FEATURE_PARTNERS: "on" },
      {} as ExecutionContext,
      t + 5 * 60_000,
    );
    await partnersJob.run({ ...env, FEATURE_PARTNERS: "on" }, {} as ExecutionContext, t + 60_000);
  });
});
