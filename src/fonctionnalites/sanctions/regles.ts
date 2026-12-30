/**
 * Les règles des sanctions reliées (m03b), sans appel à Discord : ce qu'une sanction du site devient sur Discord, la
 * marque d'un bannissement posé par le bot, et ce qu'une action d'un modérateur sur Discord devient sur le site.
 *
 * Le cadrage (2026-10-16) :
 *  - du site vers Discord, seuls le muet et les bannissements de TOUT le site, effectifs, d'un membre relié ; le bot ne
 *    lève sur Discord que ce qu'il y a posé lui-même ;
 *  - de Discord vers le site, seulement ce que fait un modérateur HUMAIN relié, et le site rejuge tout.
 */

/** Discord n'exclut pas temporairement au-delà de 28 jours : un muet plus long se renouvelle. */
export const EXCLUSION_MAX_MS = 28 * 24 * 3_600 * 1_000;

/** Une exclusion qui finit dans moins de deux jours se renouvelle, pour un muet qui dure plus longtemps. */
export const RENOUVELER_SOUS_MS = 2 * 24 * 3_600 * 1_000;

/**
 * Un muet plus long que ces 28 jours s'exclut jusqu'à une heure pile : Discord ne dit pas qui a posé une exclusion, et
 * cette échéance ronde est ce qui reconnaît celle du bot — celle d'un modérateur tombe à l'instant de son geste.
 */
export const PAS_PLAFOND_MS = 3_600 * 1_000;

/** L'écart admis entre l'échéance envoyée à Discord et celle qu'il rend, s'il l'arrondit. */
const ECART_DISCORD_MS = 1_000;

/** L'écart admis pour une exclusion rapportée de Discord : le site compte sa durée depuis la réception du rapport. */
const ECART_RAPPORTEE_MS = 5 * 60 * 1_000;

/** Ce qu'il faut savoir d'une sanction du site pour l'appliquer. */
export interface SanctionVue {
    sanction_id: number;
    type: 'mute' | 'ban_temp' | 'ban_perm';
    /** Échéance en secondes Unix ; NULL : sans fin. */
    expires_at: number | null;
}

/** Une sanction du site, et d'où elle vient. */
export interface SanctionSituee extends SanctionVue {
    origine: 'site' | 'discord';
}

/** Ce que Discord doit porter pour une sanction, à l'instant `maintenant` (millisecondes). */
export type Application =
    | { faire: 'exclure'; jusqua: number }
    | { faire: 'bannir' }
    | { faire: 'rien' };

export function application(s: SanctionVue, maintenant: number): Application {
    const fin = s.expires_at === null ? null : s.expires_at * 1_000;

    if (fin !== null && fin <= maintenant) {
        return { faire: 'rien' };
    }

    if (s.type === 'mute') {
        return { faire: 'exclure', jusqua: Math.min(fin ?? Infinity, Math.floor((maintenant + EXCLUSION_MAX_MS) / PAS_PLAFOND_MS) * PAS_PLAFOND_MS) };
    }

    return { faire: 'bannir' };
}

/**
 * Faut-il (re)poser l'exclusion ? Quand le membre n'en a pas, ou quand la sienne finit avant ce que la sanction demande
 * et dans moins de deux jours — sans la rogner si quelqu'un l'a déjà posée plus longue.
 */
export function exclusionAPoser(actuelle: number | null, voulue: number, maintenant: number): boolean {
    if (actuelle === null || actuelle <= maintenant) {
        return true;
    }

    return actuelle < voulue && actuelle - maintenant < RENOUVELER_SOUS_MS;
}

/** Le muet qui compte pour chaque membre : celui qui finit le dernier, car Discord n'a qu'une exclusion par membre. */
export function muetsAAppliquer<S extends SanctionVue & { discord_id: string }>(enCours: readonly S[]): S[] {
    const retenus = new Map<string, S>();

    for (const s of enCours) {
        const retenu = retenus.get(s.discord_id);

        if (s.type === 'mute' && (!retenu || (s.expires_at ?? Infinity) > (retenu.expires_at ?? Infinity))) {
            retenus.set(s.discord_id, s);
        }
    }

    return [...retenus.values()];
}

/** L'exclusion en cours est-elle celle de cette sanction ? Elle se reconnaît à son échéance. */
export function exclusionDe(s: SanctionSituee, actuelle: number): boolean {
    const fin = s.expires_at === null ? Infinity : s.expires_at * 1_000;

    if (s.origine === 'discord') {
        return Math.abs(actuelle - fin) <= ECART_RAPPORTEE_MS;
    }

    const depuisLHeure = actuelle % PAS_PLAFOND_MS;
    const heurePile = Math.min(depuisLHeure, PAS_PLAFOND_MS - depuisLHeure) <= ECART_DISCORD_MS;

    return Math.abs(actuelle - fin) <= ECART_DISCORD_MS || (fin > actuelle && heurePile);
}

/** Ce que devient l'exclusion d'un membre quand un de ses muets est levé. */
export type LeveeDuMuet =
    | { faire: 'retirer' }
    | { faire: 'remplacer'; par: number; jusqua: number }
    | { faire: 'laisser' }
    | { faire: 'rien' };

/**
 * Un muet levé ne retire que SON exclusion : celle d'un modérateur reste, plus longue ou plus courte. Si un autre muet
 * du membre court encore, l'exclusion prend l'échéance de celui-là. `autres` : ses autres sanctions en cours sur le site.
 */
export function leveeDuMuet(s: SanctionSituee, actuelle: number | null, autres: readonly SanctionSituee[], maintenant: number): LeveeDuMuet {
    if (actuelle === null || actuelle <= maintenant) {
        return { faire: 'rien' };
    }

    if (!exclusionDe(s, actuelle)) {
        return { faire: 'laisser' };
    }

    let reste: { par: number; jusqua: number } | null = null;

    for (const autre of autres) {
        const voulu = autre.type === 'mute' ? application(autre, maintenant) : null;

        if (voulu?.faire === 'exclure' && (!reste || voulu.jusqua > reste.jusqua)) {
            reste = { par: autre.sanction_id, jusqua: voulu.jusqua };
        }
    }

    return reste ? { faire: 'remplacer', ...reste } : { faire: 'retirer' };
}

/** Ce que devient le bannissement d'un membre quand un des siens est levé sur le site. */
export type LeveeDuBan =
    | { faire: 'retirer' }
    | { faire: 'reprendre'; par: number }
    | { faire: 'laisser' };

/**
 * `marque` : le numéro que porte la raison du bannissement ; `autres` : les autres sanctions du membre en cours sur le
 * site. Un bannissement du bot tient tant que le membre est banni du site, quelle que soit la sanction qui l'a posé.
 */
export function leveeDuBan(s: SanctionSituee, marque: number | null, autres: readonly SanctionSituee[]): LeveeDuBan {
    const bans = autres.filter((a) => a.type !== 'mute');
    const suivant = bans[0];

    if (marque !== null) {
        return { faire: suivant ? 'laisser' : 'retirer' };
    }

    // Posé par un humain : il ne tombe que si c'est lui que le site a reçu, et que rien d'autre venu de Discord ne le tient.
    if (s.origine !== 'discord' || bans.some((a) => a.origine === 'discord')) {
        return { faire: 'laisser' };
    }

    // Un bannissement du site court encore : le bot le reprend à son compte, sinon il ne saurait plus le lever ensuite.
    return suivant ? { faire: 'reprendre', par: suivant.sanction_id } : { faire: 'retirer' };
}

/** La raison d'un bannissement posé par le bot : elle porte le numéro de la sanction, que le bot relit pour le lever. */
export function raisonDuBan(sanctionId: number, texte: string): string {
    return `NeoFrag #${sanctionId} — ${texte}`.slice(0, 512);
}

/** Le numéro de la sanction qu'un bannissement porte, s'il a été posé par le bot ; NULL sinon. */
export function sanctionDuBan(raison: string | null | undefined): number | null {
    const m = /^NeoFrag #(\d+)\b/.exec(raison ?? '');

    return m ? Number(m[1]) : null;
}

/** Ce qu'une action d'un modérateur sur Discord devient sur le site. */
export type VersLeSite =
    | { faire: 'sanctionner'; type: 'mute' | 'ban_perm'; duree: number | null }
    | { faire: 'lever'; type: 'mute' | 'ban_perm' }
    | { faire: 'rien' };

/**
 * Une entrée du journal d'audit de Discord, réduite à ce qui compte : bannir, débannir, poser ou retirer une exclusion.
 * Un bannissement Discord n'a pas de fin : il devient un bannissement définitif. Une exclusion devient un muet de la
 * même durée.
 */
export function versLeSite(e: { action: 'ban' | 'unban' | 'timeout'; executeur: string; bot: string; jusqua?: number | null }, maintenant: number): VersLeSite {
    // Ce que le bot fait lui-même vient du site : le rapporter ferait une boucle.
    if (e.executeur === e.bot) {
        return { faire: 'rien' };
    }

    if (e.action === 'ban') {
        return { faire: 'sanctionner', type: 'ban_perm', duree: null };
    }

    if (e.action === 'unban') {
        return { faire: 'lever', type: 'ban_perm' };
    }

    if (e.jusqua && e.jusqua > maintenant) {
        return { faire: 'sanctionner', type: 'mute', duree: Math.round((e.jusqua - maintenant) / 1_000) };
    }

    return { faire: 'lever', type: 'mute' };
}

/** Les erreurs du site qui disent « pas sûr, rien ne passe » — à noter, sans en faire une panne. */
export const REFUS_ATTENDUS = ['executor_unlinked', 'target_unlinked', 'forbidden', 'refused', 'site_sanction'] as const;
