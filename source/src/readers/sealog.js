'use strict';
/* =====================================================================================
   Biology: Sealog event exports (CSV, or JSON event + aux data) and Darwin Core
   occurrence CSVs. Every record becomes value_type=presence and keeps its source id.
   Position: aux vehicle nav on the event, else the nearest vehicle nav fix within 60 s,
   else "no position". The ship's surface position is never used as a depth.
   ===================================================================================== */
RAW.BIO_VALUES = ['SAMPLE', 'SPECIMEN', 'OBSERVATION', 'BIO', 'ANIMAL', 'CORAL', 'FISH', 'SPONGE', 'TAXON', 'ORGANISM'];
RAW.SEALOG_ALIASES = {
  id: ['id', 'event_id', '_id'], ts: ['ts', 'timestamp', 'time', 'event_time', 'datetime'], value: ['event_value', 'event', 'value', 'event_type'],
  free: ['event_free_text', 'free_text', 'comment'], taxon: ['event_option_taxon', 'taxon', 'event_option_species', 'scientific_name', 'event_option_scientific_name'],
  sample: ['event_option_sample_id', 'sample_id', 'event_option_sample'], comment: ['event_option_event_comment', 'event_comment'],
  vlat: ['vehiclerealtimenavdata_latitude_value', 'vehicle_latitude', 'rov_latitude', /^vehicle.*_latitude(_value)?$/], vlon: ['vehiclerealtimenavdata_longitude_value', 'vehicle_longitude', 'rov_longitude', /^vehicle.*_longitude(_value)?$/],
  vdep: ['vehiclerealtimenavdata_depth_value', 'vehicle_depth', 'rov_depth', /^vehicle.*_depth(_value)?$/],
  slat: ['vesselrealtimenavdata_latitude_value', 'vessel_latitude', 'ship_latitude', /^vessel.*_latitude(_value)?$/], slon: ['vesselrealtimenavdata_longitude_value', 'vessel_longitude', 'ship_longitude', /^vessel.*_longitude(_value)?$/]};
RAW.SEALOG_REQUIRED = ['id', 'ts', 'value'];
RAW.sniffSealogCsv = text => { const h = RAW.csvRows(text.slice(0, 4000))[0] || []; return RAW.col(h, RAW.SEALOG_ALIASES.value) >= 0 && RAW.col(h, RAW.SEALOG_ALIASES.ts) >= 0 && (h.some(x => /event_|realtimenavdata/i.test(x))); };
RAW.sniffSealogJson = text => /^\s*\[\s*\{/.test(text) && /"event_value"|"data_source"\s*:/.test(text.slice(0, 4000));

/* Rows of a Sealog CSV as plain events. mapping: {field: column header} chosen in the report when aliases fail. */
RAW.readSealogCsv = (text, name, msgs, mapping) => {
  const rows = RAW.csvRows(text), h = rows[0], A = RAW.SEALOG_ALIASES, c = {};
  for (const k in A) c[k] = mapping && mapping[k] ? h.indexOf(mapping[k]) : RAW.col(h, A[k]);
  const missing = RAW.SEALOG_REQUIRED.filter(k => c[k] < 0);
  if (missing.length) { msgs.push({level: 'error', text: `Columns not recognised for ${missing.join(', ')}. Choose them below.`}); return {needsMapping: {file: name, missing, headers: h}}; }
  const events = rows.slice(1).filter(r => r.length > 1).map(r => {
    const g = k => c[k] >= 0 ? (r[c[k]] || '').trim() : '';
    return {id: g('id'), ts: parseTime(g('ts')), value: g('value').toUpperCase(), free: g('free'), taxon: g('taxon'), sample: g('sample'), comment: g('comment'),
      vlat: RAW.num(g('vlat')), vlon: RAW.num(g('vlon')), vdep: RAW.num(g('vdep')), slat: RAW.num(g('slat')), slon: RAW.num(g('slon')), file: name};
  });
  return {events};
};
/* Sealog JSON: an event-only export, an aux-data export, or events with aux_data embedded. */
RAW.readSealogJson = (text, name, msgs) => {
  let arr; try { arr = JSON.parse(text); } catch (e) { msgs.push({level: 'error', text: 'Not valid JSON: ' + e.message}); return null; }
  if (!Array.isArray(arr)) { msgs.push({level: 'error', text: 'Expected a list of events.'}); return null; }
  if (arr.length && arr[0].data_source && arr[0].event_id) return {aux: arr};
  const events = arr.map(e => { const o = {}; for (const x of e.event_options || []) o[RAW.norm(x.event_option_name)] = x.event_option_value;
    const ev = {id: e.id || e._id, ts: parseTime(e.ts), value: String(e.event_value || '').toUpperCase(), free: e.event_free_text || '', taxon: o.taxon || o.species || o.scientific_name || '', sample: o.sample_id || '', comment: o.event_comment || '', file: name,
      vlat: NaN, vlon: NaN, vdep: NaN, slat: NaN, slon: NaN};
    if (Array.isArray(e.aux_data)) RAW.applyAux(ev, e.aux_data); return ev; });
  return {events};
};
RAW.applyAux = (ev, auxList) => {
  for (const a of auxList) { const d = {}; for (const x of a.data_array || []) d[RAW.norm(x.data_name)] = RAW.num(x.data_value);
    if (/vehicle|rov|hov|sub/i.test(a.data_source)) { if (Number.isFinite(d.latitude)) { ev.vlat = d.latitude; ev.vlon = d.longitude; } if (Number.isFinite(d.depth)) ev.vdep = d.depth; }
    else if (/vessel|ship/i.test(a.data_source)) { if (Number.isFinite(d.latitude)) { ev.slat = d.latitude; ev.slon = d.longitude; } } }
};
/* Biology or not: by event value, or by a taxon option. overrides: {EVENT_VALUE: 'bio'|'other'} from the report. */
RAW.isBioEvent = (e, overrides) => { const o = overrides && overrides[e.value]; if (o) return o === 'bio'; return RAW.BIO_VALUES.includes(e.value) || !!e.taxon; };
RAW.taxonOf = e => { if (e.taxon) return e.taxon; const m = /^[A-Za-z0-9]+_\d{3,5}_([A-Z][a-z]+(?:[_ ][a-z]+)?)$/.exec(e.sample || ''); return m ? m[1].replace('_', ' ') : ''; };

/* Place each biology event. dives: [{name, pts: [{t, lat, lon, depth}]}] from vehicle nav files. */
RAW.placeEvents = (events, dives) => {
  const fixes = dives.flatMap(d => d.pts.map(p => ({...p, dive: d.name}))).sort((a, b) => a.t - b.t);
  const nearest = t => { if (!fixes.length || !Number.isFinite(t)) return null; let lo = 0, hi = fixes.length - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (fixes[m].t < t) lo = m; else hi = m; }
    const best = Math.abs(fixes[lo].t - t) <= Math.abs(fixes[hi].t - t) ? fixes[lo] : fixes[hi]; return Math.abs(best.t - t) <= 60e3 ? best : null; };
  return events.map(e => {
    const r = {id: e.id, value: e.value, ts: e.ts, taxon: RAW.taxonOf(e), sample: e.sample, file: e.file, note: e.comment || e.free};
    if (Number.isFinite(e.vlat) && Number.isFinite(e.vlon) && Number.isFinite(e.vdep)) Object.assign(r, {lat: e.vlat, lon: e.vlon, depth: e.vdep, posFrom: 'aux nav'});
    else { const f = nearest(e.ts);
      if (f && Number.isFinite(f.depth)) Object.assign(r, {lat: f.lat, lon: f.lon, depth: f.depth, posFrom: 'nav time match', dt: Math.abs(f.t - e.ts) / 1000, dive: f.dive});
      else if (Number.isFinite(e.vlat) || Number.isFinite(e.slat)) Object.assign(r, {lat: Number.isFinite(e.vlat) ? e.vlat : e.slat, lon: Number.isFinite(e.vlat) ? e.vlon : e.slon, depth: NaN, posFrom: Number.isFinite(e.vlat) ? 'aux nav, no depth' : 'vessel nav only', depthUnknown: true});
      else Object.assign(r, {lat: NaN, lon: NaN, depth: NaN, posFrom: 'no position'}); }
    return r;
  });
};

/* Darwin Core occurrence CSV. */
RAW.sniffOccurrenceCsv = text => { const h = RAW.csvRows(text.slice(0, 3000))[0] || []; return RAW.col(h, ['scientificname', 'scientific_name']) >= 0 && RAW.col(h, ['decimallatitude', 'latitude', 'lat']) >= 0; };
RAW.readOccurrenceCsv = (text, name, msgs) => {
  const rows = RAW.csvRows(text), h = rows[0], c = {id: RAW.col(h, ['occurrenceid', 'id', 'catalognumber', 'eventid']), t: RAW.col(h, ['eventdate', 'date', 'time_utc']), lat: RAW.col(h, ['decimallatitude', 'latitude', 'lat']),
    lon: RAW.col(h, ['decimallongitude', 'longitude', 'lon']), z0: RAW.col(h, ['minimumdepthinmeters', 'depth', 'depth_m']), z1: RAW.col(h, ['maximumdepthinmeters']), name: RAW.col(h, ['scientificname', 'scientific_name']),
    grp: RAW.col(h, ['phylum', 'class', 'taxon_group']), basis: RAW.col(h, ['basisofrecord'])};
  const out = rows.slice(1).filter(r => r.length > 1).map((r, i) => { const z0 = RAW.num(r[c.z0]), z1 = RAW.num(r[c.z1]); const z = Number.isFinite(z0) && Number.isFinite(z1) ? (z0 + z1) / 2 : Number.isFinite(z0) ? z0 : z1;
    return {id: c.id >= 0 && r[c.id] ? r[c.id].trim() : `${name}#${i + 1}`, ts: parseTime(r[c.t]), lat: RAW.num(r[c.lat]), lon: RAW.num(r[c.lon]), depth: z, taxon: (r[c.name] || '').trim(), group: c.grp >= 0 ? (r[c.grp] || '').trim() : '',
      posFrom: 'occurrence', depthUnknown: !Number.isFinite(z), file: name, method: c.basis >= 0 && r[c.basis] ? r[c.basis].trim() : 'occurrence record'}; });
  msgs.push({level: 'info', text: `${plural(out.length, 'occurrence')}${out.some(o => o.depthUnknown) ? `, ${out.filter(o => o.depthUnknown).length} without depth` : ''}.`});
  return out;
};
RAW.GROUP_GUESS = [[/coral|scleractinia|antipath|stylaster|desmophyll|leptoseris|acropora|porites|pocillopora/i, 'Corals'], [/fish|chromis|centropyge|anthias|serranid|gobi/i, 'Fishes'], [/sponge|porifera/i, 'Sponges'], [/crab|chaceon|shrimp|decapod|crustac/i, 'Crustaceans'], [/tridacna|mollus|gastropod|bivalv/i, 'Molluscs']];
RAW.guessGroup = (taxon, hint) => { const s = (hint || '') + ' ' + (taxon || ''); for (const [re, g] of RAW.GROUP_GUESS) if (re.test(s)) return g; return ''; };
