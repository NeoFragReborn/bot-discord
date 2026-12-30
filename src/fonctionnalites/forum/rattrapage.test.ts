/**
 * Le rattrapage du forum, joué sur un faux Discord et un faux site : un fil où l'on a écrit plus de cent messages
 * pendant un arrêt du bot, un salon de plus de cinquante fils actifs, et un fil illisible parmi d'autres.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Collection } from 'discord.js';
import { formater, type Valeur } from '../../journal.js';
import { ErreurSite } from '../../site.js';
import type { Contexte } from '../types.js';
import { SynchroForum } from './index.js';

interface FauxMessage { id: string; createdTimestamp: number }

/** `fils` : le nombre de messages de chaque fil ; `connus` : combien des plus anciens le site a déjà. */
function monde(fils: { messages: number; connus: number; panne?: boolean; archive?: boolean }[]) {
    const journal: string[] = [];
    const liens = new Map<string, number>();
    const publies: string[] = [];
    let lectures = 0;
    let siteEnPanne = false;

    const tous = fils.map((f, n) => {
        const id = String((n + 1) * 1_000_000);
        const messages: FauxMessage[] = Array.from({ length: f.messages }, (_, i) => ({
            id: String((n + 1) * 1_000_000 + i), createdTimestamp: i, author: { id: '9', bot: false, username: 'ana', globalName: null, displayAvatarURL: () => '' }, member: null, webhookId: null, system: false, reference: null,
            content: `message ${i}`, cleanContent: `message ${i}`, attachments: new Collection(), stickers: new Collection(), embeds: [], mentions: { users: new Collection(), roles: new Collection(), channels: new Collection() }, guild: null,
        }));

        liens.set(id, n + 1);
        messages.slice(0, f.connus).forEach((m, i) => liens.set(m.id, i + 1));

        return {
            id, name: `fil ${n + 1}`, parentId: '100', archive: f.archive === true,
            messages: {
                fetch: async ({ limit, before }: { limit: number; before?: string }) => {
                    lectures++;

                    if (f.panne) {
                        throw new Error('Missing Access');
                    }

                    const avant = messages.filter((m) => !before || BigInt(m.id) < BigInt(before)).reverse().slice(0, limit);

                    return new Collection(avant.map((m) => [m.id, m]));
                },
            },
        };
    });

    const deCeType = (archive: boolean) => new Collection(tous.filter((f) => f.archive === archive).map((f) => [f.id, f]));
    const canal = { id: '100', name: 'forum', type: 15, permissionsFor: () => ({ has: () => true }), threads: { fetchArchived: async () => ({ threads: deCeType(true) }) } };
    const noter = (m: string, ...a: Valeur[]) => journal.push(formater(m, a));
    const ctx = {
        client: { on: () => undefined, off: () => undefined, user: { id: 'bot' } },
        guilde: { id: '1', members: { me: null }, channels: { cache: new Map([['100', canal]]), fetchActiveThreads: async () => ({ threads: deCeType(false) }) } },
        site: {
            liensConnus: async (_type: string, ids: readonly string[]) => new Map(ids.flatMap((id) => (liens.has(id) ? [[id, liens.get(id) ?? 0] as const] : []))),
            lien: async (_type: string, cote: { discordId: string }) => (liens.has(cote.discordId) ? { site_id: liens.get(cote.discordId), discord_id: cote.discordId } : null),
            repondre: async (_sujet: number, contenu: string) => {
                if (siteEnPanne) {
                    throw new ErreurSite(0, 'unreachable', 'site injoignable');
                }

                publies.push(contenu);

                return { id: 10_000 + publies.length };
            },
            lier: async (_type: string, siteId: number, discordId: string) => void liens.set(discordId, siteId),
        },
        journal: { info: noter, warn: noter, error: noter },
        config: { channels: [{ forum_id: 1, channel_id: '100', mode: 'all', emoji: '' }], roles: [], tags: [], api_token_id: null },
        intents: { members: true, content: true },
        reglages: { rattrapage: true, droits: false },
    } as unknown as Contexte;

    return { ctx, journal, publies, lectures: () => lectures, couperLeSite: () => { siteEnPanne = true; }, bot: new SynchroForum() };
}

test('plus de cent messages manqués dans un fil : tous passent, dans l’ordre', async () => {
    const m = monde([{ messages: 260, connus: 20 }]);

    await m.bot.resynchroniser(m.ctx);

    assert.equal(m.publies.length, 240);
    assert.ok(m.publies[0]?.includes('message 20'));
    assert.ok(m.publies.at(-1)?.includes('message 259'));
});

test('un long fil déjà recopié ne se lit que sur une page', async () => {
    const m = monde([{ messages: 450, connus: 450 }]);

    await m.bot.resynchroniser(m.ctx);

    assert.equal(m.lectures(), 1);
    assert.deepEqual(m.publies, []);
});

test('au-delà de cinq cents messages, la lecture s’arrête et le journal le dit ; à cinq cents, non', async () => {
    const trop = monde([{ messages: 501, connus: 0 }]);
    const juste = monde([{ messages: 500, connus: 0 }]);

    await trop.bot.resynchroniser(trop.ctx);
    await juste.bot.resynchroniser(juste.ctx);

    assert.equal(trop.publies.length, 500);
    assert.ok(trop.journal.some((l) => l.includes('trop long')));
    assert.ok(!juste.journal.some((l) => l.includes('trop long')));
});

test('tous les fils actifs sont rattrapés, au-delà de cinquante, et les archivés avec eux', async () => {
    const m = monde([...Array.from({ length: 60 }, () => ({ messages: 2, connus: 1 })), { messages: 2, connus: 1, archive: true }]);

    await m.bot.resynchroniser(m.ctx);

    assert.equal(m.publies.length, 61);
});

test('un fil illisible ne retient pas les suivants ; le site injoignable arrête tout', async () => {
    const m = monde([{ messages: 2, connus: 1, panne: true }, { messages: 2, connus: 1 }]);

    await m.bot.resynchroniser(m.ctx);
    assert.equal(m.publies.length, 1);
    assert.ok(m.journal.includes('Forum : Missing Access'));

    const coupe = monde([{ messages: 2, connus: 1 }, { messages: 2, connus: 1 }]);

    coupe.couperLeSite();
    await assert.rejects(coupe.bot.resynchroniser(coupe.ctx), ErreurSite);
    assert.equal(coupe.lectures(), 1);
});
