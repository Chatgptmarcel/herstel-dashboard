/* Dagbedragen voor de agenda. Alleen het geladen privéprofiel levert loon en contract.
   Alle bedragen in de uitkomst zijn centen. De bestaande loonkaart en het archief
   blijven zelfstandig rekenen met hun eigen gevalideerde loonbasis. */
(function (root) {
    'use strict';
    const R = root.Inkomensraming;
    const amsterdam = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Amsterdam' });
    const dag = ms => amsterdam.format(ms);
    const cent = n => Math.round((n + 1e-9) * 100);
    const som = (lijst, getal) => lijst.reduce((s, d) => s + getal(d), 0);
    const posten = {
        basis: 'Basisloon incl. Schipholtoeslag', nacht: 'Nacht', avond: 'Avond',
        weekend: 'Weekend / oudejaarsavond', vroeg: 'Vroege opkomst',
        feest: 'Feestdag', verschuiving: 'Verschuiving', overwerk: 'Overwerk',
    };
    const inhoudingen = {
        pensioen: 'Pensioen', paww: 'PAWW', fba: 'FBA', sociaalFonds: 'Sociaal Fonds',
        loonheffing: 'Loonheffing na korting', whk: 'Whk',
    };
    // Cao PB art. 40-48 en 98, bijlage 4. Week 53 is een losse loonweek.
    const extraWeek = { jaar: 2026, nr: 14, start: '2026-12-28', einde: '2027-01-03' };
    const feest2027 = ['01-01','03-28','03-29','04-27','05-06','05-16','05-17','12-25','12-26'].map(d => '2027-' + d);
    function tijdvak(datum) {
        if (datum >= extraWeek.start && datum <= extraWeek.einde) return extraWeek;
        const jaar = Number(datum.slice(0, 4));
        const start = R.periode(jaar, 1).start;
        const nr = 1 + Math.floor((Date.parse(datum) - Date.parse(start)) / (28 * 86400000));
        const p = R.periode(jaar, nr);
        if (jaar === 2026 && nr === 13) p.einde = '2026-12-27';
        return p;
    }
    function basis(p, profiel, tabellen) {
        if (!profiel || !profiel.geldigVanaf || !profiel.geldigTot || p.start < profiel.geldigVanaf ||
            ![profiel.uurloon, profiel.contractUren, profiel.pensioenPerUur, profiel.paww, profiel.fba,
                profiel.sociaalFonds, profiel.whk, profiel.pauzeNaMinuten, profiel.pauzeMinuten,
                profiel.reiskostenPerDag].every(v => Number.isFinite(v) && v >= 0) || !profiel.uurloon) return null;
        const week = p.nr === 14;
        const nieuw = p.jaar === 2027;
        const projectie = p.einde > profiel.geldigTot;
        if (p.jaar < 2026 || p.einde > '2027-12-31' ||
            (projectie && (profiel.geldigTot !== '2026-12-27' || (!week && !nieuw)))) return null;
        const tabel = week ? tabellen.week : nieuw ? tabellen.vierWeken : tabellen.vierWeken2026;
        if (!tabel?.length) return null;
        const tarief = { ...profiel, feestdagen: [...new Set([...(profiel.feestdagen || []), ...feest2027])] };
        if (nieuw && projectie) {
            // De schaal stijgt 3,4%. De objecttoeslag wordt afzonderlijk geïndexeerd.
            tarief.uurloon = (cent((profiel.uurloon - 2.50) * 1.034) + 259) / 100;
            tarief.reiskostenPerDag = cent(profiel.reiskostenPerDag / .23 * .25) / 100;
        }
        return { tarief, tabel, week, projectie, maaltijd: nieuw ? 1272 : 1230 };
    }
    function handmatig(invoer) {
        const extra = [];
        for (const [datum, regels] of Object.entries(invoer || {})) {
            for (const s of regels) {
                if (s.isNote || s.isG4SShift || s.isVakantie || s.hidden || !s.startTime || !s.endTime) continue;
                const start = new Date(datum + 'T' + s.startTime), end = new Date(datum + 'T' + s.endTime);
                if (!Number.isFinite(+start + +end) || +start === +end) continue;
                if (end < start) end.setDate(end.getDate() + 1);
                extra.push({ ...s, start, end, uid: 'hand-' + datum + '-' + s.id });
            }
        }
        return extra;
    }
    // Verdeel elke loonpost naar rato. Rond de cumulatieve som af zodat er
    // over de hele loonperiode geen centen verdwijnen of bijkomen.
    function verdeel(rijen, sleutel, totaal, gewicht) {
        const alle = som(rijen, gewicht);
        let deel = 0, eerder = 0;
        for (const rij of rijen) {
            deel += gewicht(rij);
            const totNu = alle ? Math.round(totaal * deel / alle) : 0;
            rij[sleutel] = totNu - eerder;
            eerder = totNu;
        }
    }
    function rekenPeriode(groep, profiel, tabellen, uit) {
        const { p, diensten, verlof, onzeker } = groep;
        const waarden = basis(p, profiel, tabellen);
        const fout = reden => { for (const d of diensten) uit[dag(d.start)] = { reden }; };
        if (!waarden) return fout('Voor deze datum ontbreekt de loonbasis of de belastingtabel.');
        const { tarief, tabel, week, projectie, maaltijd } = waarden;
        const dagen = new Map();
        let gewerkt = 0;
        for (const d of diensten) {
            const datum = dag(d.start);
            if (dag(d.eind - 1) > p.einde || d.eind - d.start > 86400000) {
                uit[datum] = { reden: 'Deze dienst loopt over de loongrens of duurt langer dan een dag.' };
                continue;
            }
            const r = R.berekenDienst(d, p, tarief, new Date(0));
            if (!(r.uren > 0) || !Number.isFinite(r.bruto)) continue;
            if (!dagen.has(datum)) dagen.set(datum, {
                datum, tijden: [], uren: 0, pauze: 0, maaltijd: 0, bron: {}, uurloon: tarief.uurloon,
                p, projectie, week, reiskosten: cent(tarief.reiskostenPerDag),
            });
            const rij = dagen.get(datum);
            rij.tijden.push(r.begin + '–' + r.eind);
            rij.uren += r.uren;
            rij.pauze += r.pauze;
            // Twee aangesloten blokken zijn al samengevoegd. Exact 19.00 telt niet.
            if (r.begin < '13:00' && (r.eind > '19:00' || dag(d.eind) > datum)) rij.maaltijd += maaltijd;
            const overuren = Math.max(0, gewerkt + r.uren - 152) - Math.max(0, gewerkt - 152);
            gewerkt += r.uren;
            const bruto = { basis: r.basis, ...r.posten, overwerk: overuren * .50 * tarief.uurloon };
            for (const k of Object.keys(posten)) rij.bron[k] = (rij.bron[k] || 0) + bruto[k];
        }
        const werk = [...dagen.values()];
        if (!werk.length) return;
        for (const k of Object.keys(posten)) verdeel(werk, k, cent(som(werk, d => d.bron[k])), d => d.bron[k]);
        for (const d of werk) d.bruto = som(Object.keys(posten), k => d[k]);
        // Verlof en nog niet ingeroosterde contracturen bepalen mede de tabelregel.
        // Ze krijgen een eigen aandeel in de inhoudingen, zonder dagbedrag of reis.
        const v = tarief.verlofRaming;
        const betaaldeDagen = verlof.filter(d => !dagen.has(d) && v && d >= v.geldigVanaf &&
            v.contractUren === tarief.contractUren && v.minutenPerDag > 0 && v.minutenPerDag <= 1440 &&
            Number.isFinite(v.ortPerUur) && v.ortPerUur >= 0);
        const verlofUren = betaaldeDagen.length ? betaaldeDagen.length * v.minutenPerDag / 60 : 0;
        const ontbreekt = Math.max(0, (week ? tarief.contractUren / 4 : tarief.contractUren) - gewerkt - verlofUren);
        const rijen = [...werk];
        if (verlofUren) rijen.push({ uren: verlofUren, bruto: cent(verlofUren * tarief.uurloon) + cent(verlofUren * v.ortPerUur) });
        if (ontbreekt > 1e-6) rijen.push({ uren: ontbreekt, bruto: cent(ontbreekt * tarief.uurloon) });
        const bruto = som(rijen, d => d.bruto) / 100;
        const bedragen = R.brutoNetto(bruto, som(rijen, d => d.uren), werk.length, tarief, tabel);
        if (!bedragen || !Number.isFinite(bedragen.netto)) return fout('Geen passende regel in de loonbelastingtabel.');
        verdeel(rijen, 'pensioen', cent(bedragen.pensioen), d => d.uren);
        verdeel(rijen, 'paww', cent(bedragen.paww), d => d.bruto);
        for (const d of rijen) d.grondslag = d.bruto - d.pensioen - d.paww;
        for (const k of ['fba', 'sociaalFonds']) verdeel(rijen, k, cent(bedragen[k]), d => d.grondslag);
        for (const d of rijen) d.fiscaal = d.grondslag - d.fba - d.sociaalFonds;
        for (const k of ['loonheffing', 'whk']) verdeel(rijen, k, cent(bedragen[k]), d => d.fiscaal);
        for (const d of werk) {
            d.nettoLoon = d.fiscaal - d.loonheffing - d.whk;
            d.netto = d.nettoLoon + d.reiskosten;
            d.inclusief = d.netto + d.maaltijd;
            d.ontbreekt = ontbreekt;
            d.onzeker = onzeker || betaaldeDagen.length !== verlof.length;
            d.verlofUren = verlofUren;
            uit[d.datum] = d;
        }
    }
    function bereken({ rooster, overrides, handdiensten, profiel, maand, tabellen }) {
        if (!R) return {};
        const data = R.diensten({ ...rooster, extra: handmatig(handdiensten) }, overrides);
        const groepen = new Map(), uit = {};
        for (const d of data.samen) {
            const p = tijdvak(dag(d.start));
            if (maand && (p.einde.slice(0, 7) < maand || p.start.slice(0, 7) > maand)) continue;
            if (!groepen.has(p.start)) {
                const binnen = d => d >= p.start && d <= p.einde;
                groepen.set(p.start, { p, diensten: [], verlof: [...data.verlof].filter(binnen),
                    onzeker: data.onbekend.some(d => !d.datum || binnen(d.datum)) });
            }
            groepen.get(p.start).diensten.push(d);
        }
        const bronnen = tabellen || { vierWeken2026: root.LOONBELASTING_2026, ...root.DAGLOON_TABELLEN };
        for (const groep of groepen.values()) rekenPeriode(groep, profiel, bronnen, uit);
        return uit;
    }
    // Alleen geverifieerde perioden mogen de raming vervangen. Verlof en
    // nabetalingen horen niet bij de gewerkte dagen van deze loonperiode.
    function uitStroken(perioden, maand) {
        const dagen = {};
        for (const [id, r] of Object.entries(perioden || {})) {
            if (!r || !Array.isArray(r.dagen) || !r.dagen.length || !/^\d{4}-\d\d$/.test(id)) continue;
            const { jaar, nr, werkdagen, verlof, correcties, totaal } = r;
            if (![jaar,nr,werkdagen,verlof,correcties,totaal].every(Number.isSafeInteger) ||
                id !== jaar + '-' + String(nr).padStart(2, '0') ||
                werkdagen + verlof + correcties !== totaal ||
                new Set(r.dagen.map(d => d.datum)).size !== r.dagen.length ||
                som(r.dagen, d => d.inclusief) !== werkdagen) continue;
            const p = R.periode(jaar, nr);
            if (!r.dagen.every(d => d.datum >= p.start && d.datum <= p.einde &&
                /^\d{4}-\d\d-\d\d$/.test(d.datum) && Array.isArray(d.tijden) && d.tijden.length > 0 &&
                d.tijden.every(t => /^\d\d:\d\d–\d\d:\d\d$/.test(t)) &&
                d.uren > 0 && d.uren <= 24 && Number.isFinite(d.uurloon) &&
                [...Object.keys(posten), ...Object.keys(inhoudingen), 'bruto', 'reiskosten', 'maaltijd',
                    'netto', 'nettoLoon', 'inclusief'].every(k => Number.isSafeInteger(d[k]) && d[k] >= 0) &&
                som(Object.keys(posten), k => d[k]) === d.bruto &&
                d.bruto - som(Object.keys(inhoudingen), k => d[k]) === d.nettoLoon &&
                d.nettoLoon + d.reiskosten === d.netto && d.netto + d.maaltijd === d.inclusief)) continue;
            for (const d of r.dagen) {
                if (!maand || d.datum.startsWith(maand)) dagen[d.datum] = {
                    ...d, p, strook: { werkdagen, verlof, correcties, totaal }
                };
            }
        }
        return dagen;
    }

    // De sleutel blijft op het gekoppelde apparaat en gaat nooit in de synchronisatie.
    async function openDagen(pakket) {
        if (!pakket || pakket.v !== 1 || location.protocol !== 'https:') return null;
        const tijdelijk = sessionStorage.getItem('herstel_dagcode_nieuw');
        const vast = localStorage.getItem('herstel_dagcode');
        const bytes = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
        for (const code of new Set([tijdelijk, vast])) {
            if (!code) continue;
            try {
                const sleutel = await crypto.subtle.importKey('raw', bytes(code), 'AES-GCM', false, ['decrypt']);
                const data = await crypto.subtle.decrypt({ name:'AES-GCM', iv:bytes(pakket.iv),
                    additionalData:new TextEncoder().encode('herstel.dagen.v1') }, sleutel, bytes(pakket.data));
                const perioden = JSON.parse(new TextDecoder().decode(data));
                const aantal = Object.keys(uitStroken(perioden)).length;
                if (!aantal) continue;
                if (tijdelijk === code) {
                    localStorage.setItem('herstel_dagcode', code);
                    sessionStorage.removeItem('herstel_dagcode_nieuw');
                }
                return perioden;
            } catch { /* Onbekende koppeling laat de normale ramingen beschikbaar. */ }
        }
        return null;
    }
    const api = { bereken, posten, inhoudingen, uitStroken, openDagen };
    root.Dagloon = api;
    if (typeof module !== 'undefined') module.exports = api;
})(typeof window === 'undefined' ? globalThis : window);
