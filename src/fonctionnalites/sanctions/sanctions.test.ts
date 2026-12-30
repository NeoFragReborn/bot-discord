/**
 * Les sanctions reliées, jouées sur un faux Discord et un faux site : ce qu'une levée retire et ce qu'elle laisse, un
 * bannissement échu quand un autre court encore, les serveurs de plus de mille bannis, et les échecs passagers.
 *
 * Comme avec le vrai, le bot garde en mémoire une copie du membre, que seul un événement de Discord met à jour — après
 * coup, et seulement avec l'intent « membres » (`propager`). Le faux Discord rend les bannis par pages, et répond
 * « inconnu » par une erreur.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Collection, DiscordAPIError, RESTJSONErrorCodes } from 'discord.js';
import { formater, type Valeur } from '../../journal.js';
import type { Evenement, SanctionDiscord } from '../../site.js';
import { siAbsent, tousLesBannis } from '../commun.js';
import type { Contexte } from '../types.js';
import { SanctionsReliees } from './index.js';

const HEURE = 3_600_000;
const MEMBRE = '700';

const refus = (code: number, message: string): DiscordAPIError => new DiscordAPIError({ code, message }, code, code === 50013 ? 403 : 404, 'GET', 'https://discord.test', { files: undefined, body: undefined });

function monde(intentMembres = true) {
    /** L'exclusion de chaque membre du serveur, telle que Discord la connaît. */
    const membres = new Map<string, number | null>([[MEMBRE, null]]);
    const memoire = new Map<string, number | null>();
    const bans = new Map<string, string | null>();
    const sanctions: SanctionDiscord[] = [];
    /** Les muets levés avant leur terme, que le site redonne au démarrage du bot. */
    const leves: SanctionDiscord[] = [];
    const gestes: string[] = [];
    const journal: string[] = [];
    /** Une action de ce nom échoue tant qu'elle y est. */
    const pannes = new Map<string, Error>();

    const panne = (nom: string): void => {
        const erreur = pannes.get(nom);

        if (erreur) {
            throw erreur;
        }
    };

    const ban = (id: string) => ({ user: { id, username: `m${id}` }, reason: bans.get(id) ?? null });

    const guilde = {
        members: {
            me: null,
            fetch: async (o: string | { user: string; force?: boolean }) => {
                const { user, force } = typeof o === 'string' ? { user: o, force: false } : o;

                panne('members.fetch');

                if (!membres.has(user)) {
                    throw refus(RESTJSONErrorCodes.UnknownMember, 'Unknown Member');
                }

                if (force || !memoire.has(user)) {
                    memoire.set(user, membres.get(user) ?? null);
                }

                return {
                    displayName: `m${user}`,
                    communicationDisabledUntilTimestamp: memoire.get(user) ?? null,
                    disableCommunicationUntil: async (jusqua: number | null) => {
                        panne('exclure');
                        gestes.push(jusqua === null ? `libérer ${user}` : `exclure ${user}`);
                        membres.set(user, jusqua);
                    },
                };
            },
        },
        bans: {
            fetch: async (options?: string | { user?: string; limit?: number; after?: string }) => {
                const o = typeof options === 'string' ? { user: options } : options;

                panne('bans.fetch');

                if (o?.user) {
                    if (!bans.has(o.user)) {
                        throw refus(RESTJSONErrorCodes.UnknownBan, 'Unknown Ban');
                    }

                    return ban(o.user);
                }

                const page = o as { limit?: number; after?: string } | undefined;
                const ids = [...bans.keys()].filter((id) => BigInt(id) > BigInt(page?.after ?? 0)).sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1)).slice(0, page?.limit ?? 1_000);

                gestes.push('page');

                return new Collection(ids.map((id) => [id, ban(id)]));
            },
            create: async (id: string, o: { reason: string }) => {
                panne('bannir');
                gestes.push(`bannir ${id}`);
                bans.set(id, o.reason);
            },
            remove: async (id: string) => {
                panne(`débannir ${id}`);

                if (!bans.delete(id)) {
                    throw refus(RESTJSONErrorCodes.UnknownBan, 'Unknown Ban');
                }

                gestes.push(`débannir ${id}`);
            },
        },
    };

    const noter = (m: string, ...a: Valeur[]) => journal.push(formater(m, a));
    const ctx = {
        client: { on: () => undefined, off: () => undefined, user: { id: 'bot' } },
        guilde,
        site: {
            sanctions: async () => {
                panne('site');

                return [...sanctions];
            },
            mutesLeves: async () => [...leves],
        },
        journal: { info: noter, warn: noter, error: noter },
        intents: { members: intentMembres, content: true },
        reglages: { site_vers_discord: true, discord_vers_site: false },
    } as unknown as Contexte;

    const poser = (sanction_id: number, type: SanctionDiscord['type'], fin: number | null, origine: SanctionDiscord['origine'] = 'site', discord_id = MEMBRE): SanctionDiscord => {
        const s: SanctionDiscord = { sanction_id, user_id: 1, discord_id, type, expires_at: fin === null ? null : Math.floor((Date.now() + fin) / 1_000), origine };

        sanctions.push(s);

        return s;
    };

    /** La sanction n'est plus en cours sur le site (levée, ou échue). */
    const finir = (s: SanctionDiscord): void => void sanctions.splice(sanctions.indexOf(s), 1);
    const evenement = (type: 'created' | 'revoked', s: SanctionDiscord): Evenement => ({ id: 1, type: `discord.sanction.${type}`, data: { ...s }, source: null, created_at: 0 }) as unknown as Evenement;

    /** Les événements de Discord arrivent : la mémoire du bot rejoint le serveur. */
    const propager = (): void => {
        if (intentMembres) {
            for (const id of memoire.keys()) {
                memoire.set(id, membres.get(id) ?? null);
            }
        }
    };

    return { ctx, membres, leves, propager, bans, gestes, journal, pannes, poser, finir, evenement, bot: new SanctionsReliees() };
}

/** Pose la sanction sur le site et passe l'événement au bot. */
async function prononcer(m: ReturnType<typeof monde>, ...args: Parameters<ReturnType<typeof monde>['poser']>): Promise<SanctionDiscord> {
    const s = m.poser(...args);

    await m.bot.surEvenement(m.ctx, m.evenement('created', s));
    m.propager();

    return s;
}

async function lever(m: ReturnType<typeof monde>, s: SanctionDiscord): Promise<void> {
    m.finir(s);
    await m.bot.surEvenement(m.ctx, m.evenement('revoked', s));
    m.propager();
}

test('un muet posé puis levé sur le site exclut puis libère, avec ou sans l’intent « membres »', async () => {
    for (const intentMembres of [true, false]) {
        const m = monde(intentMembres);
        const s = await prononcer(m, 1, 'mute', HEURE);

        assert.equal(m.membres.get(MEMBRE), (s.expires_at ?? 0) * 1_000);

        await lever(m, s);
        assert.equal(m.membres.get(MEMBRE), null);
    }
});

test('un muet sans fin se lève aussi : le bot reconnaît l’exclusion qu’il a plafonnée', async () => {
    const m = monde();
    const s = await prononcer(m, 1, 'mute', null);

    assert.ok(m.membres.get(MEMBRE));
    await lever(m, s);
    assert.equal(m.membres.get(MEMBRE), null);
});

test('la levée d’un muet laisse l’exclusion qu’un modérateur a posée entre-temps', async () => {
    for (const intentMembres of [true, false]) {
        const m = monde(intentMembres);
        const s = await prononcer(m, 1, 'mute', HEURE);
        const duModerateur = Date.now() + 7 * 24 * HEURE + 1_234_567;

        m.membres.set(MEMBRE, duModerateur);
        m.propager();
        await lever(m, s);

        assert.equal(m.membres.get(MEMBRE), duModerateur);
        assert.ok(m.journal.at(-1)?.includes('reste en place'));
    }
});

test('de deux muets, la levée du plus long rend l’échéance de l’autre, qui se lève ensuite', async () => {
    const m = monde();
    const court = await prononcer(m, 1, 'mute', HEURE);
    const long = await prononcer(m, 2, 'mute', 5 * 24 * HEURE);

    assert.equal(m.membres.get(MEMBRE), (long.expires_at ?? 0) * 1_000);
    await lever(m, long);
    assert.equal(m.membres.get(MEMBRE), (court.expires_at ?? 0) * 1_000);
    await lever(m, court);
    assert.equal(m.membres.get(MEMBRE), null);
});

test('la resynchronisation applique le plus long de deux muets, dans un ordre comme dans l’autre', async () => {
    for (const durees of [[HEURE, 30 * HEURE], [30 * HEURE, HEURE]]) {
        const m = monde();
        const posees = durees.map((d, i) => m.poser(i + 1, 'mute', d));

        await m.bot.resynchroniser(m.ctx);
        assert.equal(m.membres.get(MEMBRE), Math.max(...posees.map((s) => s.expires_at ?? 0)) * 1_000);
    }
});

test('sans l’intent « membres », un muet déjà appliqué n’est pas reposé à chaque passage', async () => {
    const m = monde(false);

    m.poser(1, 'mute', HEURE);
    await m.bot.resynchroniser(m.ctx);
    await m.bot.resynchroniser(m.ctx);

    assert.equal(m.gestes.filter((g) => g === `exclure ${MEMBRE}`).length, 1);
});

test('un bannissement temporaire échu ne débannit pas un membre banni définitivement', async () => {
    const m = monde();
    const temporaire = await prononcer(m, 1, 'ban_temp', HEURE);
    const definitif = await prononcer(m, 2, 'ban_perm', null);

    m.finir(temporaire);
    await m.bot.resynchroniser(m.ctx);
    assert.ok(m.bans.has(MEMBRE));
    assert.ok(!m.gestes.includes(`débannir ${MEMBRE}`), 'pas même un instant');

    await lever(m, definitif);
    assert.ok(!m.bans.has(MEMBRE), 'la levée du dernier le débannit, quelle que soit la marque');
});

test('un bannissement venu de Discord, levé sur le site, passe au bannissement du site qui court encore', async () => {
    const m = monde();
    const venu = m.poser(1, 'ban_perm', null, 'discord');

    m.bans.set(MEMBRE, 'Spam répété');

    const duSite = await prononcer(m, 2, 'ban_temp', HEURE);

    await lever(m, venu);
    assert.ok(m.bans.get(MEMBRE)?.startsWith('NeoFrag #2 '));

    m.finir(duSite);
    await m.bot.resynchroniser(m.ctx);
    assert.ok(!m.bans.has(MEMBRE), 'à son échéance, le bot sait le lever');
});

test('la levée d’une sanction du site laisse le bannissement posé par un modérateur', async () => {
    const m = monde();

    m.bans.set(MEMBRE, 'Spam répété');

    const s = await prononcer(m, 1, 'ban_perm', null);

    await lever(m, s);
    await m.bot.resynchroniser(m.ctx);
    assert.equal(m.bans.get(MEMBRE), 'Spam répété');
});

test('un banni échu au-delà des mille premiers est débanni', async () => {
    const m = monde();

    for (let i = 1; i <= 2_500; i++) {
        m.bans.set(String(10_000 + i), i === 2_500 ? 'NeoFrag #7 — sanction du site' : null);
    }

    await m.bot.resynchroniser(m.ctx);

    assert.ok(!m.bans.has('12500'));
    assert.equal(m.bans.size, 2_499, 'les autres restent');
    assert.equal(m.gestes.filter((g) => g === 'page').length, 3);
});

test('exactement mille bannis : la page suivante, vide, termine la lecture', async () => {
    const m = monde();

    for (let i = 1; i <= 1_000; i++) {
        m.bans.set(String(i), null);
    }

    assert.equal((await tousLesBannis(m.ctx.guilde)).length, 1_000);
    assert.equal(m.gestes.length, 2);
});

test('un banni qui résiste ne retient pas les suivants', async () => {
    const m = monde();

    m.bans.set('1', 'NeoFrag #1 — sanction du site');
    m.bans.set('2', 'NeoFrag #2 — sanction du site');
    m.pannes.set('débannir 1', refus(50013, 'Missing Permissions'));
    await m.bot.resynchroniser(m.ctx);

    assert.deepEqual([...m.bans.keys()], ['1']);
});

test('les bannis illisibles n’empêchent pas d’appliquer les muets', async () => {
    const m = monde();

    m.poser(1, 'mute', HEURE);
    m.pannes.set('bans.fetch', refus(50013, 'Missing Permissions'));
    await m.bot.resynchroniser(m.ctx);

    assert.ok(m.membres.get(MEMBRE));
});

test('une levée que Discord ou le site font échouer se dit telle quelle, et se refait au passage suivant', async () => {
    for (const panne of ['members.fetch', 'exclure', 'site']) {
        const m = monde();
        const s = await prononcer(m, 1, 'mute', HEURE);

        m.pannes.set(panne, new Error('panne passagère'));
        await lever(m, s);
        assert.ok(m.membres.get(MEMBRE), panne);
        assert.ok(m.journal.at(-1)?.includes('la levée de la sanction n° 1'), panne);
        assert.ok(!m.journal.some((l) => l.includes('ne peut pas être sanctionné')), panne);

        m.pannes.clear();
        await m.bot.resynchroniser(m.ctx);
        assert.equal(m.membres.get(MEMBRE), null, panne);

        const gestes = m.gestes.length;

        await m.bot.resynchroniser(m.ctx);
        assert.deepEqual(m.gestes.slice(gestes), ['page'], 'une fois faite, elle ne se rejoue plus');
    }
});

test('un membre parti du serveur : la levée n’a rien à faire, et ne se retente pas', async () => {
    const m = monde();
    const s = m.poser(1, 'mute', HEURE);

    m.membres.clear();
    await lever(m, s);
    assert.deepEqual(m.journal, []);
});

test('seule la réponse « inconnu » de Discord vaut une absence', () => {
    assert.equal(siAbsent(refus(RESTJSONErrorCodes.UnknownBan, 'Unknown Ban')), null);
    assert.throws(() => siAbsent(refus(50013, 'Missing Permissions')));
    assert.throws(() => siAbsent(new Error('réseau')));
});

test('une levée que Discord a refusée se rattrape après un redémarrage du bot, une seule fois', async () => {
    const m = monde();
    const s = await prononcer(m, 1, 'mute', HEURE);

    m.pannes.set('exclure', refus(50013, 'Missing Permissions'));
    await lever(m, s);
    assert.notEqual(m.membres.get(MEMBRE), null);

    m.pannes.clear();
    m.leves.push(s);

    const relance = new SanctionsReliees();

    await relance.resynchroniser(m.ctx);
    assert.equal(m.membres.get(MEMBRE), null);

    // Exclu depuis par un modérateur : la levée d'hier n'y touche plus.
    m.membres.set(MEMBRE, Date.now() + 2 * HEURE);
    m.propager();
    await relance.resynchroniser(m.ctx);
    await new SanctionsReliees().resynchroniser(m.ctx);
    assert.notEqual(m.membres.get(MEMBRE), null);
});
