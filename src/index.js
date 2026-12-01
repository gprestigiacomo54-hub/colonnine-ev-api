const express = require('express');
const cors = require('cors');
const https = require('https');
const zlib = require('zlib');

const app = express();
app.use(cors());
app.use(express.json());

const PORT = Number(process.env.PORT) || 3000;

// ==========================================
// 1. CONFIGURAZIONE COLONNINE EV (PUN)
// ==========================================
const PUN_CSV_URL =
  'https://raw.githubusercontent.com/ondata/rete_ricarica_veicoli_elettrici/main/data/rete_ricarica_veicoli_elettrici.csv';

const CODICI_EMIO3 = {
  BEC: { nomeUfficiale: 'Plenitude + Be Charge', ac: 0.65, dc: 0.85 },
  ENL: { nomeUfficiale: 'Enel X Way', ac: 0.67, dc: 0.75 },
  ENX: { nomeUfficiale: 'Enel X Way', ac: 0.67, dc: 0.75 },
  EWI: { nomeUfficiale: 'Ewiva', ac: 0.75, dc: 0.80 },
  A2A: { nomeUfficiale: 'A2A E-Moving', ac: 0.65, dc: 0.90 },
  DUF: { nomeUfficiale: 'Duferco Energia', ac: 0.74, dc: 0.79 },
  ELC: { nomeUfficiale: 'Electra', ac: 0.54, dc: 0.54 },
  ELP: { nomeUfficiale: 'Electrip', ac: 0.75, dc: 0.80 },
  ION: { nomeUfficiale: 'Ionity', ac: 0.85, dc: 0.85 },
  ATL: { nomeUfficiale: 'Atlante', ac: 0.69, dc: 0.85 },
  FTX: { nomeUfficiale: 'Free To X', ac: 0.75, dc: 0.85 },
  NEO: { nomeUfficiale: 'Neogy', ac: 0.65, dc: 0.82 },
  HER: { nomeUfficiale: 'Hera Comm', ac: 0.66, dc: 0.84 },
  IRE: { nomeUfficiale: 'IrenGO', ac: 0.65, dc: 0.82 },
  ACE: { nomeUfficiale: 'Acea Energia', ac: 0.65, dc: 0.83 },
  TSL: { nomeUfficiale: 'Tesla Supercharger', ac: 0.55, dc: 0.65 },
  REP: { nomeUfficiale: 'Repower', ac: 0.68, dc: 0.82 },
  PWI: { nomeUfficiale: 'Powy', ac: 0.65, dc: 0.80 },
  GAS: { nomeUfficiale: 'GasGas', ac: 0.65, dc: 0.79 },
};

let cacheColonnine = [];
let ultimoAggiornamentoCacheEv = 0;
const DURATA_CACHE_EV_MS = 24 * 60 * 60 * 1000;

// ==========================================
// 2. CONFIGURAZIONE CARBURANTI (MIMIT DIRETTO)
// ==========================================
const MIMIT_PATH = '/images/exportCSV/';

async function scaricaCsvMimitConFallback(nomeFile) {
  const urlsDiretti = [
    'https://' + 'www.mimit.gov.it' + MIMIT_PATH + nomeFile,
    'https://' + 'mimit.gov.it' + MIMIT_PATH + nomeFile,
  ];
  let ultimoErrore = null;
  for (let i = 0; i < urlsDiretti.length; i++) {
    try {
      const testo = await scaricaTestoHttps(urlsDiretti[i], true);
      if (testo && testo.toLowerCase().includes('idimpianto')) {
        return testo;
      }
    } catch (err) {
      ultimoErrore = err;
      console.warn('Tentativo diretto MIMIT ' + (i + 1) + ' fallito (' + nomeFile + '): ' + err.message);
    }
  }
  throw ultimoErrore || new Error('Connessione diretta MIMIT fallita per ' + nomeFile);
}

let cacheDistributori = [];
let ultimoAggiornamentoCacheFuel = 0;
let aggiornamentoFuelInCorso = null;
const DURATA_CACHE_FUEL_MS = 6 * 60 * 60 * 1000;

// ==========================================
// FUNZIONI DI UTILITÀ CONDIVISE
// ==========================================
function scaricaTestoHttps(url, ignoreSsl = false, redirectCount = 0) {
  return new Promise((resolve, reject) => {
    if (redirectCount > 5) {
      return reject(new Error('Troppi redirect per ' + url));
    }
    const options = {
      rejectUnauthorized: !ignoreSsl,
      timeout: 90000,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
        Accept: 'text/csv,text/plain,application/xhtml+xml,*/*;q=0.8',
        'Accept-Language': 'it-IT,it;q=0.9,en-US;q=0.8,en;q=0.7',
        'Accept-Encoding': 'gzip, deflate',
        Connection: 'keep-alive',
      },
    };

    const req = https.get(url, options, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        const nextUrl = res.headers.location.startsWith('http')
          ? res.headers.location
          : new URL(res.headers.location, url).toString();
        return resolve(scaricaTestoHttps(nextUrl, ignoreSsl, redirectCount + 1));
      }
      if (res.statusCode !== 200) {
        return reject(new Error('HTTP status ' + res.statusCode + ' su ' + url));
      }

      let stream = res;
      const encoding = (res.headers['content-encoding'] || '').toLowerCase();
      if (encoding === 'gzip') {
        stream = res.pipe(zlib.createGunzip());
      } else if (encoding === 'deflate') {
        stream = res.pipe(zlib.createInflate());
      }

      const chunks = [];
      stream.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
      stream.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      stream.on('error', reject);
    });

    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Timeout download ' + url));
    });
    req.on('error', reject);
  });
}


function calcolaDistanzaKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

function parseCsvLine(line, sep) {
  const result = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line.at(i);
    if (ch === '"') {
      if (inQuotes && line.at(i + 1) === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === sep && !inQuotes) {
      result.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  result.push(cur.trim());
  return result;
}

// ==========================================
// LOGICA CARBURANTI MIMIT
// ==========================================
function normalizzaCarburante(rawFuel, soloStandard = false) {
  const f = String(rawFuel || '').toLowerCase().trim();
  if (soloStandard) {
    const speciali = [
      'special',
      'supreme',
      'v-power',
      'vpower',
      'excellium',
      'diesel+',
      'blue',
      'blu',
      'hi-q',
      'hiq',
      '100',
      'optima',
      'evolution',
      'plus',
      'alpino',
      'artico',
      'hvo',
    ];
    for (let i = 0; i < speciali.length; i++) {
      if (f.includes(speciali.at(i))) return 'speciale';
    }
  }
  if (f.includes('benzina') || f === 'petrol' || f === 'gasoline') return 'benzina';
  if (f.includes('gasolio') || f.includes('diesel')) return 'gasolio';
  if (f.includes('gpl') || f === 'lpg') return 'gpl';
  if (f.includes('metano') || f === 'cng') return 'metano';
  return f;
}

function parseDataMimitMs(dtStr) {
  const m = String(dtStr || '').match(
    /^(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{2}):(\d{2})(?::(\d{2}))?)?/
  );
  if (!m) return 0;
  const day = parseInt(m.at(1), 10);
  const month = parseInt(m.at(2), 10) - 1;
  const year = parseInt(m.at(3), 10);
  const hour = parseInt(m.at(4) || '0', 10);
  const min = parseInt(m.at(5) || '0', 10);
  const sec = parseInt(m.at(6) || '0', 10);
  return new Date(year, month, day, hour, min, sec).getTime();
}

async function caricaDatasetMimit(forza = false) {
  const ora = Date.now();

  const nowRome = new Date(new Date().toLocaleString('en-US', { timeZone: 'Europe/Rome' }));
  const sogliaMattinaRome = new Date(nowRome);
  sogliaMattinaRome.setHours(8, 35, 0, 0);
  const sogliaMattinaUtcMs = sogliaMattinaRome.getTime() + (ora - nowRome.getTime());

  const cacheScadutaPerMattina =
    nowRome.getTime() >= sogliaMattinaRome.getTime() &&
    ultimoAggiornamentoCacheFuel > 0 &&
    ultimoAggiornamentoCacheFuel < sogliaMattinaUtcMs;

  if (
    !forza &&
    !cacheScadutaPerMattina &&
    cacheDistributori.length > 0 &&
    ora - ultimoAggiornamentoCacheFuel < DURATA_CACHE_FUEL_MS
  ) {
    return cacheDistributori;
  }


  if (aggiornamentoFuelInCorso) {
    return aggiornamentoFuelInCorso;
  }

  aggiornamentoFuelInCorso = (async () => {
    try {
      console.log('Scaricamento dataset ufficiali MIMIT in corso...');
            const [anagraficaCsv, prezziCsv] = await Promise.all([
        scaricaCsvMimitConFallback('anagrafica_impianti_attivi.csv'),
        scaricaCsvMimitConFallback('prezzo_alle_8.csv'),
      ]);


      const anagLines = anagraficaCsv.split(/\r?\n/);
      let headerIdxA = 0;
      if (anagLines.at(0) && !anagLines.at(0).toLowerCase().includes('idimpianto')) {
        headerIdxA = 1;
      }
      const sepA =
        (anagLines[headerIdxA] || '').split('|').length >
        (anagLines[headerIdxA] || '').split(';').length
          ? '|'
          : ';';
      const headersA = parseCsvLine(anagLines[headerIdxA] || '', sepA).map((h) =>
        h.toLowerCase().trim()
      );

      const idxIdA = headersA.findIndex((h) => h === 'idimpianto');
      const idxGestore = headersA.findIndex((h) => h === 'gestore');
      const idxBandiera = headersA.findIndex((h) => h === 'bandiera');
      const idxTipoImp = headersA.findIndex((h) => h === 'tipo impianto');
      const idxNomeImp = headersA.findIndex((h) => h === 'nome impianto');
      const idxIndirizzo = headersA.findIndex((h) => h === 'indirizzo');
      const idxComune = headersA.findIndex((h) => h === 'comune');
      const idxProvincia = headersA.findIndex((h) => h === 'provincia');
      const idxLatA = headersA.findIndex((h) => h === 'latitudine');
      const idxLonA = headersA.findIndex((h) => h === 'longitudine');

      if (idxIdA < 0 || idxLatA < 0 || idxLonA < 0) {
        throw new Error('Header anagrafica MIMIT non riconosciuto');
      }

      const impiantiMap = new Map();
      for (let i = headerIdxA + 1; i < anagLines.length; i++) {
        const line = anagLines[i];
        if (!line || line.trim().length === 0) continue;
        const cols = parseCsvLine(line, sepA);
        const id = parseInt(cols[idxIdA], 10);
        const lat = parseFloat((cols[idxLatA] || '').replace(',', '.'));
        const lon = parseFloat((cols[idxLonA] || '').replace(',', '.'));
        if (isNaN(id) || isNaN(lat) || isNaN(lon)) continue;
        if (lat < 35 || lat > 48 || lon < 6 || lon > 19) continue;

        const bandiera = (cols[idxBandiera] || '').trim();
        const gestoreRaw = (cols[idxGestore] || '').trim();
        const gestore =
          bandiera && bandiera.toLowerCase() !== 'pompe bianche'
            ? bandiera
            : gestoreRaw || bandiera || 'Distributore';

        const addrPart = (cols[idxIndirizzo] || '').trim();
        const comPart = (cols[idxComune] || '').trim();
        const provPart = (cols[idxProvincia] || '').trim();
        const indirizzo = [addrPart, comPart, provPart ? `(${provPart})` : '']
          .filter(Boolean)
          .join(' ');

        impiantiMap.set(id, {
          id,
          gestore,
          nome: (cols[idxNomeImp] || '').trim() || gestore,
          tipoImpianto: (cols[idxTipoImp] || '').trim(),
          indirizzo,
          latitudine: lat,
          longitudine: lon,
          prezzi: {},
        });
      }
      const prezziLines = prezziCsv.split(/\r?\n/);
      let headerIdxP = 0;
      if (prezziLines.at(0) && !prezziLines.at(0).toLowerCase().includes('idimpianto')) {
        headerIdxP = 1;
      }
      const sepP =
        (prezziLines[headerIdxP] || '').split('|').length >
        (prezziLines[headerIdxP] || '').split(';').length
          ? '|'
          : ';';
      const headersP = parseCsvLine(prezziLines[headerIdxP] || '', sepP).map((h) =>
        h.toLowerCase().trim()
      );

      const idxIdP = headersP.findIndex((h) => h === 'idimpianto');
      const idxDesc = headersP.findIndex((h) => h === 'desccarburante');
      const idxPrezzo = headersP.findIndex((h) => h === 'prezzo');
      const idxSelf = headersP.findIndex((h) => h === 'isself');
      const idxDtComu = headersP.findIndex((h) => h === 'dtcomu');

      if (idxIdP < 0 || idxDesc < 0 || idxPrezzo < 0) {
        throw new Error('Header prezzi MIMIT non riconosciuto');
      }

      const limiteVecchioMs = ora - 30 * 24 * 60 * 60 * 1000;

      for (let i = headerIdxP + 1; i < prezziLines.length; i++) {
        const line = prezziLines[i];
        if (!line || line.trim().length === 0) continue;
        const cols = parseCsvLine(line, sepP);
        const id = parseInt(cols[idxIdP], 10);
        const impianto = impiantiMap.get(id);
        if (!impianto) continue;

        const descRaw = cols[idxDesc] || '';
        const descLower = descRaw.toLowerCase();
        if (descLower.includes('gnl') || descLower.includes('lng')) continue;

        const fuelKey = normalizzaCarburante(descRaw, true);
        if (!['benzina', 'gasolio', 'gpl', 'metano'].includes(fuelKey)) continue;

        const prezzo = parseFloat((cols[idxPrezzo] || '').replace(',', '.'));
        if (isNaN(prezzo) || prezzo <= 0.3 || prezzo >= 5.0) continue;

        const isSelf = String(cols[idxSelf] || '').trim() === '1';
        const dataStr = (cols[idxDtComu] || '').trim();
        const ts = parseDataMimitMs(dataStr);
        if (ts > 0 && ts < limiteVecchioMs) continue;

        const attuale = impianto.prezzi[fuelKey];
        if (!attuale) {
          impianto.prezzi[fuelKey] = { prezzo, self: isSelf, data: dataStr, ts };
        } else {
          if (isSelf && !attuale.self) {
            impianto.prezzi[fuelKey] = { prezzo, self: isSelf, data: dataStr, ts };
          } else if (isSelf === attuale.self) {
            if (ts > attuale.ts || (ts === attuale.ts && prezzo < attuale.prezzo)) {
              impianto.prezzi[fuelKey] = { prezzo, self: isSelf, data: dataStr, ts };
            }
          }
        }
      }

      const listaValida = [];
      for (const imp of impiantiMap.values()) {
        if (Object.keys(imp.prezzi).length > 0) {
          listaValida.push(imp);
        }
      }

      if (listaValida.length > 1000) {
        cacheDistributori = listaValida;
        ultimoAggiornamentoCacheFuel = Date.now();
        console.log(
          'Dataset MIMIT aggiornato con successo: ' +
            cacheDistributori.length +
            ' distributori attivi'
        );
      } else {
        throw new Error('Troppi pochi distributori estratti dal MIMIT: ' + listaValida.length);
      }

      return cacheDistributori;
    } catch (err) {
      console.error('Errore aggiornamento MIMIT:', err.message);
      if (cacheDistributori.length > 0) {
        return cacheDistributori;
      }
      throw err;
    } finally {
      aggiornamentoFuelInCorso = null;
    }
  })();

  return aggiornamentoFuelInCorso;
}
// ==========================================
// LOGICA COLONNINE EV (PUN)
// ==========================================
function risolviOperatoreETariffa(evseId, nomeLocation, isFastDc) {
  const strId = String(evseId || '').toUpperCase();
  const parti = strId.split('*');
  if (parti.length >= 2 && parti.at(0) === 'IT') {
    const sigla = parti.at(1);
    if (CODICI_EMIO3[sigla]) {
      const op = CODICI_EMIO3[sigla];
      return {
        gestore: op.nomeUfficiale,
        prezzo: isFastDc ? op.dc : op.ac,
      };
    }
  }
  const loc = String(nomeLocation || '').trim();
  const idxDash = loc.indexOf(' - ');
  const nomePulito = idxDash > 0 ? loc.substring(0, idxDash).trim() : loc;
  return {
    gestore: nomePulito || 'Colonnina Pubblica EV',
    prezzo: isFastDc ? 0.74 : 0.62,
  };
}

function traduciConnettore(rawConn) {
  const c = String(rawConn || '').toUpperCase();
  if (c.includes('T2_COMBO') || c.includes('CCS')) return 'CCS2 Combo';
  if (c.includes('T2')) return 'Tipo 2';
  if (c.includes('T3A')) return 'Tipo 3A';
  if (c.includes('CHADEMO')) return 'CHAdeMO';
  if (c.includes('DOMESTIC') || c.includes('SCHUKO')) return 'Schuko';
  return 'Tipo 2';
}

async function caricaDatasetPun() {
  const ora = Date.now();
  if (cacheColonnine.length > 0 && ora - ultimoAggiornamentoCacheEv < DURATA_CACHE_EV_MS) {
    return cacheColonnine;
  }

  const csvText = await scaricaTestoHttps(PUN_CSV_URL, false);
  const lines = csvText.split(/\r?\n/);
  if (lines.length < 2) {
    throw new Error('Dataset PUN vuoto');
  }

  const headerLine = lines.at(0);
  const sep = headerLine.split(';').length > headerLine.split(',').length ? ';' : ',';
  const headers = parseCsvLine(headerLine, sep).map((h) => h.toLowerCase().trim());

  const idxLat = headers.findIndex((h) => h === 'latitudine_evse' || h === 'latitudine' || h === 'y');
  const idxLon = headers.findIndex((h) => h === 'longitudine_evse' || h === 'longitudine' || h === 'x');
  const idxEvse = headers.findIndex((h) => h === 'id_univoco_evse');
  const idxLoc = headers.findIndex((h) => h === 'nome_location');
  const idxAddr = headers.findIndex((h) => h === 'indirizzo');
  const idxCity = headers.findIndex((h) => h === 'comune' || h === 'città' || h === 'citta');
  const idxPower = headers.findIndex((h) => h === 'potenza_erogabile');
  const idxConn = headers.findIndex((h) => h === 'standard_del_connettore');
  const idxFascia = headers.findIndex((h) => h === 'fasce_di_potenza');

  if (idxLat < 0 || idxLon < 0) {
    throw new Error('Colonne coordinate non trovate nel CSV');
  }

  const stazioniObj = {};

  for (let i = 1; i < lines.length; i++) {
    const line = lines.at(i);
    if (!line || line.trim().length === 0) continue;

    const cols = parseCsvLine(line, sep);
    const lat = parseFloat((cols.at(idxLat) || '').replace(',', '.'));
    const lon = parseFloat((cols.at(idxLon) || '').replace(',', '.'));
    if (isNaN(lat) || isNaN(lon) || lat < 35 || lat > 48 || lon < 6 || lon > 19) continue;

    const evseId = idxEvse >= 0 ? cols.at(idxEvse) : '';
    const nomeLoc = idxLoc >= 0 ? cols.at(idxLoc) : '';
    const rawAddr = idxAddr >= 0 ? cols.at(idxAddr) : '';
    const rawCity = idxCity >= 0 ? cols.at(idxCity) : '';
    const rawPower = idxPower >= 0 ? cols.at(idxPower) : '';
    const rawConn = idxConn >= 0 ? cols.at(idxConn) : '';
    const rawFascia = idxFascia >= 0 ? cols.at(idxFascia) : '';

    let potenzaKw = 22;
    const valW = parseFloat(String(rawPower || '').replace(',', '.'));
    if (!isNaN(valW) && valW > 0) {
      potenzaKw = valW >= 1000 ? Math.round(valW / 1000) : Math.round(valW);
    }

    const isFastDc =
      potenzaKw >= 43 ||
      String(rawFascia || '').toLowerCase().includes('veloce') ||
      String(rawConn || '').toUpperCase().includes('COMBO');

    const opInfo = risolviOperatoreETariffa(evseId, nomeLoc, isFastDc);
    const presa = traduciConnettore(rawConn);
    const indirizzo =
      [rawAddr, rawCity].filter(Boolean).join(', ') ||
      'Posizione GPS (' + lat.toFixed(4) + ', ' + lon.toFixed(4) + ')';

    const chiavePos = lat.toFixed(5) + '_' + lon.toFixed(5) + '_' + opInfo.gestore;
    const esistente = stazioniObj[chiavePos];

    if (esistente) {
      if (!esistente.prese.includes(presa)) {
        esistente.prese = esistente.prese + ', ' + presa;
      }
      if (potenzaKw > esistente.potenzaKw) {
        esistente.potenzaKw = potenzaKw;
        esistente.prezzo = opInfo.prezzo;
        esistente.self = !isFastDc;
      }
      const isFast = esistente.potenzaKw >= 43;
      esistente.tipoRicarica =
        (isFast ? 'Fast DC' : 'Ricarica AC') +
        ' (' +
        esistente.potenzaKw +
        ' kW) • ' +
        esistente.prese;
    } else {
      const isFast = potenzaKw >= 43;
      stazioniObj[chiavePos] = {
        gestore: opInfo.gestore,
        prezzo: opInfo.prezzo,
        latitudine: lat,
        longitudine: lon,
        indirizzo: indirizzo,
        self: !isFastDc,
        potenzaKw: potenzaKw,
        prese: presa,
        tipoRicarica:
          (isFast ? 'Fast DC' : 'Ricarica AC') +
          ' (' +
          potenzaKw +
          ' kW) • ' +
          presa,
      };
    }
  }

  cacheColonnine = Object.values(stazioniObj);
  ultimoAggiornamentoCacheEv = ora;
  console.log('Dataset PUN caricato in memoria: ' + cacheColonnine.length + ' stazioni uniche');
  return cacheColonnine;
}
// ==========================================
// ENDPOINT API
// ==========================================
app.get('/', (_req, res) => {
  res.json({
    status: 'ok',
    message: 'API RiforniOK - Carburanti MIMIT & Colonnine EV attiva',
    distributoriInCache: cacheDistributori.length,
    ultimoAggiornamentoFuel: ultimoAggiornamentoCacheFuel
      ? new Date(ultimoAggiornamentoCacheFuel).toISOString()
      : null,
    colonnineInCache: cacheColonnine.length,
  });
});

app.get('/api/aggiorna', async (_req, res) => {
  try {
    const lista = await caricaDatasetMimit(true);
    res.json({
      status: 'ok',
      distributoriAggiornati: lista.length,
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/distributori', async (req, res) => {
  try {
    const lat = parseFloat(req.query.latitude || req.query.lat);
    const lng = parseFloat(req.query.longitude || req.query.lng || req.query.lon);
    const raggioKm = Math.min(
      Math.max(parseFloat(req.query.distance || req.query.raggio || req.query.radius || '5') || 5, 1),
      50
    );
    const fuelRichiesto = normalizzaCarburante(req.query.fuel || req.query.carburante || 'benzina');
    const maxResults = Math.min(Math.max(parseInt(req.query.results || '50', 10) || 50, 1), 200);

    if (isNaN(lat) || isNaN(lng)) {
      return res.status(400).json({ error: 'Parametri latitude e longitude obbligatori' });
    }

    const tuttiDistributori = await caricaDatasetMimit(false);

    const risultati = [];
    for (let i = 0; i < tuttiDistributori.length; i++) {
      const dist = tuttiDistributori[i];
      if (Math.abs(dist.latitudine - lat) > 0.6 || Math.abs(dist.longitudine - lng) > 0.8) continue;

      const infoPrezzo = dist.prezzi[fuelRichiesto];
      if (!infoPrezzo) continue;

      const distKm = calcolaDistanzaKm(lat, lng, dist.latitudine, dist.longitudine);
      if (distKm <= raggioKm) {
        risultati.push({
          gestore: dist.gestore,
          indirizzo: dist.indirizzo,
          prezzo: infoPrezzo.prezzo,
          self: infoPrezzo.self,
          data: infoPrezzo.data,
          distanza: distKm.toFixed(2),
          latitudine: dist.latitudine,
          longitudine: dist.longitudine,
          id: dist.id,
          nome: dist.nome,
        });
      }
    }

    risultati.sort((a, b) => a.prezzo - b.prezzo || parseFloat(a.distanza) - parseFloat(b.distanza));

    const limitati = risultati.slice(0, maxResults).map((item, index) => ({
      ranking: index + 1,
      ...item,
    }));

    res.json(limitati);
  } catch (err) {
    console.error('Errore /api/distributori:', err.message);
    res.status(500).json({
      error: 'Errore interno durante la ricerca distributori MIMIT',
      details: err.message,
    });
  }
});

app.get('/api/colonnine', async (req, res) => {
  try {
    const lat = parseFloat(req.query.lat);
    const lng = parseFloat(req.query.lng || req.query.lon);
    const raggioKm = Math.min(
      Math.max(parseFloat(req.query.raggio || req.query.radius || '10') || 10, 1),
      50
    );

    if (isNaN(lat) || isNaN(lng)) {
      return res.status(400).json({ error: 'Parametri lat e lng obbligatori' });
    }

    const tutteLeColonnine = await caricaDatasetPun();

    const oggi = new Date().toLocaleDateString('it-IT', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    });

    const risultati = [];
    for (let i = 0; i < tutteLeColonnine.length; i++) {
      const col = tutteLeColonnine.at(i);
      if (Math.abs(col.latitudine - lat) > 0.6 || Math.abs(col.longitudine - lng) > 0.8) continue;

      const distKm = calcolaDistanzaKm(lat, lng, col.latitudine, col.longitudine);
      if (distKm <= raggioKm) {
        risultati.push({
          gestore: col.gestore,
          prezzo: col.prezzo,
          latitudine: col.latitudine,
          longitudine: col.longitudine,
          indirizzo: col.indirizzo,
          self: col.self,
          potenzaKw: col.potenzaKw,
          prese: col.prese,
          tipoRicarica: col.tipoRicarica,
          distanza: distKm.toFixed(1),
          data: oggi,
        });
      }
    }

    risultati.sort((a, b) => a.prezzo - b.prezzo || parseFloat(a.distanza) - parseFloat(b.distanza));
    res.json(risultati);
  } catch (err) {
    console.error('Errore /api/colonnine:', err.message);
    res.status(500).json({
      error: 'Errore interno durante la ricerca colonnine',
      details: err.message,
    });
  }
});

app.listen(PORT, () => {
  console.log('Server RiforniOK (Carburanti MIMIT + EV) in ascolto sulla porta ' + PORT);
  caricaDatasetMimit(false).catch((err) =>
    console.error('Pre-caricamento MIMIT al boot fallito:', err.message)
  );
});
