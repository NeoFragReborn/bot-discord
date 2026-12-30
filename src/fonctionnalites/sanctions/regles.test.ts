import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EXCLUSION_MAX_MS, PAS_PLAFOND_MS, application, exclusionAPoser, leveeDuBan, leveeDuMuet, muetsAAppliquer, raisonDuBan, sanctionDuBan, versLeSite, type SanctionSituee } from './regles.js';

const maintenant = Date.UTC(2026, 9, 16, 12);
const dans = (jours: number): number => Math.round((maintenant + jours * 86_400_000) / 1_000);

test('un muet devient une exclusion temporaire, jusqu’à son échéance', () => {
    assert.deepEqual(application({ sanction_id: 1, type: 'mute', expires_at: dans(3) }, maintenant), { faire: 'exclure', jusqua: dans(3) * 1_000 });
});

test('un muet de plus de 28 jours, ou sans fin, s’exclut 28 jours (et se renouvellera)', () => {
    assert.deepEqual(application({ sanction_id: 1, type: 'mute', expires_at: dans(90) }, maintenant), { faire: 'exclure', jusqua: maintenant + EXCLUSION_MAX_MS });
    assert.deepEqual(application({ sanction_id: 1, type: 'mute', expires_at: null }, maintenant), { faire: 'exclure', jusqua: maintenant + EXCLUSION_MAX_MS });
});

test('les bannissements, temporaire ou définitif, bannissent ; une sanction échue ne fait rien', () => {
    assert.deepEqual(application({ sanction_id: 1, type: 'ban_temp', expires_at: dans(7) }, maintenant), { faire: 'bannir' });
    assert.deepEqual(application({ sanction_id: 1, type: 'ban_perm', expires_at: null }, maintenant), { faire: 'bannir' });
    assert.deepEqual(application({ sanction_id: 1, type: 'ban_temp', expires_at: dans(-1) }, maintenant), { faire: 'rien' });
});

test('l’exclusion se pose quand il n’y en a pas, se renouvelle à moins de deux jours, ne se rogne jamais', () => {
    const voulue = maintenant + 20 * 86_400_000;

    assert.equal(exclusionAPoser(null, voulue, maintenant), true);
    assert.equal(exclusionAPoser(maintenant - 1, voulue, maintenant), true, 'une exclusion finie');
    assert.equal(exclusionAPoser(maintenant + 86_400_000, voulue, maintenant), true, 'finit demain, il en faut vingt jours');
    assert.equal(exclusionAPoser(maintenant + 10 * 86_400_000, voulue, maintenant), false, 'encore dix jours : on attend');
    assert.equal(exclusionAPoser(maintenant + 25 * 86_400_000, voulue, maintenant), false, 'posée plus longue par quelqu’un : on n’y touche pas');
});

test('un bannissement du bot porte le numéro de sa sanction, et seul celui-là se relit', () => {
    assert.equal(sanctionDuBan(raisonDuBan(42, 'spam')), 42);
    assert.equal(sanctionDuBan('Spam répété'), null, 'un bannissement posé par un humain');
    assert.equal(sanctionDuBan(null), null);
    assert.equal(sanctionDuBan('Voir NeoFrag #12'), null, 'la marque est en tête, pas n’importe où');
    assert.ok(raisonDuBan(1, 'x'.repeat(900)).length <= 512, 'Discord plafonne la raison à 512 caractères');
});

test('de Discord vers le site : ce que fait le bot ne revient jamais', () => {
    assert.deepEqual(versLeSite({ action: 'ban', executeur: '9', bot: '9' }, maintenant), { faire: 'rien' });
});

test('de Discord vers le site : un ban devient définitif, une exclusion un muet de même durée', () => {
    assert.deepEqual(versLeSite({ action: 'ban', executeur: '7', bot: '9' }, maintenant), { faire: 'sanctionner', type: 'ban_perm', duree: null });
    assert.deepEqual(versLeSite({ action: 'timeout', executeur: '7', bot: '9', jusqua: maintenant + 3_600_000 }, maintenant), { faire: 'sanctionner', type: 'mute', duree: 3_600 });
});

test('de Discord vers le site : débannir et retirer l’exclusion lèvent', () => {
    assert.deepEqual(versLeSite({ action: 'unban', executeur: '7', bot: '9' }, maintenant), { faire: 'lever', type: 'ban_perm' });
    assert.deepEqual(versLeSite({ action: 'timeout', executeur: '7', bot: '9', jusqua: null }, maintenant), { faire: 'lever', type: 'mute' });
});

const sanction = (sanction_id: number, type: SanctionSituee['type'], expires_at: number | null, origine: SanctionSituee['origine'] = 'site'): SanctionSituee => ({ sanction_id, type, expires_at, origine });
const HEURE = 3_600_000;
const JOUR = 24 * HEURE;

test('un muet de plus de 28 jours pose une heure pile, jamais au-delà de ce que Discord permet', () => {
    const aLaMilliseconde = maintenant + 17 * 60_000 + 3_456;
    const voulu = application(sanction(1, 'mute', null), aLaMilliseconde);

    assert.ok(voulu.faire === 'exclure');
    assert.equal(voulu.jusqua % PAS_PLAFOND_MS, 0);
    assert.ok(voulu.jusqua <= aLaMilliseconde + EXCLUSION_MAX_MS && voulu.jusqua > aLaMilliseconde + EXCLUSION_MAX_MS - PAS_PLAFOND_MS);
    assert.deepEqual(leveeDuMuet(sanction(1, 'mute', null), voulu.jusqua, [], aLaMilliseconde + 5 * JOUR), { faire: 'retirer' }, 'reconnue des jours après');
});

test('un muet levé retire l’exclusion qui a son échéance', () => {
    assert.deepEqual(leveeDuMuet(sanction(1, 'mute', dans(3)), dans(3) * 1_000, [], maintenant), { faire: 'retirer' });
    assert.deepEqual(leveeDuMuet(sanction(1, 'mute', dans(3)), null, [], maintenant), { faire: 'rien' });
    assert.deepEqual(leveeDuMuet(sanction(1, 'mute', dans(3)), maintenant - 1, [], maintenant), { faire: 'rien' }, 'déjà finie');
});

test('l’exclusion d’un modérateur reste, plus longue ou plus courte que le muet levé', () => {
    const duModerateur = maintenant + 7 * JOUR + 12_345;

    assert.deepEqual(leveeDuMuet(sanction(1, 'mute', dans(1)), duModerateur, [], maintenant), { faire: 'laisser' });
    assert.deepEqual(leveeDuMuet(sanction(1, 'mute', dans(20)), duModerateur, [], maintenant), { faire: 'laisser' });
    assert.deepEqual(leveeDuMuet(sanction(1, 'mute', null), duModerateur, [], maintenant), { faire: 'laisser' });
});

test('un autre muet qui court encore donne son échéance à l’exclusion ; un bannissement, non', () => {
    const leve = sanction(1, 'mute', dans(10));

    assert.deepEqual(leveeDuMuet(leve, dans(10) * 1_000, [sanction(2, 'mute', dans(1)), sanction(3, 'mute', dans(4))], maintenant), { faire: 'remplacer', par: 3, jusqua: dans(4) * 1_000 });
    assert.deepEqual(leveeDuMuet(leve, dans(10) * 1_000, [sanction(2, 'ban_perm', null)], maintenant), { faire: 'retirer' });
    assert.deepEqual(leveeDuMuet(leve, dans(10) * 1_000, [sanction(2, 'mute', dans(-1))], maintenant), { faire: 'retirer' }, 'échu entre-temps');
});

test('une exclusion venue de Discord se reconnaît à quelques secondes près', () => {
    assert.deepEqual(leveeDuMuet(sanction(1, 'mute', dans(2), 'discord'), dans(2) * 1_000 - 2_345, [], maintenant), { faire: 'retirer' });
    assert.deepEqual(leveeDuMuet(sanction(1, 'mute', dans(2), 'discord'), dans(2) * 1_000 + HEURE, [], maintenant), { faire: 'laisser' });
});

test('de plusieurs muets d’un membre, seul le plus long s’applique', () => {
    const de = (discord_id: string, s: SanctionSituee) => ({ ...s, discord_id });
    const retenus = muetsAAppliquer([de('7', sanction(1, 'mute', dans(9))), de('7', sanction(2, 'mute', dans(1))), de('8', sanction(3, 'mute', dans(1))), de('8', sanction(4, 'mute', null)), de('9', sanction(5, 'ban_perm', null))]);

    assert.deepEqual(retenus.map((s) => s.sanction_id), [1, 4]);
});

test('un bannissement du bot tient tant qu’un autre bannissement du site court', () => {
    const leve = sanction(1, 'ban_temp', dans(3));

    assert.deepEqual(leveeDuBan(leve, 1, []), { faire: 'retirer' });
    assert.deepEqual(leveeDuBan(leve, 1, [sanction(2, 'mute', null)]), { faire: 'retirer' }, 'un muet ne bannit pas');
    assert.deepEqual(leveeDuBan(leve, 1, [sanction(2, 'ban_perm', null)]), { faire: 'laisser' });
    assert.deepEqual(leveeDuBan(sanction(2, 'ban_perm', null), 1, []), { faire: 'retirer' }, 'posé pour une sanction finie depuis');
});

test('un bannissement posé par un humain ne tombe que si le site l’a reçu de Discord', () => {
    const venu = sanction(1, 'ban_perm', null, 'discord');

    assert.deepEqual(leveeDuBan(sanction(1, 'ban_perm', null), null, []), { faire: 'laisser' });
    assert.deepEqual(leveeDuBan(venu, null, []), { faire: 'retirer' });
    assert.deepEqual(leveeDuBan(venu, null, [sanction(2, 'ban_perm', null, 'discord')]), { faire: 'laisser' });
    assert.deepEqual(leveeDuBan(venu, null, [sanction(2, 'ban_temp', dans(3))]), { faire: 'reprendre', par: 2 });
});
